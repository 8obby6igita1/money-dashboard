"""Builds auth-nodes.json: Google sign-in + session refresh endpoints to merge into the
"Credit Card Dashboard (Plaid)" workflow. Merged in the browser via the n8n REST API."""
import json
import uuid
from pathlib import Path

CLIENT_ID = "1081119808948-3r1di2013girss0pnmr0iisc2f8dfd4s.apps.googleusercontent.com"
ALLOWED = ["dionshields@gmail.com"]
ORIGINS = "https://money.dionshields.com"
SESSION_DAYS = 30
JWT = {"jwtAuth": {"id": "0niaeZaeJcSulmOg", "name": "Dashboard Session JWT"}}

X, Y = 0, 3400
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


def webhook(name, path, pos, auth="none"):
    p = {"httpMethod": "POST", "path": path, "authentication": auth, "responseMode": "responseNode",
         "options": {"allowedOrigins": ORIGINS}}
    return node(name, "n8n-nodes-base.webhook", 2, p, pos, JWT if auth == "jwtAuth" else None,
                webhookId=str(uuid.uuid4()))


def respond(name, body, code, pos):
    return node(name, "n8n-nodes-base.respondToWebhook", 1.1,
                {"respondWith": "json", "responseBody": body, "options": {"responseCode": code}}, pos)


def code(name, js, pos):
    return node(name, "n8n-nodes-base.code", 2, {"jsCode": js.strip()}, pos)


def sign(name, claims_expr, pos):
    return node(name, "n8n-nodes-base.jwt", 1,
                {"operation": "sign", "useJson": True, "claimsJson": claims_expr, "options": {}}, pos, JWT)


TOKEN_RESPONSE = ("={{ { token: $json.token, exp: $('%s').first().json.claims.exp, "
                  "email: $('%s').first().json.claims.email, name: $('%s').first().json.claims.name, "
                  "picture: $('%s').first().json.claims.picture } }}")

# ---- POST /cards-api/auth/google : exchange a Google ID token for a dashboard session ----
chain(
    webhook("POST /cards-api/auth/google", "cards-api/auth/google", (X, Y)),
    node("Google tokeninfo", "n8n-nodes-base.httpRequest", 4.2, {
        "method": "GET", "url": "https://oauth2.googleapis.com/tokeninfo",
        "sendQuery": True,
        "queryParameters": {"parameters": [{"name": "id_token", "value": "={{ String($json.body?.credential || '') }}"}]},
        "options": {"response": {"response": {"neverError": True}}, "timeout": 10000},
    }, (X + 220, Y)),
    code("Check Google Identity", f"""
// Google has already verified the token's signature and expiry. Check it is for this app and this person.
const CLIENT_ID = {json.dumps(CLIENT_ID)};
const ALLOWED = {json.dumps(ALLOWED)};
const t = $json || {{}};
const now = Math.floor(Date.now() / 1000);
const email = String(t.email || '').toLowerCase();
let error = null;
if (t.error || t.error_description || !t.aud) error = 'Google could not verify this sign-in. Try again.';
else if (t.aud !== CLIENT_ID) error = 'This sign-in was issued for a different app.';
else if (!['accounts.google.com', 'https://accounts.google.com'].includes(t.iss)) error = 'Unexpected token issuer.';
else if (String(t.email_verified) !== 'true') error = 'This Google account email is not verified.';
else if (!ALLOWED.includes(email)) error = 'This Google account is not allowed to use the dashboard.';
else if (Number(t.exp) < now) error = 'This sign-in expired. Try again.';
return [{{ json: {{ ok: !error, error, claims: error ? null : {{
  sub: email, email, name: t.name || '', picture: t.picture || '',
  iss: 'money.dionshields.com', iat: now, exp: now + {SESSION_DAYS} * 86400,
}} }} }}];
""", (X + 440, Y)),
    node("Allowed?", "n8n-nodes-base.if", 2, {
        "conditions": {
            "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict"},
            "conditions": [{"id": str(uuid.uuid4()), "leftValue": "={{ $json.ok }}", "rightValue": True,
                            "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
            "combinator": "and",
        },
        "options": {},
    }, (X + 660, Y)),
)
chain("Allowed?",
      sign("Sign Session", "={{ JSON.stringify($json.claims) }}", (X + 880, Y - 80)),
      respond("Respond Session", TOKEN_RESPONSE % (("Check Google Identity",) * 4), 200, (X + 1100, Y - 80)))
link("Allowed?", respond("Respond Denied", "={{ { error: $('Check Google Identity').first().json.error } }}",
                         401, (X + 880, Y + 100)), out=1)

# ---- POST /cards-api/auth/refresh : extend a still-valid session (the webhook verifies the JWT) ----
chain(
    webhook("POST /cards-api/auth/refresh", "cards-api/auth/refresh", (X, Y + 300), auth="jwtAuth"),
    code("Refresh Claims", f"""
// The webhook already verified this token's signature and expiry; re-issue it with a new expiry.
const ALLOWED = {json.dumps(ALLOWED)};
const auth = String($json.headers?.authorization || '');
const part = auth.replace(/^Bearer\\s+/i, '').split('.')[1] || '';
const old = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
const email = String(old.email || old.sub || '').toLowerCase();
if (!ALLOWED.includes(email)) throw new Error('not allowed');
const now = Math.floor(Date.now() / 1000);
return [{{ json: {{ claims: {{ sub: email, email, name: old.name || '', picture: old.picture || '',
  iss: 'money.dionshields.com', iat: now, exp: now + {SESSION_DAYS} * 86400 }} }} }}];
""", (X + 220, Y + 300)),
    sign("Sign Refreshed Session", "={{ JSON.stringify($json.claims) }}", (X + 440, Y + 300)),
    respond("Respond Refreshed", TOKEN_RESPONSE % (("Refresh Claims",) * 4), 200, (X + 660, Y + 300)),
)

out = Path(__file__).with_name("auth-nodes.json")
out.write_text(json.dumps({"nodes": nodes, "connections": connections}, indent=2))
print(f"{len(nodes)} nodes -> {out}")
