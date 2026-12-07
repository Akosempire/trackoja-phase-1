// Copies every business, sale, product and person from Supabase to Cloudflare D1.
//
// Run on your own computer, from the project folder:
//
//   1. Export (reads Supabase only, changes nothing there):
//        set SUPABASE_DB_URL=postgresql://postgres.xxxx:PASSWORD@aws-0-....pooler.supabase.com:5432/postgres
//        set KEYS_ENCRYPTION_KEY=the same value as the Worker secret        (optional: copies the dashboard keys)
//        node scripts/d1/copy-from-supabase.mjs export
//      Writes d1-copy/ (customer data: never commit it, it's in .gitignore).
//
//   2. Load into D1, in the order shown by d1-copy/README.txt (wrangler d1 execute --remote --file ...).
//
//   3. Check every table's row count and the money totals match:
//        node scripts/d1/copy-from-supabase.mjs check
//
// Passwords can't be copied out of Supabase. The first time someone signs in on
// Cloudflare they're emailed a code and choose a new password.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';

const OUT = 'd1-copy';
const ROWS_PER_FILE = 1000;
const SCHEMA = JSON.parse(readFileSync('workers/api/src/schema.json', 'utf8'));
const TABLES = SCHEMA.tables;

// ---------- order: parents before children ----------
// Required links decide the order; an optional link that points "forward" is
// written as NULL first and filled in at the end (links.sql).
function plan() {
  const hard = {}; const all = Object.keys(TABLES);
  for (const t of all) hard[t] = new Set();
  for (const r of SCHEMA.relations) {
    if (r.table === r.refTable) continue;
    if (r.columns.some((c) => !TABLES[r.table].columns[c].nullable)) hard[r.table].add(r.refTable);
  }
  const order = []; const done = new Set(); const left = new Set(all);
  while (left.size) {
    const ready = [...left].sort().filter((t) => [...hard[t]].every((d) => done.has(d)));
    if (!ready.length) throw new Error(`Required links go round in a circle: ${[...left].join(', ')}`);
    order.push(ready[0]); done.add(ready[0]); left.delete(ready[0]);
  }
  const pos = Object.fromEntries(order.map((t, i) => [t, i]));
  const deferred = {};
  for (const r of SCHEMA.relations) {
    if (pos[r.refTable] < pos[r.table]) continue;
    for (const c of r.columns) (deferred[r.table] ??= new Set()).add(c);
  }
  return { order, deferred };
}

// ---------- values ----------
function lit(v, kind) {
  if (v === null || v === undefined) return 'NULL';
  if (kind === 'boolean') return v ? '1' : '0';
  if (kind === 'json' || kind === 'array') return quote(typeof v === 'string' && kind === 'json' ? v : JSON.stringify(v));
  if (v instanceof Date) return quote(v.toISOString());
  if (kind === 'integer' || kind === 'number') { const n = Number(v); return Number.isFinite(n) ? String(n) : 'NULL'; }
  return quote(String(v));
}
const quote = (s) => `'${s.replace(/'/g, "''")}'`;
const ident = (s) => `"${s.replace(/"/g, '')}"`;

function upsert(table, cols, row, skip = new Set()) {
  const pk = TABLES[table].primaryKey;
  const vals = cols.map((c) => (skip.has(c) ? 'NULL' : lit(row[c], TABLES[table].columns[c].kind)));
  const set = cols.filter((c) => !pk.includes(c)).map((c) => `${ident(c)} = excluded.${ident(c)}`);
  return `INSERT INTO ${ident(table)} (${cols.map(ident).join(', ')}) VALUES (${vals.join(', ')}) ON CONFLICT (${pk.map(ident).join(', ')}) ${set.length ? `DO UPDATE SET ${set.join(', ')}` : 'DO NOTHING'};`;
}

// ---------- the D1 triggers, switched off while copying ----------
function triggers() {
  const out = [];
  for (const f of readdirSync('workers/api/migrations').filter((x) => x.endsWith('.sql')).sort()) {
    const lines = readFileSync(join('workers/api/migrations', f), 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^CREATE TRIGGER(?: IF NOT EXISTS)?\s+"?([A-Za-z0-9_]+)"?/);
      if (!m) continue;
      const start = i;
      while (i < lines.length && !/^END;\s*$/.test(lines[i])) i++;
      out.push({ name: m[1], sql: lines.slice(start, i + 1).join('\n') });
    }
  }
  return out;
}

