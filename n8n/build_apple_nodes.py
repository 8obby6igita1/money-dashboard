"""Builds apple-nodes.json: Apple Card support for the "Credit Card Dashboard (Plaid)" workflow.

Plaid can't reach Apple Card, so it comes in two other ways:
  1. Monthly statement import (source of truth): OFX/QFX or CSV exported from Wallet or card.apple.com.
  2. Live purchases from an iOS Shortcuts "Transaction" automation, kept as pending until the statement
     that covers them is imported.

Apple Card lives under a manual pseudo-connection in plaid_items (item_id "manual-apple-card", manual: true),
so it shows in Overview -> Connections with the usual Remove connection / Remove account flow. The Plaid sync
skips manual items (Get Plaid Items query), and Check Plaid Remove treats them as already gone.

Endpoints:
  POST /cards-api/apple/import    {text, filename?, statement_balance?, minimum_payment?, next_due_date?, mask?}  (session JWT)
       Parse the statement; replace that period's statement transactions; drop Shortcut transactions it covers;
       update statement balance, due date and current balance.
  POST /cards-api/apple/settings  {mask?, minimum_payment?, next_due_date?, shortcut_token?}  (session JWT)
  POST /apple-card/txn            {amount, merchant, name?}  header X-Apple-Token  (Shortcut; token checked against the item)

Current balance = latest statement balance + every transaction dated after that statement closed.
Merged into the live workflow in the browser through the n8n editor's own store.
Rebuild after editing:  python3 n8n/build_apple_nodes.py
"""
import json
import uuid
from pathlib import Path

HERE = Path(__file__).parent
ORIGINS = "https://money.dionshields.com"
JWT = {"jwtAuth": {"id": "0niaeZaeJcSulmOg", "name": "Dashboard Session JWT"}}
MONGO = {"mongoDb": {"id": "bQykoZnn3rlWQR21", "name": "Card Dashboard MongoDB"}}

ITEM_ID, ACCOUNT_ID = "manual-apple-card", "apple-card"
X, Y = 0, 9400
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


def webhook(name, path, pos, auth=True):
    p = {"httpMethod": "POST", "path": path, "responseMode": "responseNode", "options": {}}
    if auth:
        p["authentication"] = "jwtAuth"
        p["options"] = {"allowedOrigins": ORIGINS}
    return node(name, "n8n-nodes-base.webhook", 2, p, pos, JWT if auth else None, webhookId=str(uuid.uuid4()))


def respond(name, body_expr, pos, code=None):
    opts = {"responseHeaders": {"entries": [{"name": "Content-Type", "value": "application/json"},
                                            {"name": "Cache-Control", "value": "no-store"}]}}
    if code:
        opts["responseCode"] = code
    return node(name, "n8n-nodes-base.respondToWebhook", 1.1,
                {"respondWith": "text", "responseBody": body_expr, "options": opts}, pos)


def code(name, js, pos, **extra):
    return node(name, "n8n-nodes-base.code", 2, {"jsCode": js.strip()}, pos, **extra)


