"""Builds money-ai-workflow.json: the "Money AI (Ask)" n8n workflow behind the dashboard's Ask panel.

POST /webhook/money-ai/ask  { messages: [{ role: 'user'|'assistant', content: string }, ...] }  (session JWT)
  -> load cards, bank accounts, 400 days of transactions and the benefits state from Mongo
  -> Claude (Messages API, "Anthropic API" header credential) with four read-only tools:
       list_accounts, search_transactions, benefits_status, best_card_for
  -> tool calls run in the "Handle Reply" Code node and loop back to Claude (max 6 rounds)
  -> { answer, tools }

Also serves POST /money-ai/best (checkout extension: best card, offers and portal rates for a site) and
POST /money-ai/negotiate (bill assistant: Claude researches prices with web search and returns a negotiation case).

The tools use benefits-engine.js and benefits-catalog.json from money.dionshields.com (downloaded each run),
the same files the Benefits tab uses. Nothing here can write: no Mongo updates, no Plaid calls.
Rebuild and re-import after editing:  python3 n8n/build_money_ai.py
"""
import json
import uuid
from pathlib import Path

ORIGINS = "https://money.dionshields.com"
JWT = {"jwtAuth": {"id": "0niaeZaeJcSulmOg", "name": "Dashboard Session JWT"}}
MONGO = {"mongoDb": {"id": "bQykoZnn3rlWQR21", "name": "Card Dashboard MongoDB"}}
ANTHROPIC = {"httpHeaderAuth": {"id": "JtxkvKNItc2xaiWj", "name": "Anthropic API"}}
MODEL = "claude-sonnet-5-5"
MAX_TURNS = 6

nodes, connections = [], {}


def node(name, type_, version, params, pos, creds=None, **extra):
    n = {"parameters": params, "id": str(uuid.uuid4()), "name": name, "type": type_,
         "typeVersion": version, "position": list(pos)}
    if creds:
        n["credentials"] = creds
    n.update(extra)
    nodes.append(n)
    return name


def link(a, b, out=0):
    m = connections.setdefault(a, {"main": []})["main"]
    while len(m) <= out:
        m.append([])
    m[out].append({"node": b, "type": "main", "index": 0})


def chain(*names):
    for a, b in zip(names, names[1:]):
        link(a, b)


def find(name, collection, query, pos, **opts):
    return node(name, "n8n-nodes-base.mongoDb", 1.1, {"resource": "document", "operation": "find",
                "collection": collection, "options": opts, "query": query}, pos, MONGO,
                alwaysOutputData=True, executeOnce=True)


TOOLS = [
    {"name": "list_accounts",
     "description": "Every linked account: credit cards (balance, limit, available credit, due date and minimum payment when known) and bank or investment accounts (balances). Use for balances, utilization, what is due, or to find an account's name before filtering transactions.",
     "input_schema": {"type": "object", "properties": {}}},
    {"name": "search_transactions",
     "description": "Search and total transactions from the last ~400 days across all linked accounts. Amounts follow Plaid: positive = money out (purchases, fees), negative = money in (refunds, statement credits, payments, deposits). Use group_by to get totals per merchant, category, month or account instead of listing rows. Payments to credit cards and transfers are excluded unless include_transfers is true.",
     "input_schema": {"type": "object", "properties": {
         "text": {"type": "string", "description": "Case-insensitive match on merchant or description, e.g. 'costco' or 'netflix|hulu'."},
         "account": {"type": "string", "description": "Match on account name, card name or last 4 digits."},
         "category": {"type": "string", "description": "Spending category: one of dining, grocery, gas, costco, costcogas, amazon, airline, alaska, united, hotel, carrental, rideshare, fooddelivery, streaming, tickets, homeimprovement, department, drugstore, utilities, travel, entertainment, transit, other; or a Plaid category such as FOOD_AND_DRINK."},
         "date_from": {"type": "string", "description": "YYYY-MM-DD, inclusive."},
         "date_to": {"type": "string", "description": "YYYY-MM-DD, inclusive."},
         "direction": {"type": "string", "enum": ["out", "in", "all"], "description": "out = spending (default), in = refunds/credits/deposits."},
         "min_amount": {"type": "number"}, "max_amount": {"type": "number"},
         "group_by": {"type": "string", "enum": ["none", "merchant", "category", "month", "account"]},
         "include_transfers": {"type": "boolean"},
         "limit": {"type": "integer", "description": "Rows or groups to return, default 25, max 200."}}}},
    {"name": "benefits_status",
     "description": "Credit card benefits as the dashboard's Benefits tab sees them today: each statement credit with its value, how much was used this period, what's left and the deadline; welcome bonus progress; card-linked offers; and per annual-fee card the credits redeemed this year versus the fee.",
     "input_schema": {"type": "object", "properties": {
         "card": {"type": "string", "description": "Optional card name filter, e.g. 'Reserve' or 'Platinum'."},
         "only_open": {"type": "boolean", "description": "Only credits with money left this period."}}}},
    {"name": "best_card_for",
     "description": "Rank the household's cards for a purchase at a merchant or in a category, using each card's earn rates, rotating categories, point values, routing rules and any statement credit the purchase would trigger.",
     "input_schema": {"type": "object", "properties": {
         "merchant": {"type": "string"}, "category": {"type": "string"}}}},
]

