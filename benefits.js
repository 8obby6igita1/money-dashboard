/* Card Benefits tab for money.dionshields.com (modeled on the Kudos Benefits Tracker)
 * The tab and section#v-benefits live in index.html; the page's router calls BenefitsTab.show().
 * Data: the existing cards-api (cards + transactions) and /benefits-catalog.json.
 * State (enrollment, check-offs, amounts, offers, welcome bonuses): benefits-api on n8n, with localStorage fallback.
 * Uses index.html globals when present: cardArt(), modal(), toast().
 */
(() => {
  'use strict';
  if (window.__benefitsTab) return;
  window.__benefitsTab = true;

  const CARDS_API = 'https://n8n.accel-ar-ate.io/webhook/cards-api';
  const BENEFITS_API = 'https://n8n.accel-ar-ate.io/webhook/benefits-api';
  const CATALOG_URL = '/benefits-catalog.json';
  const STATE_KEY = 'benefitsState.v1';
  const VIEW_KEY = 'benefitsView.v2';
  const HISTORY_DAYS = 400;
  const SOON_DAYS = 31;

  // ---------- shared engine (benefits-engine.js) ----------
  const E = window.BenefitsEngine;
  const { money, pad, ymd, today, parse, addDays, daysBetween, re, reLit, text, isFeeOrInterest, isPayment, isPurchase, fmtDate, fmtFull, plural,
    periodFor, periodsInYear, periodValue, CADENCE_TEXT, evalOffer, evalBonus, ownable } = E;
  const measure = (b, card, p, now) => E.measure(b, card, p, now, state);
  const evaluate = (b, card, Y, now) => E.evaluate(b, card, Y, now, state);
  const relevantTo = e => E.relevantTo(e, state);

  // ---------- utils ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 10);

  async function api(url, opts = {}) {
    const auth = window.dashboardAuth ? await window.dashboardAuth.authHeader() : {};
    const res = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', ...auth } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    return ct.includes('json') ? res.json() : res.text();
  }
  const say = (msg, type) => (typeof window.toast === 'function' ? window.toast(msg, { type: type || 'info' }) : null);

  // ---------- state ----------
  const EMPTY = () => ({ enrolled: {}, used: {}, amounts: {}, dismissed: {}, relevant: {}, offers: [], bonuses: {}, portals: [], bills: {} });
  let state = EMPTY();
  try { state = { ...state, ...JSON.parse(localStorage.getItem(STATE_KEY) || '{}') }; } catch { /* private mode */ }
  let serverState = false;
  async function loadState() {
    try {
      const r = await api(BENEFITS_API + '/state');
      if (r && r.state) { state = { ...EMPTY(), ...r.state }; serverState = true; saveLocal(); }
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
  let view = { tab: 'tracker', card: 'all', year: new Date().getFullYear() };
  try { view = { ...view, ...JSON.parse(localStorage.getItem(VIEW_KEY) || '{}'), year: new Date().getFullYear() }; } catch { /* ignore */ }
  const saveView = () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify({ tab: view.tab, card: view.card })); } catch { /* ignore */ } };


  // ---------- classification & earning (engine) ----------
  let classify = () => 'other';
  const { buildClassifier, rateFor, cpd, isCash, rateText } = E;

  // ---------- data ----------
  let model = null;
  async function loadAll() {
    const catalog = window.__BENEFITS_CATALOG || await fetch(CATALOG_URL, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('catalog ' + r.status); return r.json(); });
    const raw = await api(CARDS_API + '/cards');
    const accounts = Array.isArray(raw) ? raw : (raw.cards || raw.data || []);
    const matched = E.matchCards(catalog, accounts);
    const unmatched = accounts.filter(a => !matched.some(m => m.acct === a));
    const cards = await Promise.all(matched.map(async ({ def, acct }) => {
      try {
        const d = await api(`${CARDS_API}/card?id=${encodeURIComponent(acct.account_id)}&days=${HISTORY_DAYS}`);
        return E.prepCard(def, acct, d.transactions);
      } catch { return { ...E.prepCard(def, acct, []), txError: true }; }
    }));
    await loadState();
    model = compute(catalog, cards, unmatched);
    return model;
  }


  function compute(catalog, cards, unmatched) {
    const now = today();
    const Y = view.year;
    classify = buildClassifier(catalog);
    const evals = [];
    for (const c of cards) for (const b of c.benefits) evals.push(evaluate(b, c, Y, now));
    // "today" view for attention, regardless of the year being browsed
    const nowEvals = Y === now.getFullYear() ? evals : cards.flatMap(c => c.benefits.map(b => evaluate(b, c, now.getFullYear(), now)));

    const offers = (state.offers || []).map(o => evalOffer(o, cards, now)).sort((a, b) => (a.status === 'credited') - (b.status === 'credited') || (a.daysLeft ?? 9e9) - (b.daysLeft ?? 9e9));
    const bonuses = Object.entries(state.bonuses || {}).map(([k, bn]) => { const c = cards.find(x => x.key === k); return c ? evalBonus(c, bn, now) : null; }).filter(Boolean);

    const hasDeadline = e => e.daysLeft != null && !e.cur?.p.guessed && e.b.cadence !== 'multiyear';
    const attention = nowEvals.filter(e => e.kind !== 'none' && !e.dismissed && ownable(e) && relevantTo(e) &&
      (['open', 'partial', 'likely'].includes(e.status) || (e.status === 'perk' && e.b.enroll && !e.enrolled)) &&
      !(e.kind === 'threshold' && (e.progress || 0) < 0.6) && (
        (hasDeadline(e) && e.daysLeft <= SOON_DAYS && (e.remaining > 0 || e.b.track?.type === 'manual' || e.b.deadlineMonthDay)) ||
        (e.b.enroll && !e.enrolled))
    ).map(e => {
      let score = 0;
      if (e.daysLeft != null && e.daysLeft <= SOON_DAYS) score += (SOON_DAYS - e.daysLeft) * 3 + Math.min(e.remaining || 0, 300) / 2;
      if (e.b.enroll && !e.enrolled) score += 15 + Math.min(e.b.value || 0, 300) / 10;
      if (e.status === 'likely') score -= 40;
      return { ...e, score };
    }).sort((a, b) => b.score - a.score);
    const offerAttn = offers.filter(x => x.status === 'saved' && x.daysLeft != null && x.daysLeft >= 0 && x.daysLeft <= 10);
    const bonusAttn = bonuses.filter(x => !x.done && x.daysLeft != null && x.daysLeft >= 0);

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

    // per-card value: redeemed credits this year vs fee vs total credit value
    const cardValue = cards.map(c => {
      const es = evals.filter(e => e.card === c && e.periods && !e.dismissed && ownable(e) && e.kind !== 'threshold');
      const tx12 = c.tx.filter(t => t.date >= since && isPurchase(t));
      const rewards = tx12.reduce((s, t) => s + t.amount * cpd(c, classify(t), t.date) / 100, 0);
      const spend = tx12.reduce((s, t) => s + t.amount, 0);
      const redeemed = es.reduce((s, e) => s + e.yearUsed, 0);
      const value = es.reduce((s, e) => s + e.yearValue, 0);
      const renew = c.feeDate ? new Date(c.feeDate.getFullYear() + 1, c.feeDate.getMonth(), c.feeDate.getDate()) : null;
      const open = nowEvals.filter(e => e.card === c && !e.dismissed && ownable(e) && relevantTo(e) && ['open', 'partial'].includes(e.status) && e.remaining > 0 && e.kind === 'credit').length;
      return { card: c, redeemed, value, fee: c.annualFee || 0, rewards, spend, renew, open, net: redeemed + rewards - (c.annualFee || 0) };
    });
    const carry = cards.map(c => ({ card: c, amt: c.tx.filter(t => t.date >= since && t.amount > 0 && /interest|late fee|finance charge/i.test(t.name || '')).reduce((s, t) => s + t.amount, 0) })).filter(x => x.amt > 0.5);
    const openValue = nowEvals.filter(e => ['open', 'partial'].includes(e.status) && ownable(e) && !e.dismissed && relevantTo(e) && e.cur?.p.end && e.kind === 'credit').reduce((s, e) => s + (e.remaining || 0), 0);
    return { catalog, cards, unmatched, evals, attention, offerAttn, bonusAttn, catRows, cardValue, carry, openValue, offers, bonuses, pool, generated: new Date() };
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1])[0]?.[0] || '';

  // ---------- render helpers ----------
  const CAT_LABEL = E.CAT_LABEL;
  const STATUS = { used: ['Used', 'good'], partial: ['Partly used', 'warn'], likely: ['Likely used', 'good'], open: ['Unused', 'bad'], upcoming: ['Upcoming', ''], missed: ['Missed', 'bad'], perk: ['Perk', ''], expired: ['Ended', ''] };
  const badge = st => { const [t, k] = STATUS[st] || [st, '']; return `<span class="bn-badge ${k}">${t}</span>`; };
  const ICONS = {
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>', car: '<path d="M5 16h14M6.5 16l1.3-5.2A2 2 0 0 1 9.7 9h4.6a2 2 0 0 1 1.9 1.8L17.5 16"/><rect x="4" y="13" width="16" height="5" rx="1.5"/><circle cx="8" cy="18.5" r="1.2"/><circle cx="16" cy="18.5" r="1.2"/>',
    plane: '<path d="M10.5 13.5L3 11l1.5-1.5 7.5 1L16.5 6c1-1 2.6-1.1 3.3-.4.7.7.6 2.3-.4 3.3l-4.5 4.5 1 7.5L14.4 22l-2.5-7.5-3.4 3.4.4 2.6-1.5 1.5-1.5-3.5L2.4 18.9 3.9 17.4l2.6.4z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', bag: '<rect x="5" y="8" width="14" height="12" rx="2"/><path d="M9 8V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V8M9 20v1M15 20v1"/>',
    shield: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z"/><path d="M8.8 12l2.2 2.2 4.2-4.4"/>', phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
    med: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z"/><path d="M12 8.5v7M8.5 12h7"/>', left: '<path d="M14.5 6l-6 6 6 6"/>', right: '<path d="M9.5 6l6 6-6 6"/>',
    ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>', plus: '<path d="M12 5v14M5 12h14"/>', search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    gift: '<rect x="4" y="9" width="16" height="11" rx="1.5"/><path d="M12 9v11M4 13h16M12 9c-2.5 0-4.5-1-4.5-2.7S9.6 3.8 12 9c2.4-5.2 4.5-4.4 4.5-2.7S14.5 9 12 9z"/>', tag: '<path d="M3.5 12.5V4.5a1 1 0 0 1 1-1h8l8 8-9 9z"/><circle cx="8.5" cy="8.5" r="1.4"/>',
  };
  const icon = (n, cls = '') => `<svg class="bn-ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`;
  function logo(name, domain, size = 36) {
    const letter = esc((name.replace(/^\$[\d,.]+\s*/, '').match(/[A-Za-z0-9]/) || ['•'])[0].toUpperCase());
    let h = 0; for (const ch of String(domain || name)) h = (h * 31 + ch.charCodeAt(0)) % 360;
    const img = domain ? `<img src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
    return `<span class="bn-logo" style="--s:${size}px;--h:${h}"><span>${letter}</span>${img}</span>`;
  }
  const art = (c, cls = '') => (typeof window.cardArt === 'function' && c.acct ? window.cardArt(c.acct, cls) : `<div class="art ${cls} bn-art-fallback">${esc(c.name)}</div>`);
  function deadlineText(e) {
    if (e.ended) return 'Ended';
    if (e.daysLeft == null) return e.cur?.p.label || '';
    if (e.daysLeft < 0) return 'Ended';
    if (e.daysLeft === 0) return 'Ends today';
    return `${plural(e.daysLeft, 'day')} left`;
  }
  const bar = (pct, cls = '') => `<div class="bn-bar ${cls}" role="presentation"><span style="width:${(Math.max(0, Math.min(1, pct)) * 100).toFixed(1)}%"></span></div>`;
  const isCurYear = () => view.year === today().getFullYear();

  // ---------- render: shell ----------
  function render(m) {
    const root = document.getElementById('v-benefits');
    if (view.card !== 'all' && !m.cards.some(c => c.key === view.card)) view.card = 'all';
    const tabs = [['tracker', 'Benefits tracker'], ['best', 'Best card'], ['offers', 'Offers & bonuses'], ['protect', 'Protections']];
    const offerCount = m.offers.filter(o => o.status === 'saved' || o.status === 'spent').length + m.bonuses.filter(b => !b.done).length;
    root.innerHTML = `
      <div class="view-head"><h2 tabindex="-1">Benefits</h2>
        <span class="bn-sub" title="${serverState ? 'Check-offs are saved to your account' : 'Check-offs are saved only in this browser'}">${serverState ? 'Saved to your account' : 'Saved in this browser only'} · terms checked ${esc(m.catalog.termsCheckedAt)}</span>
        <button type="button" id="bn-remind" class="ghost" title="Push reminders before credits expire">${icon('bell')} Reminders${(state.reminders?.enabled ?? true) ? '' : ' (off)'}</button>
        <button type="button" id="bn-refresh" class="ghost">Recalculate</button></div>
      <nav class="bn-tabs" role="tablist" aria-label="Benefits sections">
        ${tabs.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${view.tab === k}">${l}${k === 'tracker' && m.attention.length ? `<span class="bn-count">${m.attention.length}</span>` : ''}${k === 'offers' && offerCount ? `<span class="bn-count soft">${offerCount}</span>` : ''}</button>`).join('')}
      </nav>
      <div id="bn-body" role="tabpanel">${view.tab === 'best' ? bestHtml(m) : view.tab === 'offers' ? offersHtml(m) : view.tab === 'protect' ? protectHtml(m) : trackerHtml(m)}</div>`;
    root.querySelector('#bn-remind').onclick = reminderDialog;
    root.querySelector('#bn-refresh').onclick = e => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Recalculating…'; show(true); };
    root.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { view.tab = b.dataset.tab; saveView(); rerender(); });
    root.querySelector('#bn-body').addEventListener('click', onBodyClick);
    if (view.tab === 'best') wireBest(m);
    if (view.tab === 'offers') wireOffers(m);
    if (view.tab === 'tracker' && view.card === 'all' && isCurYear()) loadChanges();
  }
  function rerender(recompute = false) {
    if (recompute) model = compute(model.catalog, model.cards, model.unmatched);
    const y = scrollY; render(model); scrollTo(0, y);
  }

  // ---------- tracker ----------
  function pickerHtml(m) {
    const chips = m.cards.filter(c => c.role !== 'mirror').map(c => {
      const v = m.cardValue.find(x => x.card === c);
      return `<button type="button" class="bn-chip" data-card="${esc(c.key)}" aria-pressed="${view.card === c.key}" title="${esc(c.name)}">
        <span class="bn-chip-art">${art(c, 'bn-mini')}</span><span class="bn-chip-name">${esc(shortName(c))}</span>${v?.open ? `<span class="bn-count">${v.open}</span>` : ''}</button>`;
    }).join('');
    return `<div class="bn-picker" role="toolbar" aria-label="Choose a card">
      <button type="button" class="bn-chip all" data-card="all" aria-pressed="${view.card === 'all'}"><span class="bn-chip-all">${icon('tag')}</span><span class="bn-chip-name">All cards</span></button>${chips}</div>`;
  }
  const shortName = c => c.name.replace(/\s*\((Additional card|Citi|U\.S\. Bank)\)/, '').replace(/^Chase /, '').replace(/ Visa$/, '');
  function yearNav() {
    const Y = view.year, cur = today().getFullYear();
    return `<div class="bn-year"><button type="button" class="bn-icon-btn" data-year="${Y - 1}" ${Y <= cur - 1 ? 'disabled' : ''} aria-label="Previous year">${icon('left')}</button>
      <span>${Y === cur ? 'This year' : Y}</span>
      <button type="button" class="bn-icon-btn" data-year="${Y + 1}" ${Y >= cur ? 'disabled' : ''} aria-label="Next year">${icon('right')}</button></div>`;
  }

  function trackerHtml(m) {
    const single = view.card !== 'all' ? m.cards.find(c => c.key === view.card) : null;
    const es = m.evals.filter(e => (!single || e.card === single) && e.kind !== 'none');
    const credits = es.filter(e => ['credit', 'uncapped', 'threshold'].includes(e.kind) && ownable(e) && (!e.dismissed || single) && (relevantTo(e) || single));
    const order = e => (e.dismissed ? 4 : 0) + (['used', 'likely'].includes(e.status) ? 2 : 0) + (e.status === 'upcoming' || e.ended ? 3 : 0);
    credits.sort((a, b) => order(a) - order(b) || (a.daysLeft ?? 9e9) - (b.daysLeft ?? 9e9) || (b.remaining || 0) - (a.remaining || 0));
    const hidden = single ? [] : es.filter(e => e.kind === 'credit' && ownable(e) && (e.dismissed || !relevantTo(e)));
    const perks = es.filter(e => e.kind === 'perk' || e.kind === 'status' || !ownable(e));
    const bonus = m.bonuses.filter(x => !single || x.card === single);
    return `<div class="bn-toolbar">${pickerHtml(m)}${yearNav()}</div>
      ${single ? heroCard(m, single) : heroAll(m)}
      ${bonus.length ? bonus.map(bonusHtml).join('') : single && isCurYear() ? `<button type="button" class="bn-add" data-act="bonus-add" data-card="${esc(single.key)}">${icon('gift')} Track a welcome bonus on this card</button>` : ''}
      ${!single && isCurYear() ? attentionHtml(m) : ''}
      <section class="bn-sec"><div class="bn-sec-head"><h3>${single ? 'Credits' : 'All credits'}</h3><span class="bn-sub">${isCurYear() ? 'Expiring soonest first' : `${view.year}, by period`}</span></div>
        <div class="bn-list">${credits.length ? credits.map(e => creditRow(e, !single)).join('') : '<div class="bn-empty">No credits to track on this card.</div>'}</div>
        ${hidden.length ? `<details class="bn-hidden"><summary>${plural(hidden.length, 'credit')} hidden: not relevant or no matching spend yet</summary><div class="bn-list">${hidden.map(e => creditRow(e, true)).join('')}</div></details>` : ''}
      </section>
      ${perks.length ? `<section class="bn-sec"><div class="bn-sec-head"><h3>Perks &amp; status</h3><span class="bn-sub">Confirm these yourself; they don't show up as statement credits</span></div>
        <div class="bn-list">${perks.map(e => perkRow(e, !single)).join('')}</div></section>` : ''}
      ${single ? cardFoot(single) : feeTable(m)}
      ${!single ? `<div class="bn-panel" id="bn-changes-panel" hidden><div class="bn-sec-head"><h3>Benefit changes</h3><span class="bn-sub">From the weekly terms watch</span></div><div id="bn-changes"></div></div>` : ''}
      ${!single && m.unmatched.length ? `<div class="bn-sub bn-pad">Not in the catalog yet: ${m.unmatched.map(a => esc(`${a.official_name || a.name} ${a.mask}`)).join(', ')}</div>` : ''}`;
  }

  // Kudos-style value meter: redeemed vs annual fee vs total credit value
  function meter(redeemed, fee, value) {
    const max = Math.max(value, fee, redeemed, 1);
    const feePct = fee / max * 100;
    return `<div class="bn-meter">
        <div class="bn-meter-track"><span class="fill" style="width:${(redeemed / max * 100).toFixed(1)}%"></span>${fee > 0 ? `<span class="tick" style="left:${feePct.toFixed(1)}%"></span>` : ''}</div>
        <div class="bn-meter-legend"><span><strong class="num">${money(redeemed)}</strong>Redeemed</span>${fee > 0 ? `<span class="mid"><strong class="num">${money(fee)}</strong>Annual fee</span>` : ''}<span class="end"><strong class="num">${money(value)}</strong>Benefits value</span></div>
      </div>`;
  }
  function worthCallout(redeemed, fee, rewards, isYearDone) {
    if (!fee) return `<div class="bn-callout good">${icon('check')}<div><strong>No annual fee.</strong> Everything here is pure upside.</div></div>`;
    if (redeemed >= fee) return `<div class="bn-callout good">${icon('check')}<div><div class="bn-sub">Are you getting your money's worth?</div><strong>Yes. This card has already paid for itself${redeemed >= fee * 2 ? ' twice over' : ''}.</strong></div></div>`;
    const gap = fee - redeemed;
    const withRewards = redeemed + rewards >= fee;
    return `<div class="bn-callout ${withRewards ? 'warn' : 'bad'}">${icon('clock')}<div><div class="bn-sub">Are you getting your money's worth?</div><strong>${isYearDone ? 'Not this year.' : 'Not yet.'} <span class="num">${money(gap)}</span> more in credits covers the fee.</strong>${rewards > 0 ? `<div class="bn-sub">${withRewards ? 'Counting' : 'Even with'} about <span class="num">${money(rewards)}</span> in rewards earned over 12 months, ${withRewards ? 'it comes out ahead.' : 'it falls short.'}</div>` : ''}</div></div>`;
  }
  function heroCard(m, c) {
    const v = m.cardValue.find(x => x.card === c);
    const remaining = Math.max(0, v.value - v.redeemed);
    return `<div class="bn-hero">
      <div class="bn-hero-art">${art(c, 'big')}</div>
      <div class="bn-hero-body">
        <div class="bn-hero-name">${esc(c.name)} <span class="bn-sub">··${esc(c.acct.mask || '')}${c.role === 'au' ? ' · additional card' : c.role === 'business' ? ' · business' : ''}</span></div>
        <div class="bn-sub">Benefits summary · ${view.year}</div>
        ${meter(v.redeemed, v.fee, v.value)}
        <div class="bn-kv"><span>Remaining</span><strong class="num">${money(remaining)}</strong></div>
        ${v.fee ? `<div class="bn-sub bn-center">${v.renew ? `Annual fee renews ${fmtFull(v.renew)}` : 'Renewal date shows after the next annual fee posts'}${c.feeNote ? ` · ${esc(c.feeNote)}` : ''}</div>` : ''}
        ${worthCallout(v.redeemed, v.fee, v.rewards, !isCurYear())}
      </div></div>`;
  }
  function heroAll(m) {
    const fc = m.cardValue.filter(x => x.fee > 0);
    const redeemed = fc.reduce((s, x) => s + x.redeemed, 0), fee = fc.reduce((s, x) => s + x.fee, 0), value = fc.reduce((s, x) => s + x.value, 0);
    const missed = m.catRows.reduce((s, r) => s + Math.max(0, r.missed), 0);
    const attnN = m.attention.length + m.offerAttn.length + m.bonusAttn.length;
    return `<div class="bn-hero all">
      <div class="bn-stack">${fc.slice(0, 4).map((x, i) => `<div class="bn-stack-i" style="--i:${i}">${art(x.card, 'big')}</div>`).join('')}</div>
      <div class="bn-hero-body">
        <div class="bn-hero-name">Annual-fee cards <span class="bn-sub">${fc.map(x => esc(shortName(x.card))).join(' · ')}</span></div>
        <div class="bn-sub">Benefits summary · ${view.year}</div>
        ${meter(redeemed, fee, value)}
        ${worthCallout(redeemed, fee, fc.reduce((s, x) => s + x.rewards, 0), !isCurYear())}
      </div></div>
      ${isCurYear() ? `<div class="stats bn-stats">
        ${kpi(attnN, 'Need attention', attnN ? soonestText(m) : 'All clear', attnN ? 'warn' : 'good', false)}
        ${kpi(money(m.openValue), 'Unused credits', 'Still available this period', '')}
        ${kpi(money(missed), 'Missed rewards', 'From card choice, last 12 months', missed > 100 ? 'bad' : '')}
        ${m.carry.length ? kpi(money(m.carry.reduce((s, x) => s + x.amt, 0)), 'Interest &amp; fees', 'Last 12 months', 'bad') : kpi(`${fc.filter(x => x.net >= 0).length} of ${fc.length}`, 'Fees paying off', 'Credits + rewards vs fee', '', false)}
      </div>` : ''}`;
  }
  const soonestText = m => {
    const d = Math.min(...m.attention.map(e => e.daysLeft ?? Infinity), ...m.offerAttn.map(o => o.daysLeft), ...m.bonusAttn.map(b => b.daysLeft));
    return d === Infinity ? 'Enrollment needed' : d <= 0 ? 'One ends today' : `Soonest in ${plural(d, 'day')}`;
  };
  const kpi = (v, label, sub, k, isMoney = true) => `<div class="stat bn-kpi ${k}"><div class="label">${label}</div><div class="value${isMoney ? ' num' : ''}">${v}</div><div class="sub">${sub}</div></div>`;

  function attentionHtml(m) {
    const n = m.attention.length + m.offerAttn.length + m.bonusAttn.length;
    if (!n) return '';
    return `<section class="bn-sec attn"><div class="bn-sec-head"><h3>Needs attention</h3><span class="bn-sub">Deadlines in the next ${SOON_DAYS} days, enrollment, offers and bonuses</span></div>
      <div class="bn-list">
        ${m.bonusAttn.map(x => `<button type="button" class="bn-item" data-act="tab" data-tab="offers">${logo('Welcome bonus', null)}<span class="bn-item-main"><span class="bn-name">Welcome bonus: ${money(x.left)} to go</span><span class="bn-card">${esc(x.card.name)} · ${esc(x.bn.reward || '')}</span>${bar(x.progress)}</span><span class="bn-item-side"><span class="bn-dl ${x.daysLeft <= 14 ? 'bn-bad' : ''}">${plural(x.daysLeft, 'day')} left</span></span></button>`).join('')}
        ${m.offerAttn.map(x => `<button type="button" class="bn-item" data-act="tab" data-tab="offers">${logo(x.o.merchant, null)}<span class="bn-item-main"><span class="bn-name">${esc(x.o.merchant)} offer: ${esc(x.reward)}</span><span class="bn-card">${esc(x.card?.name || '')}${+x.o.spend ? ` · spend ${money(+x.o.spend)}` : ''}</span></span><span class="bn-item-side"><span class="bn-dl ${x.daysLeft <= 3 ? 'bn-bad' : ''}">${x.daysLeft === 0 ? 'Ends today' : plural(x.daysLeft, 'day') + ' left'}</span></span></button>`).join('')}
        ${m.attention.slice(0, 6).map(e => creditRow(e, true, true)).join('')}
      </div>${m.attention.length > 6 ? `<details class="bn-hidden"><summary>${plural(m.attention.length - 6, 'more item')}</summary><div class="bn-list">${m.attention.slice(6).map(e => creditRow(e, true, true)).join('')}</div></details>` : ''}</section>`;
  }

  function periodDots(e) {
    if (!e.periods || e.periods.length < 2) return '';
    const now = today();
    return `<span class="bn-dots" aria-hidden="true">${e.periods.map(p => {
      const k = p.status === 'used' || p.status === 'likely' ? 'full' : p.status === 'partial' ? 'half' : p.status === 'missed' ? 'miss' : p.p.start > now ? 'future' : '';
      return `<i class="${k}" title="${esc(p.p.label)}: ${STATUS[p.status]?.[0] || p.status}"></i>`;
    }).join('')}</span>`;
  }
  function creditRow(e, showCard, attn = false) {
    if (!e.cur) return perkRow(e, showCard);
    const c = e.cur;
    let amount;
    if (e.kind === 'uncapped') amount = `<span class="bn-amt"><span class="num">${money(e.yearUsed, 2)}</span> earned</span>`;
    else if (e.kind === 'threshold') amount = `<span class="bn-amt"><span class="num">${money(c.thresholdSpend || 0)}</span> / ${money(e.b.track.threshold)}</span>`;
    else if (e.kind === 'perk') amount = c.manual === 'used' ? '<span class="bn-badge good">Done</span>' : '';
    else amount = `<span class="bn-amt"><span class="num">${money(c.usedCapped)}</span> / ${money(c.value)}</span>`;
    const done = ['used', 'likely'].includes(e.status);
    const enroll = e.b.enroll && !e.enrolled;
    return `<button type="button" class="bn-item${done ? ' done' : ''}${e.dismissed ? ' dim' : ''}" data-act="open" data-id="${esc(e.b.id)}" data-cardkey="${esc(e.card.key)}">
      ${logo(e.b.name, e.b.domain)}
      <span class="bn-item-main">
        <span class="bn-name">${esc(e.b.name)}</span>
        <span class="bn-card">${showCard ? esc(shortName(e.card)) + ' · ' : ''}${esc(isCurYear() || e.periods.length < 2 ? (c.p.label || '') : view.year)}${periodDots(e)}</span>
        ${e.kind === 'uncapped' ? '' : bar(e.kind === 'threshold' ? e.progress : isCurYear() ? e.progress : (e.yearValue ? e.yearUsed / e.yearValue : 0), done ? 'good' : e.status === 'missed' ? 'bad' : '')}
      </span>
      <span class="bn-item-side">
        ${done || (e.kind === 'uncapped' && e.yearUsed > 0) ? `<span class="bn-check">${icon('check')}</span>` : ''}
        ${!isCurYear() && e.periods.length > 1 ? `<span class="bn-amt"><span class="num">${money(e.yearUsed)}</span> / ${money(e.yearValue)}</span>` : amount}
        <span class="bn-tags">${enroll ? '<span class="bn-badge warn">Enroll</span>' : ''}${e.status === 'likely' || e.status === 'partial' || (attn && e.status !== 'open') || e.ended ? badge(e.status) : ''}${isCurYear() && !done && !e.ended && e.status !== 'upcoming' ? `<span class="bn-dl ${e.daysLeft != null && e.daysLeft <= 7 ? 'bn-bad' : ''}">${esc(deadlineText(e))}</span>` : ''}</span>
      </span></button>`;
  }
  function perkRow(e, showCard) {
    const confirmed = e.b.enroll ? e.enrolled : !!state.used[`${e.b.id}|perk`];
    return `<button type="button" class="bn-item perk${e.dismissed ? ' dim' : ''}" data-act="open" data-id="${esc(e.b.id)}" data-cardkey="${esc(e.card.key)}">
      ${logo(e.b.name, e.b.domain)}
      <span class="bn-item-main"><span class="bn-name">${esc(e.b.name)}</span><span class="bn-card">${showCard ? esc(shortName(e.card)) + ' · ' : ''}${e.b.value ? `worth about ${money(e.b.value)} ${({ monthly: 'a month', quarterly: 'a quarter', semiannual: 'every 6 months' })[e.b.cadence] || 'a year'}` : e.b.auEligible === false ? 'primary cardmember only' : 'always on'}</span></span>
      <span class="bn-item-side">${e.b.enroll ? (confirmed ? '<span class="bn-badge good">Enrolled</span>' : '<span class="bn-badge warn">Enroll</span>') : ''}</span></button>`;
  }
  function cardFoot(c) {
    const earn = Object.entries(c.earn || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="bn-pill"><strong>${rateText(c, v)}</strong> ${esc(CAT_LABEL[k] || (k === 'default' ? 'everything else' : k === 'travelportal' ? 'issuer travel portal' : k === 'amextravelhotel' ? 'Amex Travel prepaid hotels' : k))}</span>`).join('');
    const rot = (c.rotating || []).map(r => esc(r.label)).join(' · ');
    return `<section class="bn-sec"><div class="bn-sec-head"><h3>How this card earns</h3><span class="bn-sub">${esc(c.currency.unit)} valued at ${c.currency.cpp}¢</span></div>
      <div class="bn-pad"><div class="bn-pills">${earn}</div>${rot ? `<div class="bn-sub" style="margin-top:8px">Rotating 5%: ${rot}</div>` : ''}${c.earnNote ? `<div class="bn-sub" style="margin-top:8px">${esc(c.earnNote)}</div>` : ''}
      ${c.perks?.length ? `<ul class="bn-perks">${c.perks.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      ${c.sources?.length ? `<div class="bn-sub">Terms: ${c.sources.map(s => `<a href="${esc(s)}" target="_blank" rel="noopener">${esc(new URL(s).hostname)}</a>`).join(' · ')}</div>` : ''}</div></section>`;
  }
  function feeTable(m) {
    const rows = m.cardValue.filter(x => x.fee > 0);
    if (!rows.length) return '';
    return `<section class="bn-sec"><div class="bn-sec-head"><h3>Annual fee scorecard</h3><span class="bn-sub">Credits redeemed in ${view.year} + estimated rewards over 12 months, vs the fee</span></div>
      <div class="bn-tablewrap"><table class="bn-table"><thead><tr><th>Card</th><th class="r">Fee</th><th class="r">Credits</th><th class="r">Rewards</th><th class="r">Net</th><th>Renews</th></tr></thead><tbody>
      ${rows.map(s => `<tr data-card="${esc(s.card.key)}" class="bn-click"><td>${esc(s.card.name)}${s.spend < 1 ? '<div class="bn-sub bn-bad">No spend in 12 months</div>' : ''}</td><td class="r">${money(s.fee)}</td><td class="r">${money(s.redeemed)}</td><td class="r">${money(s.rewards)}</td><td class="r ${s.net < 0 ? 'bn-bad' : 'bn-good'}">${money(s.net)}</td><td>${s.renew ? fmtDate(s.renew) : 'unknown'}</td></tr>`).join('')}
      ${m.carry.length ? `<tr class="bn-carry"><td colspan="6">Interest and late fees: ${m.carry.map(x => `${esc(x.card.name)} ${money(x.amt)}`).join(' · ')}. Paying statement balances in full is worth more than every credit above combined.</td></tr>` : ''}
      </tbody></table></div></section>`;
  }
  function bonusHtml(x) {
    const doneTxt = x.done ? `<strong class="bn-good">Earned.</strong> Watch for ${esc(x.bn.reward || 'the bonus')} to post.` : x.daysLeft != null && x.daysLeft < 0 ? '<strong class="bn-bad">Deadline passed.</strong>' : `<span class="num">${money(x.left)}</span> to go${x.daysLeft != null ? ` in ${plural(x.daysLeft, 'day')}, about <span class="num">${money(x.perDay)}</span> a day` : ''}`;
    return `<div class="bn-bonus">
      <div class="bn-bonus-head">${icon('gift', 'accent')}<div><div class="bn-name">Welcome bonus${x.bn.reward ? `: ${esc(x.bn.reward)}` : ''}</div><div class="bn-sub">${esc(x.card.name)}${x.end ? ` · spend by ${fmtFull(x.end)}` : ''}</div></div>
        <button type="button" class="ghost bn-small" data-act="bonus-edit" data-card="${esc(x.card.key)}">Edit</button></div>
      ${bar(x.progress, x.done ? 'good' : '')}
      <div class="bn-bonus-foot"><span><span class="num">${money(x.spend)}</span> of ${money(x.target)}</span><span>${doneTxt}</span></div></div>`;
  }

  // ---------- best card ----------
  const QUICK = ['dining', 'grocery', 'gas', 'costco', 'amazon', 'fooddelivery', 'rideshare', 'hotel', 'airline', 'alaska', 'united', 'streaming', 'drugstore', 'homeimprovement', 'other'];
  function rankFor(m, cat, probe) {
    const now = today(), d = ymd(now);
    const ov = (m.catalog.routingOverrides || {})[cat];
    const ovHit = ov && (!ov.re || !probe || re(ov.re).test(probe));
    const nowEvals = isCurYear() ? m.evals : m.cards.flatMap(c => c.benefits.map(b => evaluate(b, c, now.getFullYear(), now)));
    return m.cards.filter(c => c.role !== 'mirror').map(c => {
      const r = rateFor(c, cat, d);
      const cents = r.rate * (c.currency?.cpp ?? 1);
      const notes = [];
      let bonus = 0;
      if (r.rotating) notes.push(`Rotating 5% this quarter (${r.rotating})`);
      let triggers = 0;
      if (probe) for (const e of nowEvals.filter(x => x.card === c && x.remaining > 0 && ['open', 'partial'].includes(x.status) && ownable(x))) {
        const rx = re(e.b.track?.spendRe || e.b.track?.creditRe);
        if (rx && rx.test(probe)) { notes.push(`Triggers ${e.b.name}: ${money(e.remaining)} left this period`); bonus += 100; triggers++; }
      }
      if (ovHit && ov.card === c.key) {
        if (!ov.re) { notes.push(ov.why); bonus += 150; } else if (triggers) { notes.push(ov.why); bonus += 50; }
        else notes.push('Its credit for this period is already used, so earn rate decides');
      }
      if (c.role === 'business') notes.push('Business card');
      return { c, rate: r.rate, cents, score: cents + bonus, notes };
    }).sort((a, b) => b.score - a.score || (a.c.role === 'business') - (b.c.role === 'business'));
  }
  function bestHtml(m) {
    const cheat = QUICK.filter(k => CAT_LABEL[k]).map(k => {
      const best = rankFor(m, k, '').filter(x => x.c.role !== 'business')[0];
      return best ? `<button type="button" class="bn-tile" data-cat="${k}"><span class="bn-tile-cat">${esc(CAT_LABEL[k])}</span><span class="bn-tile-art">${art(best.c, 'bn-mini')}</span><span class="bn-tile-card">${esc(shortName(best.c))}</span><span class="bn-tile-rate">${rateText(best.c, best.rate)} · ${best.cents.toFixed(1)}¢ per $</span></button>` : '';
    }).join('');
    const missed = m.catRows.reduce((s, r) => s + Math.max(0, r.missed), 0);
    return `<section class="bn-sec"><div class="bn-sec-head"><h3>Which card should I use?</h3><span class="bn-sub">Type a store or pick a category</span></div>
        <div class="bn-pad"><label class="bn-search">${icon('search')}<input id="bn-q" type="search" placeholder="e.g. Safeway, Delta, StubHub, Disney+" autocomplete="off" spellcheck="false" aria-label="Store or merchant"></label>
        <div id="bn-rank"></div></div></section>
      <section class="bn-sec"><div class="bn-sec-head"><h3>Cheatsheet</h3><span class="bn-sub">Best personal card by category, at today's earn rates</span></div>
        <div class="bn-tiles">${cheat}</div></section>
      <section class="bn-sec"><div class="bn-sec-head"><h3>Where you left rewards on the table</h3><span class="bn-sub">Personal cards, last 12 months · <span class="num">${money(missed)}</span> missed</span></div>
        <div class="bn-tablewrap"><table class="bn-table"><thead><tr><th>Category</th><th class="r">Spend</th><th>Mostly used</th><th>Best card</th><th class="r">Missed</th></tr></thead><tbody>
        ${m.catRows.filter(r => r.spend >= 50).map(r => `<tr><td>${esc(CAT_LABEL[r.cat] || r.cat)}</td><td class="r">${money(r.spend)}</td><td>${esc(r.topUsed)}</td><td>${r.missed > 1 || r.why ? `<strong>${esc(r.topBest)}</strong>` : esc(r.topBest)}${r.why ? `<div class="bn-sub">${esc(r.why)}</div>` : ''}</td><td class="r ${r.missed > 25 ? 'bn-bad' : ''}">${r.missed > 1 ? money(r.missed) : '-'}</td></tr>`).join('') || '<tr><td colspan="5" class="bn-sub">No spend yet.</td></tr>'}
        </tbody></table></div></section>`;
  }
  function rankHtml(m, cat, probe) {
    const list = rankFor(m, cat, probe).slice(0, 4);
    return `<div class="bn-sub" style="margin:10px 0 6px">${probe ? `“${esc(probe)}” looks like ` : ''}<strong>${esc(CAT_LABEL[cat] || cat)}</strong></div>
      <div class="bn-rank">${list.map((x, i) => `<div class="bn-rank-row${i === 0 ? ' top' : ''}"><span class="bn-rank-n">${i + 1}</span><span class="bn-rank-art">${art(x.c, 'bn-mini')}</span>
        <span class="bn-item-main"><span class="bn-name">${esc(x.c.name)}${i === 0 ? ' <span class="bn-badge accent">Use this</span>' : ''}</span>${x.notes.map(n => `<span class="bn-card">${esc(n)}</span>`).join('')}</span>
        <span class="bn-item-side"><strong>${rateText(x.c, x.rate)}</strong><span class="bn-sub">${x.cents.toFixed(1)}¢ per $</span></span></div>`).join('')}</div>`;
  }
  function wireBest(m) {
    const q = document.getElementById('bn-q'), out = document.getElementById('bn-rank');
    const run = () => { const s = q.value.trim(); out.innerHTML = s ? rankHtml(m, classify({ merchant_name: s, name: s, category: null }), s) : ''; };
    q.addEventListener('input', run);
    document.querySelectorAll('#v-benefits [data-cat]').forEach(b => b.onclick = () => { q.value = ''; out.innerHTML = rankHtml(m, b.dataset.cat, ''); out.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
  }

  // ---------- offers & bonuses tab ----------
  const PORTALS = [['Rakuten', 'https://www.rakuten.com'], ['Shop Through Chase', 'https://www.chase.com/personal/credit-cards/shop-through-chase'], ['Amex Rakuten (MR points)', 'https://www.rakuten.com'], ['Alaska Mileage Plan Shopping', 'https://shopping.alaskaair.com'], ['United MileagePlus Shopping', 'https://shopping.mileageplus.com'], ['TopCashback', 'https://www.topcashback.com'], ['Capital One Shopping', 'https://capitaloneshopping.com']];
  const OFFER_STATUS = { saved: ['Not used yet', 'warn'], spent: ['Spent, waiting for credit', 'accent'], credited: ['Credited', 'good'], expired: ['Expired', ''] };
  function offersHtml(m) {
    const cardOpts = m.cards.filter(c => c.role !== 'mirror').map(c => `<option value="${esc(c.key)}">${esc(c.name)}</option>`).join('');
    const active = m.offers.filter(x => x.status !== 'expired' && x.status !== 'credited');
    const past = m.offers.filter(x => x.status === 'expired' || x.status === 'credited');
    return `<section class="bn-sec"><div class="bn-sec-head"><h3>Welcome bonuses</h3><span class="bn-sub">Spend progress counts purchases since the start date</span></div>
        ${m.bonuses.length ? m.bonuses.map(bonusHtml).join('') : '<div class="bn-empty">No welcome bonus being tracked.</div>'}
        <div class="bn-pad"><button type="button" class="bn-add inline" data-act="bonus-add">${icon('gift')} Track a welcome bonus</button></div></section>
      <section class="bn-sec"><div class="bn-sec-head"><h3>Card-linked offers</h3><span class="bn-sub">Amex Offers and Chase Offers you've added. Spend and credits are matched by merchant name.</span></div>
        <div class="bn-list">${active.length ? active.map(offerRow).join('') : '<div class="bn-empty">No active offers. Add the ones you activated in the Amex or Chase app.</div>'}</div>
        <form class="bn-form" id="bn-offer-form">
          <label>Card<select name="cardKey" required>${cardOpts}</select></label>
          <label>Merchant<input name="merchant" required placeholder="e.g. Dell" autocomplete="off"></label>
          <label>Spend at least<input name="spend" type="number" min="0" step="0.01" placeholder="$"></label>
          <label class="bn-rw">Get back<span><input name="reward" type="number" min="0" step="0.01" required><select name="rewardType" aria-label="Reward type"><option value="$">$</option><option value="%">%</option></select></span></label>
          <label>Expires<input name="expires" type="date" required></label>
          <button type="submit" class="primary">${icon('plus')} Add offer</button>
        </form>
        ${past.length ? `<details class="bn-hidden"><summary>${plural(past.length, 'past offer')}</summary><div class="bn-list">${past.map(offerRow).join('')}</div></details>` : ''}
      </section>
      <section class="bn-sec"><div class="bn-sec-head"><h3>Shopping portals</h3><span class="bn-sub">Rates you've seen on Rakuten, Shop Through Chase, airline portals and others. The checkout extension shows these for the store you're on.</span></div>
        <div class="bn-list">${(state.portals || []).length ? state.portals.map(p => `<div class="bn-item static">${logo(p.store, null)}<span class="bn-item-main"><span class="bn-name">${esc(p.store)}: ${esc(p.rate)} via ${esc(p.portal)}</span><span class="bn-card">${p.note ? esc(p.note) + ' · ' : ''}checked ${esc((p.updated || '').slice(0, 10))}</span></span>
          <span class="bn-item-side">${p.url ? `<a class="bn-small" href="${esc(p.url)}" target="_blank" rel="noopener">Open portal ↗</a>` : ''}<button type="button" class="ghost bn-small" data-act="portal-del" data-pid="${esc(p.id)}">Delete</button></span></div>`).join('') : '<div class="bn-empty">No portal rates yet.</div>'}</div>
        <form class="bn-form" id="bn-portal-form">
          <label>Store<input name="store" required placeholder="e.g. Target" autocomplete="off"></label>
          <label>Portal<input name="portal" required list="bn-portal-list" placeholder="e.g. Rakuten" autocomplete="off"><datalist id="bn-portal-list">${PORTALS.map(p => `<option value="${esc(p[0])}">`).join('')}</datalist></label>
          <label>Rate<input name="rate" required placeholder="e.g. 4% or 3x" autocomplete="off"></label>
          <label>Note<input name="note" placeholder="optional" autocomplete="off"></label>
          <button type="submit" class="primary">${icon('plus')} Add rate</button>
        </form></section>`;
  }
  function offerRow(x) {
    const [t, k] = OFFER_STATUS[x.status];
    return `<div class="bn-item static">${logo(x.o.merchant, x.o.domain)}
      <span class="bn-item-main"><span class="bn-name">${esc(x.o.merchant)}: ${esc(x.reward)}${+x.o.spend ? ` on ${money(+x.o.spend)}+` : ''}</span>
        <span class="bn-card">${esc(x.card?.name || 'card removed')}${x.spent ? ` · <span class="num">${money(x.spent, 2)}</span> spent` : ''}${x.credited ? ` · <span class="num">${money(x.credited, 2)}</span> credited` : ''}</span></span>
      <span class="bn-item-side"><span class="bn-badge ${k}">${t}</span>${x.exp && x.status !== 'credited' ? `<span class="bn-dl ${x.daysLeft != null && x.daysLeft <= 3 && x.daysLeft >= 0 ? 'bn-bad' : ''}">${x.daysLeft < 0 ? 'Expired ' + fmtDate(x.exp) : x.daysLeft === 0 ? 'Ends today' : `${plural(x.daysLeft, 'day')} left`}</span>` : ''}
        <span class="bn-row-actions">${x.status !== 'credited' ? `<button type="button" class="ghost bn-small" data-act="offer-done" data-oid="${esc(x.o.id)}">Mark credited</button>` : ''}<button type="button" class="ghost bn-small" data-act="offer-del" data-oid="${esc(x.o.id)}" aria-label="Delete offer">Delete</button></span></span></div>`;
  }
  function wireOffers() {
    const pf = document.getElementById('bn-portal-form');
    if (pf) pf.onsubmit = ev => {
      ev.preventDefault();
      const d = Object.fromEntries(new FormData(pf));
      const url = (PORTALS.find(p => p[0].toLowerCase() === d.portal.trim().toLowerCase()) || [])[1];
      state.portals = [...(state.portals || []).filter(p => !(p.store.toLowerCase() === d.store.trim().toLowerCase() && p.portal.toLowerCase() === d.portal.trim().toLowerCase())),
        { id: uid(), store: d.store.trim(), portal: d.portal.trim(), rate: d.rate.trim(), note: d.note.trim(), url, updated: new Date().toISOString() }];
      saveState(); rerender(true); say('Portal rate saved');
    };
    const f = document.getElementById('bn-offer-form');
    if (!f) return;
    const exp = f.querySelector('[name=expires]'); exp.min = ymd(today());
    if (view.card !== 'all') f.querySelector('[name=cardKey]').value = view.card;
    f.onsubmit = ev => {
      ev.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      state.offers = [...(state.offers || []), { id: uid(), cardKey: d.cardKey, merchant: d.merchant.trim(), spend: d.spend ? +d.spend : 0, reward: +d.reward, rewardType: d.rewardType, expires: d.expires, added: new Date().toISOString() }];
      saveState(); rerender(true); say('Offer added');
    };
  }
  function bonusDialog(cardKey, pre) {
    const cards = model.cards.filter(c => c.role !== 'mirror');
    const cur = cardKey ? state.bonuses?.[cardKey] : null;
    const def = cardKey || pre || cards.find(c => !state.bonuses?.[c.key])?.key;
    const html = `<h3>${cur ? 'Edit' : 'Track a'} welcome bonus</h3>
      <form class="bn-form stacked" id="bn-bonus-form">
        <label>Card<select name="card" ${cur ? 'disabled' : ''}>${cards.map(c => `<option value="${esc(c.key)}" ${c.key === def ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label>Bonus<input name="reward" placeholder="e.g. 125,000 points" value="${esc(cur?.reward || '')}"></label>
        <label>Spend required<input name="target" type="number" min="1" step="1" required value="${esc(cur?.target || '')}" placeholder="$"></label>
        <label>Count purchases from<input name="start" type="date" required value="${esc(cur?.start || ymd(addDays(today(), -14)))}"></label>
        <label>Spend by<input name="deadline" type="date" required value="${esc(cur?.deadline || ymd(addDays(today(), 76)))}"></label>
        <p class="bn-sub">Use the account open date for the start, and the deadline from the offer terms (usually 3 months after opening).</p>
        <div class="bn-dlg-actions">${cur ? '<button type="button" class="ghost" data-act="bonus-del">Stop tracking</button>' : ''}<span style="flex:1"></span><button type="button" data-close>Cancel</button><button type="submit" class="primary">Save</button></div>
      </form>`;
    const w = openDialog(html);
    const f = w.querySelector('form');
    f.onsubmit = ev => {
      ev.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      const key = cur ? cardKey : d.card;
      state.bonuses = { ...(state.bonuses || {}), [key]: { reward: d.reward.trim(), target: +d.target, start: d.start, deadline: d.deadline } };
      saveState(); w.close(); rerender(true);
    };
    w.querySelector('[data-act=bonus-del]')?.addEventListener('click', () => { delete state.bonuses[cardKey]; saveState(); w.close(); rerender(true); });
  }

  // ---------- push reminders (sent by the n8n "Benefit Reminders" workflow) ----------
  const REMIND_RUN = 'https://n8n.accel-ar-ate.io/webhook/benefits-api/remind';
  function reminderDialog() {
    const P = { ...E.REMINDER_DEFAULTS, ...(state.reminders || {}) };
    const sw = (k, label, sub) => `<label class="bn-switch"><input type="checkbox" name="${k}" ${P[k] ? 'checked' : ''}><span>${label}${sub ? `<br><span class="bn-sub">${sub}</span>` : ''}</span></label>`;
    const sel = (k, opts) => `<select name="${k}">${opts.map(v => `<option value="${v}" ${+P[k] === v ? 'selected' : ''}>${v} day${v === 1 ? '' : 's'} before</option>`).join('')}</select>`;
    const w = openDialog(`<div class="bn-dlg-head"><span class="bn-bell">${icon('bell')}</span><div><h3>Benefit reminders</h3><div class="bn-sub">Pushed through ntfy to the same topic as your other alerts, daily at 8:07 AM.</div></div></div>
      <form class="bn-form stacked" id="bn-rem-form" style="grid-template-columns:1fr">
        <div class="bn-toggles" style="border:0;padding:0">
          ${sw('enabled', '<strong>Reminders on</strong>')}
          ${sw('credits', 'Credits about to expire', 'A heads-up, then a last call the day before. Skips credits already used or hidden.')}
          ${sw('offers', 'Card-linked offers', '3 days and 1 day before an unused offer expires')}
          ${sw('bonuses', 'Welcome bonus pace', 'Mondays, then 14 and 3 days before the deadline while you are short')}
          ${sw('enroll', 'Benefits that need enrollment', 'Mondays, until you mark them enrolled')}
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <label>Heads-up for most credits${sel('leadDays', [3, 5, 7, 10, 14])}</label>
          <label>Heads-up for monthly credits${sel('monthlyLeadDays', [1, 2, 3, 5])}</label>
        </div>
        <div id="bn-rem-preview" class="bn-sub"></div>
        <div class="bn-dlg-actions"><button type="button" class="ghost" data-act="preview">Preview today's</button><button type="button" class="ghost" data-act="send">Send now</button><span style="flex:1"></span><button type="button" data-close>Cancel</button><button type="submit" class="primary">Save</button></div>
      </form>`);
    const f = w.querySelector('form');
    const read = () => { const d = new FormData(f); return { enabled: d.has('enabled'), credits: d.has('credits'), offers: d.has('offers'), bonuses: d.has('bonuses'), enroll: d.has('enroll'), leadDays: +d.get('leadDays'), monthlyLeadDays: +d.get('monthlyLeadDays') }; };
    const sync = () => f.querySelectorAll('input[name]:not([name=enabled]),select').forEach(i => { i.disabled = !f.enabled.checked; });
    f.enabled.addEventListener('change', sync); sync();
    f.onsubmit = ev => { ev.preventDefault(); state.reminders = read(); saveState(); w.close(); rerender(); say('Reminder settings saved'); };
    const out = w.querySelector('#bn-rem-preview');
    // local preview uses the same engine as the n8n job (already-sent reminders aren't known here)
    w.querySelector('[data-act=preview]').onclick = () => {
      const S = { ...state, reminders: read() };
      const r = E.reminders(model.catalog, model.cards, S, today(), new Set());
      out.innerHTML = r.items.length ? `<strong>${plural(r.items.length, 'reminder')} would go out today:</strong><ul class="bn-steps" style="font-size:13px">${r.items.map(i => `<li>${esc(i.line)}</li>`).join('')}</ul>` : 'Nothing due today.';
    };
    w.querySelector('[data-act=send]').onclick = async ev => {
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Sending…';
      state.reminders = read(); saveState();
      await new Promise(r => setTimeout(r, 600));
      try { await api(REMIND_RUN, { method: 'POST', body: JSON.stringify({ force: true }) }); out.textContent = 'Sent to n8n. Anything due today arrives on your phone in a few seconds; if nothing comes, nothing is due.'; }
      catch (e) { out.innerHTML = `<span class="bn-bad">Couldn't reach the reminder workflow (${esc(e.message)}).</span>`; }
      finally { btn.disabled = false; btn.textContent = 'Send now'; }
    };
  }

  // ---------- protections ----------
  function protectHtml(m) {
    const cards = m.cards.filter(c => c.role !== 'mirror' && (c.protections?.length || c.perks?.length));
    return `<p class="bn-sub bn-pad" style="padding-left:0">Insurance-style benefits that apply when you pay with the card. ${esc(m.catalog.protectionsNote || '')}</p>
      ${cards.map(c => `<section class="bn-sec"><div class="bn-sec-head bn-prot-head"><span class="bn-prot-art">${art(c, 'bn-mini')}</span><h3>${esc(c.name)}</h3>${c.sources?.[0] ? `<a class="bn-sub" href="${esc(c.sources[0])}" target="_blank" rel="noopener">Guide to benefits ↗</a>` : ''}</div>
        ${c.protections?.length ? `<div class="bn-prot">${c.protections.map(p => `<div class="bn-prot-i">${icon(p.icon || 'shield', 'accent')}<div><div class="bn-name">${esc(p.name)}</div><div class="bn-sub">${esc(p.detail)}</div></div></div>`).join('')}</div>` : ''}
        ${!c.protections?.length && c.perks?.length ? `<ul class="bn-perks">${c.perks.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      </section>`).join('')}`;
  }

  // ---------- detail sheet ----------
  function openDialog(html) {
    if (typeof window.modal === 'function') { const w = window.modal(`<div class="bn-dlg">${html}</div>`); w.querySelector('.modal')?.classList.add('wide'); return w; }
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap'; wrap.innerHTML = `<div class="modal wide" role="dialog" aria-modal="true"><div class="bn-dlg">${html}</div></div>`;
    wrap.close = () => wrap.remove();
    wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('[data-close]')) wrap.close(); });
    document.body.appendChild(wrap); return wrap;
  }
  const steps = s => String(s || '').split(/(?<=\.)\s+(?=[A-Z$])/).filter(Boolean);
  function openBenefit(id, cardKey) {
    const e = model.evals.find(x => x.b.id === id && x.card.key === cardKey);
    if (!e) return;
    const b = e.b, c = e.card;
    const isPerk = !e.periods;
    const simple = e.kind === 'perk' && !isPerk;
    const editable = !isPerk && !simple && e.kind !== 'threshold' && e.periods.filter(p => p.p.start <= today());
    const cur = e.cur;
    const matches = (cur?.matches || []).slice(0, 6);
    const head = `<div class="bn-dlg-head">${logo(b.name, b.domain, 48)}<div><h3>${esc(b.name)}</h3><div class="bn-sub">${esc(c.name)} ··${esc(c.acct.mask || '')}</div></div></div>`;
    const summary = simple ? `<div class="bn-dlg-sum"><div class="bn-sub">${esc(cur.p.label)}${e.deadline ? ` · ${e.daysLeft != null && e.daysLeft >= 0 ? `by ${fmtFull(e.deadline)} (${deadlineText(e).toLowerCase()})` : `ended ${fmtFull(e.deadline)}`}` : ''} · ${badge(cur.manual === 'used' ? 'used' : e.status)}</div></div>`
      : isPerk ? `<div class="bn-dlg-sum"><div class="bn-sub">${b.value ? `Worth about ${money(b.value)} a year` : 'Always-on perk'}${b.auEligible === false ? ' · primary cardmember only' : ''}</div></div>`
      : e.kind === 'uncapped' ? `<div class="bn-dlg-sum"><div class="bn-big"><span class="num">${money(e.yearUsed, 2)}</span> <span class="bn-sub">earned in ${view.year}</span></div><div class="bn-sub">No limit: every use adds to the total.</div></div>`
      : e.kind === 'threshold' ? `<div class="bn-dlg-sum"><div class="bn-big"><span class="num">${money(cur.thresholdSpend || 0)}</span> <span class="bn-sub">of ${money(b.track.threshold)} spent</span></div>${bar(e.progress, e.progress >= 1 ? 'good' : '')}<div class="bn-sub">${esc(cur.p.label)} · unlocks about ${money(b.value)} in value</div></div>`
      : `<div class="bn-dlg-sum"><div class="bn-big"><span class="num">${money(cur.usedCapped)}</span> <span class="bn-sub">of ${money(cur.value)} used · ${esc(cur.p.label)}</span></div>${bar(e.progress, ['used', 'likely'].includes(e.status) ? 'good' : '')}
          <div class="bn-sub">${esc(CADENCE_TEXT[b.cadence] || '')}${e.deadline ? ` · ${e.daysLeft != null && e.daysLeft >= 0 ? `ends ${fmtFull(e.deadline)} (${deadlineText(e).toLowerCase()})` : `ended ${fmtFull(e.deadline)}`}` : ''} · ${badge(e.status)}</div>
          ${e.periods.length > 1 ? `<div class="bn-hist">${e.periods.map(p => `<div class="bn-hist-i ${p.status}"><span class="bn-hist-bar"><i style="height:${p.uncapped ? (p.used ? 100 : 0) : Math.min(100, p.value ? p.usedCapped / p.value * 100 : 0)}%"></i></span><span>${esc(p.p.short)}</span></div>`).join('')}</div><div class="bn-sub">${view.year}: <span class="num">${money(e.yearUsed)}</span> of ${money(e.yearValue)} used${e.yearMissed ? ` · <span class="bn-bad"><span class="num">${money(e.yearMissed)}</span> missed</span>` : ''}</div>` : ''}</div>`;
    const how = steps(b.how);
    const html = `${head}${summary}
      ${cur?.detail ? `<p class="bn-note">${esc(cur.detail)}</p>` : ''}
      <h4>How to use it</h4><ol class="bn-steps">${how.map(s => `<li>${esc(s)}</li>`).join('')}</ol>
      ${b.url ? `<a class="bn-redeem" href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">Redeem at ${esc(new URL(b.url).hostname.replace(/^www\./, ''))} ${icon('ext')}</a>` : ''}
      ${matches.length ? `<h4>Matched this period</h4><div class="bn-tx">${matches.map(t => `<div><span>${esc(fmtDate(parse(t.date)))}</span><span>${esc(t.merchant_name || t.name)}</span><span class="num">${money(Math.abs(t.amount), 2)}</span></div>`).join('')}</div>` : ''}
      ${editable && editable.length ? `<h4>How much did you use?</h4>
        <form class="bn-form stacked bn-used" id="bn-amt">
          <label>Period<select name="key">${editable.map(p => `<option value="${esc(p.key)}" ${p.key === cur.key ? 'selected' : ''} data-used="${p.used.toFixed(2)}" data-manual="${p.manual === 'amount' ? 1 : 0}">${esc(p.p.label)}</option>`).join('')}</select></label>
          <label>Amount used<span class="bn-money"><span>$</span><input name="amt" type="number" min="0" step="0.01" value="${cur.used ? cur.used.toFixed(2) : ''}" placeholder="0.00"></span></label>
          <div class="bn-dlg-actions"><button type="button" class="ghost" data-act="amt-clear">Use detected amount</button><span style="flex:1"></span><button type="submit" class="primary">Save amount</button></div>
        </form>` : ''}
      <div class="bn-toggles">
        ${b.enroll ? `<label class="bn-switch"><input type="checkbox" data-act="enroll" ${e.enrolled ? 'checked' : ''}><span>Enrolled / activated</span></label>` : ''}
        ${!isPerk && e.kind !== 'threshold' && cur.p.start <= today() ? `<label class="bn-switch"><input type="checkbox" data-act="mark" data-key="${esc(cur.key)}" ${cur.manual === 'used' ? 'checked' : ''}><span>Mark used for ${esc(cur.p.label)}</span></label>` : ''}
        ${b.optional ? `<label class="bn-switch"><input type="checkbox" data-act="relevant" ${state.relevant?.[b.id] ? 'checked' : ''}><span>We use this, always track it</span></label>` : ''}
        <label class="bn-switch"><input type="checkbox" data-act="dismiss" ${e.dismissed ? 'checked' : ''}><span>Not relevant to us (hide)</span></label>
      </div>
      <div class="bn-dlg-actions"><span class="bn-sub" style="flex:1">${e.kind === 'credit' && b.track?.type === 'credit' ? 'Tracked automatically from statement credits.' : b.track?.type === 'spend' ? 'Estimated from qualifying spend; the credit itself may post under another name.' : b.track?.type === 'manual' ? 'Confirm this one yourself.' : ''}</span><button type="button" data-close>Done</button></div>`;
    const w = openDialog(html);
    const after = () => { saveState(); model = compute(model.catalog, model.cards, model.unmatched); rerender(); };
    w.querySelectorAll('input[type=checkbox][data-act]').forEach(cb => cb.onchange = () => {
      const a = cb.dataset.act;
      if (a === 'enroll') state.enrolled[b.id] = cb.checked;
      if (a === 'mark') { if (cb.checked) state.used[cb.dataset.key] = new Date().toISOString(); else delete state.used[cb.dataset.key]; }
      if (a === 'relevant') { state.relevant = state.relevant || {}; if (cb.checked) state.relevant[b.id] = true; else delete state.relevant[b.id]; }
      if (a === 'dismiss') { if (cb.checked) state.dismissed[b.id] = true; else delete state.dismissed[b.id]; }
      after();
    });
    const f = w.querySelector('#bn-amt');
    if (f) {
      const sel = f.querySelector('select'), inp = f.querySelector('input');
      sel.onchange = () => { const o = sel.selectedOptions[0]; inp.value = +o.dataset.used ? o.dataset.used : ''; };
      f.onsubmit = ev => { ev.preventDefault(); state.amounts = state.amounts || {}; state.amounts[sel.value] = Math.max(0, +inp.value || 0); after(); w.close(); say('Amount saved'); };
      f.querySelector('[data-act=amt-clear]').onclick = () => { if (state.amounts) delete state.amounts[sel.value]; delete state.used[sel.value]; after(); w.close(); };
    }
  }

  // ---------- events ----------
  function onBodyClick(ev) {
    const t = ev.target.closest('[data-act],[data-card],[data-year]');
    if (!t || !ev.currentTarget.contains(t)) return;
    if (t.dataset.year) { view.year = +t.dataset.year; model = compute(model.catalog, model.cards, model.unmatched); return rerender(); }
    const a = t.dataset.act;
    if (!a && t.dataset.card) { view.card = t.dataset.card; view.tab = 'tracker'; saveView(); return rerender(); }
    if (a === 'open') return openBenefit(t.dataset.id, t.dataset.cardkey);
    if (a === 'tab') { view.tab = t.dataset.tab; saveView(); return rerender(); }
    if (a === 'bonus-add') return bonusDialog(null, t.dataset.card);
    if (a === 'bonus-edit') return bonusDialog(t.dataset.card);
    if (a === 'portal-del') { state.portals = (state.portals || []).filter(p => p.id !== t.dataset.pid); saveState(); return rerender(true); }
    if (a === 'offer-del') { state.offers = state.offers.filter(o => o.id !== t.dataset.oid); saveState(); return rerender(true); }
    if (a === 'offer-done') { const o = state.offers.find(x => x.id === t.dataset.oid); if (o) o.done = true; saveState(); return rerender(true); }
  }

  async function loadChanges() {
    try {
      const r = await api(BENEFITS_API + '/changes');
      const list = (Array.isArray(r) ? r : r.changes || []).slice(0, 12);
      const panel = document.getElementById('bn-changes-panel');
      if (!list.length || !panel) return;
      panel.hidden = false;
      document.getElementById('bn-changes').innerHTML = list.map(c => `<div class="bn-change"><div><strong>${esc(c.card || '')}</strong> ${esc(c.summary || '')}</div><div class="bn-sub">${esc(c.effective ? 'Effective ' + c.effective + ' · ' : '')}${esc((c.detected_at || '').slice(0, 10))}${c.url ? ` · <a href="${esc(c.url)}" target="_blank" rel="noopener">source</a>` : ''}</div></div>`).join('');
    } catch { /* workflow not installed yet */ }
  }

  // ---------- styles ----------
  const CSS = `
  #v-benefits,.bn-dlg{--bn-accent:var(--accent);--bn-soft:color-mix(in srgb,var(--accent) 6%,var(--panel));--bn-soft2:color-mix(in srgb,var(--accent) 15%,var(--panel));--bn-r:16px}
  #v-benefits .bn-sub{color:var(--muted);font-size:12.5px;font-weight:400}
  #v-benefits .bn-pad{padding:12px 16px}
  #v-benefits .bn-center{text-align:center}
  #v-benefits .bn-ic{width:18px;height:18px;flex:none} #v-benefits .bn-ic.accent{color:var(--bn-accent)}
  #v-benefits .bn-tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin:0 0 16px;overflow-x:auto;scrollbar-width:none}
  #v-benefits .bn-tabs button{background:none;border:0;border-bottom:2px solid transparent;border-radius:0;padding:9px 12px;font-size:14px;color:var(--muted);white-space:nowrap;display:flex;align-items:center;gap:6px;margin-bottom:-1px}
  #v-benefits .bn-tabs button[aria-selected=true]{color:var(--bn-accent);border-bottom-color:var(--bn-accent);font-weight:600}
  #v-benefits .bn-tabs button:hover{color:var(--text);background:none;border-color:transparent}
  #v-benefits .bn-tabs button[aria-selected=true],#v-benefits .bn-tabs button[aria-selected=true]:hover,#v-benefits .bn-tabs button[aria-selected=true]:focus{color:var(--bn-accent);border-bottom-color:var(--bn-accent);background:none}
  #v-benefits .bn-count{background:var(--bn-accent);color:#fff;border-radius:999px;font-size:11px;font-weight:650;min-width:18px;height:18px;padding:0 5px;display:inline-grid;place-items:center;line-height:1}
  #v-benefits .bn-count.soft{background:var(--bn-soft2);color:var(--bn-accent)}
  #v-benefits .bn-toolbar{display:flex;gap:12px;align-items:center;margin-bottom:14px}
  #v-benefits .bn-picker{display:flex;gap:8px;overflow-x:auto;flex:1;padding:2px;scrollbar-width:thin}
  #v-benefits .bn-chip{display:flex;align-items:center;gap:8px;padding:6px 10px 6px 6px;border:1px solid var(--line);border-radius:12px;background:var(--panel);white-space:nowrap;font-size:13px;flex:none}
  #v-benefits .bn-chip[aria-pressed=true]{border-color:var(--bn-accent);background:var(--bn-soft);color:var(--text);box-shadow:0 0 0 1px var(--bn-accent) inset}
  #v-benefits .bn-chip-all{width:44px;height:28px;border-radius:5px;background:var(--bn-soft2);color:var(--bn-accent);display:grid;place-items:center}
  #v-benefits .art.bn-mini{width:44px;border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,.25)}
  #v-benefits .art.bn-mini>:not(.photo){display:none}
  #v-benefits .art.bn-mini.has-art::after{display:none}
  #v-benefits .bn-year{display:flex;align-items:center;gap:2px;font-size:13.5px;font-weight:600;color:var(--bn-accent);flex:none}
  #v-benefits .bn-year span{min-width:64px;text-align:center}
  #v-benefits .bn-icon-btn{background:none;border:0;padding:6px;border-radius:8px;color:var(--bn-accent);display:grid;place-items:center}
  #v-benefits .bn-icon-btn:disabled{opacity:.3}
  #v-benefits .bn-hero{display:grid;grid-template-columns:auto 1fr;gap:28px;align-items:center;background:var(--panel);border:1px solid var(--line);border-radius:var(--bn-r);padding:22px 24px;margin-bottom:14px}
  #v-benefits .bn-hero-art .art.big{width:260px}
  #v-benefits .bn-hero-name{font-size:18px;font-weight:650;margin-bottom:2px}
  #v-benefits .bn-hero-body{display:flex;flex-direction:column;gap:10px;min-width:0}
  #v-benefits .bn-stack{position:relative;width:260px;height:190px}
  #v-benefits .bn-stack-i{position:absolute;left:calc(var(--i)*14px);top:calc(var(--i)*18px);transform:rotate(calc(var(--i)*-2deg + 2deg));z-index:calc(10 - var(--i))}
  #v-benefits .bn-stack-i .art.big{width:216px}
  #v-benefits .bn-meter{margin-top:4px}
  #v-benefits .bn-meter-track{position:relative;height:10px;border-radius:999px;background:var(--bn-soft2)}
  #v-benefits .bn-meter-track .fill{position:absolute;inset:0 auto 0 0;border-radius:inherit;background:var(--good);max-width:100%}
  #v-benefits .bn-meter-track .tick{position:absolute;top:-4px;width:18px;height:18px;margin-left:-9px;border-radius:50%;background:var(--panel);border:3px solid var(--bn-accent);box-sizing:border-box}
  #v-benefits .bn-meter-legend{display:flex;justify-content:space-between;margin-top:8px;font-size:12px;color:var(--muted)}
  #v-benefits .bn-meter-legend span{display:flex;flex-direction:column} #v-benefits .bn-meter-legend strong{font-size:15px;color:var(--text);font-variant-numeric:tabular-nums}
  #v-benefits .bn-meter-legend .mid{align-items:center} #v-benefits .bn-meter-legend .end{align-items:flex-end}
  #v-benefits .bn-kv{display:flex;justify-content:space-between;align-items:center;background:var(--bn-soft);border-radius:10px;padding:9px 14px;font-size:14px}
  #v-benefits .bn-callout{display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border-radius:12px;background:var(--bn-soft);font-size:14px;line-height:1.4}
  #v-benefits .bn-callout>.bn-ic{width:28px;height:28px;padding:5px;border-radius:50%;background:var(--panel);color:var(--bn-accent);box-sizing:border-box}
  #v-benefits .bn-callout.good{background:color-mix(in srgb,var(--good) 9%,var(--panel))} #v-benefits .bn-callout.good>.bn-ic{color:var(--good)} #v-benefits .bn-callout.bad>.bn-ic{color:var(--bad)} #v-benefits .bn-callout.warn>.bn-ic{color:var(--warn)}
  #v-benefits .bn-stats{margin-bottom:14px}
  #v-benefits .bn-kpi.warn .value{color:var(--warn)} #v-benefits .bn-kpi.bad .value{color:var(--bad)} #v-benefits .bn-kpi.good .value{color:var(--good)}
  #v-benefits .bn-sec,#v-benefits .bn-panel{background:var(--panel);border:1px solid var(--line);border-radius:var(--bn-r);margin-bottom:14px;overflow:hidden}
  #v-benefits .bn-sec.attn{border-color:color-mix(in srgb,var(--bn-accent) 45%,var(--line))}
  #v-benefits .bn-sec-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;padding:14px 16px 10px}
  #v-benefits .bn-sec-head h3{font-size:15px;margin:0;font-weight:650}
  #v-benefits .bn-list{display:flex;flex-direction:column}
  #v-benefits .bn-item{display:flex;align-items:center;gap:14px;width:100%;text-align:left;background:none;border:0;border-top:1px solid var(--line);border-radius:0;padding:12px 16px;font:inherit;color:inherit;cursor:pointer}
  #v-benefits .bn-item.static{cursor:default}
  #v-benefits .bn-list>.bn-item:first-child{border-top:0}
  #v-benefits .bn-item:hover:not(.static){background:color-mix(in srgb,var(--bn-accent) 5%,transparent)}
  #v-benefits .bn-item:focus-visible{outline:2px solid var(--bn-accent);outline-offset:-2px}
  #v-benefits .bn-item.dim{opacity:.55}
  #v-benefits .bn-item-main{display:flex;flex-direction:column;gap:3px;flex:1;min-width:0}
  #v-benefits .bn-item-side{display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex:none;text-align:right;font-size:13px}
  #v-benefits .bn-name{font-weight:580;font-size:14.5px}
  #v-benefits .bn-card{color:var(--muted);font-size:12.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  #v-benefits .bn-amt{font-variant-numeric:tabular-nums;color:var(--muted)} #v-benefits .bn-amt .num{color:var(--text);font-weight:600}
  #v-benefits .bn-tags{display:flex;gap:6px;align-items:center}
  #v-benefits .bn-dl{color:var(--muted);font-size:12.5px;white-space:nowrap}
  #v-benefits .bn-check{width:22px;height:22px;border-radius:50%;background:var(--good);color:#fff;display:grid;place-items:center}
  #v-benefits .bn-check .bn-ic{width:14px;height:14px;stroke-width:3}
  #v-benefits .bn-logo{position:relative;width:var(--s);height:var(--s);flex:none;border-radius:50%;background:hsl(var(--h) 45% 92%);color:hsl(var(--h) 45% 32%);display:grid;place-items:center;font-weight:700;font-size:calc(var(--s)*.42);overflow:hidden;box-shadow:0 0 0 1px var(--line)}
  @media (prefers-color-scheme:dark){#v-benefits .bn-logo{background:hsl(var(--h) 30% 22%);color:hsl(var(--h) 60% 80%)}}
  #v-benefits .bn-logo img{position:absolute;inset:18%;width:64%;height:64%;object-fit:contain;background:transparent}
  #v-benefits .bn-logo:has(img){background:#fff}
  #v-benefits .bn-logo:has(img)>span{visibility:hidden}
  #v-benefits .bn-bar{height:6px;border-radius:999px;background:var(--bn-soft2);overflow:hidden;margin-top:4px;max-width:420px}
  #v-benefits .bn-bar>span{display:block;height:100%;border-radius:inherit;background:var(--bn-accent);transition:width .4s}
  #v-benefits .bn-bar.good>span{background:var(--good)} #v-benefits .bn-bar.bad>span{background:var(--bad)}
  #v-benefits .bn-dots{display:inline-flex;gap:3px} #v-benefits .bn-dots i{width:7px;height:7px;border-radius:50%;background:var(--bn-soft2);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--bn-accent) 30%,transparent)}
  #v-benefits .bn-dots i.full{background:var(--bn-accent);box-shadow:none} #v-benefits .bn-dots i.half{background:linear-gradient(90deg,var(--bn-accent) 50%,var(--bn-soft2) 50%)}
  #v-benefits .bn-dots i.miss{background:color-mix(in srgb,var(--bad) 55%,transparent);box-shadow:none} #v-benefits .bn-dots i.future{opacity:.45}
  #v-benefits .bn-badge{font-size:11.5px;padding:2px 8px;border-radius:999px;background:var(--track);color:var(--muted);white-space:nowrap;font-weight:550}
  #v-benefits .bn-badge.good{color:var(--good);background:color-mix(in srgb,var(--good) 12%,transparent)} #v-benefits .bn-badge.warn{color:var(--warn);background:color-mix(in srgb,var(--warn) 13%,transparent)} #v-benefits .bn-badge.bad{color:var(--bad);background:color-mix(in srgb,var(--bad) 11%,transparent)}
  #v-benefits .bn-badge.accent{color:var(--bn-accent);background:var(--bn-soft2)}
  #v-benefits .bn-empty{padding:14px 16px;color:var(--muted)}
  #v-benefits .bn-hidden>summary{padding:10px 16px;border-top:1px solid var(--line);cursor:pointer;color:var(--muted);font-size:13px}
  #v-benefits .bn-hidden[open]>summary{border-bottom:1px solid var(--line)}
  #v-benefits .bn-add{display:flex;align-items:center;gap:8px;width:100%;justify-content:center;padding:12px;margin-bottom:14px;border:1.5px dashed color-mix(in srgb,var(--bn-accent) 45%,var(--line));border-radius:var(--bn-r);background:none;color:var(--bn-accent);font-weight:600}
  #v-benefits .bn-add.inline{margin:0;width:auto;padding:8px 14px}
  #v-benefits .bn-bonus{background:linear-gradient(135deg,var(--bn-soft),var(--panel));border:1px solid var(--bn-soft2);border-radius:var(--bn-r);padding:14px 16px;margin:0 0 14px}
  #v-benefits .bn-sec .bn-bonus{margin:0 16px 10px}
  #v-benefits .bn-bonus-head{display:flex;gap:12px;align-items:center} #v-benefits .bn-bonus-head>div{flex:1}
  #v-benefits .bn-bonus .bn-bar{height:10px;max-width:none;margin:12px 0 8px}
  #v-benefits .bn-bonus-foot{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:13px;color:var(--muted)}
  #v-benefits .bn-small{font-size:12.5px;padding:4px 10px}
  #v-benefits .bn-pills{display:flex;flex-wrap:wrap;gap:6px} #v-benefits .bn-pill{background:var(--bn-soft);border-radius:999px;padding:4px 10px;font-size:12.5px} #v-benefits .bn-pill strong{color:var(--bn-accent)}
  #v-benefits .bn-perks{margin:10px 0;padding:0 16px 0 36px;font-size:13px;color:var(--muted);line-height:1.6}
  #v-benefits .bn-tablewrap{overflow-x:auto}
  #v-benefits .bn-table{width:100%;border-collapse:collapse;font-size:13.5px}
  #v-benefits .bn-table th,#v-benefits .bn-table td{padding:9px 16px;border-top:1px solid var(--line);text-align:left;vertical-align:top}
  #v-benefits .bn-table th{color:var(--muted);font-weight:550;font-size:12.5px}
  #v-benefits .bn-click{cursor:pointer} #v-benefits .bn-click:hover td{background:color-mix(in srgb,var(--bn-accent) 5%,transparent)}
  #v-benefits .r{text-align:right;font-variant-numeric:tabular-nums}
  #v-benefits .bn-bad{color:var(--bad)} #v-benefits .bn-good{color:var(--good)}
  #v-benefits .bn-carry td{color:var(--bad);font-size:13px}
  #v-benefits .bn-change{padding:10px 16px;border-top:1px solid var(--line);font-size:13.5px}
  #v-benefits .bn-search{display:flex;align-items:center;gap:10px;border:1px solid var(--line);border-radius:12px;padding:0 14px;background:var(--bg)}
  #v-benefits .bn-search:focus-within{border-color:var(--bn-accent);box-shadow:0 0 0 3px var(--bn-soft2)}
  #v-benefits .bn-search input{border:0;background:none;outline:0;flex:1;padding:12px 0;font-size:15px;color:var(--text);box-shadow:none}
  #v-benefits .bn-rank{display:flex;flex-direction:column;gap:6px}
  #v-benefits .bn-rank-row{display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid var(--line);border-radius:12px}
  #v-benefits .bn-rank-row.top{border-color:var(--bn-accent);background:var(--bn-soft)}
  #v-benefits .bn-rank-n{width:22px;height:22px;border-radius:50%;background:var(--track);display:grid;place-items:center;font-size:12px;font-weight:650;flex:none}
  #v-benefits .bn-rank-row.top .bn-rank-n{background:var(--bn-accent);color:#fff}
  #v-benefits .bn-rank-row .bn-item-side strong{font-size:16px;color:var(--bn-accent)}
  #v-benefits .bn-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;padding:0 16px 16px}
  #v-benefits .bn-tile{display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--panel);text-align:left;font:inherit;color:inherit}
  #v-benefits .bn-tile:hover{border-color:var(--bn-accent);background:var(--bn-soft)}
  #v-benefits .bn-tile .art.bn-mini{width:56px}
  #v-benefits .bn-tile-cat{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;font-weight:600}
  #v-benefits .bn-tile-card{font-weight:600;font-size:13.5px} #v-benefits .bn-tile-rate{font-size:12.5px;color:var(--bn-accent);font-weight:600}
  #v-benefits .bn-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;align-items:end;padding:14px 16px;border-top:1px solid var(--line);background:color-mix(in srgb,var(--bn-soft) 50%,transparent)}
  #v-benefits .bn-form label,.bn-dlg .bn-form label{display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--muted)}
  #v-benefits .bn-form input,#v-benefits .bn-form select,.bn-dlg input,.bn-dlg select{font:inherit;font-size:14px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--panel);color:var(--text);min-width:0}
  #v-benefits .bn-rw span{display:flex;gap:4px} #v-benefits .bn-rw input{flex:1}
  #v-benefits .bn-form .primary{background:var(--bn-accent);border-color:var(--bn-accent);color:#fff;display:flex;gap:6px;align-items:center;justify-content:center}
  #v-benefits .bn-row-actions{display:flex;gap:4px}
  #v-benefits .bn-prot-head{align-items:center} #v-benefits .bn-prot-head h3{flex:1}
  #v-benefits .bn-prot{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;padding:0 16px 16px}
  #v-benefits .bn-prot-i{display:flex;gap:12px;padding:12px;border-radius:12px;background:var(--bn-soft)}
  #v-benefits .bn-prot-i .bn-ic{width:22px;height:22px;margin-top:1px}
  #v-benefits .bn-prot-i .bn-name{font-size:13.5px;margin-bottom:2px}
  .bn-dlg{display:flex;flex-direction:column;gap:12px}
  .bn-dlg h3{margin:0;font-size:18px} .bn-dlg h4{margin:6px 0 0;font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
  .bn-dlg .bn-sub{color:var(--muted);font-size:12.5px}
  .bn-dlg .bn-dlg-head{display:flex;gap:14px;align-items:center}
  .bn-dlg .bn-logo{position:relative;width:var(--s);height:var(--s);flex:none;border-radius:50%;background:#fff;display:grid;place-items:center;font-weight:700;font-size:calc(var(--s)*.42);overflow:hidden;box-shadow:0 0 0 1px var(--line);color:hsl(var(--h) 45% 32%)}
  .bn-dlg .bn-logo img{position:absolute;inset:18%;width:64%;height:64%;object-fit:contain} .bn-dlg .bn-logo:has(img)>span{visibility:hidden}
  .bn-dlg .bn-dlg-sum{background:var(--bn-soft);border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:8px}
  .bn-dlg .bn-big{font-size:26px;font-weight:700;font-variant-numeric:tabular-nums}
  .bn-dlg .bn-bar{height:8px;border-radius:999px;background:var(--bn-soft2);overflow:hidden} .bn-dlg .bn-bar>span{display:block;height:100%;background:var(--bn-accent);border-radius:inherit}
  .bn-dlg .bn-bar.good>span{background:var(--good)}
  .bn-dlg .bn-badge{font-size:11.5px;padding:2px 8px;border-radius:999px;background:var(--track);color:var(--muted)} .bn-dlg .bn-badge.good{color:var(--good)} .bn-dlg .bn-badge.bad{color:var(--bad)} .bn-dlg .bn-badge.warn{color:var(--warn)}
  .bn-dlg .bn-hist{display:flex;gap:4px;align-items:flex-end;height:64px;margin-top:4px}
  .bn-dlg .bn-hist-i{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:10.5px;color:var(--muted);height:100%}
  .bn-dlg .bn-hist-bar{flex:1;width:100%;max-width:26px;background:var(--bn-soft2);border-radius:5px;position:relative;overflow:hidden}
  .bn-dlg .bn-hist-bar i{position:absolute;left:0;right:0;bottom:0;background:var(--bn-accent);border-radius:5px}
  .bn-dlg .bn-hist-i.missed .bn-hist-bar{box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--bad) 60%,transparent)} .bn-dlg .bn-hist-i.upcoming{opacity:.45}
  .bn-dlg .bn-steps{margin:0;padding-left:22px;line-height:1.55;font-size:14px} .bn-dlg .bn-steps li{margin:2px 0}
  .bn-dlg .bn-redeem{display:inline-flex;align-items:center;gap:8px;align-self:flex-start;background:var(--bn-accent);color:#fff;text-decoration:none;padding:9px 16px;border-radius:10px;font-weight:600;font-size:14px}
  .bn-dlg .bn-redeem .bn-ic{width:16px;height:16px}
  .bn-dlg .bn-note{margin:0;font-size:13px;color:var(--muted)}
  .bn-dlg .bn-tx{display:flex;flex-direction:column;font-size:13px;border:1px solid var(--line);border-radius:10px}
  .bn-dlg .bn-tx>div{display:grid;grid-template-columns:70px 1fr auto;gap:10px;padding:7px 12px;border-top:1px solid var(--line)} .bn-dlg .bn-tx>div:first-child{border-top:0}
  .bn-dlg .bn-form.stacked{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .bn-dlg .bn-form.stacked .bn-dlg-actions,.bn-dlg .bn-form.stacked p{grid-column:1/-1;margin:0}
  .bn-dlg .bn-form label{display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--muted)}
  .bn-dlg .bn-money{display:flex;align-items:center;gap:6px} .bn-dlg .bn-money input{flex:1}
  .bn-dlg .bn-toggles{display:flex;flex-direction:column;gap:2px;border-top:1px solid var(--line);padding-top:10px}
  .bn-dlg .bn-switch,.bn-dlg .bn-form label.bn-switch{display:flex;flex-direction:row;align-items:flex-start;gap:12px;padding:6px 0;font-size:14px;color:var(--text);cursor:pointer;text-align:left}
  .bn-dlg .bn-switch input{margin-top:1px}
  .bn-dlg .bn-bell{width:40px;height:40px;border-radius:50%;background:var(--bn-soft2);color:var(--bn-accent);display:grid;place-items:center;flex:none} .bn-dlg .bn-bell .bn-ic{width:20px;height:20px}
  .bn-dlg #bn-rem-preview ul{max-height:200px;overflow:auto}
  .bn-dlg .bn-switch input{appearance:none;-webkit-appearance:none;width:36px;height:21px;border-radius:999px;background:var(--track);position:relative;cursor:pointer;flex:none;padding:0;border:0;transition:background .15s}
  .bn-dlg .bn-switch input::after{content:'';position:absolute;top:2.5px;left:2.5px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.3);transition:transform .15s}
  .bn-dlg .bn-switch input:checked{background:var(--bn-accent)} .bn-dlg .bn-switch input:checked::after{transform:translateX(15px)}
  .bn-dlg .bn-switch input:focus-visible{outline:2px solid var(--bn-accent);outline-offset:2px}
  .bn-dlg .bn-dlg-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .bn-dlg button.primary{background:var(--bn-accent);border-color:var(--bn-accent)}
  #v-benefits .bn-art-fallback{width:176px;aspect-ratio:1.586;border-radius:11px;background:linear-gradient(135deg,#555,#222);color:#fff;font-size:11px;padding:10px;box-sizing:border-box}
  #v-benefits .view-head .ghost{display:inline-flex;align-items:center;gap:6px} #v-benefits .view-head .bn-ic{width:15px;height:15px}
  #v-benefits .bn-loading{padding:24px;color:var(--muted)}
  @media (max-width:760px){
    #v-benefits .bn-hero{grid-template-columns:1fr;justify-items:center;padding:18px 16px;gap:16px}
    #v-benefits .bn-hero-body{width:100%} #v-benefits .bn-hero-name{text-align:center}
    #v-benefits .bn-hero-body>.bn-sub:first-of-type{text-align:center}
    #v-benefits .bn-hero-art .art.big{width:240px} #v-benefits .bn-stack{width:240px;height:170px} #v-benefits .bn-stack-i .art.big{width:200px}
    #v-benefits .bn-toolbar{flex-direction:column;align-items:stretch} #v-benefits .bn-year{justify-content:center}
  }
  @media (max-width:640px){
    #v-benefits .bn-item{gap:10px;padding:11px 12px} #v-benefits .bn-logo{--s:32px!important}
    #v-benefits .bn-table th,#v-benefits .bn-table td{padding:8px 10px}
    #v-benefits .bn-prot{grid-template-columns:1fr} #v-benefits .bn-tiles{grid-template-columns:repeat(2,1fr)}
    .bn-dlg .bn-form.stacked{grid-template-columns:1fr}
  }
  body.privacy #v-benefits .num,body.privacy .bn-dlg .num{filter:blur(7px)}`;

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
    catch (e) {
      sec.innerHTML = `<div class="view-head"><h2 tabindex="-1">Benefits</h2></div><div class="view-error" role="alert"><span>Couldn't load benefits: ${esc(e.message)}</span><button type="button" id="bn-retry">Try again</button></div>`;
      sec.querySelector('#bn-retry').onclick = () => show(true);
    } finally { loading = null; }
  }

  mount();
  // invalidate(): after a sync, the next visit recomputes from fresh transactions
  // Shared access to the saved state for other modules (bills.js), so there's one writer and nothing gets overwritten.
  let stateLoaded = null;
  window.BenefitsState = {
    async get() { if (!serverState) await (stateLoaded ||= loadState()); return state; },
    async patch(fn) { if (!serverState) await (stateLoaded ||= loadState()); fn(state); saveState(); if (model) model = compute(model.catalog, model.cards, model.unmatched); return state; },
  };
  window.BenefitsTab = { show: () => show(false), reload: () => show(true), invalidate: () => { model = null; }, get model() { return model; } };
})();
