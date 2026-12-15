const out = document.getElementById('out');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try { host = new URL(tab.url).hostname; } catch { /* chrome:// pages */ }
  if (!host || !/^https?:/.test(tab.url)) { out.innerHTML = '<div class="m">Open a store\'s website to see which card to use there.</div>'; return; }
  const d = await chrome.runtime.sendMessage({ type: 'best', domain: host, siteName: tab.title || '' });
  if (d && d.needAuth) { out.innerHTML = 'Sign in first: open <a href="https://money.dionshields.com" target="_blank">money.dionshields.com</a> once in this browser, then try again.'; return; }
  if (!d || d.error || !d.ranked) { out.innerHTML = `<div class="m">Couldn't reach the dashboard${d && d.error ? ' (' + esc(d.error) + ')' : ''}.</div>`; return; }
  const muted = (await chrome.storage.local.get('mutedSites')).mutedSites || {};
  out.innerHTML = `<div class="hd"><span>${esc(host.replace(/^www\./, ''))}</span><span>${esc(d.categoryLabel)}</span></div>
    ${d.ranked.slice(0, 4).map((x, i) => `<div class="r ${i === 0 ? 'top' : ''}"><span class="k">${i + 1}</span><div class="nm"><b>${esc(x.card)}</b>${x.notes.map(n => `<div class="m">${esc(n)}</div>`).join('')}</div><div class="e">${esc(x.earn)}<div class="m">${esc(x.cents)}¢/$</div></div></div>`).join('')}
    ${d.offers.map(o => `<div class="o"><b>Offer:</b> ${esc(o.reward)}${o.spend ? ' on $' + esc(o.spend) + '+' : ''} with ${esc(o.card)}${o.daysLeft != null ? ', ' + esc(o.daysLeft) + ' days left' : ''}</div>`).join('')}
    ${d.portals.map(p => `<div class="o"><b>${esc(p.portal)}:</b> ${esc(p.rate)}${p.url ? ` · <a href="${esc(p.url)}" target="_blank">open portal</a>` : ''}</div>`).join('')}
    <div class="ft">${muted[host] ? `<a href="#" id="unmute">Show checkout card here again</a>` : '<span></span>'}<a href="https://money.dionshields.com/#benefits" target="_blank">Dashboard</a></div>`;
  const u = document.getElementById('unmute');
  if (u) u.onclick = async e => { e.preventDefault(); delete muted[host]; await chrome.storage.local.set({ mutedSites: muted }); u.remove(); };
})();
