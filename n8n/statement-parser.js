// Parses an Apple Card statement export (OFX/QFX or CSV) into dashboard transactions.
// Pure function, no dependencies: embedded verbatim in the n8n "Parse Statement" Code node by
// build_import_nodes.py, and run directly by test_statement_parser.mjs.
//
// Output amounts follow Plaid: positive = money out (purchases, interest), negative = money in
// (payments, refunds, Daily Cash credits).
function parseStatement(text, { accountId = 'apple-card' } = {}) {
  text = String(text || '').replace(/^﻿/, '');
  if (!text.trim()) throw new Error('The file is empty.');
  const isOfx = /<OFX>/i.test(text) || /OFXHEADER/i.test(text);
  return isOfx ? parseOfx(text, accountId) : parseCsv(text, accountId);
}

// ---------- shared ----------
const round2 = n => Math.round(n * 100) / 100;
function hash(s) {                                   // FNV-1a, 2 rounds, 16 hex chars; stable ids for CSV rows
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
const titleish = s => String(s || '').replace(/\s+/g, ' ').trim();

// Apple Card categories -> Plaid personal_finance_category primaries, so category chips, the Ask panel
// and the Benefits matcher treat these like every other card's transactions.
const CATEGORY = {
  restaurants: 'FOOD_AND_DRINK', grocery: 'FOOD_AND_DRINK', 'food & drink': 'FOOD_AND_DRINK',
  gas: 'TRANSPORTATION', transportation: 'TRANSPORTATION', travel: 'TRAVEL', airlines: 'TRAVEL', hotels: 'TRAVEL',
  shopping: 'GENERAL_MERCHANDISE', electronics: 'GENERAL_MERCHANDISE', clothing: 'GENERAL_MERCHANDISE',
  entertainment: 'ENTERTAINMENT', health: 'MEDICAL', medical: 'MEDICAL', utilities: 'RENT_AND_UTILITIES',
  services: 'GENERAL_SERVICES', 'other': 'GENERAL_MERCHANDISE',
  payment: 'LOAN_PAYMENTS', 'debit': 'TRANSFER_IN', credit: 'TRANSFER_IN', interest: 'BANK_FEES', 'installment': 'GENERAL_MERCHANDISE',
};
const mapCategory = c => CATEGORY[String(c || '').trim().toLowerCase()] || null;

function finish(txns, meta) {
  if (!txns.length) throw new Error('No transactions found in that file.');
  txns.sort((a, b) => a.date.localeCompare(b.date) || a.transaction_id.localeCompare(b.transaction_id));
  const dates = txns.map(t => t.date);
  let start = meta.start || dates[0], end = meta.end || dates[dates.length - 1];
  // Apple Card statements are calendar months. A CSV carries no period, so when every row falls in one
  // month, treat the import as that whole month (re-importing it then replaces the month cleanly).
  if (!meta.start && start.slice(0, 7) === end.slice(0, 7)) {
    const [y, m] = start.split('-').map(Number);
    start = `${start.slice(0, 7)}-01`;
    end = `${start.slice(0, 7)}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
  }
  const spend = round2(txns.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0));
  const credits = round2(-txns.filter(t => t.amount < 0).reduce((s, t) => s + t.amount, 0));
  return { format: meta.format, start, end, closing_balance: meta.closing_balance ?? null,
           closing_date: meta.closing_date || end, count: txns.length, spend, credits, transactions: txns };
}

// ---------- OFX / QFX (SGML 1.x or XML 2.x) ----------
function ofxDate(v) {
  const m = String(v || '').match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function tag(block, name) {
  // SGML OFX leaves leaf tags unclosed, XML closes them; both end at the next '<'.
  const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'));
  return m ? decodeEntities(m[1].trim()) : '';
}
const decodeEntities = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'");

function parseOfx(text, accountId) {
  const blocks = text.match(/<STMTTRN>[\s\S]*?(?=<STMTTRN>|<\/BANKTRANLIST>|$)/gi) || [];
  const raw = blocks.map(b => ({
    type: tag(b, 'TRNTYPE').toUpperCase(), date: ofxDate(tag(b, 'DTPOSTED')) || ofxDate(tag(b, 'DTUSER')),
    amt: parseFloat(tag(b, 'TRNAMT').replace(/,/g, '')), fitid: tag(b, 'FITID'),
    name: titleish(tag(b, 'NAME')), memo: titleish(tag(b, 'MEMO')),
  })).filter(r => r.date && Number.isFinite(r.amt));
  // Credit card OFX normally signs purchases negative. Check against the DEBIT/CREDIT types rather than
  // assume it, and flip so purchases come out positive.
  const debits = raw.filter(r => r.type === 'DEBIT' && r.amt !== 0);
  const negDebits = debits.filter(r => r.amt < 0).length;
  const flip = debits.length ? negDebits >= debits.length / 2 : raw.filter(r => r.amt < 0).length >= raw.length / 2;
  const sign = flip ? -1 : 1;
  const seen = new Map();
  const txns = raw.map(r => {
    let id = r.fitid || hash(`${r.date}|${r.amt}|${r.name}|${r.memo}`);
    const n = (seen.get(id) || 0) + 1; seen.set(id, n);
    if (n > 1) id += '-' + n;
    const amount = round2(sign * r.amt);
    return {
      transaction_id: `apple-${hash(accountId + '|' + id)}`, account_id: accountId, date: r.date, amount,
      name: r.memo && r.memo !== r.name ? `${r.name} ${r.memo}`.trim() : r.name,
      merchant_name: amount > 0 ? r.name : null,
      category: amount > 0 ? null : (/payment|\bach\b|internet transfer|deposit/i.test(r.name + ' ' + r.memo) ? 'LOAN_PAYMENTS' : null),
      pending: false, source: 'apple_statement', import_ref: r.fitid || null,
    };
  });
  const ledger = text.match(/<LEDGERBAL>[\s\S]*?(?=<\/LEDGERBAL>|<AVAILBAL>|<\/CCSTMTRS>|<\/STMTRS>|$)/i);
  let closing = null, closingDate = null;
  if (ledger) {
    const v = parseFloat(tag(ledger[0], 'BALAMT').replace(/,/g, ''));
    if (Number.isFinite(v)) closing = round2(sign * v);
    closingDate = ofxDate(tag(ledger[0], 'DTASOF'));
  }
  const list = text.match(/<BANKTRANLIST>[\s\S]*?(?=<STMTTRN>|<\/BANKTRANLIST>)/i);
  const start = list ? ofxDate(tag(list[0], 'DTSTART')) : null, end = list ? ofxDate(tag(list[0], 'DTEND')) : null;
  return finish(txns, { format: 'ofx', start, end, closing_balance: closing, closing_date: closingDate || end });
}

// ---------- CSV (Apple's: Transaction Date, Clearing Date, Description, Merchant, Category, Type, Amount (USD), Purchased By) ----------
function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell); if (row.some(c => c.trim())) rows.push(row);
  return rows;
}
function csvDate(v) {
  v = String(v || '').trim();
  let m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function parseCsv(text, accountId) {
  const rows = csvRows(text);
  if (rows.length < 2) throw new Error('That CSV has no transactions.');
  const head = rows[0].map(h => h.trim().toLowerCase());
  const col = (...names) => head.findIndex(h => names.some(n => h === n || h.startsWith(n)));
  const c = {
    tdate: col('transaction date', 'date'), cdate: col('clearing date', 'posted date'),
    desc: col('description'), merchant: col('merchant'), cat: col('category'), type: col('type'), amt: col('amount'),
    by: col('purchased by'),
  };
  if (c.amt < 0 || (c.tdate < 0 && c.cdate < 0)) throw new Error('This CSV is missing the date or amount column. Export it from Apple Card as CSV or OFX.');
  const seen = new Map();
  const txns = [];
  for (const r of rows.slice(1)) {
    const get = i => (i >= 0 ? String(r[i] ?? '').trim() : '');
    const date = csvDate(get(c.tdate)) || csvDate(get(c.cdate));   // Apple groups statements by transaction date
    const amt = parseFloat(get(c.amt).replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1'));
    if (!date || !Number.isFinite(amt)) continue;
    const type = get(c.type), desc = titleish(get(c.desc)), merchant = titleish(get(c.merchant));
    // Apple's CSV shows purchases positive and payments/credits negative, matching Plaid already.
    const amount = round2(amt);
    const base = `${date}|${amount}|${desc}|${merchant}|${type}`;
    const n = (seen.get(base) || 0) + 1; seen.set(base, n);
    txns.push({
      transaction_id: `apple-${hash(accountId + '|' + base + '|' + n)}`, account_id: accountId, date, amount,
      name: desc || merchant, merchant_name: amount > 0 ? (merchant || desc) : null,
      category: mapCategory(get(c.cat)) || mapCategory(type), pending: false, source: 'apple_statement',
      apple_type: type || null, purchased_by: get(c.by) || null,
    });
  }
  return finish(txns, { format: 'csv' });
}

if (typeof module !== 'undefined') module.exports = { parseStatement };
