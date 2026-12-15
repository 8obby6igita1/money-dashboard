// Copies the dashboard's sign-in session into the extension so it can ask n8n for card picks.
// Runs only on money.dionshields.com. The token is the same 30-day session the dashboard uses.
(() => {
  const push = () => {
    try {
      const s = JSON.parse(localStorage.getItem('moneyDashboardSession') || 'null');
      if (s && s.token && s.exp > Date.now() / 1000) chrome.storage.local.set({ session: { token: s.token, exp: s.exp, email: s.email || '' } });
    } catch { /* not signed in */ }
  };
  push();
  setTimeout(push, 4000); // after a fresh sign-in or token refresh
})();
