// On cart and checkout pages, shows a small card: which card to pay with, offers and portal rates.
// Reads only the page address, title and site name; nothing from the page is sent anywhere else.
(() => {
  if (window.top !== window) return;
  const host = location.hostname;
  const CHECKOUT = /(^|[\/_.-])(cart|basket|bag|checkout|check-out|payment|billing|place-?order|order-?review|review-?order|purchase)([\/_.?#-]|$)/i;
  const looksLikeCheckout = () => CHECKOUT.test(location.pathname + location.search) || /\b(place (your )?order|complete (your )?purchase|review (your )?order|pay now)\b/i.test(document.body ? document.body.innerText.slice(0, 20000) : '');
  const siteName = () => (document.querySelector('meta[property="og:site_name"]') || {}).content || '';
  const MUTE = 'mutedSites';
  let shownFor = '';

  async function run() {
    if (!looksLikeCheckout()) return;
    const { [MUTE]: muted = {} } = await chrome.storage.local.get(MUTE);
    if (muted[host] || shownFor === host + location.pathname) return;
    shownFor = host + location.pathname;
    const data = await chrome.runtime.sendMessage({ type: 'best', domain: host, siteName: siteName(), checkout: true });
    if (!data || data.error || data.needAuth || !data.ranked || !data.ranked.length) return;
    show(data);
  }

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function show(d) {
    document.getElementById('money-best-card')?.remove();
    const top = d.ranked[0], next = d.ranked.find(x => x.role !== 'business' && x.key !== top.key);
    const host_ = document.createElement('div');
    host_.id = 'money-best-card';
    host_.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647';
    const root = host_.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .c{font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;width:300px;background:#fff;color:#14171c;border:1px solid #e5e7eb;border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.18);padding:14px 14px 12px;animation:in .2s ease}
      @media (prefers-color-scheme:dark){.c{background:#181b21;color:#e8eaed;border-color:#2a2f37}.m{color:#9aa1ab!important}.o{background:#1d2742!important}}
      @keyframes in{from{opacity:0;transform:translateY(8px)}}
      .h{display:flex;align-items:center;gap:8px;font-size:12px;color:#6b7280;margin-bottom:6px}.h b{flex:1;font-weight:600}
      .x{border:0;background:none;color:inherit;font-size:16px;cursor:pointer;padding:0 2px;line-height:1}
      .t{font-size:16px;font-weight:650}.e{color:#2f5bea;font-weight:700}.m{color:#6b7280;font-size:12.5px}
      .n{font-size:12.5px;margin-top:4px}.o{background:#eef2ff;border-radius:10px;padding:8px 10px;margin-top:8px;font-size:13px}
      .f{display:flex;justify-content:space-between;margin-top:10px;font-size:12px}.f button{border:0;background:none;color:#6b7280;cursor:pointer;padding:0}
      .f a{color:#2f5bea;text-decoration:none}</style>
      <div class="c" role="dialog" aria-label="Best card for this site">
        <div class="h"><b>Pay with</b><span>${esc(d.categoryLabel)}</span><button class="x" aria-label="Close">×</button></div>
        <div class="t">${esc(top.card)} <span class="m">··${esc(top.mask)}</span></div>
        <div><span class="e">${esc(top.earn)}</span> <span class="m">· about ${esc(top.cents)}¢ per dollar</span></div>
        ${top.notes.map(n => `<div class="n">${esc(n)}</div>`).join('')}
        ${next ? `<div class="m" style="margin-top:6px">Next best: ${esc(next.card)} at ${esc(next.earn)} (${esc(next.cents)}¢)</div>` : ''}
        ${d.offers.map(o => `<div class="o"><b>Offer:</b> ${esc(o.reward)}${o.spend ? ` on ${'$' + o.spend}+` : ''} with ${esc(o.card)}${o.daysLeft != null ? `, ${o.daysLeft} days left` : ''}${o.status === 'spent' ? ' (already spent, waiting for credit)' : ''}</div>`).join('')}
        ${d.portals.map(p => `<div class="o"><b>${esc(p.portal)}:</b> ${esc(p.rate)}${p.note ? ` · ${esc(p.note)}` : ''}. Start from the portal before you pay${p.url ? ` · <a href="${esc(p.url)}" target="_blank" rel="noopener">open</a>` : ''}.</div>`).join('')}
        <div class="f"><button class="mute">Don't show on ${esc(host.replace(/^www\./, ''))}</button><a href="https://money.dionshields.com/#benefits" target="_blank" rel="noopener">Dashboard</a></div>
      </div>`;
    root.querySelector('.x').onclick = () => host_.remove();
    root.querySelector('.mute').onclick = async () => { const { [MUTE]: m = {} } = await chrome.storage.local.get(MUTE); m[host] = true; await chrome.storage.local.set({ [MUTE]: m }); host_.remove(); };
    document.documentElement.appendChild(host_);
  }

  run();
  // single-page checkouts change the URL without reloading
  let last = location.href;
  setInterval(() => { if (location.href !== last) { last = location.href; run(); } }, 1500);
})();
