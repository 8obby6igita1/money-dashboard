/* Plan tab for money.dionshields.com: goals and spending challenges, a debt payoff planner (avalanche vs
 * snowball), and calculators prefilled from your own numbers (emergency fund, FIRE, compound growth,
 * subscriptions). Saved in the benefits-api state document under `goals` and `debt`.
 * Math is in spending-engine.js.
 */
(() => {
  'use strict';
  if (window.PlanTab) return;
  const E = window.SpendingEngine;
  const sec = () => document.getElementById('v-plan');
  const S = () => window.BenefitsState;
  const newId = () => Math.random().toString(36).slice(2, 10);

  const STYLE = `
  .pl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px}
  .pl-goal{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px 16px;cursor:pointer;display:flex;flex-direction:column;gap:6px}
  .pl-goal:hover{border-color:color-mix(in srgb,var(--accent) 40%,var(--line))}
  .pl-goal .t{display:flex;justify-content:space-between;gap:8px;font-weight:650}
  .pl-goal .big{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums}
  .pl-goal .sub{font-size:12.5px;color:var(--muted)}
  .pl-prog{height:8px;border-radius:99px;background:var(--track);overflow:hidden}.pl-prog i{display:block;height:100%;background:var(--good);border-radius:99px}
  .pl-prog.bad i{background:var(--bad)}
  .pl-sec{margin:22px 0 10px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
  .pl-sec h3{margin:0;font-size:17px}
  .pl-panel{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
  .pl-cmp{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}
  .pl-cmp .box{border:1px solid var(--line);border-radius:12px;padding:12px}
  .pl-cmp .box.win{border-color:var(--good);box-shadow:inset 0 0 0 1px var(--good)}
  .pl-cmp .k{font-size:12.5px;color:var(--muted)} .pl-cmp .v{font-size:20px;font-weight:700;font-variant-numeric:tabular-nums}
  .pl-cmp ol{margin:8px 0 0;padding-left:18px;font-size:13px;line-height:1.6}
  .pl-debts{width:100%;border-collapse:collapse;font-size:13.5px}
  .pl-debts th{text-align:left;font-weight:600;color:var(--muted);font-size:12px;padding:4px 6px}
  .pl-debts td{padding:6px;border-top:1px solid var(--line)} .pl-debts td.n{text-align:right;font-variant-numeric:tabular-nums}
  .pl-debts input{width:74px;font:inherit;font-size:13px;padding:4px 6px;border:1px solid var(--line);border-radius:7px;background:var(--panel);color:var(--text);text-align:right}
  .pl-calcs{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
  .pl-calc h4{margin:0 0 8px;font-size:14.5px}
  .pl-calc .f{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .pl-calc label{display:flex;flex-direction:column;gap:3px;font-size:12px;color:var(--muted);min-width:0}
  .pl-calc input{width:100%;box-sizing:border-box;font:inherit;font-size:14px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);min-width:0}
  .pl-calc .out{margin-top:10px;padding-top:10px;border-top:1px solid var(--line);font-size:13.5px;line-height:1.55}
  .pl-calc .out b{font-size:18px;font-variant-numeric:tabular-nums}
  #ov-goals .pl-grid{padding:12px}
  .pl-spark{width:100%;height:60px;display:block;margin-top:8px}
  @media (max-width:640px){.pl-cmp{grid-template-columns:1fr}}`;
  const st = document.createElement('style'); st.textContent = STYLE; document.head.appendChild(st);

  let state = null, extra = null;
  const accts = () => acctData?.accounts || [];
  const balOf = id => { const a = accts().find(x => x.account_id === id); return a ? (a.type === 'loan' ? -a.current_balance : a.current_balance) || 0 : 0; };
  const nameOf = id => { const a = accts().find(x => x.account_id === id); return a ? acctName(a) + (a.mask ? ' ••' + a.mask : '') : 'Account'; };

  // ---------- goals ----------
  function goalProgress(g) {
    if (g.type === 'challenge') {
      const sd = window.SpendingTab?.data;
      const start = g.start, end = E.iso(new Date(+new Date(start.replace(/-/g, '/')) + (g.days - 1) * 86400000));
      const spent = sd ? sd.prepared.filter(t => !t.transfer && t.date >= start && t.date <= end && (t.kind === 'expense' || t.kind === 'refund') && (!g.category || t.category === g.category)).reduce((s, t) => s + t.amount, 0) : null;
      const today = E.iso(new Date());
      const dayN = Math.min(g.days, Math.max(0, Math.round((new Date(today.replace(/-/g, '/')) - new Date(start.replace(/-/g, '/'))) / 86400000) + 1));
      return { spent, end, dayN, done: today > end, ok: spent == null || spent <= (g.limit || 0) };
    }
    const saved = g.accounts?.length ? g.accounts.reduce((s, id) => s + balOf(id), 0) - (g.baseline || 0) : g.saved || 0;
    return { saved, ...E.goalPlan({ target: g.target, saved, due: g.due }) };
  }
  function goalCard(g) {
    const p = goalProgress(g);
    if (g.type === 'challenge') {
      const pct = g.limit > 0 && p.spent != null ? Math.min(1, p.spent / g.limit) : p.spent > 0 ? 1 : 0;
      return `<div class="pl-goal" data-goal="${g.id}" tabindex="0" role="button"><div class="t"><span>${g.pinned ? '📌 ' : ''}${esc(g.name)}</span><span class="muted" style="font-weight:500;font-size:12.5px">${p.done ? (p.ok ? 'Done ✓' : 'Missed') : `Day ${p.dayN} of ${g.days}`}</span></div>
        <div class="big">${p.spent == null ? '…' : money0(p.spent)}<span class="muted" style="font-size:13px;font-weight:500"> of ${money0(g.limit || 0)} ${g.category ? esc(titleCase(g.category).toLowerCase()) : 'spending'}</span></div>
        <div class="pl-prog ${p.ok ? '' : 'bad'}"><i style="width:${(pct * 100).toFixed(1)}%;${p.ok ? 'background:var(--accent)' : ''}"></i></div>
        <div class="sub">${fmtDate(g.start)} – ${fmtDate(p.end)}${p.ok ? '' : ' · over the limit'}</div></div>`;
    }
    return `<div class="pl-goal" data-goal="${g.id}" tabindex="0" role="button"><div class="t"><span>${g.pinned ? '📌 ' : ''}${esc(g.name)}</span><span class="muted" style="font-weight:500;font-size:12.5px">${g.due ? 'by ' + new Date(g.due.replace(/-/g, '/')).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : 'No date'}</span></div>
      <div class="big">${money0(p.saved)}<span class="muted" style="font-size:13px;font-weight:500"> of ${money0(g.target)}</span></div>
      <div class="pl-prog"><i style="width:${(p.pct * 100).toFixed(1)}%"></i></div>
      <div class="sub">${p.left <= 0 ? 'Reached 🎉' : p.late ? `${money0(p.left)} left, past the date` : p.monthly != null ? `${money0(p.monthly)}/month for ${p.months} month${p.months === 1 ? '' : 's'} to finish on time` : `${money0(p.left)} to go`}
        ${g.accounts?.length ? `<br>Tracks ${g.accounts.map(nameOf).map(esc).join(', ')}` : ''}</div></div>`;
  }
  function editGoal(g) {
    const isNew = !g; g = g || { id: newId(), type: 'save', name: '', target: null, due: '', accounts: [], saved: 0, pinned: true };
    const cash = accts().filter(a => a.type === 'depository' || a.type === 'investment');
    const cats = [...new Set([...E.CATEGORIES.filter(c => !/INCOME|TRANSFER|LOAN/.test(c)), ...(window.SpendingTab?.data?.cfg?.custom_categories || [])])];
    const w = modal(`<h3>${isNew ? 'New goal' : 'Edit goal'}</h3>
      <div class="sp-seg" role="group" style="margin-bottom:12px"><button type="button" data-type="save" aria-pressed="${g.type !== 'challenge'}">Savings goal</button><button type="button" data-type="challenge" aria-pressed="${g.type === 'challenge'}">Spending challenge</button></div>
      <div class="sp-form">
        <label class="full">Name <input id="g-name" value="${esc(g.name)}" placeholder="${g.type === 'challenge' ? 'No takeout week' : 'Spain trip'}"></label>
        <div class="full sp-form" data-for="save" style="grid-template-columns:1fr 1fr">
          <label>Target <input id="g-target" inputmode="decimal" value="${g.target ?? ''}" placeholder="$"></label>
          <label>By <input type="date" id="g-due" value="${g.due || ''}"></label>
          <label class="full">Progress from <select id="g-src"><option value="manual">An amount I enter</option><option value="accts" ${g.accounts?.length ? 'selected' : ''}>Balance of linked accounts</option></select></label>
          <label class="full" data-src="manual">Saved so far <input id="g-saved" inputmode="decimal" value="${g.saved || ''}" placeholder="$0"></label>
          <div class="full" data-src="accts" style="font-size:13px">${cash.map(a => `<label class="opt" style="flex-direction:row"><input type="checkbox" value="${esc(a.account_id)}" ${g.accounts?.includes(a.account_id) ? 'checked' : ''}><span>${esc(nameOf(a.account_id))} <span class="muted num">${money0(balOf(a.account_id))}</span></span></label>`).join('') || '<span class="muted">No bank or investment accounts linked.</span>'}
            <label class="opt" style="flex-direction:row"><input type="checkbox" id="g-base" ${g.baseline ? 'checked' : ''}><span>Count only what's added from today (ignore today's balance)</span></label></div>
        </div>
        <div class="full sp-form" data-for="challenge" style="grid-template-columns:1fr 1fr">
          <label>Category <select id="g-cat"><option value="">All spending</option>${cats.map(c => `<option value="${c}" ${g.category === c ? 'selected' : ''}>${esc(titleCase(c))}</option>`).join('')}</select></label>
          <label>Spend at most <input id="g-limit" inputmode="decimal" value="${g.limit ?? 0}"></label>
          <label>Starting <input type="date" id="g-start" value="${g.start || E.iso(new Date())}"></label>
          <label>Days <input type="number" id="g-days" min="1" max="366" value="${g.days || 7}"></label>
        </div>
        <label class="opt full" style="flex-direction:row"><input type="checkbox" id="g-pin" ${g.pinned ? 'checked' : ''}><span>Pin to Overview</span></label>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">${isNew ? '' : '<button class="danger" data-act="del">Delete</button>'}<button data-close>Cancel</button><button class="primary" data-act="save">Save</button></div>`);
    let type = g.type === 'challenge' ? 'challenge' : 'save';
    const sync = () => {
      w.querySelectorAll('[data-for]').forEach(x => { x.style.display = x.dataset.for === type ? '' : 'none'; });
      const src = w.querySelector('#g-src').value;
      w.querySelectorAll('[data-src]').forEach(x => { x.style.display = x.dataset.src === src ? '' : 'none'; });
    };
    w.querySelectorAll('[data-type]').forEach(b => b.onclick = () => { type = b.dataset.type; w.querySelectorAll('[data-type]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); sync(); });
    w.querySelector('#g-src').onchange = sync; sync();
    const num = id => Number(String(w.querySelector(id).value).replace(/[$,\s]/g, ''));
    w.querySelector('[data-act=save]').onclick = async () => {
      const name = w.querySelector('#g-name').value.trim(); if (!name) return toast('Give the goal a name.', { type: 'error' });
      const out = { id: g.id, type, name, pinned: w.querySelector('#g-pin').checked, created: g.created || E.iso(new Date()) };
      if (type === 'save') {
        out.target = num('#g-target'); if (!(out.target > 0)) return toast('Enter a target amount.', { type: 'error' });
        out.due = w.querySelector('#g-due').value || null;
        if (w.querySelector('#g-src').value === 'accts') {
          out.accounts = [...w.querySelectorAll('[data-src=accts] input[value]:checked')].map(x => x.value);
          if (!out.accounts.length) return toast('Pick at least one account, or switch to an amount you enter.', { type: 'error' });
          out.baseline = w.querySelector('#g-base').checked ? (g.baseline && sameAccts(g.accounts, out.accounts) ? g.baseline : out.accounts.reduce((s, id) => s + balOf(id), 0)) : 0;
        } else { out.accounts = []; out.saved = num('#g-saved') || 0; }
      } else {
        out.category = w.querySelector('#g-cat').value || null; out.limit = num('#g-limit') || 0;
        out.start = w.querySelector('#g-start').value || E.iso(new Date()); out.days = Math.max(1, Math.min(366, num('#g-days') || 7));
      }
      await S().patch(s => { s.goals = [...(s.goals || []).filter(x => x.id !== g.id), out]; });
      w.close(); render(); toast('Goal saved');
    };
    w.querySelector('[data-act=del]')?.addEventListener('click', async () => { await S().patch(s => { s.goals = (s.goals || []).filter(x => x.id !== g.id); }); w.close(); render(); toast('Goal deleted'); });
  }
  const sameAccts = (a = [], b = []) => a.length === b.length && a.every(x => b.includes(x));

  // ---------- debt ----------
  function debts() {
    const d = state.debt || {};
    const list = [
      ...(cards || []).filter(c => (c.current_balance || 0) > 0.5 && !c.no_preset_limit).map(c => ({ id: c.account_id, name: displayName(c) + (c.mask ? ' ••' + c.mask : ''), balance: c.current_balance,
        apr: d.apr?.[c.account_id] ?? c.purchase_apr ?? null, min: d.min?.[c.account_id] ?? c.minimum_payment ?? null, kind: 'card' })),
      ...accts().filter(a => a.type === 'loan' && (a.current_balance || 0) > 0.5).map(a => ({ id: a.account_id, name: nameOf(a.account_id), balance: a.current_balance,
        apr: d.apr?.[a.account_id] ?? a.interest_rate ?? null, min: d.min?.[a.account_id] ?? a.minimum_payment ?? a.next_monthly_payment ?? null, kind: a.subtype || 'loan' })),
    ];
    return list.filter(x => !(d.skip || []).includes(x.id));
  }
  function debtPanel() {
    const ds = debts();
    if (!ds.length) return '<div class="pl-panel"><p class="muted" style="margin:0">No card or loan balances to pay off. Charge cards (no preset limit) are left out since they\'re paid in full.</p></div>';
    if (extra == null) extra = state.debt?.extra ?? 200;
    const ready = ds.filter(d => d.apr != null && d.min != null);
    const missing = ds.length - ready.length;
    const run = s => E.payoff(ready.map(d => ({ ...d, apr: +d.apr, min: +d.min })), +extra || 0, s);
    const av = run('avalanche'), sn = run('snowball');
    const when = m => m == null ? 'Never at these payments' : new Date(new Date().getFullYear(), new Date().getMonth() + m, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    const win = av.months != null && (sn.months == null || av.interest <= sn.interest) ? 'avalanche' : 'snowball';
    const box = (k, r, title, why) => `<div class="box ${win === k ? 'win' : ''}"><div class="k">${title}${win === k ? ' · less interest' : ''}</div>
      <div class="v">${when(r.months)}</div><div class="k">${r.months != null ? `${r.months} months · ${money0(r.interest)} interest` : 'Raise the extra payment'}</div>
      <div class="k" style="margin-top:4px">${why}</div><ol>${r.order.map(o => `<li>${esc(o.name)}${o.month ? ` <span class="muted">· month ${o.month}</span>` : ''}</li>`).join('')}</ol></div>`;
    const total = ds.reduce((s, d) => s + d.balance, 0);
    return `<div class="pl-panel">
      <div class="scroll-x"><table class="pl-debts"><thead><tr><th>Debt</th><th style="text-align:right">Balance</th><th style="text-align:right">APR %</th><th style="text-align:right">Min / mo</th><th></th></tr></thead><tbody>
      ${ds.map(d => `<tr><td>${esc(d.name)}</td><td class="n">${money(d.balance)}</td><td class="n"><input data-apr="${esc(d.id)}" inputmode="decimal" value="${d.apr ?? ''}" placeholder="?"></td>
        <td class="n"><input data-min="${esc(d.id)}" inputmode="decimal" value="${d.min ?? ''}" placeholder="?"></td><td><button class="ghost" data-skip="${esc(d.id)}" title="Leave out of the plan" aria-label="Leave ${esc(d.name)} out">✕</button></td></tr>`).join('')}
      <tr><td><strong>Total</strong></td><td class="n"><strong>${money(total)}</strong></td><td colspan="3"></td></tr></tbody></table></div>
      <div style="display:flex;gap:10px;align-items:center;margin-top:12px;flex-wrap:wrap"><label style="display:flex;gap:8px;align-items:center;font-size:13.5px">Extra each month above the minimums <input id="pl-extra" inputmode="decimal" value="${extra}" style="width:90px;font:inherit;padding:5px 8px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text)"></label>
        <span class="muted" style="font-size:12.5px">Monthly total ${money0(av.monthlyBudget)}${missing ? ` · ${missing} debt${missing === 1 ? '' : 's'} need an APR and minimum to be included` : ''}${(state.debt?.skip || []).length ? ` · <button class="ghost" data-act="unskip" style="padding:0 4px">bring back ${state.debt.skip.length} left out</button>` : ''}</span></div>
      ${ready.length ? `<div class="pl-cmp">${box('avalanche', av, 'Avalanche: highest APR first', 'Pays the least interest.')}${box('snowball', sn, 'Snowball: smallest balance first', 'Clears whole debts sooner, for momentum.')}</div>` : ''}</div>`;
  }

  // ---------- calculators ----------
  function calcs() {
    const sd = window.SpendingTab?.data;
    const yr = sd ? E.summarize(sd.prepared, { kind: 'custom', start: E.iso(new Date(Date.now() - 365 * 86400000)), end: E.iso(new Date()), days: 365 }, sd.cfg) : null;
    const monthlySpend = yr ? Math.round(yr.expenses / 12) : '';
    const rec = window.recData?.items?.filter(r => r.status === 'active' && !r.hidden) || [];
    // Essentials: last 3 full months' average of housing, utilities, loans, groceries and dining, transport, medical and services.
    const ESS = /^(RENT_AND_UTILITIES|LOAN_PAYMENTS|MEDICAL|TRANSPORTATION|GENERAL_SERVICES|FOOD_AND_DRINK)$/;
    const q3 = sd ? E.summarize(sd.prepared, { kind: 'custom', start: E.period('month', -3).start, end: E.period('month', -1).end, days: 91 }, sd.cfg) : null;
    const essentials = q3 ? Math.round(Object.entries(q3.byCat).filter(([c]) => ESS.test(c)).reduce((s, [, v]) => s + v, 0) / 3)
      : rec.length ? Math.round(rec.filter(r => /RENT_AND_UTILITIES|LOAN_PAYMENTS|MEDICAL|TRANSPORTATION/.test(r.category || '') || r.variable).reduce((s, r) => s + (r.monthly_cost || 0), 0)) : '';
    const cash = Math.round(accts().filter(a => a.type === 'depository').reduce((s, a) => s + (a.current_balance || 0), 0));
    const invested = Math.round(accts().filter(a => a.type === 'investment').reduce((s, a) => s + (a.current_balance || 0), 0));
    const subs = rec.filter(r => !r.variable && !['RENT_AND_UTILITIES', 'LOAN_PAYMENTS'].includes(r.category));
    const subMo = subs.reduce((s, r) => s + (r.monthly_cost || 0), 0);
    const c = (id, title, fields, note = '') => `<div class="pl-panel pl-calc" data-calc="${id}"><h4>${title}</h4><div class="f">${fields.map(([k, l, v]) => `<label>${l}<input data-k="${k}" inputmode="decimal" value="${v ?? ''}"></label>`).join('')}</div>${note ? `<div class="muted" style="font-size:11.5px;margin-top:6px">${note}</div>` : ''}<div class="out"></div></div>`;
    return `<div class="pl-calcs">
      ${c('ef', 'Emergency fund', [['m', 'Monthly essentials $', essentials || monthlySpend], ['n', 'Months to cover', 6], ['h', 'Cash you have $', cash]], q3 ? 'Prefilled from the last 3 months of housing, utilities, loans, food, transport, medical and services; cash from your bank accounts.' : 'Prefilled from recurring bills; cash from your bank accounts.')}
      ${c('fire', 'FIRE number', [['s', 'Yearly spending $', yr ? Math.round(yr.expenses) : ''], ['i', 'Invested now $', invested], ['m', 'Saving per month $', yr && yr.saved > 0 ? Math.round(yr.saved / 12) : ''], ['r', 'Real return %', 5], ['w', 'Withdrawal rate %', 4]], 'Prefilled from the last 12 months and your investment accounts.')}
      ${c('ci', 'Compound growth', [['p', 'Starting amount $', 10000], ['m', 'Added per month $', 500], ['r', 'Return %', 7], ['y', 'Years', 18]])}
      <div class="pl-panel pl-calc" data-calc="sub"><h4>Subscriptions over time</h4><div class="out">${subs.length ? `<b>${money0(subMo)}</b>/month across ${subs.length} services<br>${money0(subMo * 12)} a year · ${money0(subMo * 120)} over ten years<br>Invested at 7% instead: <b>${money0(E.compound({ monthly: subMo, rate: 7, years: 10 }).balance)}</b> after ten years` : 'Open the Recurring tab once to load your subscriptions.'}</div></div>
    </div>`;
  }
  function runCalc(el) {
    const v = k => Number(String(el.querySelector(`[data-k=${k}]`)?.value || '').replace(/[$,%\s]/g, '')) || 0;
    const out = el.querySelector('.out'); const id = el.dataset.calc;
    if (id === 'ef') { const r = E.emergencyFund({ monthlyEssentials: v('m'), months: v('n') || 6, have: v('h') }); out.innerHTML = `Target <b>${money0(r.target)}</b><br>${r.gap > 0 ? `${money0(r.gap)} short` : 'Fully funded ✓'}${r.covered != null ? ` · you cover ${r.covered.toFixed(1)} months now` : ''}`; }
    if (id === 'fire') { const r = E.fire({ annualSpend: v('s'), invested: v('i'), monthlySave: v('m'), realReturn: v('r'), withdrawal: v('w') || 4 }); out.innerHTML = `FIRE number <b>${money0(r.target)}</b><br>${r.years != null ? `About ${r.years} years at this pace` : 'Not reached within 100 years at this pace'}`; }
    if (id === 'ci') {
      const r = E.compound({ principal: v('p'), monthly: v('m'), rate: v('r'), years: Math.min(80, v('y')) });
      const max = Math.max(...r.rows.map(x => x.balance), 1), n = r.rows.length;
      const pts = (f) => r.rows.map((x, i) => `${(i / Math.max(1, n - 1) * 300).toFixed(1)},${(58 - f(x) / max * 54).toFixed(1)}`).join(' ');
      out.innerHTML = `<b>${money0(r.balance)}</b> after ${v('y')} years<br>${money0(r.contributed)} put in · ${money0(r.growth)} growth
        ${n > 1 ? `<svg class="pl-spark" viewBox="0 0 300 60" preserveAspectRatio="none"><polyline fill="none" stroke="var(--muted)" stroke-width="1.5" points="${pts(x => x.contributed)}"/><polyline fill="none" stroke="var(--good)" stroke-width="2" points="${pts(x => x.balance)}"/></svg>` : ''}`;
    }
  }

  function render() {
    const el = sec(); if (!el) return;
    const goals = [...(state.goals || [])].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(a.created).localeCompare(String(b.created)));
    el.innerHTML = `<div class="view-head"><h2 tabindex="-1">Plan</h2><button class="primary" data-act="goal">+ Goal</button></div>
      <div class="pl-sec"><h3>Goals &amp; challenges</h3></div>
      ${goals.length ? `<div class="pl-grid">${goals.map(goalCard).join('')}</div>` : '<div class="pl-panel"><p style="margin:0"><strong>No goals yet.</strong> <span class="muted">Save toward something (tracked by a linked account\'s balance or an amount you enter), or set a spending challenge like a week with no takeout.</span></p></div>'}
      <div class="pl-sec"><h3>Debt payoff</h3><span class="muted" style="font-size:12.5px">APR and minimums come from your issuers; edit any that are missing or wrong.</span></div>
      ${debtPanel()}
      <div class="pl-sec"><h3>Calculators</h3></div>${calcs()}`;
    el.querySelectorAll('[data-calc]').forEach(runCalc);
  }
  let saveTimer;
  function wire() {
    const el = sec();
    el.addEventListener('click', async e => {
      const g = e.target.closest('[data-goal]'); if (g) return editGoal((state.goals || []).find(x => x.id === g.dataset.goal));
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.act === 'goal') editGoal();
      if (b.dataset.skip) { await S().patch(s => { (s.debt ||= {}).skip = [...new Set([...(s.debt.skip || []), b.dataset.skip])]; }); render(); }
      if (b.dataset.act === 'unskip') { await S().patch(s => { if (s.debt) s.debt.skip = []; }); render(); }
    });
    el.addEventListener('keydown', e => { const g = e.target.closest('[data-goal]'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); g.click(); } });
    el.addEventListener('input', e => {
      const calc = e.target.closest('[data-calc]'); if (calc) return runCalc(calc);
      const t = e.target; if (!(t.dataset.apr || t.dataset.min || t.id === 'pl-extra')) return;
      clearTimeout(saveTimer);
      // Save every debt field at once, so quick edits across several boxes all land.
      saveTimer = setTimeout(async () => {
        const val = x => { const v = x.value.trim() === '' ? null : Number(x.value.replace(/[$,%\s]/g, '')); return v == null || Number.isFinite(v) ? v : undefined; };
        const box = sec();
        await S().patch(s => {
          const d = (s.debt ||= {}); d.apr ||= {}; d.min ||= {};
          box.querySelectorAll('[data-apr]').forEach(x => { const v = val(x); if (v !== undefined) d.apr[x.dataset.apr] = v; });
          box.querySelectorAll('[data-min]').forEach(x => { const v = val(x); if (v !== undefined) d.min[x.dataset.min] = v; });
          const ex = box.querySelector('#pl-extra'); if (ex) { const v = val(ex); if (v !== undefined) { d.extra = v || 0; extra = v || 0; } }
        });
        const focused = document.activeElement, pos = focused?.selectionStart;
        const sel = focused?.dataset?.apr ? `[data-apr="${CSS.escape(focused.dataset.apr)}"]` : focused?.dataset?.min ? `[data-min="${CSS.escape(focused.dataset.min)}"]` : focused?.id === 'pl-extra' ? '#pl-extra' : null;
        render();
        if (sel) { const again = sec().querySelector(sel); again?.focus(); try { again?.setSelectionRange(pos, pos); } catch { /* ignore */ } }
      }, 600);
    });
  }
  async function show() {
    const el = sec();
    if (!el.dataset.wired) { wire(); el.dataset.wired = '1'; }
    el.innerHTML = el.innerHTML || '<div class="view-head"><h2 tabindex="-1">Plan</h2></div><div class="skel skel-row"></div>';
    await Promise.all([fetchCards(), loadAccounts(), window.recData ? null : cached(BASE + '/recurring').then(r => { window.recData = r; }).catch(() => {})]);
    state = await S().get();
    render();
    // Spending data feeds challenges and calculator prefills; draw again once it's in.
    if (!window.SpendingTab?.data) window.SpendingTab?.load().then(() => { if (location.hash === '#plan') render(); }).catch(() => {});
  }
  // Pinned goals for the Overview.
  async function pinned(sel) {
    const box = document.querySelector(sel); if (!box) return;
    try { state = await S().get(); } catch { return; }
    const gs = (state.goals || []).filter(g => g.pinned);
    box.innerHTML = gs.length ? `<div class="panel-title"><span>Goals</span><a href="#plan" style="font-weight:500;font-size:13px">Plan →</a></div><div class="pl-grid">${gs.map(goalCard).join('')}</div>` : '';
    box.style.display = gs.length ? '' : 'none';
    box.onclick = e => { const g = e.target.closest('[data-goal]'); if (g) location.hash = 'plan'; };
  }
  window.PlanTab = { show, pinned, goals: () => state?.goals || [] };
})();
