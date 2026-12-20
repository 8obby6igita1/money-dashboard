/* Spending engine for money.dionshields.com: pure functions, no DOM, no network.
 * Used by spending.js (Spending tab), plan.js and search.js in the browser, and meant to be downloaded by
 * n8n (like benefits-engine.js) so budget alerts run the same rules server-side.
 *
 * Plaid sign convention: amount > 0 is money leaving the account, amount < 0 is money coming in.
 * Settings (`cfg`) is state.spending from the benefits-api state document:
 *   rules         { merchantKey: CATEGORY }   learned when you recategorize a transaction
 *   overrides     { transaction_id: CATEGORY } one-off category changes
 *   transfers     { transaction_id: true|false } manual "is / isn't a transfer"
 *   transfer_mode 'hide' (default) | 'include'
 *   budgets       [{ id, category, monthly, scope: 'all'|'only'|'except', accounts: [account_id] }]
 *   targets       { income, expenses, savings }  monthly
 *   manual        [{ transaction_id, account_id, date, amount, name, merchant_name, category }]
 */
(function (root) {
  'use strict';

  const CATEGORIES = ['INCOME', 'FOOD_AND_DRINK', 'GENERAL_MERCHANDISE', 'GENERAL_SERVICES', 'TRANSPORTATION', 'TRAVEL',
    'RENT_AND_UTILITIES', 'HOME_IMPROVEMENT', 'ENTERTAINMENT', 'PERSONAL_CARE', 'MEDICAL', 'LOAN_PAYMENTS', 'BANK_FEES',
    'GOVERNMENT_AND_NON_PROFIT', 'TRANSFER_IN', 'TRANSFER_OUT'];
  const DAY = 86400000;

  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const round2 = n => Math.round(n * 100) / 100;

  // Merchant key: lowercase merchant name (or description without digits and store numbers), so rules survive
  // "STARBUCKS #1234" vs "STARBUCKS #5678".
  function merchantKey(t) {
    const base = (t.merchant_name || t.name || '').toLowerCase();
    return base.replace(/[#*]\s*\d+/g, '').replace(/\d{3,}/g, '').replace(/[^a-z& ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  }
  const txId = t => t.transaction_id || `${t.account_id}|${t.date}|${t.amount}|${t.name}`;

  // ---------- periods ----------
  // kind: week (Mon-Sun) | month | year | custom; offset moves back (-1) or forward (+1) whole periods.
  function period(kind, offset = 0, now = new Date(), custom) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let start, end, label;
    if (kind === 'custom' && custom?.start && custom?.end) {
      start = parse(custom.start); end = parse(custom.end);
      label = `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} – ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
    } else if (kind === 'week') {
      start = new Date(d); start.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
      end = new Date(start); end.setDate(start.getDate() + 6);
      label = `Week of ${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
    } else if (kind === 'year') {
      start = new Date(d.getFullYear() + offset, 0, 1); end = new Date(d.getFullYear() + offset, 11, 31);
      label = String(start.getFullYear());
    } else {
      start = new Date(d.getFullYear(), d.getMonth() + offset, 1); end = new Date(d.getFullYear(), d.getMonth() + offset + 1, 0);
      label = start.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      kind = 'month';
    }
    const days = Math.round((end - start) / DAY) + 1;
    const elapsed = Math.max(0, Math.min(days, Math.round((d - start) / DAY) + 1));
    return { kind, start: iso(start), end: iso(end), label, days, elapsed, pace: elapsed / days, current: d >= start && d <= end, future: d < start };
  }
  // Monthly amounts scaled to the period's length.
  function scale(monthly, p) {
    if (p.kind === 'month') return monthly;
    if (p.kind === 'year') return monthly * 12;
    if (p.kind === 'week') return monthly * 12 / 52;
    return monthly * p.days / (365.25 / 12);
  }

  // ---------- classification ----------
  const TRANSFER_NAME = /\b(transfer|xfer|trnsfr|to sav|from sav|to chk|from chk|online banking|internal|ach (credit|debit) .*(chase|amex|citi|capital one|discover|bank)|payment thank you|autopay|epayment|e-payment|card ?payment|crd ?pmt|cc ?pymt|pymt|applecard|apple card|amex epayment|bill ?pay .*(card|chase|amex))\b/i;

  // accounts: [{ account_id, type: 'credit'|'depository'|'loan'|'investment' }]
  // Returns a Set of transaction ids that are transfers between your own accounts.
  function detectTransfers(txs, accounts, cfg = {}) {
    const typeOf = Object.fromEntries((accounts || []).map(a => [a.account_id, a.type]));
    const out = new Set();
    const manual = cfg.transfers || {};
    // 1) Pair equal and opposite amounts across two of your accounts within 5 days.
    const ins = txs.filter(t => t.amount < 0 && !t.pending).sort((a, b) => a.date.localeCompare(b.date));
    const used = new Set();
    for (const o of txs) {
      if (!(o.amount > 0) || o.pending) continue;
      const od = parse(o.date);
      const m = ins.find(i => !used.has(txId(i)) && i.account_id !== o.account_id && Math.abs(i.amount + o.amount) < 0.005
        && Math.abs(parse(i.date) - od) <= 5 * DAY);
      if (m) { used.add(txId(m)); out.add(txId(m)); out.add(txId(o)); }
    }
    // 2) Unpaired: card payments seen on the card side, Plaid transfer categories with transfer-like names.
    for (const t of txs) {
      const id = txId(t);
      if (out.has(id)) continue;
      const cat = String(t.category || '').toUpperCase();
      const name = `${t.merchant_name || ''} ${t.name || ''}`;
      if (typeOf[t.account_id] === 'credit' && t.amount < 0 && (cat === 'LOAN_PAYMENTS' || cat === 'TRANSFER_IN' || /payment|autopay|thank you/i.test(name))) out.add(id);
      else if ((cat === 'TRANSFER_IN' || cat === 'TRANSFER_OUT') && TRANSFER_NAME.test(name)) out.add(id);
      else if (cat === 'LOAN_PAYMENTS' && typeOf[t.account_id] === 'depository' && /card|amex|american express|chase|citi|capital one|discover|apple|barclay|synchrony|us bank|u\.s\. bank/i.test(name)) out.add(id);
    }
    for (const [id, v] of Object.entries(manual)) { if (v) out.add(id); else out.delete(id); }
    return out;
  }

  // Effective category after one-off overrides and learned merchant rules.
  function categoryOf(t, cfg = {}) {
    const id = txId(t);
    if (cfg.overrides?.[id]) return cfg.overrides[id];
    const k = merchantKey(t);
    if (k && cfg.rules?.[k]) return cfg.rules[k];
    return t.category || 'UNCATEGORIZED';
  }

  // Normalize: apply categories and transfer flags, and fold in manual transactions.
  function prepare(txs, accounts, cfg = {}) {
    const all = [...txs, ...(cfg.manual || []).map(m => ({ ...m, manual: true }))];
    const transfers = detectTransfers(all, accounts, cfg);
    const typeOf = Object.fromEntries((accounts || []).map(a => [a.account_id, a.type]));
    return all.map(t => {
      const id = txId(t);
      const category = categoryOf(t, cfg);
      const transfer = transfers.has(id);
      let kind;
      if (transfer) kind = 'transfer';
      else if (t.amount > 0) kind = 'expense';
      // Money in on a card is a refund (it lowers that category's spending); on a bank account it's income.
      else kind = typeOf[t.account_id] === 'credit' || (category !== 'INCOME' && /refund|return|reversal|credit adj/i.test(t.name || '')) ? 'refund' : 'income';
      return { ...t, id, key: merchantKey(t), category, transfer, kind };
    });
  }

  const inPeriod = (t, p) => t.date >= p.start && t.date <= p.end;
  const inScope = (t, b) => !b || b.scope === 'all' || !b.scope ? true : b.scope === 'only' ? (b.accounts || []).includes(t.account_id) : !(b.accounts || []).includes(t.account_id);

  // Totals for a period. Transfers are left out unless transfer_mode is 'include'.
  function summarize(prepared, p, cfg = {}) {
    const rows = prepared.filter(t => inPeriod(t, p) && (cfg.transfer_mode === 'include' || !t.transfer));
    const byCat = {}, bySource = {};
    let income = 0, expenses = 0;
    for (const t of rows) {
      if (t.kind === 'income') { income -= t.amount; const s = t.merchant_name || t.name || 'Other'; bySource[s] = (bySource[s] || 0) - t.amount; }
      else if (t.kind === 'expense' || t.kind === 'refund' || (t.kind === 'transfer' && t.amount > 0)) {
        expenses += t.amount; byCat[t.category] = (byCat[t.category] || 0) + t.amount;
      }
    }
    const targets = cfg.targets || {};
    return {
      income: round2(income), expenses: round2(expenses), saved: round2(income - expenses),
      rate: income > 0 ? (income - expenses) / income : null,
      byCat: Object.fromEntries(Object.entries(byCat).map(([k, v]) => [k, round2(v)]).sort((a, b) => b[1] - a[1])),
      bySource: Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, round2(v)]).sort((a, b) => b[1] - a[1])),
      targets: {
        income: targets.income ? scale(targets.income, p) : null,
        expenses: targets.expenses ? scale(targets.expenses, p) : null,
        savings: targets.savings ? scale(targets.savings, p) : null,
      },
      count: rows.length,
    };
  }

  // Budget status per budget for a period: spent, limit, left, pct, pace (expected % by today), state.
  function budgets(prepared, p, cfg = {}) {
    return (cfg.budgets || []).map(b => {
      const rows = prepared.filter(t => inPeriod(t, p) && !t.transfer && t.category === b.category && inScope(t, b) && (t.kind === 'expense' || t.kind === 'refund'));
      const spent = round2(rows.reduce((s, t) => s + t.amount, 0));
      const limit = round2(scale(b.monthly, p));
      const pct = limit > 0 ? spent / limit : 0;
      const expected = p.current ? p.pace : p.future ? 0 : 1;
      const state = pct > 1 ? 'over' : pct >= (cfg.alerts?.pct || 80) / 100 ? 'near' : p.current && pct > expected + 0.1 ? 'ahead' : 'ok';
      return { ...b, spent, limit, left: round2(limit - spent), pct, expected, state, count: rows.length };
    }).sort((a, b) => b.pct - a.pct);
  }

  // A first budget from the last 3 full months: each category's monthly average, rounded up to $10,
  // for categories that recur in at least 2 of the 3 months. Skips income, transfers and loan payments.
  function suggestBudgets(prepared, now = new Date()) {
    const months = [-3, -2, -1].map(o => period('month', o, now));
    const per = {};
    months.forEach((p, i) => {
      for (const t of prepared) {
        if (!inPeriod(t, p) || t.transfer || !(t.kind === 'expense' || t.kind === 'refund')) continue;
        if (/^(INCOME|TRANSFER_IN|TRANSFER_OUT|LOAN_PAYMENTS)$/.test(t.category)) continue;
        (per[t.category] ||= [0, 0, 0])[i] += t.amount;
      }
    });
    return Object.entries(per)
      .filter(([, v]) => v.filter(x => x > 1).length >= 2)
      .map(([category, v]) => ({ category, monthly: Math.max(10, Math.ceil((v.reduce((s, x) => s + x, 0) / 3) / 10) * 10) }))
      .sort((a, b) => b.monthly - a.monthly);
  }

  // Alerts for budgets: { key, level: 'near'|'over', text }. `sent` is { key: true } of alerts already sent this period.
  function budgetAlerts(prepared, cfg = {}, now = new Date(), sent = {}) {
    if (cfg.alerts && cfg.alerts.enabled === false) return [];
    const p = period('month', 0, now);
    const out = [];
    for (const b of budgets(prepared, p, cfg)) {
      const name = b.category.toLowerCase().replace(/_/g, ' ');
      if (b.state === 'over' && cfg.alerts?.over !== false) {
        const key = `${p.start}|${b.id}|over`;
        if (!sent[key]) out.push({ key, level: 'over', text: `Over budget: ${name} at $${Math.round(b.spent)} of $${Math.round(b.limit)} for ${p.label}.` });
      } else if (b.state === 'near' && cfg.alerts?.near !== false) {
        const key = `${p.start}|${b.id}|near`;
        if (!sent[key]) out.push({ key, level: 'near', text: `${Math.round(b.pct * 100)}% of the ${name} budget used ($${Math.round(b.spent)} of $${Math.round(b.limit)}), ${p.days - p.elapsed} days left.` });
      }
    }
    return out;
  }

  // Month-by-month money in and out (for account pages and the trend strip).
  function monthly(prepared, months = 6, now = new Date(), filter = () => true) {
    return Array.from({ length: months }, (_, i) => period('month', i - months + 1, now)).map(p => {
      const rows = prepared.filter(t => inPeriod(t, p) && filter(t));
      return { label: p.label.split(' ')[0].slice(0, 3), start: p.start,
        in: round2(-rows.filter(t => t.amount < 0).reduce((s, t) => s + t.amount, 0)),
        out: round2(rows.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0)) };
    });
  }

  // ---------- debt payoff ----------
  // debts: [{ id, name, balance, apr (percent), min }]. strategy: 'avalanche' (highest APR first) | 'snowball' (smallest balance first).
  // Pays every minimum each month and puts `extra` (plus freed-up minimums) on the target debt.
  function payoff(debts, extra = 0, strategy = 'avalanche', maxMonths = 600) {
    let ds = debts.filter(d => d.balance > 0.005).map(d => ({ ...d, bal: d.balance, paidOffMonth: null, interest: 0 }));
    const order = () => ds.filter(d => d.bal > 0.005).sort(strategy === 'snowball' ? (a, b) => a.bal - b.bal || b.apr - a.apr : (a, b) => b.apr - a.apr || a.bal - b.bal);
    const budget = ds.reduce((s, d) => s + Math.max(d.min || 0, 0), 0) + Math.max(0, extra);
    let month = 0, totalInterest = 0;
    const timeline = [];
    while (ds.some(d => d.bal > 0.005) && month < maxMonths) {
      month++;
      for (const d of ds) if (d.bal > 0.005) { const i = d.bal * (d.apr || 0) / 1200; d.bal += i; d.interest += i; totalInterest += i; }
      let pool = budget;
      for (const d of ds) if (d.bal > 0.005) { const pay = Math.min(d.bal, Math.max(d.min || 0, 0)); d.bal -= pay; pool -= pay; }
      for (const d of order()) { if (pool <= 0.005) break; const pay = Math.min(d.bal, pool); d.bal -= pay; pool -= pay; }
      for (const d of ds) if (d.bal <= 0.005 && d.paidOffMonth == null) { d.bal = 0; d.paidOffMonth = month; }
      timeline.push(round2(ds.reduce((s, d) => s + d.bal, 0)));
      if (month > 2 && budget > 0 && timeline[month - 1] >= timeline[month - 2] && timeline[month - 1] > 0 && ds.every(d => d.bal <= 0.005 || (d.min || 0) <= d.bal * (d.apr || 0) / 1200)) break; // never pays down
    }
    const done = !ds.some(d => d.bal > 0.005);
    return { months: done ? month : null, interest: round2(totalInterest), monthlyBudget: round2(budget), timeline,
      order: [...ds].sort((a, b) => (a.paidOffMonth ?? 1e9) - (b.paidOffMonth ?? 1e9)).map(d => ({ id: d.id, name: d.name, month: d.paidOffMonth, interest: round2(d.interest) })) };
  }

  // ---------- calculators ----------
  // Future value with monthly contributions, compounded monthly.
  function compound({ principal = 0, monthly = 0, rate = 7, years = 20 }) {
    const r = rate / 1200, n = Math.round(years * 12);
    const rows = []; let bal = principal, contrib = principal;
    for (let m = 1; m <= n; m++) { bal = bal * (1 + r) + monthly; contrib += monthly; if (m % 12 === 0) rows.push({ year: m / 12, balance: round2(bal), contributed: round2(contrib) }); }
    return { balance: round2(bal), contributed: round2(contrib), growth: round2(bal - contrib), rows };
  }
  // FIRE number = annual spending / withdrawal rate; years to get there with monthly saving and real return.
  function fire({ annualSpend, invested = 0, monthlySave = 0, realReturn = 5, withdrawal = 4 }) {
    const target = annualSpend / (withdrawal / 100);
    const r = realReturn / 1200; let bal = invested, m = 0;
    while (bal < target && m < 1200) { bal = bal * (1 + r) + monthlySave; m++; }
    return { target: round2(target), months: bal >= target ? m : null, years: bal >= target ? Math.round(m / 12 * 10) / 10 : null };
  }
  function emergencyFund({ monthlyEssentials, months = 6, have = 0 }) {
    const target = monthlyEssentials * months;
    return { target: round2(target), gap: round2(Math.max(0, target - have)), covered: monthlyEssentials > 0 ? have / monthlyEssentials : null };
  }
  // Goal plan: monthly amount to reach target by date.
  function goalPlan({ target, saved = 0, due }, now = new Date()) {
    const left = Math.max(0, target - saved);
    if (!due) return { left: round2(left), monthly: null, months: null, pct: target > 0 ? Math.min(1, saved / target) : 0 };
    const d = parse(due);
    const months = Math.max(0, (d.getFullYear() - now.getFullYear()) * 12 + d.getMonth() - now.getMonth() + (d.getDate() >= now.getDate() ? 0 : -1));
    return { left: round2(left), months, monthly: months > 0 ? round2(left / months) : left > 0 ? round2(left) : 0, pct: target > 0 ? Math.min(1, saved / target) : 0, late: months <= 0 && left > 0 };
  }

  const api = { CATEGORIES, iso, merchantKey, txId, period, scale, detectTransfers, categoryOf, prepare, summarize, budgets,
    suggestBudgets, budgetAlerts, monthly, payoff, compound, fire, emergencyFund, goalPlan };
  root.SpendingEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