COMMON = r"""
const pt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
"""

START = COMMON + r"""
const body = $('Ask').first().json.body || {};
let msgs = Array.isArray(body.messages) ? body.messages : [];
msgs = msgs.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
  .slice(-12).map(m => ({ role: m.role, content: m.content.slice(0, 4000) }));
while (msgs.length && msgs[0].role !== 'user') msgs.shift();
if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw new Error('Send a question as the last message.');
const weekday = new Date(pt + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long' });
const system = `You are the assistant inside Dion's private household finance dashboard (money.dionshields.com). It links the family's credit cards and bank accounts through Plaid and tracks credit card benefits.
Today is ${weekday}, ${pt} (Pacific time).

How to work:
- Answer from the tools. Never estimate or invent amounts, dates or merchants; if the data doesn't cover something, say so.
- Prefer group_by totals over listing many rows. State the date range you used ("Dec 1 to 14").
- "This month", "last month", "this year" mean calendar periods relative to today.
- Amounts: positive = money spent, negative = money back. Report spending as positive dollars.
- For card choice questions, use best_card_for; for credits, fees and "is this card worth it", use benefits_status.
- You can only read data. You cannot move money, pay bills, change settings or contact anyone; say so if asked.
- For investment or tax decisions, give the facts from the data and note you are not a financial advisor.

Style: lead with the answer in one or two sentences, then short supporting detail. Plain prose or short bullet lists, bold for key numbers. No tables, no headings, no em dashes. Round to whole dollars unless cents matter.`;
return [{ json: { turns: 0, tools_used: [], req: { model: '__MODEL__', max_tokens: 1600, system, tools: __TOOLS__, messages: msgs } } }];
""".replace("__MODEL__", MODEL).replace("__TOOLS__", json.dumps(TOOLS))

