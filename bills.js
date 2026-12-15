/* Bill negotiation assistant for money.dionshields.com (Recurring tab).
 * "Lower this bill" on a recurring charge -> Claude researches current provider and competitor pricing
 * (n8n POST /webhook/money-ai/negotiate, web search) and returns a case: target price, leverage, script,
 * opening message. Cases and outcomes are saved in the benefits state under `bills`, keyed by the recurring item key.
 */
(() => {
  'use strict';
  if (window.__billsAssistant) return;
  window.__billsAssistant = true;

  const API = 'https://n8n.accel-ar-ate.io/webhook/money-ai/negotiate';
  const ZIP_KEY = 'billsZip';
  const STATUS = { new: ['Case ready', 'accent'], contacted: ['Contacted', 'warn'], lowered: ['Lowered', 'good'], nochange: ['No change', ''], cancelled: ['Cancelled', 'good'], switched: ['Switched', 'good'] };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => (n == null || isNaN(n)) ? '' : '$' + Math.round(+n).toLocaleString('en-US');
  const money2 = n => (n == null || isNaN(n)) ? '' : '$' + (+n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const S = () => window.BenefitsState;
  const yearlySaved = b => {
    if (b.status === 'cancelled') return (b.old_monthly || 0) * 12;
    if (['lowered', 'switched'].includes(b.status) && b.new_monthly != null) return Math.max(0, (b.old_monthly - b.new_monthly) * 12);
    return 0;
  };
  // Mortgage, loans and rent rarely negotiate this way.
  const eligible = r => !/LOAN_PAYMENTS|TRANSFER|BANK_FEES/i.test(r.category || '') && !/mortgage|loan|\brent\b|zillow|apartments\.com|bilt|property|hoa\b|tuition|irs\b|tax|interest charge/i.test(r.merchant || '');

  const CSS = `
  .bl-wrap{display:flex;flex-direction:column;gap:12px}
  .bl-wrap h3{margin:0;font-size:18px} .bl-wrap h4{margin:6px 0 0;font-size:12.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
  .bl-sub{color:var(--muted);font-size:12.5px}
  .bl-form{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .bl-form label{display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--muted)}
  .bl-form .full{grid-column:1/-1}
  .bl-form input,.bl-form select,.bl-form textarea,.bl-out select,.bl-out input{font:inherit;font-size:14px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--panel);color:var(--text)}
  .bl-form textarea{resize:vertical;min-height:60px}
  .bl-facts{display:flex;flex-wrap:wrap;gap:6px} .bl-facts span{background:var(--track);border-radius:999px;padding:3px 10px;font-size:12.5px}
  .bl-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
  .bl-tile{background:color-mix(in srgb,var(--accent) 6%,var(--panel));border-radius:12px;padding:10px 12px}
  .bl-tile .v{font-size:20px;font-weight:700;font-variant-numeric:tabular-nums} .bl-tile .l{font-size:12px;color:var(--muted)}
  .bl-tile.good .v{color:var(--good)}
  .bl-list{margin:0;padding-left:20px;line-height:1.55;font-size:14px} .bl-list li{margin:3px 0}
  .bl-offer{border:1px solid var(--line);border-radius:10px;padding:8px 12px;font-size:13.5px;display:flex;justify-content:space-between;gap:10px}
  .bl-offer b{display:block} .bl-offer .p{font-weight:700;white-space:nowrap}
  .bl-msg{position:relative;background:var(--bg);border:1px solid var(--line);border-radius:12px;padding:12px 76px 12px 14px;font-size:14px;line-height:1.5;white-space:pre-wrap}
  .bl-copy{position:absolute;top:8px;right:8px;font-size:12px;padding:3px 10px}
  .bl-out{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;border-top:1px solid var(--line);padding-top:12px}
  .bl-out label{display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--muted)}
  .bl-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .bl-load{display:flex;flex-direction:column;align-items:center;gap:12px;padding:30px 10px;text-align:center;color:var(--muted)}
  .bl-spin{width:30px;height:30px;border:3px solid var(--track);border-top-color:var(--accent);border-radius:50%;animation:blspin 1s linear infinite}
  @keyframes blspin{to{transform:rotate(360deg)}}
  .bl-src a{color:var(--accent);font-size:12.5px;word-break:break-all}
  .bl-badge{font-size:11.5px;padding:2px 8px;border-radius:999px;background:var(--track);color:var(--muted);white-space:nowrap;font-weight:550}
  .bl-badge.good{color:var(--good);background:color-mix(in srgb,var(--good) 12%,transparent)} .bl-badge.warn{color:var(--warn);background:color-mix(in srgb,var(--warn) 13%,transparent)} .bl-badge.accent{color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}
  #rec-bills .bl-row{display:flex;gap:12px;align-items:center;padding:10px 14px;border-top:1px solid var(--line);cursor:pointer}
  #rec-bills .bl-row:hover{background:color-mix(in srgb,var(--accent) 4%,transparent)}
  #rec-bills .bl-row .m{flex:1;min-width:0} #rec-bills .bl-row .m b{display:block}
  .rec-neg{margin-top:8px;font-size:13px;padding:5px 12px}
  @media (max-width:640px){.bl-form{grid-template-columns:1fr}.bl-tiles{grid-template-columns:1fr 1fr}}`;
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

  function dialog(html) {
    if (typeof window.modal === 'function') { const w = window.modal(`<div class="bl-wrap">${html}</div>`); w.querySelector('.modal')?.classList.add('wide'); return w; }
    const wrap = document.createElement('div'); wrap.className = 'modal-wrap';
    wrap.innerHTML = `<div class="modal wide" role="dialog" aria-modal="true"><div class="bl-wrap">${html}</div></div>`;
    wrap.close = () => wrap.remove(); wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('[data-close]')) wrap.close(); });
    document.body.appendChild(wrap); return wrap;
  }
  const facts = r => `<div class="bl-facts"><span>${money2(r.typical_amount)} ${esc(r.cadence || '')}</span><span>${money2(r.monthly_cost)}/mo</span>${r.price_change ? `<span>${r.price_change > 0 ? 'Up' : 'Down'} ${money2(Math.abs(r.price_change))} since ${esc(r.changed_on || '')}</span>` : ''}${r.first_date ? `<span>Paying since ${esc(r.first_date)}</span>` : ''}</div>`;

  async function open(r) {
    const all = (await S().get()).bills || {};
    const saved = all[r.key];
    if (saved && saved.case) return showCase(r, saved);
    askDetails(r, saved);
  }

  function askDetails(r, saved) {
    const d = saved?.details || {};
    const zip = d.zip || (localStorage.getItem(ZIP_KEY) || '');
    const w = dialog(`<div><h3>Lower ${esc(r.merchant)}</h3><div class="bl-sub">Claude looks up current promo and competitor prices, then writes your case and script.</div></div>
      ${facts(r)}
      <form class="bl-form">
        <label>Service ZIP code<input name="zip" inputmode="numeric" maxlength="10" value="${esc(zip)}" placeholder="for local competitor prices"></label>
        <label>Goal<select name="goal"><option value="lower">Lower the price</option><option value="switch">Find a cheaper provider</option><option value="cancel">Cancel cleanly</option></select></label>
        <label class="full">Plan details<input name="plan" value="${esc(d.plan || '')}" placeholder="e.g. 1 Gig internet, no TV, own modem / 3 phone lines, unlimited"></label>
        <label>Years as a customer<input name="years" value="${esc(d.years || '')}" placeholder="optional"></label>
        <label>Contract or promo<input name="contract" value="${esc(d.contract || '')}" placeholder="e.g. promo ended in Sept"></label>
        <label class="full">Anything else<textarea name="notes" placeholder="optional: outages, offers you've seen, what you can live without">${esc(d.notes || '')}</textarea></label>
      </form>
      <div class="bl-actions"><span class="bl-sub" style="flex:1">Takes 30 to 90 seconds. Uses a few cents of your Anthropic API credit.</span><button type="button" data-close>Cancel</button><button type="button" class="primary" data-go>Build my case</button></div>`);
    if (d.goal) w.querySelector('[name=goal]').value = d.goal;
    w.querySelector('[data-go]').onclick = async () => {
      const details = Object.fromEntries(new FormData(w.querySelector('form')));
      if (details.zip) localStorage.setItem(ZIP_KEY, details.zip.trim());
      w.querySelector('.bl-wrap').innerHTML = `<div class="bl-load"><div class="bl-spin"></div><div><strong>Researching ${esc(r.merchant)}…</strong><br>Checking current prices, promos and competitors${details.zip ? ' near ' + esc(details.zip) : ''}.</div></div>`;
      try {
        const auth = window.dashboardAuth ? await window.dashboardAuth.authHeader() : {};
        const bill = { merchant: r.merchant, category: r.category, amount: r.typical_amount, cadence: r.cadence, monthly: r.monthly_cost, history: r.history, price_change: r.price_change, prev_amount: r.prev_amount, last_amount: r.last_amount, changed_on: r.changed_on, first_date: r.first_date };
        const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify({ bill, details }) });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.case) throw new Error(body.message || `HTTP ${res.status}`);
        const rec = { merchant: r.merchant, old_monthly: r.monthly_cost, details, case: body.case, sources: body.sources || [], searched: body.searched, created: body.created, status: 'new', updated: new Date().toISOString() };
        await S().patch(s => { s.bills = { ...(s.bills || {}), [r.key]: rec }; });
        w.close(); showCase(r, rec); renderPanel();
      } catch (e) {
        w.querySelector('.bl-wrap').innerHTML = `<h3>Couldn't build the case</h3><p class="bl-sub">${esc(e.message)}. Try again in a minute.</p><div class="bl-actions"><span style="flex:1"></span><button type="button" data-close>Close</button></div>`;
      }
    };
  }

  function showCase(r, b) {
    const c = b.case || {};
    const L = a => Array.isArray(a) && a.length ? a : null;
    const offer = o => `<div class="bl-offer"><div><b>${esc(o.provider || o.offer)}</b>${o.provider ? esc(o.offer || '') : ''}${o.terms ? `<div class="bl-sub">${esc(o.terms)}</div>` : ''}${o.url ? `<div class="bl-src"><a href="${esc(o.url)}" target="_blank" rel="noopener noreferrer">${esc(o.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60))}</a></div>` : ''}</div>${o.monthly != null ? `<div class="p num">${money2(o.monthly)}/mo</div>` : ''}</div>`;
    const w = dialog(`<div><h3>${esc(b.merchant || r.merchant)}: your case</h3><div class="bl-sub">Built ${esc((b.created || '').slice(0, 10))}${b.searched === false ? ' · <span style="color:var(--warn)">web search unavailable, prices are approximate</span>' : ''}${c.confidence ? ' · confidence ' + esc(c.confidence) : ''}</div></div>
      ${c.parse_error ? `<p class="bl-sub" style="color:var(--warn)">The research came back in an unexpected format. Here's the raw text; try Rebuild case.</p><div class="bl-msg" style="padding-right:14px;max-height:300px;overflow:auto">${esc(c.summary)}</div>` : c.summary ? `<p style="margin:0;font-size:14.5px;line-height:1.5">${esc(c.summary)}</p>` : ''}
      <div class="bl-tiles">
        <div class="bl-tile"><div class="v num">${money2(b.old_monthly)}</div><div class="l">You pay per month</div></div>
        <div class="bl-tile good"><div class="v num">${c.target_monthly != null ? money2(c.target_monthly) : '?'}</div><div class="l">Ask for${c.walk_away_monthly != null ? ` · accept up to ${money2(c.walk_away_monthly)}` : ''}</div></div>
        <div class="bl-tile good"><div class="v num">${c.estimated_yearly_savings != null ? money(c.estimated_yearly_savings) : '?'}</div><div class="l">Possible savings a year</div></div>
      </div>
      ${c.best_channel ? `<div><h4>Who to contact</h4><p style="margin:4px 0 0;font-size:14px">${esc(c.best_channel)}</p></div>` : ''}
      ${L(c.leverage) ? `<div><h4>Your leverage</h4><ul class="bl-list">${c.leverage.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      ${L(c.opening_message ? [1] : null) ? `<div><h4>Opening message for chat or email</h4><div class="bl-msg">${esc(c.opening_message)}<button type="button" class="ghost bl-copy" data-copy>Copy</button></div></div>` : ''}
      ${L(c.script) ? `<div><h4>What to say</h4><ol class="bl-list">${c.script.map(x => `<li>${esc(x)}</li>`).join('')}</ol></div>` : ''}
      ${L(c.competitor_offers) ? `<div><h4>Competitor prices</h4><div style="display:flex;flex-direction:column;gap:6px">${c.competitor_offers.map(offer).join('')}</div></div>` : ''}
      ${L(c.provider_promos) ? `<div><h4>${esc(r.merchant)} promos</h4><div style="display:flex;flex-direction:column;gap:6px">${c.provider_promos.map(offer).join('')}</div></div>` : ''}
      ${L(c.fallbacks) ? `<div><h4>If they won't budge</h4><ul class="bl-list">${c.fallbacks.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      ${L(c.watch_out) ? `<div><h4>Before you agree</h4><ul class="bl-list">${c.watch_out.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      ${L(b.sources) ? `<details><summary class="bl-sub" style="cursor:pointer">${b.sources.length} sources</summary><div class="bl-src" style="display:flex;flex-direction:column;gap:3px;margin-top:6px">${b.sources.map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a>`).join('')}</div></details>` : ''}
      <div class="bl-out">
        <label>Outcome<select name="status">${Object.entries(STATUS).map(([k, [t]]) => `<option value="${k}" ${b.status === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>New monthly price<input name="price" type="number" min="0" step="0.01" value="${b.new_monthly ?? ''}" placeholder="$" style="width:130px"></label>
        <span style="flex:1"></span>
        <button type="button" class="ghost" data-redo>Rebuild case</button><button type="button" class="ghost" data-del>Delete</button><button type="button" class="primary" data-save>Save</button>
      </div>`);
    w.querySelector('[data-copy]')?.addEventListener('click', e => { navigator.clipboard?.writeText(c.opening_message || ''); e.currentTarget.textContent = 'Copied'; });
    w.querySelector('[data-save]').onclick = async () => {
      const status = w.querySelector('[name=status]').value, p = w.querySelector('[name=price]').value;
      await S().patch(s => { const x = s.bills?.[r.key]; if (x) { x.status = status; x.new_monthly = p === '' ? null : +p; x.updated = new Date().toISOString(); } });
      w.close(); renderPanel(); window.toast?.('Saved');
    };
    w.querySelector('[data-redo]').onclick = () => { w.close(); askDetails(r, b); };
    w.querySelector('[data-del]').onclick = async () => { await S().patch(s => { if (s.bills) delete s.bills[r.key]; }); w.close(); renderPanel(); };
  }

  // Summary panel above the Recurring table.
  async function renderPanel() {
    const box = document.getElementById('rec-bills');
    if (!box || !S()) return;
    let bills;
    try { bills = (await S().get()).bills || {}; } catch { return; }
    const list = Object.entries(bills).filter(([, b]) => b && b.case);
    if (!list.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
    const saved = list.reduce((s, [, b]) => s + yearlySaved(b), 0);
    box.style.display = '';
    box.innerHTML = `<div class="panel-title"><span>Bill negotiations</span><span class="bl-sub">${saved > 0 ? `Saving <strong class="num" style="color:var(--good)">${money(saved)}/yr</strong>` : 'Track the outcome on each case'}</span></div>
      ${list.sort((a, b) => (b[1].updated || '').localeCompare(a[1].updated || '')).map(([k, b]) => { const [t, cls] = STATUS[b.status] || STATUS.new; const y = yearlySaved(b);
        return `<div class="bl-row" data-bill="${esc(k)}" tabindex="0" role="button"><div class="m"><b>${esc(b.merchant)}</b><span class="bl-sub">${money2(b.old_monthly)}/mo${b.new_monthly != null ? ` → ${money2(b.new_monthly)}/mo` : b.case.target_monthly != null ? ` · target ${money2(b.case.target_monthly)}` : ''}</span></div>${y ? `<span class="num" style="color:var(--good);font-weight:600">${money(y)}/yr</span>` : ''}<span class="bl-badge ${cls}">${t}</span></div>`; }).join('')}`;
    box.querySelectorAll('[data-bill]').forEach(el => {
      const go = () => { const r = (window.recData?.items || []).find(x => x.key === el.dataset.bill) || { key: el.dataset.bill, merchant: bills[el.dataset.bill].merchant, monthly_cost: bills[el.dataset.bill].old_monthly }; showCase(r, bills[el.dataset.bill]); };
      el.onclick = go; el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
    });
  }

  window.Bills = { open, renderPanel, eligible };
})();
