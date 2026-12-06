// Builds the Cloudflare D1 (SQLite) schema from the Postgres schema.
//
// The Postgres schema is the result of every file in supabase/migrations, so
// this reads it from a LOCAL database built by scripts/test-db.sh (never a
// Supabase project) and writes:
//   workers/api/migrations/0002_schema.sql   tables, keys, checks, indexes
//   workers/api/src/schema.json              column types, for the data API
//   workers/api/migrations/SCHEMA_NOTES.md   what SQLite can't enforce, so the API must
//
// Run: PGHOST=/tmp PGPORT=54322 PGUSER=postgres PGDATABASE=tk_test node scripts/d1/generate-schema.mjs
import pg from 'pg';
import { writeFileSync, mkdirSync } from 'node:fs';

const pool = new pg.Pool();
const q = async (sql, p = []) => (await pool.query(sql, p)).rows;

const UUID_DEFAULT = "(lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))))";
const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

/** Postgres type → [SQLite column type, kind used by the data API] */
function typeOf(c) {
  switch (c.data_type) {
    case 'uuid': return ['TEXT', 'uuid'];
    case 'text': case 'character varying': return ['TEXT', 'text'];
    case 'timestamp with time zone': case 'timestamp without time zone': return ['TEXT', 'timestamp'];
    case 'date': return ['TEXT', 'date'];
    case 'numeric': case 'real': case 'double precision': return ['NUMERIC', 'number'];
    case 'integer': case 'bigint': case 'smallint': return ['INTEGER', 'integer'];
    case 'boolean': return ['INTEGER', 'boolean'];
    case 'jsonb': case 'json': return ['TEXT', 'json'];
    case 'ARRAY': return ['TEXT', 'array'];
    default: throw new Error(`No SQLite type for ${c.table_name}.${c.column_name}: ${c.data_type}`);
  }
}

const notes = [];

function defaultOf(c, kind) {
  const d = c.column_default;
  if (d == null) return null;
  if (d === 'gen_random_uuid()') return UUID_DEFAULT;
  if (d === 'now()' || d === 'CURRENT_TIMESTAMP') return NOW;
  if (d === 'CURRENT_DATE') return "(date('now'))";
  const interval = d.match(/^\(now\(\) \+ '(\d\d):(\d\d):(\d\d)'::interval\)$/);
  if (interval) return `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${Number(interval[1]) * 3600 + Number(interval[2]) * 60 + Number(interval[3])} seconds'))`;
  if (d === 'true') return '1';
  if (d === 'false') return '0';
  if (/^-?\d+(\.\d+)?$/.test(d)) return d;
  const num = d.match(/^\(?'?(-?\d+(?:\.\d+)?)'?\)?::numeric$/);
  if (num) return num[1];
  const str = d.match(/^'((?:[^']|'')*)'::(text|jsonb|character varying)$/);
  if (str) return `'${str[1]}'`;
  const arr = d.match(/^ARRAY\[(.*)\]$/);
  if (arr && kind === 'array') return `'${JSON.stringify([...arr[1].matchAll(/'([^']*)'::text/g)].map((m) => m[1]))}'`;
  if (/^nextval\(/.test(d)) return null; // INTEGER PRIMARY KEY AUTOINCREMENT
  notes.push(`- ${c.table_name}.${c.column_name}: default \`${d}\` set by the API`);
  return null;
}