HANDLE = COMMON + r"""
const resp = $input.first().json;
const prev = $runIndex === 0 ? $('Start Chat').first().json : $('Handle Reply').all(0, $runIndex - 1)[0].json;
const req = prev.req;
if (!resp || !Array.isArray(resp.content)) throw new Error('Claude error: ' + JSON.stringify(resp).slice(0, 300));
const content = resp.content;
const messages = [...req.messages, { role: 'assistant', content }];
const calls = content.filter(c => c.type === 'tool_use');

if (resp.stop_reason !== 'tool_use' || !calls.length) {
  const answer = content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
  return [{ json: { done: true, answer: answer || 'I could not find an answer to that.', tools: prev.tools_used } }];
}

// ---------- data (loaded once per run by the Mongo nodes) ----------
const [catalog, engineSrc] = await Promise.all([
  this.helpers.httpRequest({ url: 'https://money.dionshields.com/benefits-catalog.json', json: true }),
  this.helpers.httpRequest({ url: 'https://money.dionshields.com/benefits-engine.js', json: false }),
]);
const BE = new Function('globalThis', 'window', 'module', String(engineSrc) + '\nreturn globalThis.BenefitsEngine;')({}, undefined, undefined);
const now = BE.parse(pt);
const cardDocs = $('Find Cards').all().map(i => i.json).filter(a => a.account_id);
const bankDocs = $('Find Bank Accounts').all().map(i => i.json).filter(a => a.account_id && !cardDocs.some(c => c.account_id === a.account_id));
const acctName = {};
for (const a of [...cardDocs, ...bankDocs]) acctName[a.account_id] = `${a.display_name || a.official_name || a.name || 'Account'}${a.mask ? ' ··' + a.mask : ''}`;
const tx = $('Find Transactions').all().map(i => i.json).filter(t => t.transaction_id && t.date).map(t => ({
  date: String(t.date).slice(0, 10), amount: +t.amount, name: t.name || '', merchant_name: t.merchant_name || '',
  category: t.category || (t.personal_finance_category && t.personal_finance_category.primary) || null,
  pending: !!t.pending, account_id: t.account_id }));
const stDoc = $('Find State').first()?.json || {};
const state = stDoc.state_json ? JSON.parse(stDoc.state_json) : {};
const S = { enrolled: {}, used: {}, amounts: {}, dismissed: {}, relevant: {}, offers: [], bonuses: {}, ...state };
const classify = BE.buildClassifier(catalog);
const byAcct = {};
for (const t of tx) (byAcct[t.account_id] = byAcct[t.account_id] || []).push(t);
const cards = BE.matchCards(catalog, cardDocs).map(({ def, acct }) => BE.prepCard(def, acct, byAcct[acct.account_id] || []));
const r2 = n => Math.round(n * 100) / 100;
const TRANSFER = /payment|autopay|pymt|thank you|transfer|xfer|zelle|venmo cashout/i;

const tools = {
  list_accounts() {
    const pick = (a, kind) => {
      const o = { name: acctName[a.account_id], kind, type: a.type, subtype: a.subtype, institution: a.institution_name, tag: a.tag || undefined,
        balance: a.current_balance ?? a.balances?.current, available: a.available_balance ?? a.available_credit ?? a.balances?.available,
        limit: a.credit_limit ?? a.balances?.limit };
      for (const k of ['next_payment_due_date', 'minimum_payment_amount', 'last_statement_balance', 'last_statement_issue_date', 'last_payment_amount', 'last_payment_date'])
        if (a[k] != null) o[k] = a[k];
      if (a.error_code) o.sync_error = a.error_code;
      return o;
    };
    return { as_of: pt, credit_cards: cardDocs.map(a => pick(a, 'credit card')), other_accounts: bankDocs.map(a => pick(a, a.type || 'account')) };
  },
  search_transactions(q) {
    const textRe = q.text ? new RegExp(q.text, 'i') : null;
    const acct = q.account ? String(q.account).toLowerCase() : null;
    const cat = q.category ? String(q.category).toLowerCase() : null;
    const dir = q.direction || 'out';
    let rows = tx.filter(t => {
      if (q.date_from && t.date < q.date_from) return false;
      if (q.date_to && t.date > q.date_to) return false;
      if (dir === 'out' && t.amount <= 0) return false;
      if (dir === 'in' && t.amount >= 0) return false;
      if (!q.include_transfers && TRANSFER.test(t.name)) return false;
      if (q.min_amount != null && Math.abs(t.amount) < q.min_amount) return false;
      if (q.max_amount != null && Math.abs(t.amount) > q.max_amount) return false;
      if (textRe && !textRe.test(`${t.merchant_name} ${t.name}`)) return false;
      if (acct && !(acctName[t.account_id] || '').toLowerCase().includes(acct)) return false;
      if (cat && classify(t) !== cat && String(t.category || '').toLowerCase() !== cat) return false;
      return true;
    });
    const total = r2(rows.reduce((s, t) => s + t.amount, 0));
    const span = rows.length ? { first: rows.reduce((m, t) => t.date < m ? t.date : m, rows[0].date), last: rows.reduce((m, t) => t.date > m ? t.date : m, rows[0].date) } : null;
    const limit = Math.min(200, Math.max(1, q.limit || 25));
    const g = q.group_by && q.group_by !== 'none' ? q.group_by : null;
    if (g) {
      const key = t => g === 'merchant' ? (t.merchant_name || t.name) : g === 'category' ? (BE.CAT_LABEL[classify(t)] || classify(t)) : g === 'month' ? t.date.slice(0, 7) : acctName[t.account_id];
      const m = {};
      for (const t of rows) { const k = key(t) || 'Unknown'; const o = m[k] || (m[k] = { group: k, total: 0, count: 0 }); o.total += t.amount; o.count++; }
      let groups = Object.values(m).map(o => ({ ...o, total: r2(o.total) }));
      groups.sort(g === 'month' ? (a, b) => b.group.localeCompare(a.group) : (a, b) => Math.abs(b.total) - Math.abs(a.total));
      return { count: rows.length, total, date_span: span, groups: groups.slice(0, limit), more_groups: Math.max(0, groups.length - limit) };
    }
    rows.sort((a, b) => b.date.localeCompare(a.date));
    return { count: rows.length, total, date_span: span, rows: rows.slice(0, limit).map(t => ({ date: t.date, merchant: t.merchant_name || t.name, description: t.name, amount: t.amount, account: acctName[t.account_id], category: BE.CAT_LABEL[classify(t)] || classify(t), pending: t.pending || undefined })), more_rows: Math.max(0, rows.length - limit) };
  },
  benefits_status(q) {
    const f = q.card ? String(q.card).toLowerCase() : null;
    const Y = now.getFullYear();
    const credits = [], fees = [];
    for (const c of cards) {
      if (f && !c.name.toLowerCase().includes(f)) continue;
      let redeemed = 0, value = 0;
      for (const b of c.benefits) {
        const e = BE.evaluate(b, c, Y, now, S);
        if (e.kind === 'none' || e.dismissed) continue;
        const own = BE.ownable(e);
        if (e.periods && own && e.kind !== 'threshold') { redeemed += e.yearUsed; value += e.yearValue; }
        if (!e.cur || e.kind === 'perk') continue;
        if (q.only_open && !(['open', 'partial'].includes(e.status) && e.remaining > 0)) continue;
        credits.push({ card: c.name, benefit: b.name, period: e.cur.p.label, value: e.cur.value, used: r2(e.cur.usedCapped), left: r2(e.remaining || 0), status: e.status,
          deadline: e.deadline ? BE.ymd(e.deadline) : null, days_left: e.daysLeft, needs_enrollment: !!(b.enroll && !e.enrolled) || undefined,
          primary_cardmember_only: own ? undefined : true, how: b.how, year_used: r2(e.yearUsed), year_value: e.yearValue });
      }
      if (c.annualFee > 0) fees.push({ card: c.name, annual_fee: c.annualFee, credits_redeemed_this_year: r2(redeemed), credits_available_this_year: r2(value), fee_note: c.feeNote });
    }
    const offers = (S.offers || []).map(o => BE.evalOffer(o, cards, now)).map(x => ({ merchant: x.o.merchant, card: x.card?.name, reward: x.reward, spend_required: x.o.spend || 0, expires: x.o.expires, status: x.status, spent: r2(x.spent) }));
    const bonuses = Object.entries(S.bonuses || {}).map(([k, bn]) => { const c = cards.find(x => x.key === k); if (!c) return null; const x = BE.evalBonus(c, bn, now);
      return { card: c.name, bonus: bn.reward, spend_target: x.target, spent: r2(x.spend), left: r2(x.left), deadline: bn.deadline, days_left: x.daysLeft, done: x.done }; }).filter(Boolean);
    credits.sort((a, b) => (a.days_left ?? 9999) - (b.days_left ?? 9999));
    return { as_of: pt, credits, annual_fee_cards: fees, welcome_bonuses: bonuses, offers };
  },
  best_card_for(q) {
    const r = BE.bestCard(catalog, cards, S, now, { merchant: q.merchant, category: q.category });
    return { category: r.category, category_label: r.categoryLabel, ranked: r.ranked.slice(0, 5).map(x => ({ card: x.card, role: x.role, earn: x.earn + ' ' + x.unit, cents_per_dollar: x.cents, notes: x.notes })), offers: r.offers, portals: r.portals };
  },
};

const results = calls.map(c => {
  let out;
  try { out = tools[c.name] ? tools[c.name](c.input || {}) : { error: 'unknown tool' }; }
  catch (e) { out = { error: e.message }; }
  return { type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(out).slice(0, 60000) };
});
messages.push({ role: 'user', content: results });
const turns = prev.turns + 1;
const next = { ...req, messages };
if (turns >= __MAX__ - 1) next.tool_choice = { type: 'none' };
return [{ json: { done: false, turns, tools_used: [...prev.tools_used, ...calls.map(c => c.name)], req: next } }];
""".replace("__MAX__", str(MAX_TURNS))

