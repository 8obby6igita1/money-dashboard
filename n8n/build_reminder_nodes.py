"""Builds reminder-workflow.json: the "Benefit Reminders" n8n workflow.

Daily at 8 AM Pacific (and on POST /webhook/benefit-reminders/run from the Benefits tab's "Send now"):
  load benefits state, alert settings (ntfy server/topic), cards, 400 days of card transactions and the sent log
  -> run benefits-engine.js reminders() in a Code node (the same file the dashboard uses, inlined below)
  -> one ntfy push with every reminder due today -> record each reminder key in benefit_alerts_sent.

Re-run this script and re-import the workflow whenever benefits-engine.js changes:
  python3 n8n/build_reminder_nodes.py
"""
import json
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ORIGINS = "https://money.dionshields.com"
JWT = {"jwtAuth": {"id": "0niaeZaeJcSulmOg", "name": "Dashboard Session JWT"}}
MONGO = {"mongoDb": {"id": "bQykoZnn3rlWQR21", "name": "Card Dashboard MongoDB"}}

# Live collection names and fields (checked against the running workflows).
STATE_COLLECTION = "benefits_state"      # benefits-api /state document: { _id, state: {...} }
SETTINGS_COLLECTION = "settings"         # cards-api /settings document holding `alerts`
SETTINGS_QUERY = "{}"
CARDS_COLLECTION = "card_accounts"
TX_COLLECTION = "card_transactions"
SENT_COLLECTION = "benefit_alerts_sent"
NTFY_EXTRA_HEADERS = []                  # e.g. [{"name": "Authorization", "value": "={{ 'Bearer ' + $json.ntfy_token }}"}]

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
    return node(name, "n8n-nodes-base.mongoDb", 1.1, {"collection": collection, "options": opts, "query": query},
                pos, MONGO, alwaysOutputData=True, executeOnce=True)


engine = (ROOT / "benefits-engine.js").read_text()

COMPUTE = r"""
// benefits-engine.js, inlined by n8n/build_reminder_nodes.py (do not edit here)
const BE = (() => { const globalThis = {}; const window = undefined; const module = undefined;
__ENGINE__
return globalThis.BenefitsEngine; })();

const trig = $('Start').first().json;
const force = !!trig.force;
const S = ($('Load Benefits State').first()?.json?.state) || {};
const settingsDoc = $('Load Alert Settings').first()?.json || {};
const alerts = settingsDoc.alerts || settingsDoc;
const accounts = $('Load Cards').all().map(i => i.json).filter(a => a && a.account_id);
const txAll = $('Load Transactions').all().map(i => i.json).filter(t => t && t.account_id);
const sentKeys = new Set(force ? [] : $('Load Sent').all().map(i => i.json.key).filter(Boolean));
const catalog = await this.helpers.httpRequest({ url: 'https://money.dionshields.com/benefits-catalog.json', json: true });

// "today" in Pacific time, as a local midnight date (the engine compares calendar days)
const pt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const now = BE.parse(pt);

const byAcct = {};
for (const t of txAll) (byAcct[t.account_id] = byAcct[t.account_id] || []).push({
  date: String(t.date).slice(0, 10), amount: +t.amount, name: t.name || '', merchant_name: t.merchant_name || '', category: t.category || t.personal_finance_category?.primary || null, pending: !!t.pending });
const cards = BE.matchCards(catalog, accounts).map(({ def, acct }) => BE.prepCard(def, acct, byAcct[acct.account_id] || []));
const r = BE.reminders(catalog, cards, S, now, sentKeys);
const items = r.items;

const server = (alerts.ntfy_server || 'https://ntfy.sh').replace(/\/+$/, '');
const topic = alerts.ntfy_topic || '';
if (!items.length || !topic) {
  return [{ json: { send: false, sent: 0, message: !topic ? 'No ntfy topic set under Alerts.' : 'Nothing due today.', force } }];
}
const urgent = items.some(i => i.urgent);
const credits = items.filter(i => i.kind === 'credit').length;
const title = credits
  ? `${credits} card credit${credits === 1 ? '' : 's'} ${urgent ? 'expiring now' : 'expiring soon'}`
  : items.length === 1 ? 'Card benefits reminder' : `${items.length} card benefit reminders`;
const body = items.map(i => `• ${i.line}`).join('\n').slice(0, 3800);
return [{ json: {
  send: true, sent: items.length, force, title, body,
  url: `${server}/${encodeURIComponent(topic)}`,
  priority: urgent ? 'high' : 'default',
  tags: urgent ? 'alarm_clock,credit_card' : 'credit_card',
  click: 'https://money.dionshields.com/#benefits',
  keys: items.flatMap(i => i.keys),
  on: pt,
} }];
""".replace("__ENGINE__", engine)

RECORD = r"""
const j = $('Compute Reminders').first().json;
return (j.keys || []).map(key => ({ json: { key, sent_on: j.on, sent_at: new Date().toISOString() } }));
"""

