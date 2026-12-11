/* Card Benefits tab for money.dionshields.com
 * The tab and section#v-benefits live in index.html; the page's router calls BenefitsTab.show().
 * Data: the existing cards-api (cards + transactions) and /benefits-catalog.json.
 * State (enrollment, manual check-offs): benefits-api on n8n, with localStorage fallback.
 * Include once in index.html:  <script src="/benefits.js" defer></script>
 */
(() => {
  'use strict';
  if (window.__benefitsTab) return;
  window.__benefitsTab = true;

  const CARDS_API = 'https://n8n.accel-ar-ate.io/webhook/cards-api';
  const BENEFITS_API = 'https://n8n.accel-ar-ate.io/webhook/benefits-api';
  const CATALOG_URL = '/benefits-catalog.json';
  const STATE_KEY = 'benefitsState.v1';
  const HISTORY_DAYS = 400;
  const SOON_DAYS = 31;

  // ---------- utils ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n, d = 0) => (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const daysBetween = (a, b) => Math.round((b - a) / 86400000);
  const re = s => (s ? new RegExp(s, 'i') : null);
  const text = t => `${t.merchant_name || ''} ${t.name || ''}`;
  const isFeeOrInterest = t => t.category === 'BANK_FEES' || /interest|late fee|annual (membership )?fee|renewal membership fee|finance charge/i.test(t.name || '');
  const isPayment = t => /payment|autopay|pymt|thank you/i.test(t.name || '');
  const fmtDate = d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });

  async function api(url, opts = {}) {
    const auth = window.dashboardAuth ? await window.dashboardAuth.authHeader() : {};
    const res = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', ...auth } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    return ct.includes('json') ? res.json() : res.text();
  }

  // ---------- state ----------
  let state = { enrolled: {}, used: {}, dismissed: {}, relevant: {} };
  try { state = { ...state, ...JSON.parse(localStorage.getItem(STATE_KEY) || '{}') }; } catch { /* private mode */ }
  let serverState = false;
  async function loadState() {
    try {
      const r = await api(BENEFITS_API + '/state');
      if (r && r.state) { state = { enrolled: {}, used: {}, dismissed: {}, relevant: {}, ...r.state }; serverState = true; saveLocal(); }
    } catch { serverState = false; }
  }
  function saveLocal() { try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch { /* ignore */ } }
  let saveTimer;
  function saveState() {
    saveLocal();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api(BENEFITS_API + '/state', { method: 'POST', body: JSON.stringify({ state }) }).then(() => { serverState = true; }).catch(() => { serverState = false; });
    }, 400);
  }

  // ---------- periods ----------
  function periodFor(b, card, now = today()) {
    const y = now.getFullYear(), m = now.getMonth();
    switch (b.cadence) {
      case 'monthly': return { key: `${y}-${pad(m + 1)}`, start: new Date(y, m, 1), end: new Date(y, m + 1, 0), label: now.toLocaleString(undefined, { month: 'long' }) };
      case 'quarterly': { const q = Math.floor(m / 3); return { key: `${y}-Q${q + 1}`, start: new Date(y, q * 3, 1), end: new Date(y, q * 3 + 3, 0), label: `Q${q + 1}` }; }
      case 'semiannual': { const h = m < 6 ? 0 : 1; return { key: `${y}-H${h + 1}`, start: new Date(y, h * 6, 1), end: new Date(y, h * 6 + 6, 0), label: h ? 'Jul to Dec' : 'Jan to Jun' }; }
      case 'calendar': return { key: `${y}`, start: new Date(y, 0, 1), end: new Date(y, 11, 31), label: String(y) };
      case 'anniversary': {
        if (!card.feeDate) return { key: `${y}`, start: new Date(y, 0, 1), end: new Date(y, 11, 31), label: `${y} (anniversary unknown)`, guessed: true };
        let s = new Date(card.feeDate);
        while (addDays(new Date(s.getFullYear() + 1, s.getMonth(), s.getDate()), 0) <= now) s = new Date(s.getFullYear() + 1, s.getMonth(), s.getDate());
        const e = addDays(new Date(s.getFullYear() + 1, s.getMonth(), s.getDate()), -1);
        return { key: `anniv-${ymd(s)}`, start: s, end: e, label: `card year to ${fmtDate(e)}` };
      }
      case 'multiyear': return { key: 'multi', start: addDays(now, -365 * (b.years || 4)), end: null, label: `once per ${b.years || 4} yrs` };
      case 'once': return { key: 'once', start: new Date(2025, 0, 1), end: b.ends ? parse(b.ends) : null, label: b.ends ? `by ${fmtDate(parse(b.ends))}` : 'one time' };
      default: return null; // perk / status
    }
  }

  // ---------- classification & earning ----------
  let CAT_ORDER = [];
  function buildClassifier(catalog) {
    const order = ['costcogas', 'grocery', 'costco', 'amazon', 'alaska', 'united', 'airline', 'hotel', 'carrental', 'fooddelivery', 'rideshare', 'streaming', 'tickets', 'homeimprovement', 'department', 'drugstore', 'utilities', 'gas'];
    CAT_ORDER = order.filter(k => catalog.categories[k]).map(k => [k, re(catalog.categories[k])]);
    return t => {
      const s = text(t);
      for (const [k, r] of CAT_ORDER) if (r.test(s)) return k;
      return catalog.plaidCategoryMap[t.category] || 'other';
    };
  }
  const FALLBACK = { alaska: ['airline', 'travel'], united: ['airline', 'travel'], airline: ['travel'], hotel: ['travel'], carrental: ['travel'], rideshare: ['transit'], fooddelivery: ['dining'], costcogas: ['gas'], streaming: ['entertainment'], tickets: ['entertainment'] };
  function rateFor(card, cat, date) {
    for (const r of card.rotating || []) {
      if (date >= r.from && date <= r.to) {
        // rotating categories match exactly (Discover's definitions are narrow)
        if (r.cats.includes(cat)) return { rate: r.rate, cap: r.cap, capKey: r.from };
      }
    }
    const e = card.earn || {};
    for (const c of [cat, ...(FALLBACK[cat] || [])]) if (e[c] != null) return { rate: e[c] };
    return { rate: e.default ?? 1 };
  }
  // cents earned per dollar
  const cpd = (card, cat, date) => { const { rate } = rateFor(card, cat, date); return rate * (card.currency?.cpp ?? 1); };

  // ---------- data ----------
  let model = null;
  async function loadAll() {
    const catalog = window.__BENEFITS_CATALOG || await fetch(CATALOG_URL, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('catalog ' + r.status); return r.json(); });
    const raw = await api(CARDS_API + '/cards');
    const accounts = Array.isArray(raw) ? raw : (raw.cards || raw.data || []);
    const cards = [];
    for (const def of catalog.cards) {
      const acct = accounts.find(a => !cards.some(c => c.acct === a) && (def.match.mask ? a.mask === def.match.mask : new RegExp(def.match.nameRe, 'i').test(`${a.display_name || ''} ${a.official_name || ''} ${a.name || ''}`)));
      if (!acct) continue;
      cards.push({ ...def, acct, tx: [] });
    }
    const unmatched = accounts.filter(a => !cards.some(c => c.acct === a));
    await Promise.all(cards.map(async c => {
      try {
        const d = await api(`${CARDS_API}/card?id=${encodeURIComponent(c.acct.account_id)}&days=${HISTORY_DAYS}`);
        c.tx = (d.transactions || []).filter(t => !t.pending || t.amount > 0);
      } catch { c.tx = []; c.txError = true; }
      const fee = c.tx.filter(t => t.amount > 0 && /annual (membership )?fee|renewal membership fee/i.test(t.name || '')).sort((a, b) => b.date.localeCompare(a.date))[0];
      c.feeDate = fee ? parse(fee.date) : null;
      c.feePosted = fee ? fee.amount : null;
    }));
    await loadState();
    model = compute(catalog, cards, unmatched);
    return model;
  }

  function evaluateBenefit(b, card, now) {
    const p = periodFor(b, card, now);
    const st = { b, card, period: p, used: 0, status: 'open', detail: '' };
    const manualKey = `${b.id}|${p ? p.key : 'perk'}`;
    st.manualKey = manualKey;
    st.enrolled = !!state.enrolled[b.id];
    st.dismissed = !!state.dismissed[b.id];
    if (!p) { st.status = 'perk'; return st; }
    if (b.ends && parse(b.ends) < now) { st.status = 'expired'; return st; }
    const inP = t => { const d = parse(t.date); return d >= p.start && (!p.end || d <= p.end); };
    const tr = b.track || { type: 'manual' };
    if (tr.type === 'credit') {
      const r = re(tr.creditRe);
      st.used = card.tx.filter(t => t.amount < 0 && !isPayment(t) && inP(t) && r.test(text(t))).reduce((s, t) => s - t.amount, 0);
      if (b.account === 'basic' && card.role === 'au') st.detail = 'Posts to the basic cardmember account';
    } else if (tr.type === 'spend') {
      const r = re(tr.spendRe);
      const hits = card.tx.filter(t => t.amount > 0 && inP(t) && r.test(text(t)));
      const spent = hits.reduce((s, t) => s + t.amount, 0);
      if (spent > 0) { st.status = 'likely'; st.detail = `${money(spent, 2)} qualifying spend this period` + (b.account === 'basic' && card.role === 'au' ? ' (credit posts to basic account)' : ''); }
    } else if (tr.type === 'threshold') {
      const spend = card.tx.filter(t => t.amount > 0 && !isFeeOrInterest(t) && inP(t)).reduce((s, t) => s + t.amount, 0);
      st.progress = Math.min(1, spend / tr.threshold);
      st.detail = `${money(spend)} of ${money(tr.threshold)} spent` + (p.end ? `, ${money(Math.max(0, tr.threshold - spend))} to go by ${fmtDate(p.end)}` : '');
      if (spend >= tr.threshold) st.status = 'used';
    }
    if (state.used[manualKey]) { st.status = 'used'; st.manual = true; }
    else if (tr.type === 'credit' && b.value > 0) {
      if (st.used >= b.value * 0.95) st.status = 'used';
      else if (st.used > 0) st.status = 'partial';
    }
    st.remaining = st.status === 'used' ? 0 : Math.max(0, (b.value || 0) - (tr.type === 'credit' ? st.used : 0));
    if (b.cadence === 'calendar' && b.deadlineMonthDay) p.end = new Date(now.getFullYear(), ...b.deadlineMonthDay.split('-').map((v, i) => i ? +v : +v - 1));
    const end = b.ends && (!p.end || parse(b.ends) < p.end) ? parse(b.ends) : p.end;
    st.deadline = end;
    st.daysLeft = end ? daysBetween(now, end) : null;
    return st;
  }

  function compute(catalog, cards, unmatched) {
    const now = today();
    const classify = buildClassifier(catalog);
    const evals = [];
    for (const c of cards) for (const b of c.benefits) evals.push(evaluateBenefit(b, c, now));

    // attention list: core benefits with a real deadline soon, or enrollment still needed.
    // Optional lifestyle credits only surface once there's matching spend or they're marked relevant.
    const since12 = ymd(addDays(now, -365));
    const relevant = e => {
      if (state.relevant?.[e.b.id]) return true;
      if (!e.b.optional) return true;
      const r = re(e.b.track?.spendRe || e.b.track?.creditRe);
      return !!r && e.card.tx.some(t => t.date >= since12 && r.test(text(t)));
    };
    const hasDeadline = e => e.daysLeft != null && !e.period?.guessed && e.b.cadence !== 'multiyear';
    const attention = evals.filter(e => !e.dismissed && (['open', 'partial', 'likely'].includes(e.status) || (e.status === 'perk' && e.b.enroll && !e.enrolled)) && e.b.auEligible !== false && relevant(e) &&
      !(e.b.track?.type === 'threshold' && (e.progress || 0) < 0.6) && (
      (hasDeadline(e) && e.daysLeft <= SOON_DAYS && (e.remaining > 0 || e.b.track?.type === 'manual' || e.b.deadlineMonthDay)) ||
      (e.b.enroll && !e.enrolled)
    )).map(e => {
      let score = 0;
      if (e.daysLeft != null && e.daysLeft <= SOON_DAYS) score += (SOON_DAYS - e.daysLeft) * 3 + Math.min(e.remaining || 0, 300) / 2;
      if (e.b.enroll && !e.enrolled) score += 15 + Math.min(e.b.value || 0, 300) / 10;
      if (e.status === 'likely') score -= 40;
      return { ...e, score };
    }).sort((a, b) => b.score - a.score);

    // best-card analysis over 12 months (personal + additional cards only)
    const since = ymd(addDays(now, -365));
    const pool = cards.filter(c => c.role === 'personal' || c.role === 'au');
    const byCat = {};
    const capUse = {};
    for (const c of pool) for (const t of c.tx) {
      if (t.amount <= 0 || t.date < since || isFeeOrInterest(t)) continue;
      const cat = classify(t);
      const got = cpd(c, cat, t.date);
      let best = c, bestV = got;
      const ov = (catalog.routingOverrides || {})[cat];
      const ovCard = ov && (!ov.re || re(ov.re).test(text(t))) ? pool.find(o => o.key === ov.card) : null;
      if (ovCard) { best = ovCard; bestV = Math.max(got, cpd(ovCard, cat, t.date)); }
      else for (const o of pool) {
        const r = rateFor(o, cat, t.date);
        if (r.cap) { const k = o.key + r.capKey; if ((capUse[k] || 0) >= r.cap) continue; }
        const v = r.rate * (o.currency?.cpp ?? 1);
        if (v > bestV + 0.01) { best = o; bestV = v; }
      }
      const r = rateFor(best, cat, t.date); if (r.cap) { const k = best.key + r.capKey; capUse[k] = (capUse[k] || 0) + t.amount; }
      const row = byCat[cat] || (byCat[cat] = { cat, spend: 0, got: 0, best: 0, usedCards: {}, bestCards: {}, why: '' });
      if (ovCard && c !== ovCard) row.why = ov.why;
      row.spend += t.amount; row.got += t.amount * got / 100; row.best += t.amount * bestV / 100;
      row.usedCards[c.name] = (row.usedCards[c.name] || 0) + t.amount;
      row.bestCards[best.name] = (row.bestCards[best.name] || 0) + t.amount;
    }
    const catRows = Object.values(byCat).map(r => ({ ...r, missed: r.best - r.got, topUsed: top(r.usedCards), topBest: top(r.bestCards) })).sort((a, b) => b.missed - a.missed);

    // fee scorecard
    const scorecard = cards.filter(c => c.annualFee > 0).map(c => {
      const tx12 = c.tx.filter(t => t.date >= since);
      const credits = evals.filter(e => e.card === c && e.b.track?.type === 'credit').reduce((s, e) => s + e.used, 0);
      const manualCredits = evals.filter(e => e.card === c && e.manual).reduce((s, e) => s + (e.b.value || 0), 0);
      const rewards = tx12.filter(t => t.amount > 0 && !isFeeOrInterest(t)).reduce((s, t) => s + t.amount * cpd(c, classify(t), t.date) / 100, 0);
      const spend = tx12.filter(t => t.amount > 0 && !isFeeOrInterest(t)).reduce((s, t) => s + t.amount, 0);
      const renew = c.feeDate ? new Date(c.feeDate.getFullYear() + 1, c.feeDate.getMonth(), c.feeDate.getDate()) : null;
      return { card: c, spend, credits: credits + manualCredits, rewards, fee: c.annualFee, renew, net: credits + manualCredits + rewards - c.annualFee };
    });
    const carry = cards.map(c => ({ card: c, amt: c.tx.filter(t => t.date >= since && t.amount > 0 && /interest|late fee|finance charge/i.test(t.name || '')).reduce((s, t) => s + t.amount, 0) })).filter(x => x.amt > 0.5);

    const openValue = evals.filter(e => ['open', 'partial'].includes(e.status) && e.b.auEligible !== false && e.period && e.period.end && e.b.track?.type !== 'threshold').reduce((s, e) => s + (e.remaining || 0), 0);
    return { catalog, cards, unmatched, evals, attention, catRows, scorecard, carry, openValue, generated: new Date() };
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1])[0]?.[0] || '';

  // ---------- render ----------
  const CAT_LABEL = { grocery: 'Groceries', dining: 'Dining', costco: 'Costco', costcogas: 'Costco gas', amazon: 'Amazon', alaska: 'Alaska Airlines', united: 'United Airlines', airline: 'Other airlines', hotel: 'Hotels', carrental: 'Car rental', rideshare: 'Uber / Lyft', fooddelivery: 'Food delivery', streaming: 'Streaming', tickets: 'Event tickets', homeimprovement: 'Home improvement', department: 'Department stores', drugstore: 'Drugstores', utilities: 'Utilities & phone', gas: 'Gas', travel: 'Other travel', entertainment: 'Entertainment', transit: 'Transportation', other: 'Everything else' };
  const STATUS = { used: ['Used', 'good'], partial: ['Partly used', 'warn'], likely: ['Likely used', 'good'], open: ['Unused', 'bad'], perk: ['Perk', ''], expired: ['Ended', ''] };

  function badge(st) { const [t, k] = STATUS[st] || [st, '']; return `<span class="bn-badge ${k}">${t}</span>`; }
  function deadlineText(e) {
    if (e.daysLeft == null) return e.period?.label || '';
    if (e.daysLeft < 0) return 'ended';
    if (e.daysLeft === 0) return 'ends today';
    return `${e.daysLeft} day${e.daysLeft === 1 ? '' : 's'} left`;
  }

  function render(m) {
    const root = document.getElementById('v-benefits');
    const attn = m.attention;
    const missed = m.catRows.reduce((s, r) => s + Math.max(0, r.missed), 0);
    const carryTotal = m.carry.reduce((s, x) => s + x.amt, 0);
    root.innerHTML = `
      <div class="view-head"><h2 tabindex="-1">Benefits</h2>
        <span class="bn-sub" title="${serverState ? 'Check-offs are saved to your account' : 'Check-offs are saved only in this browser'}">${serverState ? 'Saved to your account' : 'Saved in this browser only'} · terms checked ${esc(m.catalog.termsCheckedAt)}</span>
        <button type="button" id="bn-refresh" class="ghost">Recalculate</button></div>
      <div class="stats">
        ${kpi(attn.length, 'Need attention', soonestText(attn), attn.length ? 'warn' : 'good', false)}
        ${kpi(money(m.openValue), 'Unused credits', 'Still available this period', '')}
        ${kpi(money(missed), 'Missed rewards', 'From card choice, last 12 months', missed > 100 ? 'bad' : '')}
        ${carryTotal > 0 ? kpi(money(carryTotal), 'Interest &amp; fees', 'Last 12 months', 'bad') : kpi(m.scorecard.filter(x => x.net >= 0).length + ' of ' + m.scorecard.length, 'Fees paying off', 'Annual-fee cards net positive', '', false)}
      </div>
      <div class="panel"><div class="panel-title"><span>Needs attention</span><span class="bn-sub">Deadlines in the next ${SOON_DAYS} days and benefits that need enrollment</span></div>
        ${attn.length ? attn.map(rowHtml).join('') : '<div class="bn-empty">Nothing urgent. Every credit with a deadline this month is used.</div>'}
      </div>
      <div class="panel"><div class="panel-title"><span>Which card to use</span><span class="bn-sub">Personal cards, last 12 months, points valued at the cents shown per card</span></div>
        <div class="bn-tablewrap"><table class="bn-table"><thead><tr><th>Category</th><th class="r">Spend</th><th>Mostly used</th><th>Best card</th><th class="r">Missed</th></tr></thead><tbody>
        ${m.catRows.filter(r => r.spend >= 50).map(r => `<tr><td>${esc(CAT_LABEL[r.cat] || r.cat)}</td><td class="r">${money(r.spend)}</td><td>${esc(r.topUsed)}</td><td>${r.missed > 1 || r.why ? `<strong>${esc(r.topBest)}</strong>` : esc(r.topBest)}${r.why ? `<div class="bn-sub">${esc(r.why)}</div>` : ''}</td><td class="r ${r.missed > 25 ? 'bn-bad' : ''}">${r.missed > 1 ? money(r.missed) : '-'}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="bn-foot">${esc(cheatSheet(m))}</div>
      </div>
      <div class="panel"><div class="panel-title"><span>Annual fee scorecard</span><span class="bn-sub">Last 12 months: detected credits + estimated rewards vs fee</span></div>
        <div class="bn-tablewrap"><table class="bn-table"><thead><tr><th>Card</th><th class="r">Fee</th><th class="r">Credits</th><th class="r">Rewards</th><th class="r">Net</th><th>Renews</th></tr></thead><tbody>
        ${m.scorecard.map(s => `<tr><td>${esc(s.card.name)}${s.card.feeNote ? `<div class="bn-sub">${esc(s.card.feeNote)}</div>` : ''}${s.spend < 1 ? '<div class="bn-sub bn-bad">No spend on this card in 12 months</div>' : ''}</td><td class="r">${money(s.fee)}</td><td class="r">${money(s.credits)}</td><td class="r">${money(s.rewards)}</td><td class="r ${s.net < 0 ? 'bn-bad' : 'bn-good'}">${money(s.net)}</td><td>${s.renew ? fmtDate(s.renew) : 'unknown'}</td></tr>`).join('')}
        ${m.carry.length ? `<tr class="bn-carry"><td colspan="6">Interest and late fees: ${m.carry.map(x => `${esc(x.card.name)} ${money(x.amt)}`).join(' · ')}. Paying statement balances in full is worth more than every credit above combined.</td></tr>` : ''}
        </tbody></table></div>
      </div>
      <div class="panel" id="bn-changes-panel" hidden><div class="panel-title"><span>Benefit changes</span><span class="bn-sub">From the weekly watch</span></div><div id="bn-changes"></div></div>
      <div class="bn-group-title">All benefits by card</div>
      ${m.cards.map(cardHtml).join('')}
      ${m.unmatched.length ? `<div class="bn-sub" style="margin-top:12px">Not in the catalog yet: ${m.unmatched.map(a => esc(`${a.official_name || a.name} ${a.mask}`)).join(', ')}</div>` : ''}
    `;
    root.querySelector('#bn-refresh').onclick = e => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Recalculating…'; show(true); };
    root.querySelectorAll('[data-act]').forEach(btn => btn.onclick = onAct);
    loadChanges();
  }
  // same tile as the rest of the dashboard (.stat); money values get .num so privacy mode blurs them
  const soonestText = attn => {
    if (!attn.length) return 'All clear';
    const d = Math.min(...attn.map(e => e.daysLeft ?? Infinity));
    return d === Infinity ? 'Enrollment needed' : d <= 0 ? 'One ends today' : `Soonest deadline in ${d} day${d === 1 ? '' : 's'}`;
  };
  const kpi = (v, label, sub, k, isMoney = true) => `<div class="stat bn-kpi ${k}"><div class="label">${label}</div><div class="value${isMoney ? ' num' : ''}">${v}</div><div class="sub">${sub}</div></div>`;

  function rowHtml(e) {
    const needEnroll = e.b.enroll && !e.enrolled;
    const val = e.remaining > 0 ? `${money(e.remaining, e.remaining % 1 ? 2 : 0)} left` : (e.b.value ? money(e.b.value) : '');
    return `<details class="bn-row"><summary>
        <span class="bn-main"><span class="bn-name">${esc(e.b.name)}</span><span class="bn-card">${esc(e.card.name)}</span></span>
        <span class="bn-meta">${needEnroll ? '<span class="bn-badge warn">Enroll</span>' : ''}${badge(e.status)}<span class="bn-val">${esc(val)}</span><span class="bn-dl ${e.daysLeft != null && e.daysLeft <= 7 ? 'bn-bad' : ''}">${esc(deadlineText(e))}</span></span>
      </summary>
      <div class="bn-how">${esc(e.b.how)}${e.detail ? `<div class="bn-sub">${esc(e.detail)}</div>` : ''}
        <div class="bn-actions">
          ${e.b.enroll ? `<button type="button" data-act="enroll" data-id="${esc(e.b.id)}">${e.enrolled ? 'Mark not enrolled' : 'Mark enrolled'}</button>` : ''}
          ${e.period && e.status !== 'used' ? `<button type="button" data-act="used" data-key="${esc(e.manualKey)}">Mark used for ${esc(e.period.label)}</button>` : ''}
          ${e.manual ? `<button type="button" data-act="unused" data-key="${esc(e.manualKey)}">Undo used</button>` : ''}
          ${e.b.optional && !state.relevant?.[e.b.id] ? `<button type="button" data-act="relevant" data-id="${esc(e.b.id)}">We use this, track it</button>` : ''}
          ${e.dismissed ? `<button type="button" data-act="undismiss" data-id="${esc(e.b.id)}">Track again</button>` : `<button type="button" data-act="dismiss" data-id="${esc(e.b.id)}">Not relevant to us</button>`}
        </div></div></details>`;
  }

  function cardHtml(c) {
    const es = model.evals.filter(e => e.card === c);
    const earn = Object.entries(c.earn || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v}${c.currency.unit === 'cash' || /cash/.test(c.currency.unit) ? '%' : 'x'} ${CAT_LABEL[k] || (k === 'default' ? 'everything else' : k === 'travelportal' ? 'issuer travel portal' : k === 'amextravelhotel' ? 'Amex Travel prepaid hotels' : k)}`).join(' · ');
    const rot = (c.rotating || []).map(r => r.label).join(' · ');
    return `<details class="panel bn-cardp"><summary class="panel-title"><span>${esc(c.name)} <span class="bn-sub">··${esc(c.acct.mask)}${c.annualFee ? ` · ${money(c.annualFee)}/yr` : ''}${c.role !== 'personal' ? ` · ${esc(c.role === 'au' ? 'additional card' : c.role)}` : ''}</span></span>
        <span class="bn-sub">${es.filter(e => e.status === 'open' || e.status === 'partial').length} open</span></summary>
      <div class="bn-cardbody">
        <div class="bn-sub">Earns: ${esc(earn)}${rot ? ` · Rotating 5%: ${esc(rot)}` : ''} · ${esc(c.currency.unit)} valued at ${c.currency.cpp}¢</div>
        ${es.length ? es.map(rowHtml).join('') : '<div class="bn-empty">No trackable benefits.</div>'}
        ${c.perks?.length ? `<ul class="bn-perks">${c.perks.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
        ${c.sources?.length ? `<div class="bn-sub">Terms: ${c.sources.map(s => `<a href="${esc(s)}" target="_blank" rel="noopener">${esc(new URL(s).hostname)}</a>`).join(' · ')}</div>` : ''}
      </div></details>`;
  }

  function cheatSheet(m) {
    const best = {};
    for (const r of m.catRows) if (r.spend >= 200) best[CAT_LABEL[r.cat] || r.cat] = r.topBest;
    const parts = Object.entries(best).slice(0, 8).map(([k, v]) => `${k}: ${v}`);
    return parts.length ? 'Default card by category: ' + parts.join(' · ') : '';
  }

  async function loadChanges() {
    try {
      const r = await api(BENEFITS_API + '/changes');
      const list = (Array.isArray(r) ? r : r.changes || []).slice(0, 12);
      if (!list.length) return;
      document.getElementById('bn-changes-panel').hidden = false;
      document.getElementById('bn-changes').innerHTML = list.map(c => `<div class="bn-change"><div><strong>${esc(c.card || '')}</strong> ${esc(c.summary || '')}</div><div class="bn-sub">${esc(c.effective ? 'Effective ' + c.effective + ' · ' : '')}${esc((c.detected_at || '').slice(0, 10))}${c.url ? ` · <a href="${esc(c.url)}" target="_blank" rel="noopener">source</a>` : ''}</div></div>`).join('');
    } catch { /* workflow not installed yet */ }
  }

  function onAct(ev) {
    ev.preventDefault();
    const b = ev.currentTarget, a = b.dataset.act;
    if (a === 'enroll') state.enrolled[b.dataset.id] = !state.enrolled[b.dataset.id];
    if (a === 'used') state.used[b.dataset.key] = new Date().toISOString();
    if (a === 'unused') delete state.used[b.dataset.key];
    if (a === 'dismiss') state.dismissed[b.dataset.id] = true;
    if (a === 'undismiss') delete state.dismissed[b.dataset.id];
    if (a === 'relevant') { state.relevant = state.relevant || {}; state.relevant[b.dataset.id] = true; }
    saveState();
    model = compute(model.catalog, model.cards, model.unmatched);
    const y = scrollY;
    render(model);
    scrollTo(0, y);
  }

  // ---------- mount & routing ----------
  const CSS = `
  #v-benefits .bn-sub{color:var(--muted);font-size:12.5px;font-weight:400}
  #v-benefits .bn-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:16px}
  #v-benefits .bn-kpi{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
  #v-benefits .bn-kv{font-size:22px;font-weight:650}
  #v-benefits .bn-kl{color:var(--muted);font-size:12.5px}
  #v-benefits .bn-kpi.warn .value{color:var(--warn)} #v-benefits .bn-kpi.bad .value{color:var(--bad)} #v-benefits .bn-kpi.good .value{color:var(--good)}
  #v-benefits .bn-row>summary:focus-visible,#v-benefits .bn-cardp>summary:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
  #v-benefits .bn-row>summary:hover{background:color-mix(in srgb,var(--accent) 4%,transparent)}
  @media (max-width:640px){#v-benefits .bn-dl,#v-benefits .bn-val{min-width:0}#v-benefits .bn-table th,#v-benefits .bn-table td{padding:8px 10px}}
  #v-benefits .bn-row{border-top:1px solid var(--line)} #v-benefits .panel-title + .bn-row{border-top:0}
  #v-benefits .bn-row>summary{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:10px 14px;cursor:pointer;list-style:none;flex-wrap:wrap}
  #v-benefits .bn-row>summary::-webkit-details-marker{display:none}
  #v-benefits .bn-main{display:flex;flex-direction:column;min-width:0;flex:1 1 260px}
  #v-benefits .bn-name{font-weight:560} #v-benefits .bn-card{color:var(--muted);font-size:12.5px}
  #v-benefits .bn-meta{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:13px}
  #v-benefits .bn-val{font-variant-numeric:tabular-nums;min-width:64px;text-align:right}
  #v-benefits .bn-dl{color:var(--muted);min-width:84px;text-align:right}
  #v-benefits .bn-badge{font-size:11.5px;padding:2px 8px;border-radius:999px;background:var(--track);color:var(--muted);white-space:nowrap}
  #v-benefits .bn-badge.good{color:var(--good)} #v-benefits .bn-badge.warn{color:var(--warn)} #v-benefits .bn-badge.bad{color:var(--bad)}
  #v-benefits .bn-how{padding:0 14px 12px;font-size:13.5px;line-height:1.5}
  #v-benefits .bn-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px} #v-benefits .bn-actions button{font-size:12.5px;padding:4px 10px}
  #v-benefits .bn-empty{padding:14px;color:var(--muted)}
  #v-benefits .bn-tablewrap{overflow-x:auto}
  #v-benefits .bn-table{width:100%;border-collapse:collapse;font-size:13.5px}
  #v-benefits .bn-table th,#v-benefits .bn-table td{padding:8px 14px;border-top:1px solid var(--line);text-align:left;vertical-align:top}
  #v-benefits .bn-table th{border-top:0;color:var(--muted);font-weight:550;font-size:12.5px}
  #v-benefits .r{text-align:right;font-variant-numeric:tabular-nums}
  #v-benefits .bn-bad{color:var(--bad)} #v-benefits .bn-good{color:var(--good)}
  #v-benefits .bn-carry td{color:var(--bad);font-size:13px}
  #v-benefits .bn-foot{padding:10px 14px;border-top:1px solid var(--line);font-size:13px;color:var(--muted)}
  #v-benefits .bn-group-title{margin:22px 0 8px;font-weight:600;color:var(--muted);font-size:13px;text-transform:uppercase;letter-spacing:.04em}
  #v-benefits .bn-cardp>summary{cursor:pointer;list-style:none} #v-benefits .bn-cardp>summary::-webkit-details-marker{display:none}
  #v-benefits .bn-cardp:not([open])>summary{border-bottom:0}
  #v-benefits .bn-cardbody>.bn-sub{padding:10px 14px 4px}
  #v-benefits .bn-perks{margin:6px 0;padding:0 14px 0 32px;font-size:13px;color:var(--muted)}
  #v-benefits .bn-cardbody>.bn-sub:last-child{padding-bottom:12px}
  #v-benefits .bn-change{padding:10px 14px;border-top:1px solid var(--line);font-size:13.5px}
  #v-benefits .panel + .panel, #v-benefits .panel + .bn-group-title{margin-top:16px}
  #v-benefits .bn-cardp + .bn-cardp{margin-top:10px}
  #v-benefits .bn-loading{padding:24px;color:var(--muted)}`;


  function mount() {
    if (document.getElementById('bn-style')) return;
    const style = document.createElement('style'); style.id = 'bn-style'; style.textContent = CSS; document.head.appendChild(style);
  }

  let loading = null;
  async function show(force) {
    const sec = document.getElementById('v-benefits');
    if (!window.dashboardAuth) { sec.innerHTML = '<div class="bn-loading">Sign in to see benefits.</div>'; return; }
    if (model && !force) { if (!sec.innerHTML.trim() || sec.dataset.stale) { delete sec.dataset.stale; render(model); } return; }
    if (!model) sec.innerHTML = `<div class="view-head"><h2 tabindex="-1">Benefits</h2></div><div class="stats">${'<div class="stat"><div class="skel skel-line" style="width:40%"></div><div class="skel skel-big"></div><div class="skel skel-line" style="width:55%"></div></div>'.repeat(4)}</div><div class="bn-loading">Loading benefits and 12 months of transactions…</div>`;
    try { loading = loading || loadAll(); await loading; render(model); }
    catch (e) { sec.innerHTML = `<div class="view-head"><h2 tabindex="-1">Benefits</h2></div><div class="view-error" role="alert"><span>Couldn't load benefits: ${esc(e.message)}</span><button type="button" id="bn-retry">Try again</button></div>`;
      sec.querySelector('#bn-retry').onclick = () => show(true); }
    finally { loading = null; }
  }

  mount();
  // invalidate(): after a sync, the next visit recomputes from fresh transactions
  window.BenefitsTab = { show: () => show(false), reload: () => show(true), invalidate: () => { model = null; }, get model() { return model; } };
})();