node("Ask", "n8n-nodes-base.webhook", 2,
     {"httpMethod": "POST", "path": "money-ai/ask", "authentication": "jwtAuth",
      "responseMode": "responseNode", "options": {"allowedOrigins": ORIGINS}},
     (0, 0), JWT, webhookId=str(uuid.uuid4()))
find("Find Cards", "card_accounts", "{}", (220, 0))
find("Find Bank Accounts", "accounts", "{}", (440, 0))
find("Find Transactions", "card_transactions",
     "={ \"date\": { \"$gte\": \"{{ $now.minus({ days: 400 }).toFormat('yyyy-MM-dd') }}\" } }", (660, 0), limit=30000)
find("Find State", "benefit_state", '{ "key": "default" }', (880, 0))
node("Start Chat", "n8n-nodes-base.code", 2, {"jsCode": START.strip()}, (1100, 0), executeOnce=True)
node("Call Claude", "n8n-nodes-base.httpRequest", 4.2, {
    "method": "POST", "url": "https://api.anthropic.com/v1/messages",
    "authentication": "genericCredentialType", "genericAuthType": "httpHeaderAuth",
    "sendHeaders": True, "specifyHeaders": "keypair",
    "headerParameters": {"parameters": [{"name": "anthropic-version", "value": "2023-06-01"}]},
    "sendBody": True, "contentType": "json", "specifyBody": "json",
    "jsonBody": "={{ JSON.stringify($json.req) }}",
    "options": {"timeout": 90000}}, (1320, 0), ANTHROPIC)