X, Y = 0, 0
node("Every Day 8 AM", "n8n-nodes-base.scheduleTrigger", 1.2,
     {"rule": {"interval": [{"field": "days", "triggerAtHour": 8}]}}, (X, Y))
node("Run From Dashboard", "n8n-nodes-base.webhook", 2,
     {"httpMethod": "POST", "path": "benefit-reminders/run", "authentication": "jwtAuth",
      "responseMode": "responseNode", "options": {"allowedOrigins": ORIGINS}},
     (X, Y + 200), JWT, webhookId=str(uuid.uuid4()))
node("Start", "n8n-nodes-base.set", 3.4, {"mode": "raw", "jsonOutput":
     "={{ JSON.stringify({ force: !!($json.body && $json.body.force), fromWebhook: !!$json.body }) }}", "options": {}},
     (X + 220, Y + 100))
link("Every Day 8 AM", "Start")
link("Run From Dashboard", "Start")
find("Load Benefits State", STATE_COLLECTION, "{}", (X + 440, Y + 100))
find("Load Alert Settings", SETTINGS_COLLECTION, SETTINGS_QUERY, (X + 660, Y + 100))
find("Load Cards", CARDS_COLLECTION, "{}", (X + 880, Y + 100))
find("Load Transactions", TX_COLLECTION,
     "={{ JSON.stringify({ date: { $gte: new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10) } }) }}",
     (X + 1100, Y + 100), limit=100000)
find("Load Sent", SENT_COLLECTION,
     "={{ JSON.stringify({ sent_at: { $gte: new Date(Date.now() - 120 * 864e5).toISOString() } }) }}", (X + 1320, Y + 100))
node("Compute Reminders", "n8n-nodes-base.code", 2, {"jsCode": COMPUTE.strip()}, (X + 1540, Y + 100), executeOnce=True)
node("Anything To Send?", "n8n-nodes-base.if", 2, {"conditions": {
    "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
    "conditions": [{"id": str(uuid.uuid4()), "leftValue": "={{ $json.send }}", "rightValue": "",
                    "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
    "combinator": "and"}, "options": {}}, (X + 1760, Y + 100))
node("Send ntfy", "n8n-nodes-base.httpRequest", 4.2, {
    "method": "POST", "url": "={{ $json.url }}", "sendHeaders": True,
    "headerParameters": {"parameters": [
        {"name": "Title", "value": "={{ $json.title }}"},
        {"name": "Priority", "value": "={{ $json.priority }}"},
        {"name": "Tags", "value": "={{ $json.tags }}"},
        {"name": "Click", "value": "={{ $json.click }}"},
        *NTFY_EXTRA_HEADERS]},
    "sendBody": True, "contentType": "raw", "rawContentType": "text/plain", "body": "={{ $json.body }}",
    "options": {}}, (X + 1980, Y))
node("Sent Keys", "n8n-nodes-base.code", 2, {"jsCode": RECORD.strip()}, (X + 2200, Y))
node("Record Sent", "n8n-nodes-base.mongoDb", 1.1, {"operation": "insert", "collection": SENT_COLLECTION,
     "fields": "key,sent_on,sent_at", "options": {}}, (X + 2420, Y), MONGO)
node("From Dashboard?", "n8n-nodes-base.if", 2, {"conditions": {
    "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
    "conditions": [{"id": str(uuid.uuid4()), "leftValue": "={{ $('Start').first().json.fromWebhook }}", "rightValue": "",
                    "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
    "combinator": "and"}, "options": {}}, (X + 2640, Y + 100), executeOnce=True)
node("Respond", "n8n-nodes-base.respondToWebhook", 1.1, {"respondWith": "json",
     "responseBody": "={{ JSON.stringify({ sent: $('Compute Reminders').first().json.sent, message: $('Compute Reminders').first().json.message || null }) }}",
     "options": {"responseHeaders": {"entries": [{"name": "Cache-Control", "value": "no-store"}]}}}, (X + 2860, Y + 100))

chain("Start", "Load Benefits State", "Load Alert Settings", "Load Cards", "Load Transactions", "Load Sent",
      "Compute Reminders", "Anything To Send?")
link("Anything To Send?", "Send ntfy", 0)
chain("Send ntfy", "Sent Keys", "Record Sent", "From Dashboard?")
link("Anything To Send?", "From Dashboard?", 1)
link("From Dashboard?", "Respond", 0)

wf = {"name": "Benefit Reminders", "nodes": nodes, "connections": connections,
      "settings": {"executionOrder": "v1", "timezone": "America/Los_Angeles", "saveDataSuccessExecution": "none"}}
out = Path(__file__).with_name("reminder-workflow.json")
out.write_text(json.dumps(wf, indent=2))
print(f"wrote {out} ({len(nodes)} nodes)")
