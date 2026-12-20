/* "Ask" panel for money.dionshields.com: chat with Claude about the household's own data.
 * Backend: n8n "Money AI (Ask)" workflow, POST /webhook/money-ai/ask with the session JWT.
 * Claude only gets read-only tools (accounts, transaction search, benefits, best card).
 * Chats are kept (last 40, pinned ones always) in this browser and in the benefits-api state document under
 * `ask_chats`, so history follows you across devices. History list has search, pinning and delete; each chat gets
 * a short title from its first question. Voice input fills the box so you can review the text before sending.
 */
(() => {
  'use strict';
  if (window.__askPanel) return;
  window.__askPanel = true;

  const ASK_API = 'https://n8n.accel-ar-ate.io/webhook/money-ai/ask';
  const KEY = 'askChats.v2';
  const MAX_CHATS = 40;
  const SUGGEST = [
    'What did we spend on dining this month?',
    'Which card credits expire soonest, and how much is left?',
    'Am I using the right card for groceries?',
    'What subscriptions are we paying for?',
    'Is the Sapphire Reserve worth its fee so far?',
    'Biggest purchases in the last 30 days',
  ];

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let chats = [], cur = null, history = [], showList = false, listQ = '';
  try { chats = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { /* ignore */ }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const titleFor = h => { const q = (h.find(m => m.role === 'user')?.content || 'New chat').replace(/\s+/g, ' ').trim(); return q.length > 48 ? q.slice(0, 46).replace(/\s+\S*$/, '') + '…' : q; };
  const trim = list => { const pinned = list.filter(c => c.pinned); const rest = list.filter(c => !c.pinned).sort((a, b) => b.updated - a.updated).slice(0, Math.max(0, MAX_CHATS - pinned.length)); return [...pinned, ...rest]; };
  let syncTimer;
  function save() {
    if (history.length) {
      if (!cur) { cur = newId(); chats.push({ id: cur, created: Date.now() }); }
      const c = chats.find(x => x.id === cur);
      Object.assign(c, { title: c.title || titleFor(history), updated: Date.now(), messages: history.slice(-40) });
    }
    chats = trim(chats);
    try { localStorage.setItem(KEY, JSON.stringify(chats)); } catch { /* ignore */ }
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => window.BenefitsState?.patch(st => { st.ask_chats = chats; }).catch(() => {}), 1500);
  }
  // Merge the copy saved on the server (other devices) with this browser's, newest version of each chat wins.
  async function pull() {
    try {
      const st = await window.BenefitsState?.get(); const remote = st?.ask_chats || [];
      const by = Object.fromEntries(chats.map(c => [c.id, c]));
      for (const r of remote) if (!by[r.id] || (r.updated || 0) > (by[r.id].updated || 0)) by[r.id] = r;
      chats = trim(Object.values(by));
      try { localStorage.setItem(KEY, JSON.stringify(chats)); } catch { /* ignore */ }
      if (showList) draw();
    } catch { /* offline: local copy only */ }
  }
  function openChat(id) { const c = chats.find(x => x.id === id); if (!c) return; cur = id; history = (c.messages || []).slice(); showList = false; open(); draw(); }

  // Small, safe markdown: paragraphs, bullet and numbered lists, **bold**, *italic*, `code`. Dollar amounts get .num for privacy mode.
  function md(src) {
    const inline = s => esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/(−|-)?\$\d[\d,]*(\.\d+)?/g, m => `<span class="num">${m}</span>`);
    const out = []; let list = null;
    const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const raw of String(src).split('\n')) {
      const line = raw.trimEnd();
      let m;
      if ((m = line.match(/^\s*[-•*]\s+(.*)$/))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); continue; }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); continue; }
      close();
      if (!line.trim()) continue;
      const h = line.match(/^#{1,4}\s+(.*)$/);
      out.push(h ? `<p><strong>${inline(h[1])}</strong></p>` : `<p>${inline(line)}</p>`);
    }
    close();
    return out.join('');
  }

  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>';
  const CSS = `
  .ask-fab{position:fixed;right:20px;bottom:20px;z-index:30;display:flex;align-items:center;gap:8px;padding:11px 16px 11px 13px;border-radius:999px;border:0;background:var(--accent);color:#fff;font:600 14px/1 system-ui,sans-serif;box-shadow:0 8px 24px color-mix(in srgb,var(--accent) 40%,transparent);cursor:pointer}
  .ask-fab svg{width:19px;height:19px} .ask-fab:hover{background:color-mix(in srgb,var(--accent) 88%,#000)}
  body.signed-out .ask-fab,body.ask-open .ask-fab{display:none}
  .ask-panel{position:fixed;top:0;right:0;bottom:0;z-index:40;width:min(440px,100vw);display:flex;flex-direction:column;background:var(--panel);border-left:1px solid var(--line);box-shadow:-12px 0 40px rgba(0,0,0,.12);transform:translateX(105%);transition:transform .22s ease;color:var(--text)}
  body.ask-open .ask-panel{transform:none}
  .ask-head{display:flex;align-items:center;gap:10px;padding:14px 14px 12px 18px;border-bottom:1px solid var(--line)}
  .ask-head .t{flex:1;font-weight:650;font-size:15.5px;display:flex;align-items:center;gap:8px} .ask-head .t svg{width:18px;height:18px;color:var(--accent)}
  .ask-head button{background:none;border:0;padding:6px 8px;border-radius:8px;color:var(--muted);font-size:13px}
  .ask-head button:hover{background:var(--track);color:var(--text)}
  .ask-log{flex:1;overflow-y:auto;padding:16px 18px;display:flex;flex-direction:column;gap:14px;overscroll-behavior:contain}
  .ask-msg{max-width:92%;font-size:14.5px;line-height:1.5}
  .ask-msg.user{align-self:flex-end;background:var(--accent);color:#fff;padding:9px 13px;border-radius:16px 16px 4px 16px}
  .ask-msg.bot{align-self:flex-start;background:color-mix(in srgb,var(--accent) 6%,var(--panel));border:1px solid var(--line);padding:10px 14px;border-radius:16px 16px 16px 4px}
  .ask-msg.bot p{margin:0 0 8px} .ask-msg.bot p:last-child,.ask-msg.bot ul:last-child,.ask-msg.bot ol:last-child{margin-bottom:0}
  .ask-msg.bot ul,.ask-msg.bot ol{margin:0 0 8px;padding-left:20px} .ask-msg.bot li{margin:2px 0}
  .ask-msg.bot code{font-size:12.5px;background:var(--track);padding:1px 5px;border-radius:5px}
  .ask-msg.err{border-color:color-mix(in srgb,var(--bad) 40%,var(--line));color:var(--bad)}
  .ask-meta{font-size:11.5px;color:var(--muted);margin-top:6px}
  .ask-empty{color:var(--muted);font-size:14px;line-height:1.5}
  .ask-empty strong{color:var(--text);display:block;font-size:16px;margin-bottom:4px}
  .ask-sugg{display:flex;flex-direction:column;gap:8px;margin-top:14px}
  .ask-sugg button{text-align:left;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:10px 12px;font-size:13.5px;color:var(--text);cursor:pointer}
  .ask-sugg button:hover{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 5%,var(--panel))}
  .ask-dots{display:inline-flex;gap:4px;padding:4px 0} .ask-dots i{width:7px;height:7px;border-radius:50%;background:var(--muted);animation:askb 1.2s infinite ease-in-out}
  .ask-dots i:nth-child(2){animation-delay:.15s} .ask-dots i:nth-child(3){animation-delay:.3s}
  @keyframes askb{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}
  .ask-form{display:flex;gap:8px;align-items:flex-end;padding:12px 14px calc(12px + env(safe-area-inset-bottom));border-top:1px solid var(--line)}
  .ask-form textarea{flex:1;resize:none;font:inherit;font-size:15px;line-height:1.4;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--text);max-height:140px;min-height:44px;box-sizing:border-box}
  .ask-form textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 15%,transparent)}
  .ask-form button{height:44px;min-width:44px;border-radius:12px;border:0;background:var(--accent);color:#fff;font-weight:600;padding:0 14px}
  .ask-form button:disabled{opacity:.5}
  .ask-note{font-size:11.5px;color:var(--muted);padding:0 16px 10px;text-align:center}
  .ask-hist{display:flex;flex-direction:column;gap:4px}
  .ask-hist input{font:inherit;font-size:14px;padding:8px 11px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--text);margin-bottom:6px}
  .ask-hist .row{display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:10px;cursor:pointer}
  .ask-hist .row:hover{background:var(--track)} .ask-hist .row.on{background:color-mix(in srgb,var(--accent) 9%,transparent)}
  .ask-hist .row .tt{flex:1;min-width:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ask-hist .row .d{font-size:11.5px;color:var(--muted);white-space:nowrap}
  .ask-hist .row button{background:none;border:0;padding:3px 6px;border-radius:6px;color:var(--muted);font-size:13px}
  .ask-hist .row button:hover{background:var(--panel);color:var(--text)} .ask-hist .row button.pin-on{color:var(--accent)}
  .ask-hist .g{font-size:11.5px;font-weight:650;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin:8px 0 2px}
  .ask-copy{background:none;border:0;padding:0 0 0 8px;color:var(--muted);font-size:11.5px;cursor:pointer;text-decoration:underline}
  .ask-form .mic{background:var(--track);color:var(--text)} .ask-form .mic.on{background:var(--bad);color:#fff}
  .ask-scrim{position:fixed;inset:0;z-index:39;background:rgba(0,0,0,.25);opacity:0;pointer-events:none;transition:opacity .2s}
  @media (max-width:640px){
    .ask-fab{bottom:calc(78px + env(safe-area-inset-bottom));right:14px;padding:12px}
    .ask-fab span{display:none}
    .ask-panel{width:100vw;border-left:0}
  }
  @media (min-width:641px){ body.ask-open .ask-scrim{opacity:1;pointer-events:auto} }
  body.privacy .ask-msg .num{filter:blur(7px)}`;

  let fab, panel, log, form, input, sendBtn, busy = false;
  function mount() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    fab = document.createElement('button');
    fab.className = 'ask-fab'; fab.type = 'button'; fab.title = 'Ask about your money (A)';
    fab.innerHTML = `${ICON}<span>Ask</span>`;
    fab.onclick = open;
    const scrim = document.createElement('div'); scrim.className = 'ask-scrim'; scrim.onclick = close;
    panel = document.createElement('aside');
    panel.className = 'ask-panel'; panel.setAttribute('aria-label', 'Ask about your money'); panel.setAttribute('aria-hidden', 'true');
    panel.innerHTML = `<div class="ask-head"><div class="t">${ICON} Ask about your money</div>
        <button type="button" data-hist title="Past chats" aria-pressed="false">History</button>
        <button type="button" data-new title="Start a new conversation">New chat</button>
        <button type="button" data-x aria-label="Close">✕</button></div>
      <div class="ask-log" role="log" aria-live="polite"></div>
      <form class="ask-form"><textarea rows="1" placeholder="Ask about spending, cards, credits…" aria-label="Your question"></textarea><button type="button" class="mic" aria-label="Speak your question" title="Speak (you can edit before sending)" hidden>🎙</button><button type="submit" aria-label="Send">↑</button></form>
      <div class="ask-note">Answers come from Claude reading your linked accounts. It can't move money or change anything.</div>`;
    document.body.append(fab, scrim, panel);
    log = panel.querySelector('.ask-log'); form = panel.querySelector('form'); input = form.querySelector('textarea'); sendBtn = form.querySelector('button[type=submit]');
    const histBtn = panel.querySelector('[data-hist]');
    histBtn.onclick = () => { showList = !showList; listQ = ''; histBtn.setAttribute('aria-pressed', String(showList)); draw(); if (showList) pull(); };
    log.addEventListener('click', e => {
      const row = e.target.closest('[data-chat]');
      const act = e.target.closest('[data-pin],[data-del]');
      if (act) {
        e.stopPropagation(); const id = act.dataset.pin || act.dataset.del;
        if (act.dataset.pin) { const c = chats.find(x => x.id === id); if (c) c.pinned = !c.pinned; }
        else { chats = chats.filter(x => x.id !== id); if (cur === id) { cur = null; history = []; } }
        save(); return draw();
      }
      if (row) { openChat(row.dataset.chat); histBtn.setAttribute('aria-pressed', 'false'); return; }
      const cp = e.target.closest('[data-copy]');
      if (cp) { const m = history[+cp.dataset.copy]; navigator.clipboard?.writeText(m.content).then(() => { cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy'; }, 1200); }); }
    });
    log.addEventListener('input', e => { if (e.target.id === 'ask-hq') { listQ = e.target.value; const pos = e.target.selectionStart; draw(); const f = log.querySelector('#ask-hq'); f.focus(); f.setSelectionRange(pos, pos); } });
    // Voice input (Web Speech API, where the browser has it): text lands in the box for review; nothing is sent until you press send.
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const mic = form.querySelector('.mic');
    if (SR) {
      mic.hidden = false; let rec = null;
      mic.onclick = () => {
        if (rec) { rec.stop(); return; }
        rec = new SR(); rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = false;
        const before = input.value ? input.value.replace(/\s*$/, ' ') : '';
        rec.onresult = ev => { input.value = before + [...ev.results].map(r => r[0].transcript).join(''); input.dispatchEvent(new Event('input')); };
        rec.onend = rec.onerror = () => { rec = null; mic.classList.remove('on'); mic.setAttribute('aria-label', 'Speak your question'); input.focus(); };
        mic.classList.add('on'); mic.setAttribute('aria-label', 'Stop listening'); rec.start();
      };
    }
    panel.querySelector('[data-x]').onclick = close;
    panel.querySelector('[data-new]').onclick = () => { cur = null; history = []; showList = false; histBtn.setAttribute('aria-pressed', 'false'); draw(); input.focus(); };
    form.onsubmit = e => { e.preventDefault(); send(input.value); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); } if (e.key === 'Escape') close(); });
    input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; });
    document.addEventListener('keydown', e => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape' && document.body.classList.contains('ask-open')) return close();
      if (e.target.closest('input, select, textarea, [contenteditable]') || document.querySelector('.modal-wrap, .signin-wrap')) return;
      if (e.key === 'a' || e.key === 'A') { e.preventDefault(); open(); }
    });
    draw();
  }
  function open() { document.body.classList.add('ask-open'); panel.setAttribute('aria-hidden', 'false'); setTimeout(() => input.focus(), 60); log.scrollTop = log.scrollHeight; }
  function close() { document.body.classList.remove('ask-open'); panel.setAttribute('aria-hidden', 'true'); fab.focus({ preventScroll: true }); }

  const when = t => { const d = new Date(t); const days = Math.floor((Date.now() - t) / 86400000); return days < 1 ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : days < 7 ? d.toLocaleDateString('en-US', { weekday: 'short' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
  function drawList() {
    const q = listQ.trim().toLowerCase();
    const hit = c => !q || (c.title || '').toLowerCase().includes(q) || (c.messages || []).some(m => String(m.content).toLowerCase().includes(q));
    const list = chats.filter(hit).sort((a, b) => b.updated - a.updated);
    const row = c => `<div class="row ${c.id === cur ? 'on' : ''}" data-chat="${c.id}" role="button" tabindex="0"><span class="tt">${esc(c.title || 'Chat')}</span><span class="d">${when(c.updated)}</span>
      <button type="button" data-pin="${c.id}" class="${c.pinned ? 'pin-on' : ''}" aria-label="${c.pinned ? 'Unpin' : 'Pin'}" title="${c.pinned ? 'Unpin' : 'Pin'}">📌</button><button type="button" data-del="${c.id}" aria-label="Delete chat" title="Delete">✕</button></div>`;
    const pinned = list.filter(c => c.pinned), rest = list.filter(c => !c.pinned);
    log.innerHTML = `<div class="ask-hist"><input id="ask-hq" type="search" placeholder="Search chats" value="${esc(listQ)}" aria-label="Search chats">
      ${pinned.length ? `<div class="g">Pinned</div>${pinned.map(row).join('')}` : ''}${rest.length ? `<div class="g">Recent</div>${rest.map(row).join('')}` : ''}
      ${!list.length ? `<div class="ask-empty">${q ? 'No chats match.' : 'No past chats yet.'}</div>` : ''}</div>`;
  }
  function draw(pending) {
    if (showList && !pending) return drawList();
    if (!history.length && !pending) {
      log.innerHTML = `<div class="ask-empty"><strong>What do you want to know?</strong>Ask about spending, balances, due dates, card credits, or which card to use. Follow-up questions work too.
        <div class="ask-sugg">${SUGGEST.map(s => `<button type="button">${esc(s)}</button>`).join('')}</div></div>`;
      log.querySelectorAll('.ask-sugg button').forEach(b => b.onclick = () => send(b.textContent));
      return;
    }
    log.innerHTML = history.map((m, i) => m.role === 'user'
      ? `<div class="ask-msg user">${esc(m.content)}</div>`
      : `<div class="ask-msg bot${m.error ? ' err' : ''}">${m.error ? esc(m.content) : md(m.content)}${m.secs ? `<div class="ask-meta">${m.at ? when(m.at) + ' · ' : ''}${m.secs}s${m.tools?.length ? ' · looked at ' + [...new Set(m.tools)].map(t => t.replace(/_/g, ' ')).join(', ') : ''}<button type="button" class="ask-copy" data-copy="${i}">Copy</button></div>` : ''}</div>`).join('')
      + (pending ? '<div class="ask-msg bot"><span class="ask-dots"><i></i><i></i><i></i></span></div>' : '');
    log.scrollTop = log.scrollHeight;
  }

  async function send(text) {
    text = String(text || '').trim();
    if (!text || busy) return;
    if (showList) { showList = false; panel.querySelector('[data-hist]').setAttribute('aria-pressed', 'false'); }
    busy = true; sendBtn.disabled = true; input.value = ''; input.style.height = '';
    history.push({ role: 'user', content: text }); save(); draw(true);
    const t0 = performance.now();
    try {
      const auth = window.dashboardAuth ? await window.dashboardAuth.authHeader() : {};
      // skip questions whose answer failed, so roles keep alternating
      const msgs = history.filter((m, i) => !m.error && !(m.role === 'user' && history[i + 1]?.error)).map(m => ({ role: m.role, content: m.content }));
      const res = await fetch(ASK_API, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify({ messages: msgs }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.answer) throw new Error(body.message || `HTTP ${res.status}`);
      history.push({ role: 'assistant', content: body.answer, tools: body.tools || [], secs: Math.round((performance.now() - t0) / 1000), at: Date.now() });
    } catch (e) {
      history.push({ role: 'assistant', error: true, content: `Couldn't get an answer (${e.message}). Try again in a moment.` });
    } finally {
      busy = false; sendBtn.disabled = false; save(); draw(); input.focus();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  setTimeout(pull, 4000);
  window.AskPanel = { open, close, send, openChat, chats: () => chats.filter(c => c.messages?.length) };
})();
