// node n8n/test_statement_parser.mjs <file.ofx|file.csv>...  prints what an import of each file would store
import { readFileSync } from 'fs';
const src = readFileSync(new URL('./statement-parser.js', import.meta.url), 'utf8');
const parseStatement = new Function('module', src + '\nreturn parseStatement;')(undefined);
for (const f of process.argv.slice(2)) {
  const r = parseStatement(readFileSync(f, 'utf8'), { accountId: 'apple-card' });
  console.log(f, JSON.stringify({ ...r, transactions: undefined }));
  for (const t of r.transactions) console.log('  ', t.date, t.amount.toFixed(2).padStart(10), t.category || '-', t.name);
}
