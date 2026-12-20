/* ⌘K search for money.dionshields.com: one box across pages, cards, accounts, holdings, budgets, goals,
 * recurring charges, transactions, saved Ask chats and actions. The last row always offers to ask the
 * question in the Ask panel. Opens with ⌘K / Ctrl+K or "/", and from the search button in the header.
 */
(() => {
  'use strict';
  if (window.CommandK) return;
  const CSS = `
  .ck-wrap{position:fixed;inset:0;z-index:60;background:rgba(10,12,16,.38);display:flex;justify-content:center;align-items:flex-start;padding:10vh 12px 12px}
  .ck{width:min(640px,100%);background:var(--panel);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);overflow:hidden;display:flex;flex-direction:column;max-height:76vh}
  .ck input{border:0;border-bottom:1px solid var(--line);padding:16px 18px;font:inherit;font-size:16px;background:none;color:var(--text);outline:none}
  .ck ul{list-style:none;margin:0;padding:6px;overflow:auto}
  .ck li.g{font-size:11.5px;font-weight:650;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;padding:8px 10px 4px}
  .ck li.i{display:flex;justify-content:space-between;gap:12px;padding:8px 10px;border-radius:9px;cursor:pointer;font-size:14px}
  .ck li.i[aria-selected=true]{background:color-mix(in srgb,var(--accent) 10%,transparent)}
  .ck li.i .s{color:var(--muted);font-size:12.5px;white-space:nowrap;font-variant-numeric:tabular-nums}
  .ck li.i .t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ck .foot{border-top:1px solid var(--line);padding:7px 14px;font-size:11.5px;color:var(--muted);display:flex;gap:14px}
  .ck kbd{font:inherit;border:1px solid var(--line);border-radius:5px;padding:0 5px}
  .ck-btn{display:inline-flex;align-items:center;gap:6px}
  .ck-btn kbd{font:inherit;font-size:11px;border:1px solid var(--line);border-radius:5px;padding:0 5px;color:var(--muted)}
  @media (max-width:640px){.ck-wrap{padding-top:8px}.ck-btn kbd{display:none}}`;
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

  const PAGES = [['Overview', '#overview'], ['Spending', '#spending'], ['Budgets', '#spending'], ['Cards', '#cards'], ['Cash', '#cash'], ['Investments', '#investments'],
    ['Recurring charges', '#recurring'], ['Subscription calendar', '#recurring'], ['Plan', '#plan'], ['Goals', '#plan'], ['Debt payoff', '#plan'], ['Calculators', '#plan'], ['Benefits', '#benefits']];
  const ACTIONS = [
    ['Add a transaction', () => { location.hash = 'spending'; setTimeout(() => document.querySelector('#v-spending [data-act=add]')?.click(), 600); }],
    ['Edit budgets and targets', () => { location.hash = 'spending'; setTimeout(() => document.querySelector('#v-spending [data-act=budgets]')?.click(), 600); }],
    ['New goal', () => { location.hash = 'plan'; setTimeout(() => document.querySelector('#v-plan [data-act=goal]')?.click(), 400); }],
    ['Alert settings', () => document.getElementById('alerts-btn')?.click()],
    ['Sync now', () => document.getElementById('refresh')?.click()],
    ['Link an account', () => document.getElementById('link')?.click()],
    ['Open Ask', () => window.AskPanel?.open()],
  ];
  let wrap = null, items = [], sel = 0, txLoaded = false;

  function sources() {
    const out = [];
    for (const [t, h] of PAGES) out.push({ g: 'Pages', t, go: () => { location.hash = h.slice(1); } });
    for (const [t, fn] of ACTIONS) out.push({ g: 'Actions', t, go: fn });
    for (const c of (typeof cards !== 'undefined' && cards) || []) out.push({ g: 'Cards', t: `${displayName(c)}${c.mask ? ' ••' + c.mask : ''}`, s: money(c.current_balance), k: c.institution_name, go: () => { location.hash = 'card/' + c.account_id; } });
    const ad = typeof acctData !== 'undefined' ? acctData : null;
    for (const a of ad?.accounts || []) out.push({ g: 'Accounts', t: `${acctName(a)}${a.mask ? ' ••' + a.mask : ''}`, s: money(a.current_balance), k: `${a.institution_name || ''} ${a.subtype || ''}`, go: () => { location.hash = 'account/' + a.account_id; } });
    for (const h of ad?.holdings || []) out.push({ g: 'Holdings', t: `${h.ticker_symbol || ''} ${h.name || ''}`.trim(), s: money(h.value), go: () => { location.hash = 'account/' + h.account_id; } });
    for (const r of window.recData?.items || []) if (!r.hidden) out.push({ g: 'Recurring', t: r.merchant || 'Charge', s: `${money(r.typical_amount)} · ${r.cadence || ''}`, go: () => { location.hash = 'recurring'; } });
    const sd = window.SpendingTab?.data;
    for (const b of sd?.cfg?.budgets || []) out.push({ g: 'Budgets', t: titleCase(b.category), s: money0(b.monthly) + '/mo', go: () => { window.SpendingTab.filterCategory(b.category); location.hash = 'spending'; } });
    for (const g of window.PlanTab?.goals() || []) out.push({ g: 'Goals', t: g.name, s: g.target ? money0(g.target) : '', go: () => { location.hash = 'plan'; } });
    for (const c of window.AskPanel?.chats?.() || []) out.push({ g: 'Ask chats', t: c.title, go: () => window.AskPanel.openChat(c.id) });
    if (sd) for (const t of sd.prepared) out.push({ g: 'Transactions', t: t.merchant_name || t.name || '—', s: `${fmtDate(t.date)} · ${t.amount < 0 ? '+' + money(-t.amount) : money(t.amount)}`, k: `${t.name || ''} ${titleCase(t.category)}`, date: t.date,
      go: () => { location.hash = 'spending'; } });
    return out;
  }
  function search(q) {
    q = q.trim().toLowerCase();
    const all = sources();
    if (!q) return all.filter(x => x.g === 'Pages' || x.g === 'Actions').slice(0, 14);
    const words = q.split(/\s+/);
    const scored = [];
    for (const x of all) {
      const hay = `${x.t} ${x.k || ''}`.toLowerCase();
      if (!words.every(w => hay.includes(w))) continue;
      const score = (x.t.toLowerCase().startsWith(q) ? 3 : 0) + (x.t.toLowerCase().includes(q) ? 1 : 0) + ({ Pages: 2, Actions: 1.5, Cards: 1.2, Accounts: 1.2, Budgets: 1.1, Goals: 1.1 }[x.g] || 0);
      scored.push([score, x]);
    }
    const order = ['Pages', 'Actions', 'Cards', 'Accounts', 'Budgets', 'Goals', 'Recurring', 'Holdings', 'Ask chats', 'Transactions'];
    const byG = {};
    for (const [s, x] of scored.sort((a, b) => b[0] - a[0] || String(b[1].date || '').localeCompare(String(a[1].date || '')))) { const l = (byG[x.g] ||= []); if (l.length < (x.g === 'Transactions' ? 8 : 5)) l.push(x); }
    const res = order.flatMap(g => byG[g] || []);
    res.push({ g: 'Ask', t: `Ask: “${q}”`, go: () => { window.AskPanel?.open(); window.AskPanel?.send(q); } });
    return res;
  }
  function draw() {
    const ul = wrap.querySelector('ul');
    let last = null;
    ul.innerHTML = items.map((x, i) => { const head = x.g !== last ? `<li class="g" role="presentation">${esc(x.g)}</li>` : ''; last = x.g;
      return `${head}<li class="i" role="option" id="ck-${i}" data-i="${i}" aria-selected="${i === sel}"><span class="t">${esc(x.t)}</span>${x.s ? `<span class="s">${esc(x.s)}</span>` : ''}</li>`; }).join('');
    wrap.querySelector('input').setAttribute('aria-activedescendant', 'ck-' + sel);
    ul.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  function run(i) { const x = items[i]; if (!x) return; close(); x.go(); }
  function open() {
    if (wrap) return;
    wrap = document.createElement('div'); wrap.className = 'ck-wrap';
    wrap.innerHTML = `<div class="ck" role="dialog" aria-modal="true" aria-label="Search"><input type="search" placeholder="Search accounts, transactions, budgets, or ask a question" role="combobox" aria-expanded="true" aria-controls="ck-list" autocomplete="off">
      <ul id="ck-list" role="listbox"></ul><div class="foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>esc</kbd> close</span></div></div>`;
    document.body.appendChild(wrap);
    const input = wrap.querySelector('input');
    const refresh = () => { items = search(input.value); sel = 0; draw(); };
    input.addEventListener('input', refresh);
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); run(sel); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    wrap.addEventListener('click', e => { if (e.target === wrap) return close(); const li = e.target.closest('li.i'); if (li) run(+li.dataset.i); });
    refresh(); input.focus();
    // Transactions arrive with the Spending data; load it in the background the first time.
    if (!txLoaded && window.SpendingTab && !window.SpendingTab.data) { txLoaded = true; window.SpendingTab.load().then(() => { if (wrap) refresh(); }).catch(() => {}); }
  }
  function close() { wrap?.remove(); wrap = null; }
  document.addEventListener('keydown', e => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); wrap ? close() : open(); }
    else if (e.key === '/' && !typing && !wrap && !document.querySelector('.modal-wrap')) { e.preventDefault(); open(); }
  });
  // Header button
  const anchor = document.getElementById('privacy-btn');
  if (anchor) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'icon-btn ck-btn'; b.title = 'Search (⌘K)'; b.setAttribute('aria-label', 'Search');
    b.innerHTML = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><span class="lbl">Search</span><kbd>⌘K</kbd>';
    b.onclick = open; anchor.parentNode.insertBefore(b, anchor);
  }
  window.CommandK = { open, close };
})();
