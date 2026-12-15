// Apple Card: statement import and settings. Plaid can't reach Apple Card, so its data comes from the
// monthly statement export (OFX/QFX or CSV) plus an optional iPhone Shortcut that posts purchases as they
// happen. Backend: n8n/build_apple_nodes.py (POST cards-api/apple/import, cards-api/apple/settings, apple-card/txn).
// Uses index.html's globals: BASE, api, modal, toast, toastError, runButton, money, fmtDate, esc, route.
(() => {
  const ACCOUNT_ID = 'apple-card', ITEM_ID = 'manual-apple-card';
  const SHORTCUT_URL = BASE.replace(/\/cards-api$/, '') + '/apple-card/txn';
  const css = document.createElement('style');
  css.textContent = `.modal input.apple-in { font: inherit; width: 100%; box-sizing: border-box; padding: 8px 10px; margin-bottom: 8px;
    border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: var(--text); }`;
  document.head.appendChild(css);
  const isApple = c => c && (c.account_id === ACCOUNT_ID || c.item_id === ITEM_ID);
  const field = (id, label, attrs = '', help = '') => `<label class="cell-label" for="${id}">${label}</label>
    ${help ? `<p class="note" style="margin:2px 0 6px">${help}</p>` : ''}<input id="${id}" class="apple-in" ${attrs}>`;

  // ---------- import ----------
  function openImport(card, btn) {
    const first = !card;
    const w = modal(`<h3>${first ? 'Add Apple Card' : 'Import Apple Card statement'}</h3>
      <p class="note" style="margin:0">Plaid can't connect to Apple Card, so it comes in from your monthly statement.
        On iPhone: <strong>Wallet → Apple Card → Card Balance → a statement → Export Transactions</strong>, then pick <strong>OFX</strong>
        (it includes the statement balance). CSV works too. Importing the same month again replaces it, so there are no duplicates.</p>
      <label class="btn-like" for="ap-file" tabindex="0" role="button" style="justify-self:start">Choose file…</label>
      <input id="ap-file" type="file" accept=".ofx,.qfx,.csv,.qbo,application/x-ofx,text/csv,text/plain" hidden>
      <div class="note" id="ap-file-name">No file chosen</div>
      <details${first ? ' open' : ''}><summary class="note">Statement details (optional)</summary>
        <div style="display:grid;gap:4px;margin-top:8px">
          ${field('ap-bal', 'Statement balance', 'type="text" inputmode="decimal" autocomplete="off" placeholder="From the PDF; OFX already has it"',
                  'Needed for a CSV when the previous month isn\'t imported yet.')}
          ${field('ap-min', 'Minimum payment', 'type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 35.00"',
                  'Not in the export. It\'s on the statement and in Wallet.')}
          ${field('ap-due', 'Due date', 'type="date"', 'Defaults to the last day of the next month.')}
          ${first ? field('ap-mask', 'Last 4 digits', 'type="text" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="On the titanium card or in Wallet"') : ''}
        </div></details>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button data-close>Cancel</button><button class="primary" id="ap-go" disabled>Import</button></div>`);
    let file = null;
    const fileIn = w.querySelector('#ap-file');
    fileIn.addEventListener('change', () => {
      file = fileIn.files[0] || null;
      w.querySelector('#ap-file-name').textContent = file ? `${file.name} · ${(file.size / 1024).toFixed(0)} KB` : 'No file chosen';
      w.querySelector('#ap-go').disabled = !file;
    });
    w.querySelector('label[for=ap-file]').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } });
    w.querySelector('#ap-go').addEventListener('click', async e => {
      if (!file) return;
      if (file.size > 3 * 1024 * 1024) return toast('That file is larger than one statement should be.', { type: 'error' });
      const val = id => w.querySelector('#' + id)?.value.trim() || '';
      const body = { text: await file.text(), filename: file.name };
      if (val('ap-bal')) body.statement_balance = val('ap-bal');
      if (val('ap-min')) body.minimum_payment = val('ap-min');
      if (val('ap-due')) body.next_due_date = val('ap-due');
      if (val('ap-mask')) body.mask = val('ap-mask');
      let res;
      try { res = await runButton(e.currentTarget, () => api(BASE + '/apple/import', { method: 'POST', body: JSON.stringify(body) }), { done: null }); }
      catch (err) { return toastError('Import failed', err); }
      w.close();
      const range = `${fmtDate(res.start)} to ${fmtDate(res.end)}`;
      toast(`Imported ${res.count} transactions (${range}). Balance ${money(res.current_balance)}, due ${fmtDate(res.next_due_date)}.`, { timeout: 8000 });
      if (res.needs_balance) toast('This file has no statement balance. Add it in Apple Card settings so the balance is right.',
        { type: 'error', actionLabel: 'Settings', onAction: () => openSettings() });
      if (location.hash !== '#card/' + ACCOUNT_ID) location.hash = 'card/' + ACCOUNT_ID; else route();
      btn?.focus?.();
    });
  }

  // ---------- settings + Shortcut ----------
  function randomToken() {
    const b = new Uint8Array(32); crypto.getRandomValues(b);
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function openSettings() {
    const c = (await api(BASE + '/cards')).find(isApple);
    if (!c) return openImport(null);
    const w = modal(`<h3>Apple Card settings</h3>
      <div style="display:grid;gap:4px">
        ${field('as-bal', 'Statement balance', `type="text" inputmode="decimal" autocomplete="off" value="${c.last_statement_balance ?? ''}"`,
                `Statement closed ${fmtDate(c.last_statement_date)}. The current balance is this plus everything since.`)}
        ${field('as-min', 'Minimum payment', `type="text" inputmode="decimal" autocomplete="off" value="${c.minimum_payment ?? ''}"`)}
        ${field('as-due', 'Due date', `type="date" value="${esc(c.next_due_date || '')}"`)}
        ${field('as-mask', 'Last 4 digits', `type="text" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(c.mask || '')}"`)}
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button data-close>Cancel</button><button class="primary" id="as-save">Save</button></div>
      <hr style="border:0;border-top:1px solid var(--line);margin:4px 0">
      <strong>Live purchases from iPhone</strong>
      <p class="note" style="margin:0">An iPhone Shortcuts automation can send each Apple Pay purchase here as you tap, so the balance stays current
        between statements. They show as pending until the statement that covers them is imported. It only sees Apple Pay taps on that iPhone,
        not online, titanium card, refund or payment activity.</p>
      <div id="as-sc"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button id="as-token">Set up Shortcut</button><button id="as-revoke" class="danger-quiet">Turn off Shortcut</button></div>`);
    w.querySelector('#as-save').addEventListener('click', async e => {
      const v = id => w.querySelector('#' + id).value.trim();
      try {
        await runButton(e.currentTarget, () => api(BASE + '/apple/settings', { method: 'POST', body: JSON.stringify({
          statement_balance: v('as-bal'), minimum_payment: v('as-min'), next_due_date: v('as-due'), mask: v('as-mask') }) }));
      } catch (err) { return toastError('Save failed', err); }
      w.close(); route();
    });
    w.querySelector('#as-token').addEventListener('click', async e => {
      const token = randomToken();
      try { await runButton(e.currentTarget, () => api(BASE + '/apple/settings', { method: 'POST', body: JSON.stringify({ shortcut_token: token }) }), { done: null }); }
      catch (err) { return toastError('Could not create the Shortcut key', err); }
      w.querySelector('#as-sc').innerHTML = `<div class="note" style="display:grid;gap:6px">
        <span>Copy these into the Shortcut now. The key isn't shown again; setting up again makes a new one and the old stops working.</span>
        <label class="cell-label">URL</label><input class="apple-in" readonly value="${esc(SHORTCUT_URL)}" onclick="this.select()">
        <label class="cell-label">X-Apple-Token header</label><input class="apple-in" readonly value="${esc(token)}" onclick="this.select()">
        <button id="as-copy" style="justify-self:start">Copy key</button></div>`;
      w.querySelector('#as-copy').addEventListener('click', ev => navigator.clipboard.writeText(token).then(() => toast('Key copied')));
    });
    w.querySelector('#as-revoke').addEventListener('click', async e => {
      try { await runButton(e.currentTarget, () => api(BASE + '/apple/settings', { method: 'POST', body: JSON.stringify({ shortcut_token: '' }) }), { done: 'Off' }); }
      catch (err) { toastError('Could not turn it off', err); }
    });
  }

  // Buttons for the Apple Card page (index.html calls this from loadDetail).
  const detailActions = c => isApple(c) ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      <button data-apple="import">Import statement</button><button data-apple="settings">Apple Card settings</button></div>` : '';

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-apple]'); if (!b) return;
    e.preventDefault(); e.stopPropagation();
    if (b.dataset.apple === 'settings') openSettings().catch(err => toastError('Could not load Apple Card', err));
    else api(BASE + '/cards').then(cs => openImport(cs.find(isApple) || null, b)).catch(err => toastError('Could not load cards', err));
  });

  window.AppleCard = { isApple, openImport, openSettings, detailActions, ITEM_ID, ACCOUNT_ID };
})();
