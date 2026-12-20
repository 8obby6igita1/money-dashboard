# Card Dashboard (web)

Static front end for the "Credit Card Dashboard (Plaid)" n8n workflow on n8n.accel-ar-ate.io.
The page holds no data or secrets. It calls the `/webhook/cards-api/*` and `/webhook/benefits-api/*` webhooks,
which require a Google sign-in session (JWT) and only allow this site's origin via CORS.

Deploy: Vercel, no build step (static `index.html` + `benefits.js`), plus one serverless function,
`api/card-art.js`, for card images.

## Card art

Card pictures go through `POST /api/card-art` (Vercel function, `sharp`) before they're saved:

- **Sources:** an image link (downloaded server-side, https only, private addresses refused, 15 MB cap) or an
  uploaded file (sent as a data URL; files over ~3 MB are shrunk to 2400 px in the browser first).
- **Clean-up:** finds the card (transparent background, or a solid background with the shadow snapped off at the
  card's sharp edge), crops to it, turns vertical cards sideways, squares it to the ISO 1.586 ratio, and exports
  WebP at 1200 px and 480 px. It **never upscales**: the largest size is capped at the source width. Below 240 px
  it's refused.
- **Storage:** Vercel Blob (public store) at `card-art/<random 24 hex>/w<width>.webp`. The card record keeps
  only `image_url`; the front end reads the width from the path and derives the 480 px copy. Replaced art is
  deleted. Auth: the function forwards the session token to n8n (`GET /cards-api/settings`), so it holds no JWT secret.
- **Display:** art fills the same rounded frame as the generated card. Where a view needs more pixels than the art
  has (list views 352 px, large view 680 px), the art becomes a blurred backdrop under the generated logo, number
  and name instead of being enlarged. Card settings shows the art's status, a "Find large art on <issuer site>"
  image search, and "Clean up current image" for anything saved before this existed.

**Setup (once):** Vercel project → Storage → create a **Blob** store with **public** access and connect it to this
project (adds `BLOB_READ_WRITE_TOKEN`), then redeploy. Until then the function answers 503 with that instruction.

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
- **Removing things (Overview → Connections, expanded):**
  - *Remove* on an account hides it and deletes its balances, transactions and holdings. Its ID goes on the
    `excluded_accounts` list, and every sync deletes whatever Plaid sends back for it, so it stays gone. Restore it under
    **Hidden accounts**; restoring starts a sync that brings it back.
  - *Remove connection* calls Plaid `/item/remove` (frees the Plaid connection slot), then deletes the login and
    everything under it. If Plaid refuses for a reason other than the login already being gone, the dialog offers
    "Remove from dashboard anyway". Can't be undone; you'd link the login again.
  - Past `balance_history` snapshots are kept either way so the net worth chart's history doesn't change.
  - Backend: `n8n/build_remove_nodes.py` generates the nodes; endpoints `remove-item`, `remove-account`,
    `restore-account`, `excluded`.
- **Benefits tab** (`benefits.js`, modeled on the Kudos Benefits Tracker): four sections.
  - *Benefits tracker:* card picker (All cards or one card), year arrows (this year and last), a summary per card with a
    Redeemed / Annual fee / Benefits value meter and a "money's worth" verdict, credits sorted by soonest deadline with
    progress bars and per-period dots. Tapping a credit opens steps, a redeem link, the matched transactions, a
    "How much did you use?" amount editor (any period this year), and enrolled / used / not relevant switches.
  - *Best card:* type a merchant to rank your cards (credits still open for that merchant rank first), a category
    cheatsheet, and the missed-rewards table.
  - *Offers & bonuses:* welcome bonus spend tracking and card-linked offers you add by hand; spend and credits are
    matched by merchant name on that card.
  - *Protections:* insurance-style coverage per card from `protections` in `benefits-catalog.json`.
  - *Reminders* (button in the tab header): settings saved as `state.reminders`. The n8n "Card Benefits (alerts +
    change watch)" workflow sends them through ntfy at 8:07 AM Pacific; "Send now" posts to `benefits-api/remind`.
    "Preview today's" runs the same rules in the browser.
  - All period, credit, offer, bonus and reminder logic lives in `benefits-engine.js` (pure functions, sets
    `window.BenefitsEngine`). The n8n "Find Due Credits" node downloads the deployed copy each run, so deploying the
    site updates the reminders too.
  - State lives in the benefits-api `state` document: `enrolled`, `used`, `amounts`, `dismissed`, `relevant`, `offers`, `bonuses`.
