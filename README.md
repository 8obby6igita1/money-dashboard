# Card Dashboard (web)

Static front end for the "Credit Card Dashboard (Plaid)" n8n workflow on n8n.accel-ar-ate.io.
The page holds no data or secrets. It calls the `/webhook/cards-api/*` and `/webhook/benefits-api/*` webhooks,
which require a Google sign-in session (JWT) and only allow this site's origin via CORS.

Deploy: Vercel, no build step (static `index.html` + `benefits.js`).

## Behavior notes

- **Caching:** GET responses are cached in memory only (never written to disk) for 60 seconds and shared
  while in flight. Any write, Sync, or coming back online clears the cache.
- **Plaid Link** loads on demand when you link or reconnect, not on page load.
- **Routing:** one hash router in `index.html` owns every view, including Benefits (`BenefitsTab.show()`).
- **Pay links:** each card, issuer group, upcoming payment and due-soon alert has a "Pay ↗" link to the issuer's
  sign-in page (new tab, `noreferrer`). URLs live in `PAY_SITES` in `index.html`, matched on Plaid's institution name.
  The link fills in when a payment is due within 7 days or overdue.
- **Connections (Overview):** each Plaid login shows a one-line summary of the cards and accounts it feeds (name + last 4),
  so two logins at the same bank (e.g. two Amex logins) are easy to tell apart. Click a row or its caret to expand the full
  list with balances; each entry links to that card or account page. Expanded rows are remembered per browser.
- **Privacy mode** (eye button, or `H`) blurs every amount; the choice is remembered per browser.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `1`–`6` | Overview, Cards, Cash, Investments, Recurring, Benefits |
| `/` | Search transactions on a card or account page |
| `H` | Hide or show balances |
| `R` | Sync all accounts |
| `Esc` | Back from a card or account page; close dialogs |
| `?` | Show shortcuts |