node("Handle Reply", "n8n-nodes-base.code", 2, {"jsCode": HANDLE.strip()}, (1540, 0))
node("Done?", "n8n-nodes-base.if", 2, {"conditions": {
    "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
    "conditions": [{"id": str(uuid.uuid4()), "leftValue": "={{ $json.done }}", "rightValue": "",
                    "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
    "combinator": "and"}, "options": {}}, (1760, 0))
node("Respond", "n8n-nodes-base.respondToWebhook", 1.1, {"respondWith": "json",
     "responseBody": "={{ JSON.stringify({ answer: $json.answer, tools: $json.tools }) }}",
     "options": {"responseHeaders": {"entries": [{"name": "Cache-Control", "value": "no-store"}]}}}, (1980, -100))

chain("Ask", "Find Cards", "Find Bank Accounts", "Find Transactions", "Find State", "Start Chat", "Call Claude", "Handle Reply", "Done?")
link("Done?", "Respond", 0)
link("Done?", "Call Claude", 1)


# ---------- checkout extension: POST /money-ai/best { domain, siteName, merchant? } ----------
BEST = COMMON + r"""
const q = $('Best Card').first().json.body || {};
const [catalog, engineSrc] = await Promise.all([
  this.helpers.httpRequest({ url: 'https://money.dionshields.com/benefits-catalog.json', json: true }),
  this.helpers.httpRequest({ url: 'https://money.dionshields.com/benefits-engine.js', json: false }),
]);
const BE = new Function('globalThis', 'window', 'module', String(engineSrc) + '\nreturn globalThis.BenefitsEngine;')({}, undefined, undefined);
const now = BE.parse(pt);
const cardDocs = $('Best: Cards').all().map(i => i.json).filter(a => a.account_id);
const byAcct = {};
for (const i of $('Best: Transactions').all()) { const t = i.json; if (!t.transaction_id) continue;
  (byAcct[t.account_id] = byAcct[t.account_id] || []).push({ date: String(t.date).slice(0, 10), amount: +t.amount, name: t.name || '', merchant_name: t.merchant_name || '', category: t.category || null, pending: !!t.pending }); }
const stDoc = $('Best: State').first()?.json || {};
const S = stDoc.state_json ? JSON.parse(stDoc.state_json) : {};
const cards = BE.matchCards(catalog, cardDocs).map(({ def, acct }) => BE.prepCard(def, acct, byAcct[acct.account_id] || []));
const r = BE.bestCard(catalog, cards, S, now, { domain: String(q.domain || '').slice(0, 200), siteName: String(q.siteName || '').slice(0, 120), merchant: q.merchant ? String(q.merchant).slice(0, 120) : undefined });
return [{ json: { ...r, ranked: r.ranked.slice(0, 4), as_of: pt } }];
"""
node("Best Card", "n8n-nodes-base.webhook", 2,
     {"httpMethod": "POST", "path": "money-ai/best", "authentication": "jwtAuth",
      "responseMode": "responseNode", "options": {}},
     (0, 400), JWT, webhookId=str(uuid.uuid4()))
find("Best: Cards", "card_accounts", "{}", (220, 400))
find("Best: Transactions", "card_transactions",
     "={ \"date\": { \"$gte\": \"{{ $now.minus({ days: 400 }).toFormat('yyyy-MM-dd') }}\" } }", (440, 400), limit=30000)
find("Best: State", "benefit_state", '{ "key": "default" }', (660, 400))
node("Rank Cards", "n8n-nodes-base.code", 2, {"jsCode": BEST.strip()}, (880, 400), executeOnce=True)
node("Respond Best", "n8n-nodes-base.respondToWebhook", 1.1, {"respondWith": "json", "responseBody": "={{ JSON.stringify($json) }}",
     "options": {"responseHeaders": {"entries": [{"name": "Cache-Control", "value": "no-store"}]}}}, (1100, 400))
chain("Best Card", "Best: Cards", "Best: Transactions", "Best: State", "Rank Cards", "Respond Best")

# ---------- bill assistant: POST /money-ai/negotiate { bill: {...}, details: {...} } ----------
CASE_REQ = COMMON + r"""
const b = $('Negotiate').first().json.body || {};
const bill = b.bill || {}, d = b.details || {};
const clip = (v, n = 300) => String(v == null ? '' : v).slice(0, n);
const facts = {
  provider: clip(bill.merchant, 120), category: clip(bill.category, 60), current_amount: +bill.amount || null, billed: clip(bill.cadence, 40),
  monthly_cost: +bill.monthly || null, recent_charges: (Array.isArray(bill.history) ? bill.history : []).slice(-8).map(h => ({ date: clip(h.date, 10), amount: +h.amount })),
  price_change: bill.price_change ? { from: +bill.prev_amount, to: +bill.last_amount, on: clip(bill.changed_on, 10) } : null,
  paying_since: clip(bill.first_date, 10),
  zip: clip(d.zip, 10), plan: clip(d.plan, 500), customer_years: clip(d.years, 20), contract: clip(d.contract, 120), goal: clip(d.goal, 40) || 'lower', notes: clip(d.notes, 800),
};
const system = `You help one household lower a recurring bill. Today is ${pt}. Research current prices before answering: use web search to find (1) this provider's current new-customer and promotional pricing for the same or similar plan, (2) at least two competitors available at the ZIP code given (if no ZIP, say so and use national pricing), (3) the provider's known retention or loyalty offers and the best way to reach retention (chat, phone menu option, "cancel" flow). Prefer official provider pages and well-known sources; note when a price is a promo or needs autopay or a contract.
Then reply with ONLY a JSON object, no prose before or after, in this shape:
{"summary": "2-3 sentences: what they pay, what's realistic to get, and why",
 "target_monthly": number or null, "walk_away_monthly": number or null, "estimated_yearly_savings": number or null,
 "leverage": ["short facts that give them leverage"],
 "competitor_offers": [{"provider": "", "offer": "", "monthly": number or null, "terms": "", "url": ""}],
 "provider_promos": [{"offer": "", "monthly": number or null, "terms": "", "url": ""}],
 "best_channel": "how to reach the people who can discount (e.g. say 'cancel service' in the phone menu, or chat)",
 "script": ["step by step lines to say, in order, including what to ask for and what to say if they refuse"],
 "opening_message": "a ready-to-paste first chat or email message, polite and firm, in first person, under 120 words",
 "fallbacks": ["other ways to cut this bill if they won't budge, e.g. plan downgrade, switching, autopay discounts"],
 "watch_out": ["fees, contract terms, price lock or equipment details to confirm before agreeing"],
 "confidence": "high, medium or low, with a few words why"}
Keep it tight: at most 4 competitor_offers, 3 provider_promos, 7 script lines, 5 items in each other list, one sentence per item. Use real numbers only from what you found or what the user gave. Never invent account numbers or the user's personal details. No em dashes.`;
const user = 'Here is the bill and what I know. Build my case.\n' + JSON.stringify(facts, null, 1);
const tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 6, user_location: { type: 'approximate', country: 'US', timezone: 'America/Los_Angeles' } }];
return [{ json: { retried: false, req: { model: '__MODEL__', max_tokens: 8000, system, tools, messages: [{ role: 'user', content: user }] }, facts } }];
""".replace("__MODEL__", MODEL)

CASE_RESULT = r"""
const resp = $input.first().json;
const prev = $runIndex === 0 ? $('Build Case Request').first().json : $('Read Case').all(0, $runIndex - 1)[0].json;
const errMsg = resp && resp.error ? (resp.error.message || JSON.stringify(resp.error)) : '';
if (errMsg) {
  // organizations without web search enabled: answer from Claude's own knowledge instead
  if (!prev.retried && /web_search|tool/i.test(errMsg)) {
    const req = { ...prev.req }; delete req.tools;
    req.system += '\nWeb search is unavailable: answer from your own knowledge, mark every price as approximate and unverified, and set confidence to low.';
    return [{ json: { done: false, retried: true, searched: false, req, facts: prev.facts } }];
  }
  throw new Error('Claude error: ' + errMsg.slice(0, 300));
}
const content = Array.isArray(resp.content) ? resp.content : [];
const text = content.filter(c => c.type === 'text').map(c => c.text).join('');
const sources = [];
for (const c of content) for (const ci of (c.citations || [])) if (ci.url && !sources.some(s => s.url === ci.url)) sources.push({ url: ci.url, title: ci.title || ci.url });
for (const c of content) if (c.type === 'web_search_tool_result' && Array.isArray(c.content)) for (const r of c.content) if (r.url && !sources.some(s => s.url === r.url)) sources.push({ url: r.url, title: r.title || r.url });
const a = text.indexOf('{'), z = text.lastIndexOf('}');
let caseData = null;
try { caseData = JSON.parse(text.slice(a, z + 1)); } catch (e) { caseData = { summary: text.replace(/^[^{]*/, '').trim(), parse_error: true, stop_reason: resp.stop_reason }; }
return [{ json: { done: true, case: caseData, sources: sources.slice(0, 15), searched: !prev.retried, created: new Date().toISOString(), facts: prev.facts } }];
"""
node("Negotiate", "n8n-nodes-base.webhook", 2,
     {"httpMethod": "POST", "path": "money-ai/negotiate", "authentication": "jwtAuth",
      "responseMode": "responseNode", "options": {"allowedOrigins": ORIGINS}},
     (0, 800), JWT, webhookId=str(uuid.uuid4()))
node("Build Case Request", "n8n-nodes-base.code", 2, {"jsCode": CASE_REQ.strip()}, (220, 800), executeOnce=True)
node("Research With Claude", "n8n-nodes-base.httpRequest", 4.2, {
    "method": "POST", "url": "https://api.anthropic.com/v1/messages",
    "authentication": "genericCredentialType", "genericAuthType": "httpHeaderAuth",
    "sendHeaders": True, "specifyHeaders": "keypair",
    "headerParameters": {"parameters": [{"name": "anthropic-version", "value": "2023-06-01"}]},
    "sendBody": True, "contentType": "json", "specifyBody": "json",
    "jsonBody": "={{ JSON.stringify($json.req) }}",
    "options": {"timeout": 180000, "response": {"response": {"neverError": True}}}}, (440, 800), ANTHROPIC)
node("Read Case", "n8n-nodes-base.code", 2, {"jsCode": CASE_RESULT.strip()}, (660, 800))
node("Case Done?", "n8n-nodes-base.if", 2, {"conditions": {
    "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
    "conditions": [{"id": str(uuid.uuid4()), "leftValue": "={{ $json.done }}", "rightValue": "",
                    "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
    "combinator": "and"}, "options": {}}, (880, 800))
node("Respond Case", "n8n-nodes-base.respondToWebhook", 1.1, {"respondWith": "json", "responseBody": "={{ JSON.stringify($json) }}",
     "options": {"responseHeaders": {"entries": [{"name": "Cache-Control", "value": "no-store"}]}}}, (1100, 700))
chain("Negotiate", "Build Case Request", "Research With Claude", "Read Case", "Case Done?")
link("Case Done?", "Respond Case", 0)
link("Case Done?", "Research With Claude", 1)

wf = {"name": "Money AI (Ask)", "nodes": nodes, "connections": connections,
      "settings": {"executionOrder": "v1", "timezone": "America/Los_Angeles"}}
out = Path(__file__).with_name("money-ai-workflow.json")
out.write_text(json.dumps(wf, indent=2))
print(f"wrote {out} ({len(nodes)} nodes)")
