/* Subscription & bill calendar for the Recurring tab (money.dionshields.com).
 * Projects each active recurring charge (next_date stepped by interval_days) onto a month grid, with the
 * month's total and a list for the selected day. Wraps renderRecurring() so it redraws with the table.
 */
(() => {
  'use strict';
  if (window.__recCalendar) return;
  window.__recCalendar = true;

  const CSS = `
  #rec-cal{margin-bottom:16px;padding:12px 14px 14px}
  .rc-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap}
  .rc-head h3{margin:0;font-size:15px}
  .rc-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}
  .rc-dow{font-size:11px;color:var(--muted);text-align:center;font-weight:600;padding-bottom:2px}
  .rc-day{min-height:64px;border:1px solid var(--line);border-radius:10px;padding:4px 5px;display:flex;flex-direction:column;gap:2px;background:var(--panel);cursor:pointer;text-align:left;font:inherit;color:inherit}
  .rc-day.out{opacity:.35;cursor:default} .rc-day.today{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
  .rc-day.sel{background:color-mix(in srgb,var(--accent) 8%,var(--panel))}
  .rc-day .d{font-size:11.5px;font-weight:600;color:var(--muted)}
  .rc-day .c{font-size:11px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .rc-day .tot{margin-top:auto;font-size:11.5px;font-weight:650;font-variant-numeric:tabular-nums}
  .rc-list{margin-top:12px;border-top:1px solid var(--line);padding-top:10px;font-size:13.5px}
  .rc-list div{display:flex;justify-content:space-between;gap:10px;padding:4px 0}
  .rc-up{color:var(--bad);font-size:11.5px;font-weight:600}
  @media (max-width:640px){.rc-day{min-height:46px;padding:3px}.rc-day .c{display:none}.rc-day .tot{font-size:10.5px}}`;
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

  let off = 0, selDay = null;
  const pad = n => String(n).padStart(2, '0');
  const isoD = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  function occurrences(items, start, end) {
    const out = [];
    for (const r of items) {
      if (r.status !== 'active' || r.hidden || !r.next_date) continue;
      const step = Math.max(1, Math.round(r.interval_days || 30));
      const monthly = step >= 27 && step <= 33, yearly = step >= 350;
      let d = toDate(r.next_date);
      const stepBy = (x, dir) => { const n = new Date(x); if (monthly) n.setMonth(n.getMonth() + dir); else if (yearly) n.setFullYear(n.getFullYear() + dir); else n.setDate(n.getDate() + dir * step); return n; };
      // walk back to just before the window, then forward through it
      let guard = 0; while (d > start && guard++ < 400) d = stepBy(d, -1);
      guard = 0; while (d <= end && guard++ < 400) { if (d >= start) out.push({ r, date: isoD(d), amount: r.typical_amount || r.last_amount || 0 }); d = stepBy(d, 1); }
    }
    return out;
  }

  function draw() {
    const items = window.recData?.items; const host = document.getElementById('rec-panel');
    if (!items || !host) return;
    let box = document.getElementById('rec-cal');
    if (!box) { box = document.createElement('div'); box.id = 'rec-cal'; box.className = 'panel'; host.parentNode.insertBefore(box, host); wire(box); }
    const now = new Date(); const first = new Date(now.getFullYear(), now.getMonth() + off, 1); const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    const occ = occurrences(items, first, last);
    const byDay = {}; for (const o of occ) (byDay[o.date] ||= []).push(o);
    const total = occ.reduce((s, o) => s + o.amount, 0);
    const today = isoD(now);
    const lead = (first.getDay() + 6) % 7; // Monday first
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push('<div class="rc-day out" aria-hidden="true"></div>');
    for (let d = 1; d <= last.getDate(); d++) {
      const k = `${first.getFullYear()}-${pad(first.getMonth() + 1)}-${pad(d)}`; const os = byDay[k] || [];
      const t = os.reduce((s, o) => s + o.amount, 0);
      cells.push(`<button type="button" class="rc-day ${k === today ? 'today' : ''} ${k === selDay ? 'sel' : ''}" data-day="${k}" aria-label="${fmtDate(k)}: ${os.length ? os.length + ' charges, ' + money0(t) : 'no charges'}">
        <span class="d">${d}</span>${os.slice(0, 2).map(o => `<span class="c">${esc(o.r.merchant || 'Charge')}</span>`).join('')}${os.length > 2 ? `<span class="c muted">+${os.length - 2} more</span>` : ''}
        ${os.length ? `<span class="tot">${money0(t)}</span>` : ''}</button>`);
    }
    const sel = selDay && byDay[selDay] ? byDay[selDay] : null;
    const upcoming = off === 0 ? occ.filter(o => o.date >= today) : occ;
    box.innerHTML = `<div class="rc-head"><h3>Calendar</h3>
      <div style="display:flex;gap:6px;align-items:center"><button class="sp-arrow" data-m="-1" aria-label="Previous month">‹</button>
        <strong style="min-width:130px;text-align:center">${first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</strong>
        <button class="sp-arrow" data-m="1" aria-label="Next month">›</button></div>
      <span class="muted num" style="font-size:13px">${money0(total)} this month · ${occ.length} charges${off === 0 ? ` · ${money0(upcoming.reduce((s, o) => s + o.amount, 0))} still to come` : ''}</span></div>
      <div class="rc-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="rc-dow">${d}</div>`).join('')}${cells.join('')}</div>
      ${sel ? `<div class="rc-list"><strong>${toDate(selDay).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</strong>${sel.map(o => `<div><span>${esc(o.r.merchant || 'Charge')} <span class="muted">· ${esc(o.r.cadence || '')}</span>${o.r.price_change > 0 ? ' <span class="rc-up">price up</span>' : ''}</span><span class="num">${money(o.amount)}</span></div>`).join('')}</div>` : ''}`;
  }
  function wire(box) {
    box.addEventListener('click', e => {
      const m = e.target.closest('[data-m]'); if (m) { off += +m.dataset.m; selDay = null; return draw(); }
      const d = e.target.closest('[data-day]'); if (d) { selDay = selDay === d.dataset.day ? null : d.dataset.day; draw(); }
    });
  }
  const orig = window.renderRecurring;
  if (typeof orig === 'function') {
    window.renderRecurring = function () { const r = orig.apply(this, arguments); try { draw(); } catch (e) { console.warn('calendar', e); } return r; };
    if (window.recData) draw();
  }
})();