/** The money and stock totals checked after the copy, beyond row counts */
const SUMS = {
  sales_total: 'SELECT COALESCE(SUM(total), 0) AS v FROM sales',
  sale_payments_amount: 'SELECT COALESCE(SUM(amount), 0) AS v FROM sale_payments',
  products_stock: 'SELECT COALESCE(SUM(stock_qty), 0) AS v FROM products',
  customers_balance: 'SELECT COALESCE(SUM(balance), 0) AS v FROM customers',
  subscription_paid: "SELECT COALESCE(SUM(amount), 0) AS v FROM subscription_transactions WHERE status = 'success'",
};

async function exportAll() {
  const url = process.env.SUPABASE_DB_URL;
  if (!url) throw new Error('Set SUPABASE_DB_URL first (Supabase → Connect → Session pooler connection string).');
  const pg = (await import('pg')).default;
  // dates stay dates, and timestamps without a zone are UTC
  pg.types.setTypeParser(1082, (s) => s);
  pg.types.setTypeParser(1114, (s) => new Date(`${s.replace(' ', 'T')}Z`));
  const client = new pg.Client({ connectionString: url, ssl: /supabase\.(co|com)/.test(url) ? { rejectUnauthorized: false } : false });
  await client.connect();
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); // one consistent moment

  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT);
  const files = [];
  const write = (name, sql) => { writeFileSync(join(OUT, name), sql); files.push(name); };
  const trig = triggers();
  write('000_before.sql', `-- Triggers off while copying (they'd add stock moves and audit rows twice)\n${trig.map((t) => `DROP TRIGGER IF EXISTS ${ident(t.name)};`).join('\n')}\n`);

  // sign-in: the people, without passwords
  const { rows: people } = await client.query('SELECT * FROM auth.users');
  const authSql = people.map((u) => {
    const meta = { first_name: u.raw_user_meta_data?.first_name ?? null, last_name: u.raw_user_meta_data?.last_name ?? null };
    return `INSERT INTO auth_users (id, email, email_confirmed_at, user_meta, last_sign_in_at, banned_until, created_at, updated_at) VALUES (${[u.id, u.email ?? `${u.id}@no-email.invalid`].map((v) => quote(String(v))).join(', ')}, ${lit(u.email_confirmed_at)}, ${quote(JSON.stringify(meta))}, ${lit(u.last_sign_in_at)}, ${lit(u.banned_until)}, ${lit(u.created_at)}, ${lit(u.updated_at ?? u.created_at)}) ON CONFLICT (id) DO UPDATE SET email = excluded.email, email_confirmed_at = excluded.email_confirmed_at, user_meta = excluded.user_meta, banned_until = excluded.banned_until;`;
  });
  write('001_people.sql', `${authSql.join('\n')}\n`);

  const { order, deferred } = plan();
  const counts = { auth_users: people.length };
  const links = [];
  let n = 2;
  for (const t of order) {
    const cols = Object.keys(TABLES[t].columns);
    const skip = deferred[t] ?? new Set();
    const { rows } = await client.query(`SELECT ${cols.map(ident).join(', ')} FROM public.${ident(t)}`);
    counts[t] = rows.length;
    for (let i = 0; i < rows.length; i += ROWS_PER_FILE) {
      const chunk = rows.slice(i, i + ROWS_PER_FILE);
      write(`${String(n++).padStart(3, '0')}_${t}.sql`, `${chunk.map((r) => upsert(t, cols, r, skip)).join('\n')}\n`);
    }
    if (skip.size) {
      const pk = TABLES[t].primaryKey;
      for (const r of rows) {
        const sets = [...skip].filter((c) => r[c] != null).map((c) => `${ident(c)} = ${lit(r[c], TABLES[t].columns[c].kind)}`);
        if (sets.length) links.push(`UPDATE ${ident(t)} SET ${sets.join(', ')} WHERE ${pk.map((k) => `${ident(k)} = ${lit(r[k], TABLES[t].columns[k].kind)}`).join(' AND ')};`);
      }
    }
  }
  for (let i = 0; i < links.length || i === 0; i += ROWS_PER_FILE) write(`${String(n++).padStart(3, '0')}_links.sql`, `${links.slice(i, i + ROWS_PER_FILE).join('\n')}\n`);

  // the platform dashboard's keys: re-sealed with the Worker's KEYS_ENCRYPTION_KEY
  let keys = 0;
  if (process.env.KEYS_ENCRYPTION_KEY) {
    const { rows } = await client.query('SELECT k.name, d.decrypted_secret AS value FROM public.integration_keys k JOIN vault.decrypted_secrets d ON d.id = k.vault_id');
    const raw = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(process.env.KEYS_ENCRYPTION_KEY));
    const key = await webcrypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt']);
    const b64 = (b) => Buffer.from(b).toString('base64');
    const sql = [];
    for (const r of rows) {
      if (!r.value) continue;
      const iv = webcrypto.getRandomValues(new Uint8Array(12));
      const sealed = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(r.name) }, key, new TextEncoder().encode(r.value));
      sql.push(`INSERT INTO integration_key_secrets (name, ciphertext) VALUES (${quote(r.name)}, ${quote(`v1:${b64(iv)}:${b64(new Uint8Array(sealed))}`)}) ON CONFLICT (name) DO UPDATE SET ciphertext = excluded.ciphertext;`);
      keys++;
    }
    write(`${String(n++).padStart(3, '0')}_keys.sql`, `${sql.join('\n')}\n`);
  }

  write('999_after.sql', `-- Triggers back on\n${trig.map((t) => t.sql).join('\n')}\n`);

  const sums = {};
  for (const [k, q] of Object.entries(SUMS)) sums[k] = Number((await client.query(q)).rows[0].v);
  await client.query('ROLLBACK');
  await client.end();
  writeFileSync(join(OUT, 'counts.json'), JSON.stringify({ exportedAt: new Date().toISOString(), counts, sums }, null, 1));

  const run = files.map((f) => `npx wrangler d1 execute trackoja --remote --yes --file=../../${OUT}/${f}`);
  writeFileSync(join(OUT, 'README.txt'), [
    'Load into Cloudflare D1, in this order, from the workers\\api folder.',
    'If one fails, fix it and run it again: every file can be run twice safely.',
    'Run 999_after.sql last even if you stop early: it turns the triggers back on.',
    '', ...run, '',
    'Then check: node scripts/d1/copy-from-supabase.mjs check (from the project folder)',
  ].join('\n'));
  writeFileSync(join(OUT, 'load.cmd'), `@echo off\r\ncd /d "%~dp0..\\workers\\api"\r\n${run.map((r) => `call ${r} || exit /b 1`).join('\r\n')}\r\n`);
  console.log(`Exported ${people.length} people, ${Object.values(counts).reduce((a, b) => a + b, 0)} rows in ${order.length} tables${keys ? `, ${keys} dashboard keys` : ''}.`);
  console.log(`Next: run ${OUT}\\load.cmd (or the commands in ${OUT}/README.txt).`);
}