- **Ask panel** (`ask.js`, button bottom right or `A`): chat with Claude about your own data. Backend is the n8n
  "Money AI (Ask)" workflow (`n8n/build_money_ai.py`), POST `/webhook/money-ai/ask` with the session JWT. Claude gets
  read-only tools: `list_accounts`, `search_transactions`, `benefits_status`, `best_card_for` (the last two run
  `benefits-engine.js`). Uses the n8n "Anthropic API" credential; the conversation stays in this tab's sessionStorage.
- **Bill assistant** (`bills.js`, Recurring tab): "Lower this bill" on an active charge posts to
  `/webhook/money-ai/negotiate`. Claude searches current provider and competitor prices and returns a case (target price,
  leverage, script, opening message, sources). Cases and outcomes live in the benefits state under `bills`; the panel above
  the table totals yearly savings.
- **Checkout extension** (`extension/`, load unpacked in Chrome): on cart and checkout pages it shows the best card,
  matching card-linked offers and saved portal rates (Benefits → Offers & bonuses → Shopping portals). It picks up the
  dashboard session when you visit money.dionshields.com and calls `/webhook/money-ai/best`. Not served by the site.
- **Apple Card** (`apple.js`, backend `n8n/build_apple_nodes.py`, parser `n8n/statement-parser.js`): Plaid can't reach
  Apple Card, so it lives under a manual connection (`plaid_items` item `manual-apple-card`, `manual: true`; the Plaid
  sync skips it). Data comes from two places:
  - *Statement import* (Cards → "+ Apple Card", or the card page / Connections row → Import statement): OFX/QFX or CSV
    from Wallet or card.apple.com. Importing a month replaces that month's statement transactions, so re-imports and
    OFX-then-CSV don't duplicate. OFX carries the statement balance; for a CSV it's carried forward from the previous
    month or entered by hand. Due date defaults to the last day of the next month; the minimum isn't in the export.
  - *iPhone Shortcut* (Apple Card settings → Set up Shortcut): a Wallet "Transaction" automation POSTs each Apple Pay
    tap to `/webhook/apple-card/txn` with an `X-Apple-Token` header. These are pending (`source: shortcut`) until a
    statement covering their date is imported, which deletes them.
  - Current balance = statement balance + every transaction dated after the statement closed.
  - Endpoints: `POST cards-api/apple/import`, `POST cards-api/apple/settings` (session JWT), `POST apple-card/txn` (token).
  - Test the parser: `node n8n/test_statement_parser.mjs <file.ofx|file.csv>`.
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

## Spending, Plan, search (Treasury-style additions)

- **Spending tab** (`spending.js`, logic in `spending-engine.js`, which is pure so n8n can reuse it): week / month / year /
  custom periods; income, expenses and saved against monthly targets; budgets per category with a shared-scale bar, pace
  marker and account scope (all, only, all except); "Build budgets from my spending" (3-month averages); a cash-flow
  diagram; 6-month in/out bars; and one transaction list across every card and bank account with search, type, status,
  account, category and amount filters, six sort orders and CSV export. Recategorizing a transaction can apply to every
  transaction from that merchant (learned rule). Transfers (card payments, moves between your accounts) are detected by
  pairing equal and opposite amounts within 5 days plus card-payment patterns, and are left out unless you choose
  otherwise; any transaction can be marked or unmarked. Manual transactions are entered amount-first.
  Data comes from the existing `/card` and `/account` endpoints (400 days). Settings: state document `spending`.
- **Plan tab** (`plan.js`): savings goals (tracked by linked account balances or an amount you enter) and spending
  challenges; debt payoff planner comparing avalanche and snowball; calculators prefilled from your data (emergency
  fund, FIRE, compound growth, subscriptions over time). State: `goals`, `debt`. Pinned goals show on Overview, with
  this month's income / expenses / saved.
- **Recurring calendar** (`calendar.js`), **allocation treemap and manual holdings/assets** (`invest.js`, state
  `manual_assets`), **⌘K search** (`search.js`), and **Ask history** (pinning, search, titles, copy, voice input; state
  `ask_chats`). Voice input needs `microphone=(self)` in `vercel.json`.
- **Budget push alerts** run in the "Credit Card Dashboard (Plaid)" workflow's post-sync alert chain: `Alert Log` ->
  `Budget State` (benefit_state) -> `Budget Txns` (this month plus 7 days) -> `Build Alerts`, which downloads the deployed
  `spending-engine.js` and calls `budgetAlerts()`. The added code is in `n8n/budget-alerts-block.js`. Alerts go to the same
  ntfy topic, are deduped through `alerts_log` (key `budget|<month>|<budget id>|near|over`), and open `#spending`.
