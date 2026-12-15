// Asks the n8n "Money AI" workflow which card to use at a site. Results are cached for 3 hours per site.
const API = 'https://n8n.accel-ar-ate.io/webhook/money-ai/best';
const TTL = 3 * 3600 * 1000;

async function lookup({ domain, siteName }) {
  const { session } = await chrome.storage.local.get('session');
  if (!session || !session.token || session.exp < Date.now() / 1000) return { needAuth: true };
  const key = 'best:' + domain;
  const cached = (await chrome.storage.session.get(key))[key];
  if (cached && Date.now() - cached.at < TTL) return cached.data;
  const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.token }, body: JSON.stringify({ domain, siteName }) });
  if (res.status === 401 || res.status === 403) { await chrome.storage.local.remove('session'); return { needAuth: true }; }
  if (!res.ok) return { error: 'HTTP ' + res.status };
  const data = await res.json();
  await chrome.storage.session.set({ [key]: { at: Date.now(), data } });
  return data;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg && msg.type === 'best') {
    lookup(msg).then(data => {
      if (sender.tab && msg.checkout && data && data.ranked && data.ranked[0]) {
        chrome.action.setBadgeText({ tabId: sender.tab.id, text: String(data.ranked[0].earn).slice(0, 4) });
        chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: '#2f5bea' });
      }
      reply(data);
    }).catch(e => reply({ error: e.message }));
    return true;
  }
});