function d1(sql) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'trackoja', '--remote', '--json', '--command', sql], { cwd: 'workers/api', encoding: 'utf8', shell: process.platform === 'win32' });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

function check() {
  const { counts, sums } = JSON.parse(readFileSync(join(OUT, 'counts.json'), 'utf8'));
  const names = Object.keys(counts);
  const got = {};
  for (let i = 0; i < names.length; i += 40) {
    const part = names.slice(i, i + 40);
    for (const r of d1(part.map((t) => `SELECT '${t}' AS t, count(*) AS n FROM ${ident(t)}`).join(' UNION ALL '))) got[r.t] = r.n;
  }
  let bad = 0;
  for (const t of names) {
    if (got[t] !== counts[t]) { bad++; console.log(`✗ ${t}: Supabase ${counts[t]}, D1 ${got[t]}`); }
  }
  for (const [k, q] of Object.entries(SUMS)) {
    const v = Number(d1(q)[0].v);
    if (Math.abs(v - sums[k]) > 0.005) { bad++; console.log(`✗ ${k}: Supabase ${sums[k]}, D1 ${v}`); }
  }
  console.log(bad ? `${bad} difference(s). Don't switch yet.` : `All ${names.length} tables and ${Object.keys(SUMS).length} totals match.`);
  process.exitCode = bad ? 1 : 0;
}

const step = process.argv[2];
if (step === 'export') await exportAll();
else if (step === 'check') check();
else console.log('Use: node scripts/d1/copy-from-supabase.mjs export | check');
