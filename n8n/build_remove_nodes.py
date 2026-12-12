"""Builds remove-nodes.json: endpoints to remove a connection or a single account from the dashboard,
plus a purge step in the sync so removed accounts stay removed. Merged into the
"Credit Card Dashboard (Plaid)" workflow in the browser via the n8n REST API.

Endpoints (all require the dashboard session JWT):
  POST /cards-api/remove-item     {item_id, force?}  Plaid /item/remove, then delete everything under that login
  POST /cards-api/remove-account  {account_id, ...}  add to excluded_accounts and delete that account's data
  POST /cards-api/restore-account {account_id}       drop from excluded_accounts (the next sync brings it back)
  GET  /cards-api/excluded                           list excluded accounts

Past balance_history snapshots are kept on purpose so the net worth chart's history doesn't change.
Removing an account deletes its snapshots from the removal date on.

Sync: Sync Summary -> Load Exclusions -> purge excluded account data -> Resume After Purge -> Load Alert Settings.
"""
import json
import uuid
from pathlib import Path

ORIGINS = "https://money.dionshields.com"
JWT = {"jwtAuth": {"id": "0niaeZaeJcSulmOg", "name": "Dashboard Session JWT"}}
MONGO = {"mongoDb": {"id": "bQykoZnn3rlWQR21", "name": "Card Dashboard MongoDB"}}
PLAID = {"httpCustomAuth": {"id": "CMgq7yZXzAxQ2nmi", "name": "Plaid API"}}

X, Y = 0, 7000
nodes, connections = [], {}
# Existing nodes the sync purge is spliced between.
SPLICE_FROM, SPLICE_TO = "Sync Summary", "Load Alert Settings"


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


def webhook(name, path, pos, method="POST"):
    p = {"path": path, "authentication": "jwtAuth", "responseMode": "responseNode",
         "options": {"allowedOrigins": ORIGINS}}
    if method != "GET":
        p = {"httpMethod": method, **p}
    return node(name, "n8n-nodes-base.webhook", 2, p, pos, JWT, webhookId=str(uuid.uuid4()))


def respond(name, body_expr, pos, code_expr=None):
    opts = {"responseHeaders": {"entries": [{"name": "Content-Type", "value": "application/json"},
                                            {"name": "Cache-Control", "value": "no-store"}]}}
    if code_expr:
        opts["responseCode"] = code_expr
    return node(name, "n8n-nodes-base.respondToWebhook", 1.1,
                {"respondWith": "text", "responseBody": body_expr, "options": opts}, pos)


def code(name, js, pos):
    return node(name, "n8n-nodes-base.code", 2, {"jsCode": js.strip()}, pos)


