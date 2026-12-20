/* Spending tab for money.dionshields.com: budgets, income / expenses / savings against targets, a cash-flow
 * diagram, and one transaction list across every card and bank account with filters, sorting, learned
 * categories, transfer handling and manual transactions.
 *
 * Data: the same n8n endpoints the rest of the page uses (/cards-api/card and /cards-api/account, 400 days),
 * so nothing new is needed on the server to show it. Settings live in the benefits-api state document under
 * `spending` (see spending-engine.js for the shape) and `goals`, through window.BenefitsState.
 * Logic is in spending-engine.js (window.SpendingEngine).
 */
(() => {
  'use strict';
  if (window.SpendingTab) return;
  const E = window.SpendingEngine;
  const DAYS = 400;
  const PAGE = 60;
  const PREF = 'spendingView.v1';
  const sec = () => document.getElementById('v-spending');

  const CSS = `
  .sp-period{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  .sp-seg{display:inline-flex;background:var(--track);border-radius:10px;padding:3px;gap:2px}
  .sp-seg button{border:0;background:none;padding:5px 11px;border-radius:8px;font-size:13px;font-weight:600;color:var(--muted);box-shadow:none}
  .sp-seg button[aria-pressed=true]{background:var(--panel);color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.12)}
  .sp-label{font-weight:650;min-width:130px;text-align:center}
  .sp-arrow{padding:4px 10px}
  .sp-grid{display:grid;grid-template-columns:1.15fr 1fr;gap:16px;align-items:start}
  .sp-panel{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
  .sp-panel h3{margin:0;font-size:15px}
  .sp-ph{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap}
  .sp-target{height:6px;border-radius:99px;background:var(--track);margin-top:8px;overflow:hidden}
  .sp-target i{display:block;height:100%;border-radius:99px;background:var(--accent)}
  .sp-target.good i{background:var(--good)} .sp-target.bad i{background:var(--bad)}
  .sp-b{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;padding:9px 0;border-top:1px solid var(--line);cursor:pointer}
  .sp-b:first-of-type{border-top:0}
  .sp-b .n{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sp-b .v{text-align:right;font-variant-numeric:tabular-nums;font-size:13.5px}
  .sp-b .s{grid-column:1/-1;font-size:12.5px;color:var(--muted);display:flex;justify-content:space-between}
  .sp-bar{grid-column:1/-1;position:relative;height:9px;border-radius:99px;background:var(--track)}
  .sp-bar .lim{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--muted);border-radius:2px;opacity:.55}
  .sp-bar .fill{position:absolute;left:0;top:0;bottom:0;border-radius:99px;background:var(--accent)}
  .sp-bar .over{position:absolute;top:0;bottom:0;border-radius:0 99px 99px 0;background:var(--bad)}
  .sp-bar .pace{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--text);opacity:.35}
  .sp-b.near .fill{background:var(--warn-bar)} .sp-b.over .v{color:var(--bad)} .sp-b.sel{background:color-mix(in srgb,var(--accent) 6%,transparent);border-radius:10px}
  .sp-unb{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
  .sp-flow svg{width:100%;height:auto;display:block}
  .sp-flow text{font-size:11.5px;fill:var(--text)} .sp-flow .amt{fill:var(--muted);font-variant-numeric:tabular-nums}
  .sp-filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}
  .sp-filters select,.sp-filters input{font:inherit;font-size:13px;padding:6px 9px;border:1px solid var(--line);border-radius:9px;background:var(--panel);color:var(--text)}
  .sp-filters input[type=search]{flex:1;min-width:160px}
  .sp-filters input.amt{width:84px}
  .sp-tx{width:100%;border-collapse:collapse;font-size:14px}
  .sp-tx td{padding:8px 6px;border-top:1px solid var(--line);vertical-align:top}
  .sp-tx tr{cursor:pointer} .sp-tx tr:hover td{background:color-mix(in srgb,var(--accent) 4%,transparent)}
  .sp-tx .m b{font-weight:600} .sp-tx .m div{font-size:12.5px;color:var(--muted)}
  .sp-tx .a{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
  .sp-tx .a.in{color:var(--good)} .sp-tx tr.xfer td{opacity:.62}
  .sp-pill{display:inline-block;font-size:11px;font-weight:600;padding:1px 7px;border-radius:99px;background:var(--track);color:var(--muted);margin-left:4px;vertical-align:1px}
  .sp-pill.p{color:var(--warn)} .sp-pill.t{color:var(--accent)}
  .sp-amtfirst{font-size:34px;font-weight:700;text-align:center;border:0;background:none;width:100%;color:var(--text);font-variant-numeric:tabular-nums}
  .sp-amtfirst:focus{outline:none}
  .sp-form{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .sp-form label{display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--muted)}
  .sp-form .full{grid-column:1/-1}
  .sp-form input,.sp-form select{font:inherit;font-size:14px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--panel);color:var(--text)}
  .sp-brow{display:grid;grid-template-columns:1.4fr .8fr 1fr auto;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--line)}
  .sp-brow select,.sp-brow input{font:inherit;font-size:13.5px;padding:7px 9px;border:1px solid var(--line);border-radius:9px;background:var(--panel);color:var(--text);min-width:0}
  .sp-brow details{grid-column:1/-1;font-size:13px} .sp-brow details label{display:inline-flex;gap:6px;margin:3px 12px 3px 0}
  .sp-months{display:flex;gap:6px;align-items:flex-end;height:90px;margin-top:6px}
  .sp-months .col{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:var(--muted)}
  .sp-months .bars{display:flex;gap:2px;align-items:flex-end;height:68px}
  .sp-months .bars i{width:9px;border-radius:3px 3px 0 0;background:var(--good)} .sp-months .bars i+i{background:var(--accent)}
  .sp-strip{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:0 0 16px}
  @media (max-width:820px){.sp-grid{grid-template-columns:1fr}}
  @media (max-width:640px){.sp-brow{grid-template-columns:1fr 1fr}.sp-form{grid-template-columns:1fr}.sp-strip{grid-template-columns:1fr 1fr 1fr;gap:6px}}`;
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

  // ---------- state ----------
  let view = { kind: 'month', offset: 0, custom: null };
  try { Object.assign(view, JSON.parse(localStorage.getItem(PREF) || '{}')); } catch { /* ignore */ }
  const saveView = () => { try { localStorage.setItem(PREF, JSON.stringify({ kind: view.kind, custom: view.custom })); } catch { /* ignore */ } };
  let data = null;        // { raw, accounts, cfg, prepared }
  let loading = null;
  let tx = { q: '', kind: 'spend', status: 'all', acct: '', cat: '', min: '', max: '', sort: 'date-desc', limit: PAGE };

  const S = () => window.BenefitsState;
  const cfgOf = st => (st.spending ||= {});
  const catLabel = c => c === 'UNCATEGORIZED' ? 'Uncategorized' : titleCase(c);
  const allCats = cfg => [...new Set([...E.CATEGORIES, ...(cfg.custom_categories || []), ...Object.values(cfg.rules || {}), ...(cfg.budgets || []).map(b => b.category)])].filter(Boolean);
  const newId = () => Math.random().toString(36).slice(2, 10);

  async function loadRaw(force) {
    await Promise.all([fetchCards(force ? { force: true } : undefined), loadAccounts(force ? { force: true } : undefined)]);
    const accts = [
      ...cards.map(c => ({ account_id: c.account_id, type: 'credit', name: `${displayName(c)}${c.mask ? ' ••' + c.mask : ''}`, tags: c.tags })),
      ...acctData.accounts.filter(a => a.type === 'depository' || a.type === 'loan').map(a => ({ account_id: a.account_id, type: a.type, name: `${acctName(a)}${a.mask ? ' ••' + a.mask : ''}`, tags: a.tags })),
    ];
    const opts = force ? { force: true } : undefined;
    const lists = await Promise.all(accts.map(a => cached(`${BASE}/${a.type === 'credit' ? 'card' : 'account'}?id=${encodeURIComponent(a.account_id)}&days=${DAYS}`, opts)
      .then(d => (d.transactions || []).map(t => ({ ...t, account_id: t.account_id || a.account_id })))
      .catch(() => { a.error = true; return []; })));
    return { raw: lists.flat(), accounts: accts };
  }
  async function load(force) {
    const [r, st] = await Promise.all([loadRaw(force), S().get()]);
    const cfg = cfgOf(st);
    data = { ...r, cfg, prepared: E.prepare(r.raw, r.accounts, cfg) };
    return data;
  }
  function recompute() { data.prepared = E.prepare(data.raw, data.accounts, data.cfg); }
  async function patch(fn) { await S().patch(st => fn(cfgOf(st), st)); data.cfg = cfgOf(await S().get()); recompute(); }
  const acctLabel = id => id === 'manual' ? 'Cash / manual' : data.accounts.find(a => a.account_id === id)?.name || 'Account';

  // ---------- render ----------
  function render() {
    const el = sec(); if (!el || !data) return;
    const p = E.period(view.kind, view.offset, new Date(), view.custom);
    const sum0 = E.summarize(data.prepared, p, data.cfg);
    const bs = E.budgets(data.prepared, p, data.cfg);
    const failed = data.accounts.filter(a => a.error);
    el.innerHTML = `
      <div class="view-head"><h2 tabindex="-1">Spending</h2>
        <div class="sp-period">
          <div class="sp-seg" role="group" aria-label="Period">${['week', 'month', 'year', 'custom'].map(k => `<button type="button" data-kind="${k}" aria-pressed="${view.kind === k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>
          ${view.kind === 'custom' ? '' : `<button class="sp-arrow" data-off="-1" aria-label="Previous period">‹</button>`}
          <span class="sp-label">${esc(p.label)}</span>
          ${view.kind === 'custom' ? `<button data-act="custom">Change</button>` : `<button class="sp-arrow" data-off="1" aria-label="Next period" ${view.offset >= 0 ? 'disabled' : ''}>›</button>`}
          <button data-act="add">+ Transaction</button><button data-act="budgets">Budgets &amp; targets</button>
        </div></div>
      ${failed.length ? `<div class="view-error" role="alert"><span>Couldn't load ${failed.map(a => esc(a.name)).join(', ')}. Totals leave them out.</span></div>` : ''}
      <div class="stats">
        ${stat('Income', sum0.income, sum0.targets.income, 'up', plural(Object.keys(sum0.bySource).length, 'source'))}
        ${stat('Expenses', sum0.expenses, sum0.targets.expenses, 'down', `${Object.keys(sum0.byCat).length} ${Object.keys(sum0.byCat).length === 1 ? 'category' : 'categories'}`)}
        ${stat('Saved', sum0.saved, sum0.targets.savings, 'up', sum0.rate == null ? 'No income in this period' : `${Math.round(sum0.rate * 100)}% of income`)}
        <div class="stat"><div class="label">Transfers left out</div><div class="value num">${data.cfg.transfer_mode === 'include' ? '—' : money0(transferTotal(p))}</div>
          <div class="sub">${data.cfg.transfer_mode === 'include' ? 'Counted as spending (change in Budgets)' : 'Card payments and moves between accounts'}</div></div>
      </div>
      <div class="sp-grid">
        <div class="sp-panel" id="sp-budgets">${budgetPanel(bs, sum0, p)}</div>
        <div class="sp-panel sp-flow"><div class="sp-ph"><h3>Cash flow</h3><span class="muted" style="font-size:12.5px">${esc(p.label)}</span></div>${sankey(sum0)}
          <div class="sp-ph" style="margin:14px 0 0"><h3 style="font-size:13.5px">Money in and out, last 6 months</h3></div>${monthsChart()}</div>
      </div>
      <div class="sp-panel" style="margin-top:16px" id="sp-txp">${txPanel(p)}</div>`;
  }
  function stat(label, v, target, good, sub) {
    let bar = '';
    if (target) {
      const pct = Math.max(0, Math.min(1, v / target));
      const ok = good === 'up' ? v >= target : v <= target;
      bar = `<div class="sp-target ${ok ? 'good' : good === 'down' ? 'bad' : ''}" title="Target ${money0(target)}"><i style="width:${(pct * 100).toFixed(1)}%"></i></div>
        <div class="sub">Target ${money0(target)} · ${good === 'down' ? (v <= target ? money0(target - v) + ' under' : money0(v - target) + ' over') : (v >= target ? 'reached' : money0(target - v) + ' to go')}</div>`;
    }
    return `<div class="stat"><div class="label">${label}</div><div class="value num ${label === 'Saved' && v < 0 ? 'neg' : ''}">${signed0(v)}</div>${bar || `<div class="sub">${sub}</div>`}</div>`;
  }
  const transferTotal = p => data.prepared.filter(t => t.transfer && t.amount > 0 && t.date >= p.start && t.date <= p.end).reduce((s, t) => s + t.amount, 0);

  function budgetPanel(bs, sum0, p) {
    if (!bs.length) {
      const sug = E.suggestBudgets(data.prepared);
      return `<div class="sp-ph"><h3>Budgets</h3></div>
        <div class="empty"><p><strong>No budgets yet.</strong></p><p class="muted">Start from what you actually spent: ${sug.length} categories averaged over the last 3 full months, transfers left out.</p>
        <button class="primary" data-act="suggest">Build budgets from my spending</button> <button data-act="budgets">Set them myself</button></div>
        ${unbudgeted(sum0, [])}`;
    }
    const max = Math.max(...bs.map(b => Math.max(b.spent, b.limit)), 1);
    const total = bs.reduce((s, b) => s + b.limit, 0), spent = bs.reduce((s, b) => s + b.spent, 0);
    return `<div class="sp-ph"><h3>Budgets</h3><span class="muted num" style="font-size:12.5px">${money0(spent)} of ${money0(total)}${p.current ? ` · ${p.days - p.elapsed} days left` : ''}</span></div>
      ${bs.map(b => {
        const w = x => (Math.max(0, x) / max * 100).toFixed(2) + '%';
        const scope = b.scope && b.scope !== 'all' ? ` · ${b.scope === 'only' ? 'only' : 'all but'} ${b.accounts.length} account${b.accounts.length === 1 ? '' : 's'}` : '';
        return `<div class="sp-b ${b.state} ${tx.cat === b.category ? 'sel' : ''}" data-bcat="${esc(b.category)}" tabindex="0" role="button" aria-label="${esc(catLabel(b.category))}: ${money0(b.spent)} of ${money0(b.limit)}">
          <span class="n">${esc(catLabel(b.category))}</span><span class="v">${money0(b.spent)} <span class="muted">/ ${money0(b.limit)}</span></span>
          <div class="sp-bar"><span class="fill" style="width:${w(Math.min(b.spent, b.limit))}"></span>${b.spent > b.limit ? `<span class="over" style="left:${w(b.limit)};width:${w(b.spent - b.limit)}"></span>` : ''}
            <span class="lim" style="left:${w(b.limit)}"></span>${p.current ? `<span class="pace" style="left:${w(b.limit * b.expected)}" title="Where you'd be at an even pace"></span>` : ''}</div>
          <span class="s"><span>${b.left >= 0 ? money0(b.left) + ' left' : money0(-b.left) + ' over'}${scope}</span><span>${Math.round(b.pct * 100)}%${b.state === 'ahead' ? ' · ahead of pace' : ''}</span></span></div>`;
      }).join('')}
      ${unbudgeted(sum0, bs)}`;
  }
  function unbudgeted(sum0, bs) {
    const have = new Set(bs.map(b => b.category));
    const rest = Object.entries(sum0.byCat).filter(([c, v]) => !have.has(c) && v > 0.5);
    if (!rest.length) return '';
    return `<div class="cell-label" style="margin-top:12px">Not budgeted</div><div class="sp-unb">${rest.map(([c, v]) =>
      `<button class="chip-btn" data-fcat="${esc(c)}" aria-pressed="${tx.cat === c}">${esc(catLabel(c))} <span class="num">${money0(v)}</span></button>`).join('')}</div>`;
  }

  // Sankey: income sources -> total -> categories (+ saved). If spending beat income, "From savings" fills the gap.
  function sankey(s) {
    const top = (obj, n, other) => { const e = Object.entries(obj).filter(([, v]) => v > 0.5); const head = e.slice(0, n); const tail = e.slice(n).reduce((a, [, v]) => a + v, 0); if (tail > 0.5) head.push([other, tail]); return head; };
    const left = top(s.bySource, 4, 'Other income').map(([k, v]) => [k, v]);
    if (s.expenses > s.income) left.push(['From savings', s.expenses - Math.max(0, s.income)]);
    const right = top(s.byCat, 6, 'OTHER').map(([k, v]) => [k === 'OTHER' ? 'Other' : catLabel(k), v]);
    if (s.saved > 0.5) right.push(['Saved', s.saved]);
    const L = left.reduce((a, [, v]) => a + v, 0), R = right.reduce((a, [, v]) => a + v, 0);
    if (!L || !R) return '<div class="muted" style="font-size:13px;padding:20px 0">No money in or out in this period.</div>';
    // Nodes get at least MIN px so two-line labels never collide; the middle bar stays strictly proportional.
    const W = 500, H = 220, gap = 8, nodeW = 10, MIN = 26;
    const tot = Math.max(L, R);
    const col = (items, x) => { let y = 0; return items.map(([k, v]) => { const h = Math.max(MIN, v / tot * H); const n = { k, v, x, y, h }; y += h + gap; return n; }); };
    const ln = col(left, 118), rn = col(right, W - 128);
    const tall = Math.max(...[ln, rn].map(c => c[c.length - 1].y + c[c.length - 1].h));
    const mid = { x: W / 2 - 20, y: (tall - H) / 2, h: H };
    const colors = ['var(--good)', 'color-mix(in srgb,var(--good) 70%,var(--accent))', 'color-mix(in srgb,var(--good) 45%,var(--accent))', 'color-mix(in srgb,var(--good) 25%,var(--accent))', 'var(--muted)', 'var(--warn-bar)'];
    const band = (x0, y0, h0, x1, y1, h1, c) => { const m = (x0 + x1) / 2; return `<path d="M${x0},${y0} C${m},${y0} ${m},${y1} ${x1},${y1} L${x1},${y1 + h1} C${m},${y1 + h1} ${m},${y0 + h0} ${x0},${y0 + h0} Z" fill="${c}" opacity=".28"/>`; };
    let out = '', my = mid.y;
    const scaleMid = mid.h / Math.max(L, R);
    ln.forEach((n, i) => { const h = n.v * scaleMid; out += band(n.x + nodeW, n.y, n.h, mid.x, my, h, n.k === 'From savings' ? 'var(--warn-bar)' : colors[i % 4]); my += h; });
    my = mid.y;
    rn.forEach(n => { const h = n.v * scaleMid; out += band(mid.x + nodeW, my, h, n.x, n.y, n.h, n.k === 'Saved' ? 'var(--good)' : 'var(--accent)'); my += h; });
    const label = (n, anchor, dx) => `<text x="${n.x + dx}" y="${n.y + n.h / 2 - 2}" text-anchor="${anchor}">${esc(String(n.k).slice(0, 18))}</text><text class="amt" x="${n.x + dx}" y="${n.y + n.h / 2 + 12}" text-anchor="${anchor}">${money0(n.v)}</text>`;
    const nodes = [...ln.map((n, i) => `<rect x="${n.x}" y="${n.y}" width="${nodeW}" height="${n.h}" rx="2" fill="${n.k === 'From savings' ? 'var(--warn-bar)' : colors[i % 4]}"/>${label(n, 'end', -6)}`),
      `<rect x="${mid.x}" y="${mid.y}" width="${nodeW}" height="${mid.h}" rx="2" fill="var(--text)" opacity=".7"/>`,
      ...rn.map(n => `<rect x="${n.x}" y="${n.y}" width="${nodeW}" height="${n.h}" rx="2" fill="${n.k === 'Saved' ? 'var(--good)' : 'var(--accent)'}"/>${label(n, 'start', nodeW + 6)}`)].join('');
    return `<svg viewBox="-4 -2 ${W + 8} ${tall + 6}" role="img" aria-label="Cash flow: ${money0(s.income)} in, ${money0(s.expenses)} out">${out}${nodes}</svg>`;
  }
  function monthsChart() {
    const ms = E.monthly(data.prepared.filter(t => !t.transfer), 6);
    const max = Math.max(...ms.flatMap(m => [m.in, m.out]), 1);
    return `<div class="sp-months" role="img" aria-label="Money in and out by month">${ms.map(m => `<div class="col" title="${m.label}: in ${money0(m.in)}, out ${money0(m.out)}">
      <div class="bars"><i style="height:${(m.in / max * 68).toFixed(1)}px"></i><i style="height:${(m.out / max * 68).toFixed(1)}px"></i></div>${m.label}</div>`).join('')}</div>
      <div class="muted" style="font-size:12px;margin-top:4px"><span style="color:var(--good)">■</span> In &nbsp; <span style="color:var(--accent)">■</span> Out · transfers left out</div>`;
  }

  // ---------- transactions ----------
  function txRows(p) {
    const q = tx.q.trim().toLowerCase();
    const min = tx.min === '' ? null : +tx.min, max = tx.max === '' ? null : +tx.max;
    let rows = data.prepared.filter(t => t.date >= p.start && t.date <= p.end
      && (tx.kind === 'all' || (tx.kind === 'spend' ? (t.kind === 'expense' || t.kind === 'refund') && !t.transfer : tx.kind === 'income' ? t.kind === 'income' : t.transfer))
      && (tx.status === 'all' || (tx.status === 'pending') === !!t.pending)
      && (!tx.acct || t.account_id === tx.acct) && (!tx.cat || t.category === tx.cat)
      && (min == null || Math.abs(t.amount) >= min) && (max == null || Math.abs(t.amount) <= max)
      && (!q || [t.merchant_name, t.name, catLabel(t.category), acctLabel(t.account_id)].some(v => v && v.toLowerCase().includes(q))));
    const [f, dir] = tx.sort.split('-'); const k = dir === 'asc' ? 1 : -1;
    const nm = t => (t.merchant_name || t.name || '').toLowerCase();
    rows.sort(f === 'amount' ? (a, b) => k * (Math.abs(a.amount) - Math.abs(b.amount)) : f === 'name' ? (a, b) => k * nm(a).localeCompare(nm(b)) : (a, b) => k * a.date.localeCompare(b.date) || k * (Math.abs(a.amount) - Math.abs(b.amount)));
    return rows;
  }
  function txPanel(p) {
    const rows = txRows(p);
    const shown = rows.slice(0, tx.limit);
    const total = rows.reduce((s, t) => s + t.amount, 0);
    const cats = [...new Set(data.prepared.map(t => t.category))].sort();
    return `<div class="sp-ph"><h3>Transactions</h3><span class="muted num" style="font-size:12.5px">${rows.length} · net ${total > 0 ? money(total) + ' out' : money(-total) + ' in'}</span></div>
      <div class="sp-filters">
        <input type="search" id="sp-q" placeholder="Search merchant, category or account" value="${esc(tx.q)}" aria-label="Search transactions">
        <div class="sp-seg" role="group" aria-label="Type">${[['spend', 'Spending'], ['income', 'Income'], ['transfer', 'Transfers'], ['all', 'All']].map(([k, l]) => `<button type="button" data-tkind="${k}" aria-pressed="${tx.kind === k}">${l}</button>`).join('')}</div>
        <select id="sp-status" aria-label="Status"><option value="all">Posted &amp; pending</option><option value="posted" ${tx.status === 'posted' ? 'selected' : ''}>Posted</option><option value="pending" ${tx.status === 'pending' ? 'selected' : ''}>Pending</option></select>
        <select id="sp-acct" aria-label="Account"><option value="">All accounts</option>${data.accounts.map(a => `<option value="${esc(a.account_id)}" ${tx.acct === a.account_id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}${(data.cfg.manual || []).length ? `<option value="manual" ${tx.acct === 'manual' ? 'selected' : ''}>Cash / manual</option>` : ''}</select>
        <select id="sp-cat" aria-label="Category"><option value="">All categories</option>${cats.map(c => `<option value="${esc(c)}" ${tx.cat === c ? 'selected' : ''}>${esc(catLabel(c))}</option>`).join('')}</select>
        <input class="amt" id="sp-min" inputmode="decimal" placeholder="Min $" value="${esc(tx.min)}" aria-label="Minimum amount"><input class="amt" id="sp-max" inputmode="decimal" placeholder="Max $" value="${esc(tx.max)}" aria-label="Maximum amount">
        <select id="sp-sort" aria-label="Sort">${[['date-desc', 'Newest first'], ['date-asc', 'Oldest first'], ['amount-desc', 'Largest first'], ['amount-asc', 'Smallest first'], ['name-asc', 'Name A–Z'], ['name-desc', 'Name Z–A']].map(([v, l]) => `<option value="${v}" ${tx.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        ${tx.q || tx.cat || tx.acct || tx.min || tx.max || tx.status !== 'all' ? '<button data-act="clear">Clear</button>' : ''}
      </div>
      <div class="scroll-x"><table class="sp-tx"><tbody>${shown.map(t => `<tr data-tx="${esc(t.id)}" class="${t.transfer ? 'xfer' : ''}" tabindex="0">
        <td class="num muted" style="white-space:nowrap">${fmtDate(t.date)}</td>
        <td class="m"><b>${esc(t.merchant_name || t.name || '—')}</b>${t.pending ? '<span class="sp-pill p">Pending</span>' : ''}${t.transfer ? '<span class="sp-pill t">Transfer</span>' : ''}${t.manual ? '<span class="sp-pill">Manual</span>' : ''}
          <div>${esc(catLabel(t.category))} · ${esc(acctLabel(t.account_id))}</div></td>
        <td class="a ${t.amount < 0 ? 'in' : ''}">${t.amount < 0 ? '+' + money(-t.amount) : money(t.amount)}</td></tr>`).join('') || '<tr><td class="muted">Nothing matches.</td></tr>'}</tbody></table></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">${rows.length > shown.length ? `<button data-act="more">Show ${Math.min(PAGE, rows.length - shown.length)} more</button>` : ''}${rows.length ? '<button data-act="csv">Export CSV</button>' : ''}</div>`;
  }
  function rerenderTx() {
    const p = E.period(view.kind, view.offset, new Date(), view.custom);
    const box = document.getElementById('sp-txp'); if (!box) return;
    const active = document.activeElement?.id; const pos = active && document.activeElement.selectionStart;
    box.innerHTML = txPanel(p);
    if (active) { const el = document.getElementById(active); el?.focus(); if (pos != null && el?.setSelectionRange) try { el.setSelectionRange(pos, pos); } catch { /* ignore */ } }
  }

  // ---------- dialogs ----------
  function catSelect(cfg, cur, id = 'sp-c') {
    return `<select id="${id}">${allCats(cfg).sort().map(c => `<option value="${esc(c)}" ${c === cur ? 'selected' : ''}>${esc(catLabel(c))}</option>`).join('')}<option value="__new">+ New category…</option></select>`;
  }
  async function readCat(w, sel = '#sp-c') {
    let c = w.querySelector(sel).value;
    if (c === '__new') {
      const name = (prompt('New category name') || '').trim(); if (!name) return null;
      c = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
      await patch(cfg => { cfg.custom_categories = [...new Set([...(cfg.custom_categories || []), c])]; });
    }
    return c;
  }
  function editTx(id) {
    const t = data.prepared.find(x => x.id === id); if (!t) return;
    const w = modal(`<h3>${esc(t.merchant_name || t.name || 'Transaction')}</h3>
      <p class="muted" style="margin:0 0 10px">${fmtDate(t.date)} · ${esc(acctLabel(t.account_id))} · <span class="num">${t.amount < 0 ? '+' + money(-t.amount) : money(t.amount)}</span>${t.name && t.merchant_name ? `<br><span style="font-size:12.5px">${esc(t.name)}</span>` : ''}</p>
      <div class="sp-form">
        <label class="full">Category ${catSelect(data.cfg, t.category)}</label>
        <label class="full" style="flex-direction:row;align-items:center;gap:8px;color:var(--text)"><input type="checkbox" id="sp-all" ${t.key ? 'checked' : 'disabled'}> Use for every ${esc(t.merchant_name || t.name || 'matching')} transaction, past and future</label>
        <label class="full" style="flex-direction:row;align-items:center;gap:8px;color:var(--text)"><input type="checkbox" id="sp-xf" ${t.transfer ? 'checked' : ''}> Transfer between my own accounts (left out of spending and budgets)</label>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;flex-wrap:wrap">${t.manual ? '<button data-act="del" class="danger">Delete</button>' : ''}<button data-close>Cancel</button><button class="primary" data-act="save">Save</button></div>`);
    w.querySelector('[data-act=save]').onclick = async () => {
      const c = await readCat(w); if (!c) return;
      const all = w.querySelector('#sp-all').checked, xf = w.querySelector('#sp-xf').checked;
      await patch(cfg => {
        if (c !== t.category) {
          if (all && t.key) { (cfg.rules ||= {})[t.key] = c; if (cfg.overrides) delete cfg.overrides[t.id]; }
          else (cfg.overrides ||= {})[t.id] = c;
        }
        if (xf !== t.transfer) (cfg.transfers ||= {})[t.id] = xf;
        if (t.manual) { const m = (cfg.manual || []).find(x => x.transaction_id === t.id); if (m) m.category = c; }
      });
      w.close(); render();
      toast(c !== t.category && all ? `Saved. Every ${t.merchant_name || t.name} transaction is now ${catLabel(c)}.` : 'Saved');
    };
    w.querySelector('[data-act=del]')?.addEventListener('click', async () => { await patch(cfg => { cfg.manual = (cfg.manual || []).filter(x => x.transaction_id !== t.id); }); w.close(); render(); toast('Deleted'); });
  }
  function addTx() {
    const today = E.iso(new Date());
    const remembered = localStorage.getItem('spAddAcct') || 'manual';
    const w = modal(`<h3>Add a transaction</h3>
      <input class="sp-amtfirst" id="sp-amt" inputmode="decimal" placeholder="$0.00" aria-label="Amount" autocomplete="off">
      <div style="display:flex;justify-content:center;margin:4px 0 14px"><div class="sp-seg" role="group" aria-label="Direction"><button type="button" data-dir="out" aria-pressed="true">Out</button><button type="button" data-dir="in" aria-pressed="false">In</button></div></div>
      <div class="sp-form">
        <label class="full">Description <input id="sp-name" placeholder="e.g. Farmers market"></label>
        <label>Date <input type="date" id="sp-date" value="${today}" max="${today}"></label>
        <label>Category ${catSelect(data.cfg, 'GENERAL_MERCHANDISE')}</label>
        <label class="full">Account <select id="sp-a"><option value="manual">Cash / manual</option>${data.accounts.map(a => `<option value="${esc(a.account_id)}" ${remembered === a.account_id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button data-close>Cancel</button><button class="primary" data-act="save">Add</button></div>`);
    let dir = 'out';
    w.querySelectorAll('[data-dir]').forEach(b => b.onclick = () => { dir = b.dataset.dir; w.querySelectorAll('[data-dir]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); });
    setTimeout(() => w.querySelector('#sp-amt').focus(), 30);
    w.querySelector('[data-act=save]').onclick = async () => {
      const amt = Number(w.querySelector('#sp-amt').value.replace(/[$,\s]/g, ''));
      if (!Number.isFinite(amt) || amt <= 0) return toast('Enter an amount, for example 12.50.', { type: 'error' });
      const name = w.querySelector('#sp-name').value.trim() || 'Manual transaction';
      const c = await readCat(w); if (!c) return;
      const acct = w.querySelector('#sp-a').value; try { localStorage.setItem('spAddAcct', acct); } catch { /* ignore */ }
      await patch(cfg => { (cfg.manual ||= []).push({ transaction_id: 'man-' + newId(), account_id: acct, date: w.querySelector('#sp-date').value || today,
        amount: dir === 'out' ? amt : -amt, name, merchant_name: name, category: dir === 'in' && c === 'GENERAL_MERCHANDISE' ? 'INCOME' : c, pending: false }); });
      w.close(); render(); toast('Added');
    };
  }
  function editBudgets(prefill) {
    const cfg = data.cfg;
    let rows = (prefill || cfg.budgets || []).map(b => ({ id: b.id || newId(), scope: 'all', accounts: [], ...b }));
    const t = cfg.targets || {}, al = { enabled: true, pct: 80, near: true, over: true, ...(cfg.alerts || {}) };
    const rowHtml = (b, i) => `<div class="sp-brow" data-i="${i}">${catSelect(cfg, b.category, 'bc' + i)}
      <input inputmode="decimal" value="${b.monthly ?? ''}" placeholder="$ / month" aria-label="Monthly amount" data-f="monthly">
      <select data-f="scope" aria-label="Accounts"><option value="all">All accounts</option><option value="only" ${b.scope === 'only' ? 'selected' : ''}>Only selected</option><option value="except" ${b.scope === 'except' ? 'selected' : ''}>All except selected</option></select>
      <button data-del aria-label="Remove">✕</button>
      ${b.scope !== 'all' ? `<details open><summary>Accounts</summary>${data.accounts.map(a => `<label><input type="checkbox" value="${esc(a.account_id)}" ${b.accounts.includes(a.account_id) ? 'checked' : ''}>${esc(a.name)}</label>`).join('')}</details>` : ''}</div>`;
    const w = modal(`<h3>Budgets &amp; targets</h3>
      <p class="muted" style="margin:0 0 8px;font-size:13px">Monthly amounts. Weeks, years and custom ranges scale from these.</p>
      <div id="sp-rows"></div>
      <div style="display:flex;gap:8px;margin:10px 0 16px;flex-wrap:wrap"><button data-act="addrow">+ Budget</button><button data-act="fill">Fill from last 3 months</button></div>
      <div class="cell-label">Monthly targets</div>
      <div class="sp-form" style="grid-template-columns:repeat(3,1fr)">
        <label>Income <input id="tg-i" inputmode="decimal" value="${t.income ?? ''}" placeholder="—"></label>
        <label>Expenses <input id="tg-e" inputmode="decimal" value="${t.expenses ?? ''}" placeholder="—"></label>
        <label>Savings <input id="tg-s" inputmode="decimal" value="${t.savings ?? ''}" placeholder="—"></label></div>
      <div class="cell-label" style="margin-top:14px">Transfers</div>
      <label class="opt"><input type="radio" name="xm" value="hide" ${cfg.transfer_mode !== 'include' ? 'checked' : ''}><span>Leave card payments and moves between my accounts out of spending</span></label>
      <label class="opt"><input type="radio" name="xm" value="include" ${cfg.transfer_mode === 'include' ? 'checked' : ''}><span>Count them as spending</span></label>
      <div class="cell-label" style="margin-top:14px">Budget alerts (ntfy, after each sync)</div>
      <label class="opt"><input type="checkbox" id="al-on" ${al.enabled ? 'checked' : ''}><span>Alerts on</span></label>
      <label class="opt"><input type="checkbox" id="al-near" ${al.near ? 'checked' : ''}><span class="inline">When a budget reaches <input type="number" id="al-pct" min="50" max="99" value="${al.pct}">%</span></label>
      <label class="opt"><input type="checkbox" id="al-over" ${al.over ? 'checked' : ''}><span>When a budget goes over</span></label>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button data-close>Cancel</button><button class="primary" data-act="save">Save</button></div>`);
    w.querySelector('.modal').classList.add('wide');
    const box = w.querySelector('#sp-rows');
    const collect = () => { rows = [...box.querySelectorAll('.sp-brow')].map((r, i) => ({ ...rows[+r.dataset.i], category: r.querySelector('select').value,
      monthly: r.querySelector('[data-f=monthly]').value === '' ? null : Number(r.querySelector('[data-f=monthly]').value.replace(/[$,\s]/g, '')),
      scope: r.querySelector('[data-f=scope]').value, accounts: [...r.querySelectorAll('details input:checked')].map(x => x.value) })); };
    const draw = () => { box.innerHTML = rows.map(rowHtml).join('') || '<p class="muted" style="font-size:13px">No budgets.</p>'; };
    draw();
    box.addEventListener('change', e => { if (e.target.matches('[data-f=scope]')) { collect(); draw(); } });
    box.addEventListener('click', e => { if (e.target.closest('[data-del]')) { collect(); rows.splice(+e.target.closest('.sp-brow').dataset.i, 1); draw(); } });
    w.querySelector('[data-act=addrow]').onclick = () => { collect(); const used = new Set(rows.map(r => r.category)); rows.push({ id: newId(), category: allCats(cfg).find(c => !used.has(c) && !/INCOME|TRANSFER/.test(c)) || 'GENERAL_MERCHANDISE', monthly: null, scope: 'all', accounts: [] }); draw(); };
    w.querySelector('[data-act=fill]').onclick = () => { collect(); const have = new Set(rows.map(r => r.category)); for (const s of E.suggestBudgets(data.prepared)) if (!have.has(s.category)) rows.push({ id: newId(), ...s, scope: 'all', accounts: [] }); draw(); };
    w.querySelector('[data-act=save]').onclick = async () => {
      collect();
      if (rows.some(r => r.category === '__new')) return toast('Pick a category for each budget (create new ones from a transaction).', { type: 'error' });
      const bad = rows.find(r => !(r.monthly > 0)); if (bad) return toast(`Enter a monthly amount for ${catLabel(bad.category)}.`, { type: 'error' });
      const num = id => { const v = w.querySelector(id).value.replace(/[$,\s]/g, ''); return v === '' ? null : Number(v) || null; };
      await patch(c => {
        c.budgets = rows; c.targets = { income: num('#tg-i'), expenses: num('#tg-e'), savings: num('#tg-s') };
        c.transfer_mode = w.querySelector('input[name=xm]:checked').value;
        c.alerts = { enabled: w.querySelector('#al-on').checked, near: w.querySelector('#al-near').checked, over: w.querySelector('#al-over').checked, pct: Math.min(99, Math.max(50, +w.querySelector('#al-pct').value || 80)) };
      });
      w.close(); render(); toast('Budgets saved');
    };
  }
  function customRange() {
    const c = view.custom || { start: E.period('month', 0).start, end: E.iso(new Date()) };
    const w = modal(`<h3>Custom range</h3><div class="sp-form"><label>From <input type="date" id="cr-s" value="${c.start}"></label><label>To <input type="date" id="cr-e" value="${c.end}"></label></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button data-close>Cancel</button><button class="primary" data-act="ok">Show</button></div>`);
    w.querySelector('[data-act=ok]').onclick = () => {
      const s = w.querySelector('#cr-s').value, e = w.querySelector('#cr-e').value;
      if (!s || !e || s > e) return toast('Pick a start date on or before the end date.', { type: 'error' });
      view.kind = 'custom'; view.custom = { start: s, end: e }; saveView(); w.close(); render();
    };
  }

  // ---------- events ----------
  let qTimer;
  function wire() {
    const el = sec();
    el.addEventListener('click', e => {
      const b = e.target.closest('button,[data-bcat],[data-tx]'); if (!b) return;
      if (b.dataset.kind) { if (b.dataset.kind === 'custom') return customRange(); view.kind = b.dataset.kind; view.offset = 0; saveView(); tx.limit = PAGE; return render(); }
      if (b.dataset.off) { view.offset = Math.min(0, view.offset + +b.dataset.off); tx.limit = PAGE; return render(); }
      if (b.dataset.tkind) { tx.kind = b.dataset.tkind; tx.limit = PAGE; return rerenderTx(); }
      if (b.dataset.bcat || b.dataset.fcat) { const c = b.dataset.bcat || b.dataset.fcat; tx.cat = tx.cat === c ? '' : c; tx.kind = 'spend'; tx.limit = PAGE; render(); if (tx.cat) document.getElementById('sp-txp')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      if (b.dataset.tx) return editTx(b.dataset.tx);
      const a = b.dataset.act;
      if (a === 'add') addTx();
      else if (a === 'budgets') editBudgets();
      else if (a === 'suggest') editBudgets(E.suggestBudgets(data.prepared).map(s => ({ ...s, id: newId() })));
      else if (a === 'custom') customRange();
      else if (a === 'more') { tx.limit += PAGE; rerenderTx(); }
      else if (a === 'clear') { Object.assign(tx, { q: '', status: 'all', acct: '', cat: '', min: '', max: '', limit: PAGE }); render(); }
      else if (a === 'csv') {
        const p = E.period(view.kind, view.offset, new Date(), view.custom);
        downloadCsv(`spending-${p.start}-to-${p.end}.csv`, [['Date', 'Merchant', 'Description', 'Category', 'Account', 'Amount (+ out / - in)', 'Type', 'Pending'],
          ...txRows(p).map(t => [t.date, t.merchant_name || '', t.name || '', catLabel(t.category), acctLabel(t.account_id), t.amount, t.transfer ? 'transfer' : t.kind, t.pending ? 'yes' : ''])]);
      }
    });
    el.addEventListener('keydown', e => { const r = e.target.closest('[data-tx],[data-bcat]'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); r.click(); } });
    el.addEventListener('input', e => {
      if (e.target.id === 'sp-q') { clearTimeout(qTimer); qTimer = setTimeout(() => { tx.q = e.target.value; tx.limit = PAGE; rerenderTx(); }, 150); }
      if (e.target.id === 'sp-min' || e.target.id === 'sp-max') { clearTimeout(qTimer); qTimer = setTimeout(() => { tx[e.target.id.slice(3)] = e.target.value.replace(/[$,\s]/g, ''); rerenderTx(); }, 300); }
    });
    el.addEventListener('change', e => {
      const map = { 'sp-status': 'status', 'sp-acct': 'acct', 'sp-cat': 'cat', 'sp-sort': 'sort' };
      if (map[e.target.id]) { tx[map[e.target.id]] = e.target.value; tx.limit = PAGE; if (e.target.id === 'sp-cat') render(); else rerenderTx(); }
    });
  }

  async function show(force) {
    const el = sec();
    if (!el.dataset.wired) { wire(); el.dataset.wired = '1'; }
    if (!data || force) {
      if (!data) el.innerHTML = `<div class="view-head"><h2 tabindex="-1">Spending</h2></div><div class="stats">${'<div class="stat"><div class="skel skel-line" style="width:40%"></div><div class="skel skel-big"></div><div class="skel skel-line" style="width:55%"></div></div>'.repeat(4)}</div><div class="muted" style="font-size:13px">Loading 13 months of card and bank activity…</div>`;
      try { loading = loading || load(force); await loading; } finally { loading = null; }
    }
    render();
  }

  // Overview strip: this month's income, expenses and saved, loaded after the overview so it never slows it down.
  async function strip(sel) {
    const box = document.querySelector(sel); if (!box) return;
    try {
      if (!data) { loading = loading || load(); await loading; loading = null; }
      const p = E.period('month', 0);
      const s = E.summarize(data.prepared, p, data.cfg);
      const bs = E.budgets(data.prepared, p, data.cfg).filter(b => b.state === 'over' || b.state === 'near');
      box.innerHTML = `<a class="stat" href="#spending" style="text-decoration:none;color:inherit"><div class="label">Income · ${esc(p.label.split(' ')[0])}</div><div class="value num">${money0(s.income)}</div>${s.targets.income ? `<div class="sub">of ${money0(s.targets.income)} target</div>` : ''}</a>
        <a class="stat" href="#spending" style="text-decoration:none;color:inherit"><div class="label">Expenses</div><div class="value num">${money0(s.expenses)}</div><div class="sub">${bs.length ? `<span style="color:var(--bad)">${bs.length} budget${bs.length === 1 ? '' : 's'} near or over</span>` : s.targets.expenses ? `of ${money0(s.targets.expenses)} target` : 'Transfers left out'}</div></a>
        <a class="stat" href="#spending" style="text-decoration:none;color:inherit"><div class="label">Saved</div><div class="value num ${s.saved < 0 ? 'neg' : ''}">${signed0(s.saved)}</div>${s.targets.savings ? `<div class="sub">of ${money0(s.targets.savings)} target</div>` : s.rate != null ? `<div class="sub">${Math.round(s.rate * 100)}% of income</div>` : ''}</a>`;
      box.classList.add('sp-strip');
    } catch { box.innerHTML = ''; }
  }

  window.SpendingTab = {
    show: () => show(false), reload: () => show(true), strip,
    invalidate: () => { data = null; },
    filterCategory: c => { tx.cat = c; tx.kind = 'spend'; },
    get data() { return data; }, load: () => data ? Promise.resolve(data) : (loading = loading || load()).finally(() => { loading = null; }),
  };
})();
