/* Investments additions for money.dionshields.com: an allocation treemap across every brokerage and retirement
 * account (by holding, by asset type, or by account), plus manual holdings and other assets for things Plaid can't
 * see (a 529 at an unsupported provider, crypto, a car, home equity). Manual entries are saved in the benefits-api
 * state document under `manual_assets`. Wraps renderInvestments() so it redraws with the tab.
 */
(() => {
  'use strict';
  if (window.__investExtras) return;
  window.__investExtras = true;
  const S = () => window.BenefitsState;
  const CSS = `
  #inv-alloc{margin-top:20px} #inv-alloc .ia-body{padding:12px 14px 14px} #inv-alloc .panel-title{align-items:center}
  .tm{position:relative;width:100%;height:300px;border-radius:12px;overflow:hidden;background:var(--track)}
  .tm div{position:absolute;box-sizing:border-box;border:2px solid var(--panel);border-radius:8px;padding:6px 8px;color:#fff;overflow:hidden;font-size:12.5px;line-height:1.25}
  .tm div b{display:block;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis} .tm div span{opacity:.9;font-variant-numeric:tabular-nums}
  .ma-row{display:grid;grid-template-columns:1fr auto auto;gap:10px;align-items:center;padding:9px 0;border-top:1px solid var(--line);cursor:pointer}
  .ma-row:first-child{border-top:0} .ma-row .k{font-size:12.5px;color:var(--muted)}
  @media (max-width:640px){.tm{height:240px}}`;
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

  let mode = 'holding', manual = [];
  const PALETTE = ['#2f5bea', '#1f7a5a', '#3b82c4', '#2e9e6b', '#4a6fd8', '#16815f', '#5a8fd6', '#3aa877', '#274bb8', '#0f6b4b', '#6c9ae0', '#52b788'];
  const assetType = h => {
    if (h.is_cash_equivalent) return 'Cash';
    const t = String(h.type || h.security_type || '').toLowerCase();
    if (/crypto/.test(t)) return 'Crypto'; if (/fixed|bond/.test(t)) return 'Bonds'; if (/etf/.test(t)) return 'ETFs'; if (/mutual/.test(t)) return 'Mutual funds'; if (/equity|stock/.test(t)) return 'Stocks';
    const n = `${h.name || ''}`;
    if (/bond|treasury|income fund|fixed/i.test(n)) return 'Bonds';
    if (/target|retirement 20\d\d|lifecycle/i.test(n)) return 'Target-date funds';
    if (/\betf\b|index|fund|trust|portfolio/i.test(n)) return 'Funds';
    return h.ticker_symbol ? 'Stocks' : 'Other';
  };
  // Squarified treemap (Bruls et al.) into a W x H box; returns [{item, x, y, w, h}].
  function squarify(items, W, H) {
    const total = items.reduce((s, i) => s + i.v, 0); if (!total) return [];
    const scaleF = W * H / total;
    const rest = items.map(i => ({ ...i, a: i.v * scaleF })).sort((a, b) => b.a - a.a);
    const out = []; let x = 0, y = 0, w = W, h = H;
    const worst = (row, side) => { const s = row.reduce((t, r) => t + r.a, 0); const mx = Math.max(...row.map(r => r.a)), mn = Math.min(...row.map(r => r.a)); return Math.max(side * side * mx / (s * s), s * s / (side * side * mn)); };
    while (rest.length) {
      const side = Math.min(w, h); const row = [rest.shift()];
      while (rest.length && worst([...row, rest[0]], side) <= worst(row, side)) row.push(rest.shift());
      const s = row.reduce((t, r) => t + r.a, 0);
      if (w >= h) { const cw = s / h; let cy = y; for (const r of row) { const rh = r.a / cw; out.push({ ...r, x, y: cy, w: cw, h: rh }); cy += rh; } x += cw; w -= cw; }
      else { const rh = s / w; let cx = x; for (const r of row) { const cw2 = r.a / rh; out.push({ ...r, x: cx, y, w: cw2, h: rh }); cx += cw2; } y += rh; h -= rh; }
    }
    return out;
  }
  function groups() {
    const hs = (acctData?.holdings || []).filter(h => (h.value || 0) > 0);
    const m = manual.filter(a => a.kind === 'holding');
    const all = [...hs.map(h => ({ name: h.ticker_symbol || h.name || 'Holding', sub: h.name, v: h.value, type: assetType(h), acct: h.account_id })),
      ...m.map(a => ({ name: a.ticker || a.name, sub: a.name, v: +a.value || 0, type: a.type || 'Other', acct: 'manual' }))];
    const by = {};
    const key = x => mode === 'type' ? x.type : mode === 'account' ? x.acct : x.name;
    for (const x of all) { const k = key(x); (by[k] ||= { name: k, v: 0, n: 0, sub: x.sub }); by[k].v += x.v; by[k].n++; }
    const accName = id => { if (id === 'manual') return 'Added by hand'; const a = acctData.accounts.find(x => x.account_id === id); return a ? acctName(a) : 'Account'; };
    let list = Object.values(by).map(g => ({ ...g, label: mode === 'account' ? accName(g.name) : g.name })).sort((a, b) => b.v - a.v);
    if (list.length > 24) { const tail = list.slice(23); list = [...list.slice(0, 23), { label: `${tail.length} more`, name: 'more', v: tail.reduce((s, g) => s + g.v, 0), n: tail.length }]; }
    return list;
  }
  function draw() {
    const host = document.getElementById('inv-holdings-panel'); if (!host || !acctData) return;
    let box = document.getElementById('inv-alloc');
    if (!box) { box = document.createElement('div'); box.id = 'inv-alloc'; box.className = 'panel'; host.parentNode.insertBefore(box, host); wire(box); }
    const list = groups(); const total = list.reduce((s, g) => s + g.v, 0);
    const W = 1000, H = 300;
    const tiles = squarify(list, W, H);
    const others = manual.filter(a => a.kind === 'asset');
    const otherTotal = others.reduce((s, a) => s + (+a.value || 0), 0);
    box.innerHTML = `<div class="panel-title"><span>Allocation</span>
        <div class="sp-seg" role="group" aria-label="Group by">${[['holding', 'Holding'], ['type', 'Asset type'], ['account', 'Account']].map(([k, l]) => `<button type="button" data-mode="${k}" aria-pressed="${mode === k}">${l}</button>`).join('')}</div></div>
      <div class="ia-body">${list.length ? `<div class="tm" role="img" aria-label="Allocation by ${mode}">${tiles.map((t, i) => `<div style="left:${t.x / W * 100}%;top:${t.y / H * 100}%;width:${t.w / W * 100}%;height:${t.h / H * 100}%;background:${PALETTE[i % PALETTE.length]}" title="${esc(t.label)}: ${money0(t.v)} (${(t.v / total * 100).toFixed(1)}%)">
          ${t.w > 70 && t.h > 34 ? `<b>${esc(t.label)}</b><span class="num">${(t.v / total * 100).toFixed(1)}%${t.h > 52 ? ' · ' + money0(t.v) : ''}</span>` : ''}</div>`).join('')}</div>` : '<p class="muted">No holdings reported yet.</p>'}
      </div><div class="panel-title" style="border-top:1px solid var(--line)"><span>Added by hand</span><span style="display:flex;gap:6px"><button data-add="holding">+ Holding</button><button data-add="asset">+ Other asset</button></span></div>
      <div class="ia-body">${manual.length ? manual.map(a => `<div class="ma-row" data-ma="${a.id}" role="button" tabindex="0"><div><strong>${esc(a.ticker ? a.ticker + ' · ' : '')}${esc(a.name)}</strong><div class="k">${a.kind === 'holding' ? esc(a.type || 'Holding') + (a.cost_basis ? ' · cost ' + money0(a.cost_basis) : '') : 'Other asset'}${a.updated ? ' · updated ' + fmtDate(a.updated) : ''}</div></div>
          <span class="num ${a.cost_basis ? gainCls((+a.value || 0) - a.cost_basis) : ''}">${a.cost_basis ? signed((+a.value || 0) - a.cost_basis) : ''}</span><span class="num" style="font-weight:600">${money(+a.value || 0)}</span></div>`).join('')
        : '<p class="muted" style="font-size:13px;margin:4px 0">For accounts Plaid can\'t link, crypto, or assets like a car or home equity. Holdings join the allocation above.</p>'}
        ${otherTotal ? `<p class="muted" style="font-size:12.5px;margin:8px 0 0">Other assets total ${money0(otherTotal)}. Investments plus these: <strong class="num">${money0(total + otherTotal)}</strong>.</p>` : ''}</div>`;
  }
  function edit(a, kind) {
    const isNew = !a; a = a || { id: Math.random().toString(36).slice(2, 10), kind, name: '', value: null };
    const w = modal(`<h3>${isNew ? (a.kind === 'holding' ? 'Add a holding' : 'Add an asset') : 'Edit'}</h3><div class="sp-form">
      ${a.kind === 'holding' ? `<label>Ticker <input id="ma-t" value="${esc(a.ticker || '')}" placeholder="e.g. VTI"></label>` : ''}
      <label class="${a.kind === 'holding' ? '' : 'full'}">Name <input id="ma-n" value="${esc(a.name)}" placeholder="${a.kind === 'holding' ? 'Vanguard Total Stock Market ETF' : 'Home equity'}"></label>
      <label>Current value <input id="ma-v" inputmode="decimal" value="${a.value ?? ''}"></label>
      ${a.kind === 'holding' ? `<label>Cost basis <input id="ma-c" inputmode="decimal" value="${a.cost_basis ?? ''}" placeholder="optional"></label>
        <label class="full">Type <select id="ma-ty">${['Stocks', 'ETFs', 'Funds', 'Mutual funds', 'Bonds', 'Crypto', 'Cash', 'Other'].map(t => `<option ${a.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` : ''}
    </div><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">${isNew ? '' : '<button class="danger" data-del>Delete</button>'}<button data-close>Cancel</button><button class="primary" data-save>Save</button></div>`);
    const num = id => { const v = w.querySelector(id)?.value.replace(/[$,\s]/g, ''); return v ? Number(v) : null; };
    w.querySelector('[data-save]').onclick = async () => {
      const name = w.querySelector('#ma-n').value.trim(), value = num('#ma-v');
      if (!name || !(value >= 0)) return toast('Enter a name and a value.', { type: 'error' });
      const out = { ...a, name, value, updated: new Date().toISOString().slice(0, 10) };
      if (a.kind === 'holding') { out.ticker = w.querySelector('#ma-t').value.trim().toUpperCase() || null; out.cost_basis = num('#ma-c'); out.type = w.querySelector('#ma-ty').value; }
      await S().patch(s => { s.manual_assets = [...(s.manual_assets || []).filter(x => x.id !== a.id), out]; manual = s.manual_assets; });
      w.close(); draw();
    };
    w.querySelector('[data-del]')?.addEventListener('click', async () => { await S().patch(s => { s.manual_assets = (s.manual_assets || []).filter(x => x.id !== a.id); manual = s.manual_assets; }); w.close(); draw(); });
  }
  function wire(box) {
    box.addEventListener('click', e => {
      const m = e.target.closest('[data-mode]'); if (m) { mode = m.dataset.mode; return draw(); }
      const ad = e.target.closest('[data-add]'); if (ad) return edit(null, ad.dataset.add);
      const r = e.target.closest('[data-ma]'); if (r) edit(manual.find(x => x.id === r.dataset.ma));
    });
    box.addEventListener('keydown', e => { const r = e.target.closest('[data-ma]'); if (r && e.key === 'Enter') r.click(); });
  }
  const orig = window.renderInvestments;
  if (typeof orig === 'function') {
    window.renderInvestments = function () {
      const r = orig.apply(this, arguments);
      try { draw(); } catch (e) { console.warn('allocation', e); }
      S()?.get().then(s => { manual = s.manual_assets || []; draw(); }).catch(() => {});
      return r;
    };
  }
})();