def is_ok(name, pos):
    """If node: true branch when the input has no `error`."""
    return node(name, "n8n-nodes-base.if", 2, {"conditions": {
        "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict"},
        "conditions": [{"id": str(uuid.uuid4()), "leftValue": "={{ !$json.error }}", "rightValue": "",
                        "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
        "combinator": "and"}, "options": {}}, pos)


def find(name, collection, query_expr, pos, **extra):
    return node(name, "n8n-nodes-base.mongoDb", 1.1, {"collection": collection, "options": {}, "query": query_expr},
                pos, MONGO, alwaysOutputData=True, **extra)


def delete(name, collection, query_expr, pos):
    # One delete per run, and a failed delete never stops the chain (the sync's alerts come after it).
    return node(name, "n8n-nodes-base.mongoDb", 1.1, {"operation": "delete", "collection": collection,
                                                      "query": query_expr}, pos, MONGO,
                executeOnce=True, alwaysOutputData=True, onError="continueRegularOutput")


def upsert(name, collection, key, fields, pos):
    return node(name, "n8n-nodes-base.mongoDb", 1.1, {"operation": "update", "collection": collection,
                                                      "updateKey": key, "fields": fields, "upsert": True,
                                                      "options": {}}, pos, MONGO)


def q(src, key):
    """Mongo query expression on one field, from a value on node `src` (JSON-encoded, never raw)."""
    return '={ "%s": {{ JSON.stringify($(\'%s\').first().json.%s) }} }' % (key, src, key)


def q_in(src, key, field="ids"):
    return '={ "%s": { "$in": {{ JSON.stringify($(\'%s\').first().json.%s || []) }} } }' % (key, src, field)


def err_body(src):
    return "={{ JSON.stringify({ error: $('%s').first().json.error, can_force: !!$('%s').first().json.can_force }) }}" % (src, src)


ID_RE = r"/^[A-Za-z0-9_-]{6,100}$/"

# ---- POST /cards-api/remove-account : hide one card or account and delete its data ----
y = Y
chain(
    webhook("POST /cards-api/remove-account", "cards-api/remove-account", (X, y)),
    code("Validate Remove Account", r"""
const b = $json.body || {};
const clean = (v, n) => String(v ?? '').trim().slice(0, n);
const id = clean(b.account_id, 100);
if (!%s.test(id)) return [{ json: { error: 'account_id is required' } }];
return [{ json: {
  account_id: id,
  item_id: clean(b.item_id, 100),
  name: clean(b.name, 120),
  mask: clean(b.mask, 8),
  institution_name: clean(b.institution_name, 120),
  kind: b.kind === 'card' ? 'card' : 'account',
  excluded_at: new Date().toISOString(),
  since: new Date().toISOString().slice(0, 10),
} }];
""" % ID_RE, (X + 224, y)),
    is_ok("Remove Account Valid", (X + 448, y)),
)
V = "Validate Remove Account"
link("Remove Account Valid", upsert("Save Exclusion", "excluded_accounts", "account_id",
                                    "account_id,item_id,name,mask,institution_name,kind,excluded_at",
                                    (X + 672, y - 100)), 0)
chain(
    "Save Exclusion",
    delete("Remove Acct Card", "card_accounts", q(V, "account_id"), (X + 896, y - 100)),
    delete("Remove Acct Account", "accounts", q(V, "account_id"), (X + 1120, y - 100)),
    delete("Remove Acct Txns", "card_transactions", q(V, "account_id"), (X + 1344, y - 100)),
    delete("Remove Acct Holdings", "holdings", q(V, "account_id"), (X + 1568, y - 100)),
    delete("Remove Acct Inv Txns", "investment_transactions", q(V, "account_id"), (X + 1792, y - 100)),
    delete("Remove Acct Snapshots", "balance_history",
           '={ "account_id": {{ JSON.stringify($(\'%s\').first().json.account_id) }}, '
           '"date": { "$gte": {{ JSON.stringify($(\'%s\').first().json.since) }} } }' % (V, V), (X + 2016, y - 100)),
    respond("Respond Remove Account", "={{ JSON.stringify({ ok: true, account_id: $('%s').first().json.account_id }) }}" % V,
            (X + 2240, y - 100)),
)
link("Remove Account Valid", respond("Respond Remove Account Error", err_body(V), (X + 672, y + 100), 400), 1)

# ---- POST /cards-api/restore-account : stop excluding an account (the next sync brings it back) ----
y = Y + 400
chain(
    webhook("POST /cards-api/restore-account", "cards-api/restore-account", (X, y)),
    code("Validate Restore Account", r"""
const id = String(($json.body || {}).account_id ?? '').trim();
if (!%s.test(id)) return [{ json: { error: 'account_id is required' } }];
return [{ json: { account_id: id } }];
""" % ID_RE, (X + 224, y)),
    is_ok("Restore Account Valid", (X + 448, y)),
)
link("Restore Account Valid", delete("Delete Exclusion", "excluded_accounts", q("Validate Restore Account", "account_id"),
                                     (X + 672, y - 100)), 0)
link("Delete Exclusion", respond("Respond Restore Account",
                                 "={{ JSON.stringify({ ok: true, account_id: $('Validate Restore Account').first().json.account_id }) }}",
                                 (X + 896, y - 100)))
link("Restore Account Valid", respond("Respond Restore Account Error", err_body("Validate Restore Account"),
                                      (X + 672, y + 100), 400), 1)

# ---- GET /cards-api/excluded : the hidden accounts list ----
y = Y + 800
chain(
    webhook("GET /cards-api/excluded", "cards-api/excluded", (X, y), method="GET"),
    find("Find Exclusions", "excluded_accounts", "={}", (X + 224, y)),
    respond("Respond Exclusions",
            "={{ JSON.stringify($input.all().map(i => i.json).filter(j => j.account_id)"
            ".map(j => ({ account_id: j.account_id, item_id: j.item_id, name: j.name, mask: j.mask, "
            "institution_name: j.institution_name, kind: j.kind, excluded_at: j.excluded_at }))"
            ".sort((a, b) => String(b.excluded_at).localeCompare(String(a.excluded_at)))) }}",
            (X + 448, y)),
)

# ---- POST /cards-api/remove-item : revoke the Plaid login, then delete everything under it ----
y = Y + 1200
VI = "Validate Remove Item"
chain(
    webhook("POST /cards-api/remove-item", "cards-api/remove-item", (X, y)),
    code(VI, r"""
const b = $json.body || {};
const id = String(b.item_id ?? '').trim();
if (!%s.test(id)) return [{ json: { error: 'item_id is required' } }];
return [{ json: { item_id: id, force: b.force === true } }];
""" % ID_RE, (X + 224, y)),
    is_ok("Remove Item Valid", (X + 448, y)),
)
link("Remove Item Valid", find("Find Item To Remove", "plaid_items", q(VI, "item_id"), (X + 672, y - 100)), 0)
link("Remove Item Valid", respond("Respond Remove Item Invalid", err_body(VI), (X + 672, y + 100), 400), 1)
chain(
    "Find Item To Remove",
    node("Plaid Item Remove", "n8n-nodes-base.httpRequest", 4.2, {
        "method": "POST", "url": "https://production.plaid.com/item/remove",
        "authentication": "genericCredentialType", "genericAuthType": "httpCustomAuth",
        "sendBody": True, "specifyBody": "json",
        "jsonBody": "={{ JSON.stringify({ access_token: $json.access_token || '' }) }}",
        "options": {"response": {"response": {"neverError": True}}}},
        (X + 896, y - 100), PLAID, executeOnce=True),
    code("Check Plaid Remove", r"""
// Plaid's answer decides whether to delete. A login Plaid no longer knows (already revoked, or a stale
// token) is safe to clean up. Anything else stops here unless the request says force.
const v = $('Validate Remove Item').first().json;
const item = $('Find Item To Remove').first().json || {};
if (!item.item_id) return [{ json: { error: 'That connection was not found. Reload the page.' } }];
const r = $json || {};
const code = r.error_code || (r.error && r.error.error_code) || '';
const gone = ['ITEM_NOT_FOUND', 'INVALID_ACCESS_TOKEN', 'INVALID_INPUT'];
let plaid;
if (r.request_id && !code) plaid = 'removed';
else if (gone.includes(code)) plaid = 'already_gone';
else if (v.force) plaid = 'forced';
else return [{ json: {
  error: `Plaid could not remove this connection (${code || 'no response'}). Try again, or remove it from the dashboard anyway.`,
  can_force: true,
} }];
return [{ json: { item_id: item.item_id, institution_name: item.institution_name || '', plaid } }];
""", (X + 1120, y - 100)),
    is_ok("Plaid Remove OK", (X + 1344, y - 100)),
)
link("Plaid Remove OK", respond("Respond Remove Item Error", err_body("Check Plaid Remove"), (X + 1568, y + 100), 409), 1)
link("Plaid Remove OK", find("Find Item Cards", "card_accounts", q("Check Plaid Remove", "item_id"),
                             (X + 1568, y - 100), executeOnce=True), 0)
P = "Build Item Purge"
chain(
    "Find Item Cards",
    find("Find Item Accounts", "accounts", q("Check Plaid Remove", "item_id"), (X + 1792, y - 100), executeOnce=True),
    code(P, r"""
// card_transactions has no item_id, so collect this login's account ids before deleting the accounts.
const ids = new Set();
for (const n of ['Find Item Cards', 'Find Item Accounts'])
  for (const i of $(n).all()) if (i.json.account_id) ids.add(i.json.account_id);
const c = $('Check Plaid Remove').first().json;
return [{ json: { item_id: c.item_id, plaid: c.plaid, ids: [...ids] } }];
""", (X + 2016, y - 100)),
    delete("Remove Item Txns", "card_transactions", q_in(P, "account_id"), (X + 2240, y - 100)),
    delete("Remove Item Cards", "card_accounts", q(P, "item_id"), (X + 2464, y - 100)),
    delete("Remove Item Accounts", "accounts", q(P, "item_id"), (X + 2688, y - 100)),
    delete("Remove Item Holdings", "holdings", q(P, "item_id"), (X + 2912, y - 100)),
    delete("Remove Item Inv Txns", "investment_transactions", q(P, "item_id"), (X + 3136, y - 100)),
    delete("Remove Item Exclusions", "excluded_accounts", q(P, "item_id"), (X + 3360, y - 100)),
    delete("Remove Item Doc", "plaid_items", q(P, "item_id"), (X + 3584, y - 100)),
    respond("Respond Remove Item",
            "={{ JSON.stringify({ ok: true, item_id: $('%s').first().json.item_id, plaid: $('%s').first().json.plaid, "
            "accounts: $('%s').first().json.ids.length }) }}" % (P, P, P), (X + 3808, y - 100)),
)

# ---- sync: delete anything the sync just wrote back for an excluded account ----
y = Y + 1700
SP = "Build Sync Purge"
chain(
    find("Load Exclusions", "excluded_accounts", "={}", (X, y), executeOnce=True),
    code(SP, r"""
const ex = $('Load Exclusions').all().map(i => i.json).filter(j => j.account_id);
const ids = ex.map(j => j.account_id);
// Snapshots before the removal date stay so the net worth history doesn't change.
const snaps = ex.map(j => ({ account_id: j.account_id, date: { $gte: String(j.excluded_at || '').slice(0, 10) || '0000-00-00' } }));
return [{ json: { ids, snap_query: JSON.stringify(snaps.length ? { $or: snaps } : { account_id: '__none__' }) } }];
""", (X + 224, y)),
    delete("Purge Excluded Cards", "card_accounts", q_in(SP, "account_id"), (X + 448, y)),
    delete("Purge Excluded Accounts", "accounts", q_in(SP, "account_id"), (X + 672, y)),
    delete("Purge Excluded Txns", "card_transactions", q_in(SP, "account_id"), (X + 896, y)),
    delete("Purge Excluded Holdings", "holdings", q_in(SP, "account_id"), (X + 1120, y)),
    delete("Purge Excluded Inv Txns", "investment_transactions", q_in(SP, "account_id"), (X + 1344, y)),
    delete("Purge Excluded Snapshots", "balance_history", "={{ $('%s').first().json.snap_query }}" % SP, (X + 1568, y)),
    code("Resume After Purge", "return $('%s').all();" % SPLICE_FROM, (X + 1792, y)),
)

out = {"nodes": nodes, "connections": connections,
       "splice": {"from": SPLICE_FROM, "to": SPLICE_TO, "first": "Load Exclusions", "last": "Resume After Purge"}}
Path(__file__).with_name("remove-nodes.json").write_text(json.dumps(out, indent=1))
print(f"{len(nodes)} nodes -> remove-nodes.json")