def is_ok(name, pos):
    return node(name, "n8n-nodes-base.if", 2, {"conditions": {
        "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict"},
        "conditions": [{"id": str(uuid.uuid4()), "leftValue": "={{ !$json.error }}", "rightValue": "",
                        "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
        "combinator": "and"}, "options": {}}, pos)


def find(name, collection, query_expr, pos):
    return node(name, "n8n-nodes-base.mongoDb", 1.1, {"collection": collection, "options": {}, "query": query_expr},
                pos, MONGO, alwaysOutputData=True, executeOnce=True)


def delete(name, collection, query_expr, pos):
    return node(name, "n8n-nodes-base.mongoDb", 1.1, {"operation": "delete", "collection": collection,
                                                      "query": query_expr}, pos, MONGO,
                executeOnce=True, alwaysOutputData=True)


def upsert(name, collection, key, fields, pos, **extra):
    return node(name, "n8n-nodes-base.mongoDb", 1.1, {"operation": "update", "collection": collection,
                                                      "updateKey": key, "fields": fields, "upsert": True,
                                                      "options": {}}, pos, MONGO, **extra)


def err_body(src):
    return "={{ JSON.stringify({ error: $('%s').first().json.error }) }}" % src


ITEM_FIELDS = "item_id,institution_name,kind,manual,institution_color,last_synced,last_attempt,error_code"
CARD_FIELDS = ("account_id,item_id,name,official_name,mask,current_balance,available_credit,credit_limit,"
               "last_statement_balance,last_statement_date,minimum_payment,next_due_date,last_payment_amount,"
               "last_payment_date,is_overdue,updated_at")
TXN_FIELDS = "transaction_id,account_id,date,name,merchant_name,amount,pending,category,source,apple_type,purchased_by,import_ref"

PARSER = (HERE / "statement-parser.js").read_text().replace(
    "if (typeof module !== 'undefined') module.exports = { parseStatement };", "")

COMMON = r"""
const ITEM_ID = '__ITEM__', ACCOUNT_ID = '__ACCT__';
const pt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const num = v => { if (v === '' || v == null) return null; const n = parseFloat(String(v).replace(/[$,\s]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; };
const isoDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
// Apple Card payments are due on the last day of the month after the statement month.
const dueAfter = end => { const [y, m] = end.split('-').map(Number); const d = new Date(Date.UTC(y, m + 1, 0)); return d.toISOString().slice(0, 10); };
const r2 = n => Math.round(n * 100) / 100;
""".replace("__ITEM__", ITEM_ID).replace("__ACCT__", ACCOUNT_ID)

# Balance from the stored card + transactions after its statement closed. Used by import and the Shortcut.
BALANCE = r"""
function cardBalance(card, after) {
  const base = card.last_statement_balance ?? 0;
  const delta = after.filter(t => t.account_id === ACCOUNT_ID && t.date > (card.last_statement_date || '0000-00-00'))
    .reduce((s, t) => s + (+t.amount || 0), 0);
  return r2(base + delta);
}
"""

# ---------- POST /cards-api/apple/import ----------
y = Y
chain(
    webhook("POST /cards-api/apple/import", "cards-api/apple/import", (X, y)),
    code("Parse Apple Statement", PARSER + COMMON + r"""
const b = $json.body || {};
const text = String(b.text || '');
if (text.length > 3_000_000) return [{ json: { error: 'That file is too large for one statement.' } }];
let st;
try { st = parseStatement(text, { accountId: ACCOUNT_ID }); }
catch (e) { return [{ json: { error: e.message } }]; }
if (st.end > pt) return [{ json: { error: `That file has transactions dated after today (${st.end}). Check the export.` } }];
const mask = String(b.mask || '').replace(/\D/g, '').slice(-4);
return [{ json: {
  start: st.start, end: st.end, format: st.format, count: st.count, spend: st.spend, credits: st.credits,
  closing_from_file: st.closing_balance,
  statement_balance: num(b.statement_balance), minimum_payment: num(b.minimum_payment),
  next_due_date: isoDate(b.next_due_date), mask: mask.length === 4 ? mask : null,
  filename: String(b.filename || '').slice(0, 120),
  txns: st.transactions,
} }];
""", (X + 224, y)),
    is_ok("Apple Statement OK", (X + 448, y)),
)
link("Apple Statement OK", respond("Respond Apple Import Error", err_body("Parse Apple Statement"), (X + 672, y + 160), 400), 1)
P = "Parse Apple Statement"
rng = ('={ "account_id": "%s", "source": "apple_statement", "date": { "$gte": {{ JSON.stringify($(\'%s\').first().json.start) }}, '
       '"$lte": {{ JSON.stringify($(\'%s\').first().json.end) }} } }' % (ACCOUNT_ID, P, P))
shortcut_covered = ('={ "account_id": "%s", "source": "shortcut", "date": { "$lte": {{ JSON.stringify($(\'%s\').first().json.end) }} } }'
                    % (ACCOUNT_ID, P))
link("Apple Statement OK", find("Find Apple Card", "card_accounts", '{ "account_id": "%s" }' % ACCOUNT_ID, (X + 672, y - 100)), 0)
chain(
    "Find Apple Card",
    delete("Delete Apple Stmt Range", "card_transactions", rng, (X + 1120, y - 100)),
    delete("Delete Covered Shortcut Txns", "card_transactions", shortcut_covered, (X + 1344, y - 100)),
    code("Expand Apple Txns", r"""
const s = $('Parse Apple Statement').first().json;
const now = new Date().toISOString();
return s.txns.map(t => ({ json: { source: 'apple_statement', apple_type: null, purchased_by: null, import_ref: null, ...t, imported_at: now } }));
""", (X + 1568, y - 100)),
    upsert("Upsert Apple Txns", "card_transactions", "transaction_id", TXN_FIELDS + ",imported_at", (X + 1792, y - 100)),
    find("Find Apple Txns After", "card_transactions",
         '={ "account_id": "%s", "date": { "$gt": {{ JSON.stringify($(\'%s\').first().json.end) }} } }' % (ACCOUNT_ID, P),
         (X + 2016, y - 100)),
    code("Build Apple Card", COMMON + BALANCE + r"""
const s = $('Parse Apple Statement').first().json;
const prev = $('Find Apple Card').first()?.json || {};
const had = !!prev.account_id;
const now = new Date().toISOString();
const newest = !prev.last_statement_date || s.end >= prev.last_statement_date;
const card = {
  account_id: ACCOUNT_ID, item_id: ITEM_ID, name: prev.name || 'Apple Card', official_name: 'Apple Card',
  mask: s.mask || prev.mask || null,
  credit_limit: prev.credit_limit ?? null, available_credit: null,
  last_statement_balance: prev.last_statement_balance ?? null, last_statement_date: prev.last_statement_date || null,
  minimum_payment: prev.minimum_payment ?? null, next_due_date: prev.next_due_date || null,
  last_payment_amount: prev.last_payment_amount ?? null, last_payment_date: prev.last_payment_date || null,
  is_overdue: false, updated_at: now,
};
let closing = s.statement_balance ?? s.closing_from_file;
let closingNote = closing != null ? (s.statement_balance != null ? 'entered' : 'file') : null;
// Same statement imported again in the other format: keep the balance it already has.
if (closing == null && prev.last_statement_date === s.end && prev.last_statement_balance != null) {
  closing = prev.last_statement_balance; closingNote = 'kept';
}
// A CSV has no balance. If the previous statement is the month before, carry it forward with this month's activity.
if (closing == null && prev.last_statement_balance != null && prev.last_statement_date) {
  const prevEnd = prev.last_statement_date, dayBefore = new Date(Date.parse(s.start + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  if (prevEnd === dayBefore) {
    closing = r2(prev.last_statement_balance + s.txns.reduce((a, t) => a + t.amount, 0));
    closingNote = 'carried';
  }
}
if (newest) {
  card.last_statement_date = s.end;
  if (closing != null) card.last_statement_balance = closing;
  card.next_due_date = s.next_due_date || dueAfter(s.end);
  if (s.minimum_payment != null) card.minimum_payment = s.minimum_payment;
  else if (prev.last_statement_date !== s.end) card.minimum_payment = null;   // a new statement's minimum isn't known yet
  const pays = s.txns.filter(t => t.amount < 0 && t.category === 'LOAN_PAYMENTS').sort((a, b) => b.date.localeCompare(a.date));
  if (pays[0] && (!prev.last_payment_date || pays[0].date >= prev.last_payment_date)) {
    card.last_payment_amount = -pays[0].amount; card.last_payment_date = pays[0].date;
  }
}
const after = $('Find Apple Txns After').all().map(i => i.json).filter(t => t.transaction_id);
card.current_balance = card.last_statement_balance != null ? cardBalance(card, after) : (prev.current_balance ?? null);
const needsBalance = card.last_statement_balance == null || (newest && closing == null);
return [{ json: { card, newest, needsBalance, closingNote, had,
  summary: { start: s.start, end: s.end, format: s.format, count: s.count, spend: s.spend, credits: s.credits,
             statement_balance: newest ? card.last_statement_balance : closing, current_balance: card.current_balance,
             next_due_date: card.next_due_date, minimum_payment: card.minimum_payment } } }];
""", (X + 2240, y - 100), executeOnce=True),
    code("Card Doc Fields", "return [{ json: $json.card }];", (X + 2464, y - 100)),
    upsert("Upsert Apple Card", "card_accounts", "account_id", CARD_FIELDS, (X + 2688, y - 100)),
    code("Apple Item Doc", r"""
const now = new Date().toISOString();
return [{ json: { item_id: '%s', institution_name: 'Apple Card', kind: 'cards', manual: true, institution_color: '#1d1d1f',
  last_synced: now, last_attempt: now, error_code: null } }];
""" % ITEM_ID, (X + 2912, y - 100)),
    upsert("Upsert Apple Item", "plaid_items", "item_id", ITEM_FIELDS, (X + 3136, y - 100)),
    respond("Respond Apple Import",
            "={{ JSON.stringify({ ok: true, needs_balance: $('Build Apple Card').first().json.needsBalance, "
            "closing_source: $('Build Apple Card').first().json.closingNote, newest: $('Build Apple Card').first().json.newest, "
            "account_id: 'apple-card', ...$('Build Apple Card').first().json.summary }) }}", (X + 3360, y - 100)),
)

# ---------- POST /cards-api/apple/settings ----------
y = Y + 500
chain(
    webhook("POST /cards-api/apple/settings", "cards-api/apple/settings", (X, y)),
    find("Find Apple Card For Settings", "card_accounts", '{ "account_id": "%s" }' % ACCOUNT_ID, (X + 224, y)),
    find("Find Apple Txns For Settings", "card_transactions",
         '={ "account_id": "%s", "date": { "$gt": {{ JSON.stringify($(\'Find Apple Card For Settings\').first().json.last_statement_date || \'0000-00-00\') }} } }' % ACCOUNT_ID,
         (X + 448, y)),
    code("Apply Apple Settings", COMMON + BALANCE + r"""
const b = $('POST /cards-api/apple/settings').first().json.body || {};
const card = { ...($('Find Apple Card For Settings').first()?.json || {}) };
if (!card.account_id) return [{ json: { error: 'Import an Apple Card statement first.' } }];
delete card._id;
const has = k => Object.prototype.hasOwnProperty.call(b, k);
if (has('mask')) { const m = String(b.mask || '').replace(/\D/g, '').slice(-4); card.mask = m.length === 4 ? m : null; }
if (has('minimum_payment')) card.minimum_payment = num(b.minimum_payment);
if (has('next_due_date')) card.next_due_date = isoDate(b.next_due_date) || card.next_due_date;
if (has('statement_balance')) { const v = num(b.statement_balance); if (v != null) card.last_statement_balance = v; }
const after = $('Find Apple Txns For Settings').all().map(i => i.json).filter(t => t.transaction_id);
if (card.last_statement_balance != null) card.current_balance = cardBalance(card, after);
card.updated_at = new Date().toISOString();
let token = null;
if (has('shortcut_token')) {
  token = String(b.shortcut_token || '');
  if (token && !/^[A-Za-z0-9_-]{32,128}$/.test(token)) return [{ json: { error: 'Bad token.' } }];
}
return [{ json: { card, token, set_token: has('shortcut_token') } }];
""", (X + 672, y), executeOnce=True),
    is_ok("Apple Settings OK", (X + 896, y)),
)
link("Apple Settings OK", respond("Respond Apple Settings Error", err_body("Apply Apple Settings"), (X + 1120, y + 160), 400), 1)
link("Apple Settings OK", code("Settings Card Fields", "return [{ json: $json.card }];", (X + 1120, y - 100)), 0)
chain(
    "Settings Card Fields",
    upsert("Save Apple Card Settings", "card_accounts", "account_id", CARD_FIELDS, (X + 1344, y - 100)),
    code("Token Doc", r"""
const s = $('Apply Apple Settings').first().json;
return [{ json: s.set_token ? { item_id: '%s', shortcut_token: s.token || null } : { item_id: '%s', skip: true } }];
""" % (ITEM_ID, ITEM_ID), (X + 1568, y - 100)),
    upsert("Save Apple Token", "plaid_items", "item_id", "item_id,shortcut_token", (X + 1792, y - 100)),
    respond("Respond Apple Settings",
            "={{ JSON.stringify({ ok: true, current_balance: $('Apply Apple Settings').first().json.card.current_balance, "
            "shortcut: !!$('Apply Apple Settings').first().json.token || undefined }) }}", (X + 2016, y - 100)),
)
# "Save Apple Token" upserting {item_id, shortcut_token: undefined} when skip would clear the token, so route around it.
connections["Token Doc"] = {"main": [[]]}
node("Set Token?", "n8n-nodes-base.if", 2, {"conditions": {
    "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
    "conditions": [{"id": str(uuid.uuid4()), "leftValue": "={{ !$json.skip }}", "rightValue": "",
                    "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
    "combinator": "and"}, "options": {}}, (X + 1680, y - 100))
link("Token Doc", "Set Token?")
link("Set Token?", "Save Apple Token", 0)
link("Set Token?", "Respond Apple Settings", 1)

# ---------- POST /apple-card/txn (iOS Shortcut) ----------
y = Y + 1000
chain(
    webhook("POST /apple-card/txn", "apple-card/txn", (X, y), auth=False),
    find("Find Apple Item For Shortcut", "plaid_items", '{ "item_id": "%s" }' % ITEM_ID, (X + 224, y)),
    find("Find Apple Card For Shortcut", "card_accounts", '{ "account_id": "%s" }' % ACCOUNT_ID, (X + 448, y)),
    code("Check Shortcut Txn", COMMON + r"""
const req = $('POST /apple-card/txn').first().json;
const item = $('Find Apple Item For Shortcut').first()?.json || {};
const card = $('Find Apple Card For Shortcut').first()?.json || {};
const sent = String((req.headers || {})['x-apple-token'] || '');
const want = String(item.shortcut_token || '');
// Constant-time-ish compare; tokens are 43+ random characters set from the dashboard.
let diff = sent.length ^ want.length;
for (let i = 0; i < Math.min(sent.length, want.length); i++) diff |= sent.charCodeAt(i) ^ want.charCodeAt(i);
if (!want || diff) return [{ json: { error: 'unauthorized', status: 401 } }];
if (!card.account_id) return [{ json: { error: 'Import an Apple Card statement first.', status: 409 } }];
const b = req.body || {};
const amount = num(b.amount);
if (amount == null || amount === 0 || Math.abs(amount) > 100000) return [{ json: { error: 'amount is required', status: 400 } }];
const merchant = String(b.merchant || b.name || 'Apple Card purchase').replace(/\s+/g, ' ').trim().slice(0, 120);
const at = new Date();
const date = isoDate(b.date) || pt;
// One id per tap: merchant, amount and the minute it arrived. A retried request in the same minute updates instead of duplicating.
const key = `${merchant}|${amount}|${at.toISOString().slice(0, 16)}`;
let h = 0x811c9dc5; for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
return [{ json: {
  txn: { transaction_id: `apple-sc-${h.toString(16)}-${at.getTime().toString(36)}`.slice(0, 60), account_id: ACCOUNT_ID, date, amount,
         name: merchant, merchant_name: amount > 0 ? merchant : null, pending: true, category: null, source: 'shortcut',
         apple_type: null, purchased_by: null, import_ref: null },
  balance: card.current_balance != null ? r2(card.current_balance + amount) : null,
} }];
""", (X + 672, y)),
    is_ok("Shortcut Txn OK", (X + 896, y)),
)
link("Shortcut Txn OK", respond("Respond Shortcut Error",
                                "={{ JSON.stringify({ error: $('Check Shortcut Txn').first().json.error }) }}", (X + 1120, y + 160),
                                "={{ $('Check Shortcut Txn').first().json.status }}"), 1)
link("Shortcut Txn OK", code("Shortcut Txn Doc", "return [{ json: $json.txn }];", (X + 1120, y - 100)), 0)
chain(
    "Shortcut Txn Doc",
    upsert("Upsert Shortcut Txn", "card_transactions", "transaction_id", TXN_FIELDS, (X + 1344, y - 100)),
    code("Shortcut Balance Doc", r"""
const c = $('Check Shortcut Txn').first().json;
return [{ json: { account_id: '%s', current_balance: c.balance, updated_at: new Date().toISOString() } }];
""" % ACCOUNT_ID, (X + 1568, y - 100)),
    upsert("Save Shortcut Balance", "card_accounts", "account_id", "account_id,current_balance,updated_at", (X + 1792, y - 100)),
    respond("Respond Shortcut",
            "={{ JSON.stringify({ ok: true, balance: $('Check Shortcut Txn').first().json.balance }) }}", (X + 2016, y - 100)),
)

# ---------- edits to existing nodes ----------
patches = {
    # Plaid sync: skip manual connections (no access token).
    "Get Plaid Items": {"query": '{ "manual": { "$ne": true } }'},
    # Connections list: let the dashboard tell the manual Apple Card connection apart.
    "Load Items": {"options": {"projection": '{ "_id": 0, "item_id": 1, "institution_name": 1, "kind": 1, "manual": 1, "last_attempt": 1, '
                                             '"last_synced": 1, "error_code": 1, "institution_color": 1, "institution_logo": 1 }'}},
}
# Remove connection: a manual item has nothing to revoke at Plaid.
check_remove_find = "const r = $json || {};"
check_remove_replace = ("const r = $json || {};\n"
                        "if (item.manual) return [{ json: { item_id: item.item_id, institution_name: item.institution_name || '', plaid: 'manual' } }];")

out = {"nodes": nodes, "connections": connections, "patches": patches,
       "code_patches": [{"node": "Check Plaid Remove", "find": check_remove_find, "replace": check_remove_replace}]}
(HERE / "apple-nodes.json").write_text(json.dumps(out, indent=1))
print(f"{len(nodes)} nodes -> apple-nodes.json")
