/* "Ask" panel for money.dionshields.com: chat with Claude about the household's own data.
 * Backend: n8n "Money AI (Ask)" workflow, POST /webhook/money-ai/ask with the session JWT.
 * Claude only gets read-only tools (accounts, transaction search, benefits, best card).
 * The conversation lives in sessionStorage for this tab only.
 */
(() => {
  'use strict';
  if (window.__askPanel) return;
  window.__askPanel = true;

  const ASK_API = 'https://n8n.accel-ar-ate.io/webhook/money-ai/ask';
  const KEY = 'askHistory.v1';
  const SUGGEST = [
    'What did we spend on dining this month?',
    'Which card credits expire soonest, and how much is left?',
    'Am I using the right card for groceries?',
    'What subscriptions are we paying for?',
    'Is the Sapphire Reserve worth its fee so far?',
    'Biggest purchases in the last 30 days',
  ];

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let history = [];
  try { history = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch { /* ignore */ }
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(history.slice(-30))); } catch { /* ignore */ } };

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
        <button type="button" data-new title="Start a new conversation">New chat</button>
        <button type="button" data-x aria-label="Close">✕</button></div>
      <div class="ask-log" role="log" aria-live="polite"></div>
      <form class="ask-form"><textarea rows="1" placeholder="Ask about spending, cards, credits…" aria-label="Your question"></textarea><button type="submit" aria-label="Send">↑</button></form>
      <div class="ask-note">Answers come from Claude reading your linked accounts. It can't move money or change anything.</div>`;
    document.body.append(fab, scrim, panel);
    log = panel.querySelector('.ask-log'); form = panel.querySelector('form'); input = form.querySelector('textarea'); sendBtn = form.querySelector('button');
    panel.querySelector('[data-x]').onclick = close;
    panel.querySelector('[data-new]').onclick = () => { history = []; save(); draw(); input.focus(); };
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

  function draw(pending) {
    if (!history.length && !pending) {
      log.innerHTML = `<div class="ask-empty"><strong>What do you want to know?</strong>Ask about spending, balances, due dates, card credits, or which card to use. Follow-up questions work too.
        <div class="ask-sugg">${SUGGEST.map(s => `<button type="button">${esc(s)}</button>`).join('')}</div></div>`;
      log.querySelectorAll('.ask-sugg button').forEach(b => b.onclick = () => send(b.textContent));
      return;
    }
    log.innerHTML = history.map(m => m.role === 'user'
      ? `<div class="ask-msg user">${esc(m.content)}</div>`
      : `<div class="ask-msg bot${m.error ? ' err' : ''}">${m.error ? esc(m.content) : md(m.content)}${m.secs ? `<div class="ask-meta">${m.secs}s${m.tools?.length ? ' · looked at ' + [...new Set(m.tools)].map(t => t.replace(/_/g, ' ')).join(', ') : ''}</div>` : ''}</div>`).join('')
      + (pending ? '<div class="ask-msg bot"><span class="ask-dots"><i></i><i></i><i></i></span></div>' : '');
    log.scrollTop = log.scrollHeight;
  }

  async function send(text) {
    text = String(text || '').trim();
    if (!text || busy) return;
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
      history.push({ role: 'assistant', content: body.answer, tools: body.tools || [], secs: Math.round((performance.now() - t0) / 1000) });
    } catch (e) {
      history.push({ role: 'assistant', error: true, content: `Couldn't get an answer (${e.message}). Try again in a moment.` });
    } finally {
      busy = false; sendBtn.disabled = false; save(); draw(); input.focus();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.AskPanel = { open, close, send };
})();
