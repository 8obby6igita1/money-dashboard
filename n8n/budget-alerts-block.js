try {
  const stDoc = $('Budget State').first()?.json || {};
  const sp = (stDoc.state_json ? JSON.parse(stDoc.state_json) : {}).spending || {};
  if ((sp.budgets || []).length && !(sp.alerts && sp.alerts.enabled === false)) {
    const src = await this.helpers.httpRequest({ url: 'https://money.dionshields.com/spending-engine.js', json: false });
    const SE = new Function('globalThis', 'window', 'module', String(src) + '\nreturn globalThis.SpendingEngine;')({}, undefined, undefined);
    const [py, pm, pd] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).split('-').map(Number);
    const today = new Date(py, pm - 1, pd);
    const accts = [
      ...rows('Alert Cards').filter(a => a.account_id).map(a => ({ account_id: a.account_id, type: 'credit' })),
      ...rows('Alert Accounts').filter(a => a.account_id).map(a => ({ account_id: a.account_id, type: a.type })),
    ];
    const tx = rows('Budget Txns').filter(t => t.date && t.account_id).map(t => ({ transaction_id: t.transaction_id, account_id: t.account_id,
      date: String(t.date).slice(0, 10), amount: +t.amount, name: t.name || '', merchant_name: t.merchant_name || '',
      category: t.category || (t.personal_finance_category && t.personal_finance_category.primary) || null, pending: !!t.pending }));
    const prepared = SE.prepare(tx, accts, sp);
    const label = c => c.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, x => x.toUpperCase());
    const p = SE.period('month', 0, today);
    const byId = Object.fromEntries(SE.budgets(prepared, p, sp).map(b => [b.id, b]));
    for (const a of SE.budgetAlerts(prepared, sp, today, {})) {
      const b = byId[a.key.split('|')[1]]; if (!b) continue;
      add('budget|' + a.key, a.level === 'over' ? 4 : 3,
        a.level === 'over' ? 'Over budget: ' + label(b.category) : Math.round(b.pct * 100) + '% of ' + label(b.category) + ' budget',
        a.text, [a.level === 'over' ? 'rotating_light' : 'warning'], DASH + '#spending');
    }
  }
} catch (e) { console.log('budget alerts skipped: ' + e.message); }