/** Postgres expression (CHECK or index WHERE) → SQLite, or null when it can't be */
function expr(src) {
  let s = src.replace(/\(?\((\w+) ~ '\^\[A-Z\]\{3\}\$'::text\)\)?/g, "($1 GLOB '[A-Z][A-Z][A-Z]')")
    .replace(/\(\((\w+) ~ '\^\[0-9a-f\]\{64\}\$'::text\)\)/g, "(length($1) = 64 AND $1 NOT GLOB '*[^0-9a-f]*')");
  if (/ ~ |~\*|SIMILAR|::interval|jsonb_|\?|@>|regexp/i.test(s)) return null;
  s = s.replace(/= ANY \(ARRAY\[([^\]]*)\]\)/g, (_m, list) => `IN (${list})`);
  s = s.replace(/<> ALL \(ARRAY\[([^\]]*)\]\)/g, (_m, list) => `NOT IN (${list})`);
  s = s.replace(/\(\(?(-?\d+(?:\.\d+)?)\)?\)::(numeric|integer|bigint)/g, '$1');
  s = s.replace(/::(text|numeric|integer|bigint|uuid|character varying|date|timestamp with time zone|jsonb|boolean)(\[\])?/g, '');
  s = s.replace(/TRIM\(BOTH FROM (\w+)\)/g, 'trim($1)');
  s = s.replace(/\btrue\b/g, '1').replace(/\bfalse\b/g, '0');
  s = s.replace(/\bnow\(\)/g, NOW);
  if (/::|ARRAY\[|ANY \(|ALL \(/.test(s)) return null;
  return s;
}

const tables = (await q(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by table_name`)).map((r) => r.table_name);
const columns = await q(`select table_name, column_name, data_type, udt_name, is_nullable, column_default, ordinal_position
  from information_schema.columns where table_schema='public' order by table_name, ordinal_position`);
const cons = await q(`select cl.relname table_name, c.conname, c.contype, pg_get_constraintdef(c.oid) def
  from pg_constraint c join pg_class cl on cl.oid=c.conrelid join pg_namespace n on n.oid=cl.relnamespace
  where n.nspname='public' and c.contype in ('p','u','f','c') order by cl.relname, c.contype, c.conname`);
const idx = await q(`select tablename, indexname, indexdef from pg_indexes where schemaname='public'
  and indexname not in (select conname from pg_constraint) order by tablename, indexname`);

const schema = {};
let sql = `-- TrackOja on Cloudflare D1. Generated by scripts/d1/generate-schema.mjs from the
-- Postgres schema (supabase/migrations). Don't edit by hand: change the generator.
`;

for (const t of tables) {
  const cols = columns.filter((c) => c.table_name === t);
  const tc = cons.filter((c) => c.table_name === t);
  const pk = tc.find((c) => c.contype === 'p');
  const pkCols = pk ? pk.def.match(/\(([^)]*)\)/)[1].split(',').map((x) => x.trim()) : [];
  schema[t] = { columns: {}, primaryKey: pkCols };
  const lines = [];
  for (const c of cols) {
    const [type, kind] = typeOf(c);
    schema[t].columns[c.column_name] = { kind, nullable: c.is_nullable === 'YES', ...(c.column_default ? { hasDefault: true } : {}) };
    const serial = /^nextval\(/.test(c.column_default ?? '');
    if (serial && pkCols.length === 1 && pkCols[0] === c.column_name) {
      lines.push(`  "${c.column_name}" INTEGER PRIMARY KEY AUTOINCREMENT`);
      schema[t].columns[c.column_name].hasDefault = true;
      continue;
    }
    let line = `  "${c.column_name}" ${type}`;
    if (c.is_nullable === 'NO') line += ' NOT NULL';
    const d = defaultOf(c, kind);
    if (d != null) line += ` DEFAULT ${d}`;
    lines.push(line);
  }
  if (pk && !lines.some((l) => l.includes('PRIMARY KEY'))) lines.push(`  PRIMARY KEY (${pkCols.map((x) => `"${x}"`).join(', ')})`);
  for (const c of tc.filter((c) => c.contype === 'u')) lines.push(`  CONSTRAINT "${c.conname}" ${c.def.replace(/UNIQUE NULLS NOT DISTINCT/, 'UNIQUE')}`);
  for (const c of tc.filter((c) => c.contype === 'f')) {
    const def = c.def.replace(/REFERENCES (?:public\.)?/, 'REFERENCES ').replace(/REFERENCES auth\.users/, 'REFERENCES auth_users').replace(/ NOT VALID$/, '').replace(/ DEFERRABLE( INITIALLY (DEFERRED|IMMEDIATE))?/, '');
    if (/REFERENCES (storage|vault)\./.test(def)) { notes.push(`- ${t}: foreign key \`${c.conname}\` to ${def.match(/REFERENCES ([\w.]+)/)[1]} dropped`); continue; }
    lines.push(`  CONSTRAINT "${c.conname}" ${def}`);
  }
  for (const c of tc.filter((c) => c.contype === 'c')) {
    const e = expr(c.def);
    if (e) lines.push(`  CONSTRAINT "${c.conname}" ${e}`);
    else notes.push(`- ${t}: check \`${c.conname}\` \`${c.def}\` enforced by the API`);
  }
  sql += `CREATE TABLE IF NOT EXISTS "${t}" (\n${lines.join(',\n')}\n);\n\n`;
}

for (const i of idx) {
  const m = i.indexdef.match(/^CREATE (UNIQUE )?INDEX (\S+) ON public\.(\S+) USING (\w+) \((.*?)\)(?: WHERE (.*))?$/);
  if (!m || m[4] !== 'btree') { notes.push(`- index \`${i.indexname}\` on ${i.tablename} not created (${m ? m[4] : 'unusual'}): \`${i.indexdef}\``); continue; }
  const colsExpr = expr(m[5]);
  const where = m[6] ? expr(m[6]) : '';
  if (colsExpr == null || where == null) { notes.push(`- index \`${i.indexname}\` on ${i.tablename} not created: \`${i.indexdef}\``); continue; }
  const cleaned = colsExpr.replace(/ (ASC|DESC) NULLS (FIRST|LAST)/g, ' $1').replace(/ NULLS (FIRST|LAST)/g, '');
  sql += `CREATE ${m[1] ?? ''}INDEX IF NOT EXISTS "${m[2]}" ON "${m[3]}" (${cleaned})${where ? ` WHERE ${where}` : ''};\n`;
}

mkdirSync('workers/api/migrations', { recursive: true });
mkdirSync('workers/api/src', { recursive: true });
writeFileSync('workers/api/migrations/0002_schema.sql', sql);
// foreign keys, so the data API can join related rows the way PostgREST did
const relations = cons.filter((c) => c.contype === 'f').map((c) => {
  const m = c.def.match(/FOREIGN KEY \(([^)]*)\) REFERENCES (?:public\.)?([\w.]+)\(([^)]*)\)/);
  return m && !m[2].includes('.') ? { name: c.conname, table: c.table_name, columns: m[1].split(',').map((x) => x.trim()), refTable: m[2], refColumns: m[3].split(',').map((x) => x.trim()) } : null;
}).filter(Boolean);
writeFileSync('workers/api/src/schema.json', `${JSON.stringify({ tables: schema, relations }, null, 1)}\n`);
writeFileSync('workers/api/migrations/SCHEMA_NOTES.md', `# What SQLite doesn't enforce\n\nGenerated with 0002_schema.sql. The data API checks these instead.\n\n${notes.join('\n')}\n`);
console.log(`${tables.length} tables, ${idx.length} indexes, ${notes.length} notes`);
await pool.end();
