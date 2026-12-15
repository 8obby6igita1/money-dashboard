/* Shared benefit logic for money.dionshields.com.
 * Loaded by the dashboard (<script src="/benefits-engine.js">, sets window.BenefitsEngine) and inlined into the
 * n8n "Benefit Reminders" Code node by n8n/build_reminder_nodes.py, so the tab and the push reminders always agree.
 * Pure functions only: no DOM, no fetch. `S` is the saved benefits state document.
 */
(function (root) {
  'use strict';
  const money = (n, d) => { d = d ?? (Math.abs(n) % 1 > 0.004 && Math.abs(n) < 100 ? 2 : 0); return (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); };
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const daysBetween = (a, b) => Math.round((b - a) / 86400000);
  const re = s => (s ? new RegExp(s, 'i') : null);
  const reLit = s => new RegExp(String(s).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*'), 'i');
  const text = t => `${t.merchant_name || ''} ${t.name || ''}`;
  const isFeeOrInterest = t => t.category === 'BANK_FEES' || /interest|late fee|annual (membership )?fee|renewal membership fee|finance charge/i.test(t.name || '');
  const isPayment = t => /payment|autopay|pymt|thank you/i.test(t.name || '');
  const isPurchase = t => t.amount > 0 && !isFeeOrInterest(t) && !isPayment(t);
  const fmtDate = d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
  const fmtFull = d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // ---------- periods ----------
  function periodFor(b, card, at) {
    const y = at.getFullYear(), m = at.getMonth();
    switch (b.cadence) {
      case 'monthly': return { key: `${y}-${pad(m + 1)}`, start: new Date(y, m, 1), end: new Date(y, m + 1, 0), label: at.toLocaleString(undefined, { month: 'long' }), short: at.toLocaleString(undefined, { month: 'narrow' }) };
      case 'quarterly': { const q = Math.floor(m / 3); return { key: `${y}-Q${q + 1}`, start: new Date(y, q * 3, 1), end: new Date(y, q * 3 + 3, 0), label: `Q${q + 1}`, short: `Q${q + 1}` }; }
      case 'semiannual': { const h = m < 6 ? 0 : 1; return { key: `${y}-H${h + 1}`, start: new Date(y, h * 6, 1), end: new Date(y, h * 6 + 6, 0), label: h ? 'Jul to Dec' : 'Jan to Jun', short: h ? 'H2' : 'H1' }; }
      case 'calendar': {
        const end = b.deadlineMonthDay ? new Date(y, +b.deadlineMonthDay.split('-')[0] - 1, +b.deadlineMonthDay.split('-')[1]) : new Date(y, 11, 31);
        return { key: `${y}`, start: new Date(y, 0, 1), end, label: String(y), short: String(y) };
      }
      case 'anniversary': {
        if (!card.feeDate) return { key: `${y}`, start: new Date(y, 0, 1), end: new Date(y, 11, 31), label: `${y} (card anniversary unknown)`, short: String(y), guessed: true };
        let s = new Date(card.feeDate);
        while (new Date(s.getFullYear() + 1, s.getMonth(), s.getDate()) <= at) s = new Date(s.getFullYear() + 1, s.getMonth(), s.getDate());
        while (s > at) s = new Date(s.getFullYear() - 1, s.getMonth(), s.getDate());
        const e = addDays(new Date(s.getFullYear() + 1, s.getMonth(), s.getDate()), -1);
        return { key: `anniv-${ymd(s)}`, start: s, end: e, label: `Card year ${fmtFull(s)} to ${fmtFull(e)}`, short: 'Card yr' };
      }
      case 'multiyear': return { key: 'multi', start: addDays(at, -365 * (b.years || 4)), end: null, label: `Once every ${b.years || 4} years`, short: 'Multi-yr' };
      case 'once': return { key: 'once', start: new Date(2025, 0, 1), end: b.ends ? parse(b.ends) : null, label: b.ends ? `One time, by ${fmtFull(parse(b.ends))}` : 'One time', short: 'Once' };
      default: return null; // perk / status
    }
  }
  const CADENCE_TEXT = { monthly: 'Resets monthly', quarterly: 'Resets quarterly', semiannual: 'Resets every 6 months', calendar: 'Resets every January', anniversary: 'Resets on your card anniversary', multiyear: 'Once every few years', once: 'One time' };
  // every period of this benefit that falls in calendar year Y
  function periodsInYear(b, card, Y, now) {
    const cur = Y === now.getFullYear();
    const at = (m, d = 15) => new Date(Y, m, d);
    switch (b.cadence) {
      case 'monthly': return [...Array(12).keys()].map(m => periodFor(b, card, at(m)));
      case 'quarterly': return [1, 4, 7, 10].map(m => periodFor(b, card, at(m)));
      case 'semiannual': return [2, 8].map(m => periodFor(b, card, at(m)));
      case 'calendar': return [periodFor(b, card, at(6))];
      case 'anniversary': {
        const list = [periodFor(b, card, cur ? now : new Date(Y, 11, 31))];
        const prev = periodFor(b, card, addDays(list[0].start, -1));
        if (!list[0].guessed && prev.end.getFullYear() === Y && prev.start.getFullYear() <= Y) list.unshift(prev);
        return list;
      }
      case 'multiyear': case 'once': return cur ? [periodFor(b, card, now)] : [];
      default: return [];
    }
  }
  const periodValue = (b, p) => +(b.periodValues?.[String(p.start.getMonth() + 1)] ?? b.value ?? 0);

  // One benefit in one period: how much was used, and what that means.
  function measure(b, card, p, now, S) {
    const v = periodValue(b, p);
    const tr = b.track || { type: 'manual' };
    const key = `${b.id}|${p.key}`;
    const inP = t => { const d = parse(t.date); return d >= p.start && (!p.end || d <= p.end); };
    const m = { p, key, value: v, used: 0, status: 'open', detail: '', matches: [], estimate: false, uncapped: tr.type === 'credit' && !(b.value > 0) };
    if (tr.type === 'credit') {
      const r = re(tr.creditRe);
      m.matches = card.tx.filter(t => t.amount < 0 && !isPayment(t) && inP(t) && r.test(text(t)));
      m.used = m.matches.reduce((s, t) => s - t.amount, 0);
      if (b.account === 'basic' && card.role === 'au') m.detail = 'Posts to the basic cardmember account, so it may not show here.';
    } else if (tr.type === 'spend') {
      const r = re(tr.spendRe);
      m.matches = card.tx.filter(t => t.amount > 0 && inP(t) && r.test(text(t)));
      const spent = m.matches.reduce((s, t) => s + t.amount, 0);
      if (spent > 0) { m.used = Math.min(spent, v || spent); m.estimate = true; m.detail = `${money(spent, 2)} of qualifying spend this period` + (b.account === 'basic' && card.role === 'au' ? ' (the credit posts to the basic account)' : ''); }
    } else if (tr.type === 'threshold') {
      const spend = card.tx.filter(t => isPurchase(t) && inP(t)).reduce((s, t) => s + t.amount, 0);
      m.progress = Math.min(1, spend / tr.threshold);
      m.thresholdSpend = spend;
      m.detail = `${money(spend)} of ${money(tr.threshold)} spent` + (p.end && spend < tr.threshold ? `, ${money(tr.threshold - spend)} to go by ${fmtDate(p.end)}` : '');
      m.used = spend >= tr.threshold ? v : 0;
    }
    if (S.amounts?.[key] != null) { m.used = +S.amounts[key]; m.manual = 'amount'; m.estimate = false; }
    else if (S.used[key]) { m.used = Math.max(m.used, v); m.manual = 'used'; m.estimate = false; }
    if (m.uncapped) m.status = m.used > 0 ? 'used' : (p.start > now ? 'upcoming' : 'open');
    else if (v > 0 && m.used >= v * 0.95) m.status = m.estimate ? 'likely' : 'used';
    else if (m.used > 0) m.status = m.estimate ? 'likely' : 'partial';
    else if (p.start > now) m.status = 'upcoming';
    else if (p.end && p.end < now) m.status = 'missed';
    if (m.manual === 'used') m.status = 'used';
    m.usedCapped = m.uncapped ? m.used : Math.min(m.used, v);
    m.remaining = m.uncapped || ['used', 'likely'].includes(m.status) ? 0 : Math.max(0, v - m.used);
    return m;
  }

  // One benefit across the selected year, plus where it stands today.
  function evaluate(b, card, Y, now, S) {
    const e = { b, card, enrolled: !!S.enrolled[b.id], dismissed: !!S.dismissed[b.id], kind: 'credit' };
    const curP = periodFor(b, card, now);
    if (!curP) { e.kind = 'perk'; e.status = 'perk'; return e; }
    if (b.track?.type === 'threshold') e.kind = 'threshold';
    else if (b.track?.type === 'credit' && !(b.value > 0)) e.kind = 'uncapped';
    else if (!(b.value > 0)) e.kind = 'perk';
    const ps = periodsInYear(b, card, Y, now);
    e.periods = ps.map(p => measure(b, card, p, now, S));
    const isCurYear = Y === now.getFullYear();
    // the period that matters today (or the last one of a past year)
    e.cur = (isCurYear && e.periods.find(m => m.p.start <= now && (!m.p.end || m.p.end >= now))) || (isCurYear ? measure(b, card, curP, now, S) : e.periods[e.periods.length - 1]);
    if (!e.cur) { e.kind = 'none'; return e; }
    if (b.ends && parse(b.ends) < now) e.ended = true;
    e.status = e.ended ? 'expired' : e.cur.status;
    e.yearValue = e.periods.reduce((s, m) => s + (m.uncapped ? 0 : m.value), 0);
    e.yearUsed = e.periods.reduce((s, m) => s + m.usedCapped, 0);
    e.yearMissed = e.periods.filter(m => m.status === 'missed').reduce((s, m) => s + m.remaining, 0);
    e.remaining = e.cur.remaining;
    const end = b.ends && (!e.cur.p.end || parse(b.ends) < e.cur.p.end) ? parse(b.ends) : e.cur.p.end;
    e.deadline = end;
    e.daysLeft = end && isCurYear ? daysBetween(now, end) : null;
    e.progress = e.kind === 'threshold' ? (e.cur.progress || 0) : e.cur.value ? Math.min(1, e.cur.usedCapped / e.cur.value) : (e.cur.used > 0 ? 1 : 0);
    return e;
  }

  function relevantTo(e, S) {
    if (S.relevant?.[e.b.id]) return true;
    if (!e.b.optional) return true;
    const r = re(e.b.track?.spendRe || e.b.track?.creditRe);
    const since = ymd(addDays(today(), -365));
    return !!r && e.card.tx.some(t => t.date >= since && r.test(text(t)));
  }
  const ownable = e => e.b.auEligible !== false;

  // ---------- offers & welcome bonuses ----------
  function evalOffer(o, cards, now) {
    const card = cards.find(c => c.key === o.cardKey);
    const r = reLit(o.merchant);
    const from = o.added ? o.added.slice(0, 10) : '0000';
    const until = o.expires || '9999';
    const tx = card ? card.tx.filter(t => t.date >= from && t.date <= until && r.test(text(t))) : [];
    const spent = tx.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0);
    const credited = card ? card.tx.filter(t => t.date >= from && t.amount < 0 && !isPayment(t) && r.test(text(t))).reduce((s, t) => s - t.amount, 0) : 0;
    const exp = o.expires ? parse(o.expires) : null;
    const daysLeft = exp ? daysBetween(now, exp) : null;
    let status = 'saved';
    if (o.done || credited > 0) status = 'credited';
    else if (spent >= (+o.spend || 0.01)) status = 'spent';
    else if (exp && exp < now) status = 'expired';
    const reward = o.rewardType === '%' ? `${o.reward}% back` : `${money(+o.reward || 0)} back`;
    return { o, card, spent, credited, tx, daysLeft, status, exp, reward };
  }
  function evalBonus(card, bn, now) {
    const start = bn.start ? parse(bn.start) : null;
    const end = bn.deadline ? parse(bn.deadline) : null;
    const spend = card.tx.filter(t => isPurchase(t) && (!start || parse(t.date) >= start) && (!end || parse(t.date) <= end)).reduce((s, t) => s + t.amount, 0);
    const target = +bn.target || 0;
    const left = Math.max(0, target - spend);
    const daysLeft = end ? daysBetween(now, end) : null;
    const perDay = daysLeft > 0 ? left / daysLeft : left;
    return { card, bn, spend, target, left, daysLeft, perDay, done: spend >= target && target > 0, progress: target ? Math.min(1, spend / target) : 0, end };
  }



  // ---------- classification & earning ----------
  function buildClassifier(catalog) {
    const order = ['costcogas', 'grocery', 'costco', 'amazon', 'alaska', 'united', 'airline', 'hotel', 'carrental', 'fooddelivery', 'rideshare', 'streaming', 'tickets', 'homeimprovement', 'department', 'drugstore', 'utilities', 'gas'];
    const CAT_ORDER = order.filter(k => catalog.categories[k]).map(k => [k, re(catalog.categories[k])]);
    return t => {
      const s = text(t);
      for (const [k, r] of CAT_ORDER) if (r.test(s)) return k;
      return catalog.plaidCategoryMap[t.category] || 'other';
    };
  }
  const FALLBACK = { alaska: ['airline', 'travel'], united: ['airline', 'travel'], airline: ['travel'], hotel: ['travel'], carrental: ['travel'], rideshare: ['transit'], fooddelivery: ['dining'], costcogas: ['gas'], streaming: ['entertainment'], tickets: ['entertainment'] };
  function rateFor(card, cat, date) {
    for (const r of card.rotating || []) {
      if (date >= r.from && date <= r.to && r.cats.includes(cat)) return { rate: r.rate, cap: r.cap, capKey: r.from, rotating: r.label };
    }
    const e = card.earn || {};
    for (const c of [cat, ...(FALLBACK[cat] || [])]) if (e[c] != null) return { rate: e[c], via: c };
    return { rate: e.default ?? 1, via: 'default' };
  }
  const cpd = (card, cat, date) => rateFor(card, cat, date).rate * (card.currency?.cpp ?? 1);
  const isCash = c => c.currency?.unit === 'cash' || /cash/i.test(c.currency?.unit || '');
  const rateText = (c, r) => `${r}${isCash(c) ? '%' : 'x'}`;
  const CAT_LABEL = { grocery: 'Groceries', dining: 'Dining', costco: 'Costco', costcogas: 'Costco gas', amazon: 'Amazon', alaska: 'Alaska Airlines', united: 'United Airlines', airline: 'Other airlines', hotel: 'Hotels', carrental: 'Car rental', rideshare: 'Uber / Lyft', fooddelivery: 'Food delivery', streaming: 'Streaming', tickets: 'Event tickets', homeimprovement: 'Home improvement', department: 'Department stores', drugstore: 'Drugstores', utilities: 'Utilities & phone', gas: 'Gas', travel: 'Other travel', entertainment: 'Entertainment', transit: 'Transit', other: 'Everything else' };

  // ---------- best card at a merchant (extension, Ask, Best card tab) ----------
  const r2 = n => Math.round(n * 100) / 100;
  // Turn a hostname like "www.homedepot.com" into a merchant word ("homedepot").
  const merchantFromHost = host => String(host || '').toLowerCase().replace(/^www\d?\.|^m\.|^shop\.|^store\./, '').split('.').slice(0, -1).pop() || '';
  function bestCard(catalog, cards, S, now, q) {
    S = { enrolled: {}, used: {}, amounts: {}, dismissed: {}, relevant: {}, offers: [], bonuses: {}, portals: [], ...(S || {}) };
    const classify = buildClassifier(catalog);
    const names = [q.merchant, q.siteName, merchantFromHost(q.domain)].filter(Boolean).map(String);
    const probe = names.join(' ');
    let cat = q.category ? String(q.category).toLowerCase() : 'other';
    if (!q.category) for (const n of names) { const c = classify({ merchant_name: n, name: n, category: null }); if (c !== 'other') { cat = c; break; } }
    // domains run words together ("alaskaair", "homedepot"): retry with spaces dropped from both sides
    if (!q.category && cat === 'other') {
      const order = ['costcogas', 'grocery', 'costco', 'amazon', 'alaska', 'united', 'airline', 'hotel', 'carrental', 'fooddelivery', 'rideshare', 'streaming', 'tickets', 'homeimprovement', 'department', 'drugstore', 'utilities', 'gas'];
      const compact = names.map(n => n.toLowerCase().replace(/[^a-z0-9]/g, ''));
      outer: for (const k of order) {
        const src = catalog.categories[k]; if (!src) continue;
        for (const alt of src.split('|')) {
          const w = alt.toLowerCase().replace(/\\[sb]\*?\+?|\\.|[^a-z0-9]/g, '');
          if (w.length >= 4 && compact.some(c => c.includes(w) || (c.length >= 5 && w.includes(c)))) { cat = k; break outer; }
        }
      }
    }
    const date = ymd(now);
    const ov = (catalog.routingOverrides || {})[cat];
    const ovHit = ov && (!ov.re || !probe || new RegExp(ov.re, 'i').test(probe));
    const ranked = cards.filter(c => c.role !== 'mirror').map(c => {
      const r = rateFor(c, cat, date);
      const cents = r.rate * (c.currency?.cpp ?? 1);
      const notes = []; let bonus = 0, triggers = 0;
      if (r.rotating) notes.push(`Rotating 5% this quarter (${r.rotating})`);
      if (probe) for (const b of c.benefits) {
        const rx = b.track && (b.track.spendRe || b.track.creditRe);
        if (!rx || !new RegExp(rx, 'i').test(probe)) continue;
        const e = evaluate(b, c, now.getFullYear(), now, S);
        if (e.remaining > 0 && ['open', 'partial'].includes(e.status) && ownable(e) && !e.dismissed) { notes.push(`Triggers ${b.name}: ${money(e.remaining)} left this period`); bonus += 100; triggers++; }
      }
      // a household routing rule for the whole category beats a credit trigger; a merchant-specific rule only applies while its credit is open
      if (ovHit && ov.card === c.key) { if (!ov.re) { notes.push(ov.why); bonus += 150; } else if (triggers) { notes.push(ov.why); bonus += 50; } }
      if (c.role === 'business') notes.push('Business card');
      return { key: c.key, card: c.name, mask: c.acct?.mask || '', role: c.role, rate: r.rate, earn: rateText(c, r.rate), unit: c.currency?.unit || '', cents: r2(cents), notes, score: cents + bonus };
    }).sort((a, b) => b.score - a.score || (a.role === 'business') - (b.role === 'business'));
    const match = s => { const t = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return t.length > 2 && names.some(n => { const m = n.toLowerCase().replace(/[^a-z0-9]/g, ''); return m && (m.includes(t) || t.includes(m)); }); };
    const offers = (S.offers || []).filter(o => match(o.merchant)).map(o => evalOffer(o, cards, now)).filter(x => x.status === 'saved' || x.status === 'spent')
      .map(x => ({ merchant: x.o.merchant, card: x.card ? x.card.name : '', reward: x.reward, spend: +x.o.spend || 0, expires: x.o.expires, daysLeft: x.daysLeft, status: x.status }));
    const portals = (S.portals || []).filter(p => match(p.store)).sort((a, b) => (parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0));
    return { category: cat, categoryLabel: CAT_LABEL[cat] || cat, merchant: q.merchant || q.siteName || merchantFromHost(q.domain), ranked: ranked.map(({ score, ...x }) => x), offers, portals };
  }

  // Annual fee date from the card's own transactions (drives anniversary-year credits).
  function prepCard(def, acct, tx) {
    const c = { ...def, acct, tx: (tx || []).filter(t => !t.pending || t.amount > 0) };
    const fee = c.tx.filter(t => t.amount > 0 && /annual (membership )?fee|renewal membership fee/i.test(t.name || '')).sort((a, b) => b.date.localeCompare(a.date))[0];
    c.feeDate = fee ? parse(fee.date) : null;
    c.feePosted = fee ? fee.amount : null;
    return c;
  }
  function matchCards(catalog, accounts) {
    const cards = [];
    for (const def of catalog.cards) {
      const acct = accounts.find(a => !cards.some(c => c.acct === a) && (def.match.mask ? a.mask === def.match.mask : new RegExp(def.match.nameRe, 'i').test(`${a.display_name || ''} ${a.official_name || ''} ${a.name || ''}`)));
      if (acct) cards.push({ def, acct });
    }
    return cards;
  }

  // ---------- push reminders ----------
  const REMINDER_DEFAULTS = { enabled: true, credits: true, offers: true, bonuses: true, enroll: true, leadDays: 7, monthlyLeadDays: 3 };
  const isoWeek = d => { const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 3 - ((d.getDay() + 6) % 7)); const w1 = new Date(t.getFullYear(), 0, 4); return `${t.getFullYear()}-W${pad(1 + Math.round(((t - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7))}`; };
  /* Returns { items: [{ key, line, days, urgent, kind }], prefs }. `sent` is a Set of keys already notified.
     Credits: one heads-up at leadDays (monthlyLeadDays for monthly credits) and a last call the day before.
     Offers: 3 days and 1 day before expiry. Welcome bonus: 14 and 3 days left while short, and a weekly pace check on Mondays.
     Enrollment: Mondays, one line per benefit still not enrolled. */
  function reminders(catalog, cards, S, now, sent) {
    S = { enrolled: {}, used: {}, amounts: {}, dismissed: {}, relevant: {}, offers: [], bonuses: {}, ...(S || {}) };
    const P = { ...REMINDER_DEFAULTS, ...(S.reminders || {}) };
    const items = [];
    if (!P.enabled) return { items, prefs: P };
    const Y = now.getFullYear();
    const push = (key, line, days, kind) => { if (!sent.has(key)) items.push({ key, line, days, urgent: days != null && days <= 1, kind }); };
    for (const c of cards) for (const b of c.benefits) {
      const e = evaluate(b, c, Y, now, S);
      if (e.dismissed || !ownable(e) || !relevantTo(e, S)) continue;
      if (P.enroll && b.enroll && !e.enrolled && now.getDay() === 1) push(`${b.id}|enroll|${isoWeek(now)}`, `Enroll: ${b.name} (${c.name})`, null, 'enroll');
      if (!P.credits || e.kind !== 'credit' || !['open', 'partial'].includes(e.status) || e.daysLeft == null || e.cur.p.guessed || b.cadence === 'multiyear') continue;
      if (!(e.remaining > 0 || b.track?.type === 'manual')) continue;
      const lead = b.cadence === 'monthly' ? P.monthlyLeadDays : P.leadDays;
      const base = `${b.id}|${e.cur.p.key}`;
      const amt = e.remaining > 0 ? `${money(e.remaining)} left` : 'not marked used';
      const when = e.daysLeft === 0 ? 'ends today' : e.daysLeft === 1 ? 'ends tomorrow' : `ends in ${e.daysLeft} days`;
      if (e.daysLeft <= 1 && e.daysLeft >= 0) push(`${base}|d1`, `${b.name} (${c.name}): ${amt}, ${when}`, e.daysLeft, 'credit');
      else if (e.daysLeft <= lead && e.daysLeft > 1) push(`${base}|d${lead}`, `${b.name} (${c.name}): ${amt}, ${when}`, e.daysLeft, 'credit');
    }
    if (P.offers) for (const o of S.offers || []) {
      const x = evalOffer(o, cards, now);
      if (x.status !== 'saved' || x.daysLeft == null || x.daysLeft < 0) continue;
      const line = `${o.merchant} offer on ${x.card ? x.card.name : 'card'}: ${x.reward}${+o.spend ? ` on ${money(+o.spend)}+` : ''}, ${x.daysLeft === 0 ? 'ends today' : `${x.daysLeft} day${x.daysLeft === 1 ? '' : 's'} left`}`;
      if (x.daysLeft <= 1) push(`offer|${o.id}|d1`, line, x.daysLeft, 'offer');
      else if (x.daysLeft <= 3) push(`offer|${o.id}|d3`, line, x.daysLeft, 'offer');
    }
    if (P.bonuses) for (const [k, bn] of Object.entries(S.bonuses || {})) {
      const c = cards.find(x => x.key === k);
      if (!c) continue;
      const x = evalBonus(c, bn, now);
      if (x.done || x.daysLeft == null || x.daysLeft < 0) continue;
      const line = `Welcome bonus on ${c.name}: ${money(x.left)} to go, ${x.daysLeft} days left (about ${money(x.perDay)}/day)`;
      if (x.daysLeft <= 3) push(`bonus|${k}|${bn.deadline}|d3`, line, x.daysLeft, 'bonus');
      else if (x.daysLeft <= 14) push(`bonus|${k}|${bn.deadline}|d14`, line, x.daysLeft, 'bonus');
      else if (now.getDay() === 1) push(`bonus|${k}|${isoWeek(now)}`, line, x.daysLeft, 'bonus');
    }
    // enrollment nags go out as one line
    const en = items.filter(i => i.kind === 'enroll');
    if (en.length > 1) {
      items.splice(0, items.length, ...items.filter(i => i.kind !== 'enroll'));
      items.push({ key: en[0].key, keys: en.map(i => i.key), line: `${en.length} benefits still need enrollment: ${en.map(i => i.line.replace(/^Enroll: /, '')).join('; ')}`, days: null, urgent: false, kind: 'enroll' });
    }
    for (const i of items) i.keys = i.keys || [i.key];
    items.sort((a, b) => (a.days ?? 99) - (b.days ?? 99));
    return { items, prefs: P };
  }

  const E = { money, pad, ymd, today, parse, addDays, daysBetween, re, reLit, text, isFeeOrInterest, isPayment, isPurchase, fmtDate, fmtFull, plural,
    periodFor, periodsInYear, periodValue, CADENCE_TEXT, measure, evaluate, relevantTo, ownable, evalOffer, evalBonus, prepCard, matchCards,
    reminders, REMINDER_DEFAULTS, buildClassifier, rateFor, cpd, isCash, rateText, CAT_LABEL, bestCard, merchantFromHost };
  root.BenefitsEngine = E;
  if (typeof module !== 'undefined' && module.exports) module.exports = E;
})(typeof window !== 'undefined' ? window : globalThis);
