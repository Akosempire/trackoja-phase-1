// Direct table reads and writes from the app, on D1. Understands the subset of
// supabase-js the app uses: select with embedded related rows, eq/neq/gt/gte/
// lt/lte/in/is/like/ilike, not, or, order, range, single, count, insert,
// update and delete. Every query goes through RULES (rules.ts).
import schemaJson from '../schema.json';
import type { Access } from './access';
import type { D1PreparedStatement, D1Result } from '../db';
import { and, DENY, RULES, type Pred, type Rule } from './rules';

const ALL: Pred = { sql: '1', params: [] };
/** The service role: every row, every column */
const SYSTEM_RULE: Rule = { select: async () => ALL, insert: async () => true, update: { using: async () => ALL }, delete: async () => ALL };
const ruleFor = (a: Access, t: string): Rule | undefined => (a.system ? SYSTEM_RULE : RULES[t]);

interface ColumnInfo { kind: string; nullable: boolean; hasDefault?: boolean }
interface TableInfo { columns: Record<string, ColumnInfo>; primaryKey: string[] }
interface Relation { name: string; table: string; columns: string[]; refTable: string; refColumns: string[] }
const SCHEMA = schemaJson as unknown as { tables: Record<string, TableInfo>; relations: Relation[] };

type Row = Record<string, unknown>;
const SUPPORT_READ_ONLY = new Set(['customers', 'devices', 'expenses', 'inventory_movements', 'material_quotes', 'organization_members', 'organizations',
  'product_categories', 'product_variants', 'products', 'purchases', 'refunds', 'sale_items', 'sale_payments', 'sales', 'stock_lots', 'store_members', 'stores', 'suppliers', 'tailoring_jobs']);

export type FilterOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'is' | 'like' | 'ilike';
export interface Filter { column: string; op: FilterOp; value: unknown; negate?: boolean }
export interface QuerySpec {
  table: string;
  action: 'select' | 'insert' | 'update' | 'delete';
  select?: string;
  filters?: Filter[];
  or?: string[];
  order?: { column: string; ascending?: boolean; nullsFirst?: boolean; foreignTable?: string }[];
  limit?: number;
  offset?: number;
  single?: 'one' | 'maybe';
  count?: 'exact';
  head?: boolean;
  values?: Row | Row[];
  /** for writes: return the written rows (`.select()` after insert/update) */
  returning?: boolean;
  /** insert, or update the row that already has these key values */
  upsert?: boolean;
  /** "org_id,provider,environment": the columns that decide "already there" (default: the primary key) */
  onConflict?: string;
}
export interface QueryResult { data: unknown; count?: number | null; status: number }

export class QueryError extends Error {
  constructor(message: string, public status = 400, public code = 'PGRST000') { super(message); }
}

// ---------- select string parsing: "*, plan:subscription_plans(*), sale_items(id, qty)" ----------
interface SelectNode { columns: string[]; embeds: Embed[] }
interface Embed { key: string; table: string; hint?: string; inner: boolean; node: SelectNode }

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

export function parseSelect(src = '*'): SelectNode {
  const node: SelectNode = { columns: [], embeds: [] };
  for (const part of splitTop(src.replace(/\s+/g, ' '))) {
    const open = part.indexOf('(');
    if (open === -1) { node.columns.push(part.includes(':') ? part.split(':')[1].trim() : part); continue; }
    if (!part.endsWith(')')) throw new QueryError(`Bad select: ${part}`);
    let head = part.slice(0, open).trim();
    const inner = part.slice(open + 1, -1);
    let key: string | undefined;
    if (head.includes(':')) { [key, head] = head.split(':').map((x) => x.trim()); }
    const [table, ...mods] = head.split('!').map((x) => x.trim());
    const isInner = mods.includes('inner');
    const hint = mods.find((m) => m !== 'inner' && m !== 'left');
    node.embeds.push({ key: key ?? table, table, hint, inner: isInner, node: parseSelect(inner || '*') });
  }
  if (node.columns.length === 0 && node.embeds.length === 0) node.columns.push('*');
  return node;
}

// ---------- helpers ----------
function tableInfo(t: string): TableInfo {
  const info = SCHEMA.tables[t];
  if (!info) throw new QueryError(`Unknown table ${t}`, 404, '42P01');
  return info;
}
function checkColumn(t: string, c: string) {
  if (!tableInfo(t).columns[c]) throw new QueryError(`column ${t}.${c} does not exist`, 400, '42703');
}
const q = (c: string) => `"${c.replace(/"/g, '')}"`;

/** A D1 value back to what Postgres returned: booleans, JSON, arrays */
export function fromDb(t: string, row: Row): Row {
  const cols = tableInfo(t).columns;
  for (const [k, v] of Object.entries(row)) {
    const kind = cols[k]?.kind;
    if (v == null) continue;
    if (kind === 'boolean') row[k] = v === 1 || v === true || v === '1';
    else if ((kind === 'json' || kind === 'array') && typeof v === 'string') { try { row[k] = JSON.parse(v); } catch { /* leave as text */ } }
  }
  return row;
}

/** An app value to what D1 stores */
export function toDb(t: string, c: string, v: unknown): unknown {
  const kind = tableInfo(t).columns[c]?.kind;
  if (v === undefined) return null;
  if (v === null) return null;
  if (kind === 'boolean') return v === true || v === 'true' || v === 1 ? 1 : 0;
  if (kind === 'json' || kind === 'array') return typeof v === 'string' && kind === 'json' ? JSON.stringify(v) : JSON.stringify(v);
  if (typeof v === 'object' && !(v instanceof Date)) return JSON.stringify(v);
  if (v instanceof Date) return v.toISOString();
  return v;
}

function filterSql(t: string, alias: string, f: Filter): Pred {
  checkColumn(t, f.column);
  const c = `"${alias}".${q(f.column)}`;
  let p: Pred;
  switch (f.op) {
    case 'eq': p = { sql: `${c} = ?`, params: [toDb(t, f.column, f.value)] }; break;
    case 'neq': p = { sql: `${c} <> ?`, params: [toDb(t, f.column, f.value)] }; break;
    case 'gt': p = { sql: `${c} > ?`, params: [toDb(t, f.column, f.value)] }; break;
    case 'gte': p = { sql: `${c} >= ?`, params: [toDb(t, f.column, f.value)] }; break;
    case 'lt': p = { sql: `${c} < ?`, params: [toDb(t, f.column, f.value)] }; break;
    case 'lte': p = { sql: `${c} <= ?`, params: [toDb(t, f.column, f.value)] }; break;
    case 'like': p = { sql: `${c} LIKE ? ESCAPE '\\'`, params: [String(f.value).replace(/\*/g, '%')] }; break;
    // SQLite's LIKE ignores case for ASCII already
    case 'ilike': p = { sql: `${c} LIKE ? ESCAPE '\\'`, params: [String(f.value).replace(/\*/g, '%')] }; break;
    case 'in': {
      const list = Array.isArray(f.value) ? f.value : parseList(String(f.value));
      p = list.length ? { sql: `${c} IN (${list.map(() => '?').join(', ')})`, params: list.map((v) => toDb(t, f.column, v)) } : DENY;
      break;
    }
    case 'is': {
      const v = f.value;
      p = { sql: v === null || v === 'null' ? `${c} IS NULL` : v === true || v === 'true' ? `${c} = 1` : `${c} = 0`, params: [] };
      break;
    }
    default: throw new QueryError(`Unsupported filter ${String(f.op)}`);
  }
  return f.negate ? { sql: `NOT (${p.sql})`, params: p.params } : p;
}

/** "(a,b,c)" or "a,b" → ['a','b','c'] */
function parseList(s: string): string[] {
  return s.replace(/^\(|\)$/g, '').split(',').map((x) => x.trim().replace(/^"|"$/g, '')).filter((x) => x !== '');
}

/** PostgREST or-string: "name.ilike.%x%,sku.ilike.%x%,id.in.(a,b)" */
export function parseOr(src: string): Filter[] {
  return splitTop(src).map((part) => {
    const m = part.match(/^([a-z_0-9]+)\.(not\.)?([a-z]+)\.(.*)$/);
    if (!m) throw new QueryError(`Bad or filter: ${part}`);
    return { column: m[1], negate: Boolean(m[2]), op: m[3] as FilterOp, value: m[4] };
  });
}

function relationFor(parent: string, e: Embed): { kind: 'one' | 'many'; parentCols: string[]; childCols: string[] } {
  const rels = SCHEMA.relations.filter((r) => (!e.hint || r.name === e.hint || r.columns.includes(e.hint)));
  // the parent holds the key (many-to-one): sale_items → products
  const up = rels.filter((r) => r.table === parent && r.refTable === e.table);
  if (up.length === 1) return { kind: 'one', parentCols: up[0].columns, childCols: up[0].refColumns };
  // the child holds the key (one-to-many): sales → sale_items
  const down = rels.filter((r) => r.table === e.table && r.refTable === parent);
  if (down.length === 1) return { kind: 'many', parentCols: down[0].refColumns, childCols: down[0].columns };
  if (up.length + down.length > 1) throw new QueryError(`More than one link between ${parent} and ${e.table}; name it with !`, 300, 'PGRST201');
  throw new QueryError(`No link between ${parent} and ${e.table}`, 400, 'PGRST200');
}

function columnList(a: Access, t: string, node: SelectNode, extra: string[]): { sql: string; picked: string[] | null } {
  const hidden = new Set(ruleFor(a, t)?.hidden ?? []);
  if (node.columns.includes('*')) {
    const cols = Object.keys(tableInfo(t).columns).filter((c) => !hidden.has(c));
    return { sql: cols.map((c) => `"t".${q(c)}`).join(', '), picked: null };
  }
  for (const c of node.columns) {
    checkColumn(t, c);
    if (hidden.has(c)) throw new QueryError(`permission denied for table ${t}`, 403, '42501');
  }
  const all = [...new Set([...node.columns, ...extra])];
  return { sql: all.map((c) => `"t".${q(c)}`).join(', '), picked: node.columns };
}

// ---------- reads ----------
interface ReadOptions { filters: Filter[]; or: string[]; order: QuerySpec['order']; limit?: number; offset?: number; extraWhere?: Pred }

async function readRows(a: Access, t: string, node: SelectNode, opts: ReadOptions): Promise<Row[]> {
  const rule = ruleFor(a, t);
  if (!rule?.select) throw new QueryError(`permission denied for table ${t}`, 403, '42501');
  const own = opts.filters.filter((f) => !f.column.includes('.'));
  const nested = opts.filters.filter((f) => f.column.includes('.'));
  const rels = node.embeds.map((e) => ({ e, rel: relationFor(t, e) }));
  const keyCols = rels.flatMap((r) => r.rel.parentCols);
  const { sql: cols, picked } = columnList(a, t, node, keyCols);
  const where = and(
    await rule.select(a, 't'),
    ...own.map((f) => filterSql(t, 't', f)),
    ...opts.or.map((o) => { const fs = parseOr(o).map((f) => filterSql(t, 't', f)); return { sql: `(${fs.map((x) => x.sql).join(' OR ')})`, params: fs.flatMap((x) => x.params) }; }),
    opts.extraWhere ?? { sql: '1', params: [] },
  );
  if (where.sql === '0') return [];
  const order = (opts.order ?? []).filter((o) => !o.foreignTable).map((o) => {
    checkColumn(t, o.column);
    const dir = o.ascending === false ? 'DESC' : 'ASC';
    // Postgres puts NULLs last ascending and first descending
    const nulls = o.nullsFirst ?? (o.ascending === false);
    return `"t".${q(o.column)} ${dir} NULLS ${nulls ? 'FIRST' : 'LAST'}`;
  });
  let sql = `SELECT ${cols} FROM ${q(t)} AS "t" WHERE ${where.sql}`;
  if (order.length) sql += ` ORDER BY ${order.join(', ')}`;
  const params = [...where.params];
  if (opts.limit != null) { sql += ' LIMIT ?'; params.push(opts.limit); if (opts.offset) { sql += ' OFFSET ?'; params.push(opts.offset); } }
  else if (opts.offset) { sql += ' LIMIT -1 OFFSET ?'; params.push(opts.offset); }
  const { results } = await a.db.prepare(sql).bind(...params).all<Row>();
  let rows = results.map((r) => fromDb(t, r));

  for (const { e, rel } of rels) {
    const keys = [...new Set(rows.map((r) => r[rel.parentCols[0]]).filter((v) => v != null))];
    const childFilters = nested.filter((f) => f.column.startsWith(`${e.key}.`)).map((f) => ({ ...f, column: f.column.slice(e.key.length + 1) }));
    const childOrder = (opts.order ?? []).filter((o) => o.foreignTable === e.key || o.foreignTable === e.table);
    const children = keys.length === 0 ? [] : await readRows(a, e.table, { columns: e.node.columns.includes('*') ? ['*'] : [...new Set([...e.node.columns, ...rel.childCols])], embeds: e.node.embeds }, {
      filters: [...childFilters, { column: rel.childCols[0], op: 'in', value: keys }], or: [], order: childOrder,
    });
    const byKey = new Map<unknown, Row[]>();
    for (const c of children) { const k = c[rel.childCols[0]]; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k)!.push(c); }
    const strip = (c: Row) => {
      if (e.node.columns.includes('*')) return c;
      const out: Row = {};
      for (const k of [...e.node.columns, ...e.node.embeds.map((x) => x.key)]) out[k] = c[k];
      return out;
    };
    for (const r of rows) {
      const list = (byKey.get(r[rel.parentCols[0]]) ?? []).map(strip);
      r[e.key] = rel.kind === 'one' ? (list[0] ?? null) : list;
    }
    if (e.inner || childFilters.length && e.inner) rows = rows.filter((r) => (rel.kind === 'one' ? r[e.key] != null : (r[e.key] as Row[]).length > 0));
  }
  if (picked) {
    const keep = new Set([...picked, ...node.embeds.map((e) => e.key)]);
    rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k))));
  }
  return rows;
}

async function countRows(a: Access, t: string, spec: QuerySpec): Promise<number> {
  const rule = ruleFor(a, t);
  if (!rule?.select) throw new QueryError(`permission denied for table ${t}`, 403, '42501');
  const where = and(await rule.select(a, 't'), ...(spec.filters ?? []).map((f) => filterSql(t, 't', f)));
  if (where.sql === '0') return 0;
  const r = await a.db.prepare(`SELECT count(*) AS n FROM ${q(t)} AS "t" WHERE ${where.sql}`).bind(...where.params).first<{ n: number }>();
  return Number(r?.n ?? 0);
}

function singleOut(rows: unknown[], mode: QuerySpec['single']): unknown {
  if (!mode) return rows;
  if (rows.length > 1) throw new QueryError('JSON object requested, multiple (or no) rows returned', 406, 'PGRST116');
  if (rows.length === 0) {
    if (mode === 'maybe') return null;
    throw new QueryError('JSON object requested, multiple (or no) rows returned', 406, 'PGRST116');
  }
  return rows[0];
}

// ---------- writes ----------
/** Runs writes as one batch with the acting user in _ctx, for triggers */
async function withCtx(a: Access, statements: D1PreparedStatement[]): Promise<D1Result[]> {
  // 'direct' marks a change made straight from the app (Postgres: current_user = 'authenticated'),
  // which some triggers check more strictly than TrackOja's own server code
  const head = [a.db.prepare("INSERT OR REPLACE INTO _ctx (k, v) VALUES ('uid', ?)").bind(a.userId)];
  if (!a.system) head.push(a.db.prepare("INSERT OR REPLACE INTO _ctx (k, v) VALUES ('direct', '1')"));
  const results = await a.db.batch([...head, ...statements, a.db.prepare('DELETE FROM _ctx')]);
  return results.slice(head.length, head.length + statements.length);
}

function cleanRow(t: string, row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) { checkColumn(t, k); out[k] = v; }
  return out;
}

async function insertRows(a: Access, spec: QuerySpec): Promise<Row[]> {
  const t = spec.table;
  const rule = ruleFor(a, t);
  if (!rule?.insert) throw new QueryError(`new row violates row-level security policy for table "${t}"`, 403, '42501');
  const list = (Array.isArray(spec.values) ? spec.values : [spec.values ?? {}]).map((r) => ({ ...cleanRow(t, r), ...(rule.insertForced ?? {}) }));
  for (const row of list) if (!(await rule.insert(a, row))) throw new QueryError(`new row violates row-level security policy for table "${t}"`, 403, '42501');
  const out: Row[] = [];
  const statements = list.map((row) => {
    const cols = Object.keys(row);
    let conflict = '';
    if (spec.upsert && cols.length) {
      const keys = spec.onConflict ? spec.onConflict.split(',').map((c) => c.trim()).filter(Boolean) : tableInfo(t).primaryKey;
      for (const k of keys) checkColumn(t, k);
      const set = cols.filter((c) => !keys.includes(c));
      conflict = ` ON CONFLICT (${keys.map(q).join(', ')}) ${set.length ? `DO UPDATE SET ${set.map((c) => `${q(c)} = excluded.${q(c)}`).join(', ')}` : 'DO NOTHING'}`;
    }
    const sql = cols.length
      ? `INSERT INTO ${q(t)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})${conflict} RETURNING *`
      : `INSERT INTO ${q(t)} DEFAULT VALUES RETURNING *`;
    return a.db.prepare(sql).bind(...cols.map((c) => toDb(t, c, row[c])));
  });
  const results = await withCtx(a, statements);
  for (const r of results) for (const row of r.results as Row[]) out.push(fromDb(t, row));
  a.reset();
  return out;
}

async function updateRows(a: Access, spec: QuerySpec): Promise<Row[]> {
  const t = spec.table;
  const rule = ruleFor(a, t)?.update;
  if (!rule) return []; // like Postgres with no policy: nothing visible to change
  const values = cleanRow(t, (spec.values ?? {}) as Row);
  if (rule.columns) for (const c of Object.keys(values)) if (!rule.columns.includes(c)) throw new QueryError(`You can't change ${c} here`, 403, '42501');
  const where = and(await rule.using(a, 't'), ...(spec.filters ?? []).map((f) => filterSql(t, 't', f)));
  if (where.sql === '0' || Object.keys(values).length === 0) return [];
  // which rows: decided before the change, checked after it
  const { results: targets } = await a.db.prepare(`SELECT * FROM ${q(t)} AS "t" WHERE ${where.sql}`).bind(...where.params).all<Row>();
  if (targets.length === 0) return [];
  if (rule.check) for (const row of targets) if (!(await rule.check(a, { ...fromDb(t, { ...row }), ...values }))) throw new QueryError(`new row violates row-level security policy for table "${t}"`, 403, '42501');
  const pk = tableInfo(t).primaryKey;
  const cols = Object.keys(values);
  const statements = targets.map((row) => a.db.prepare(`UPDATE ${q(t)} SET ${cols.map((c) => `${q(c)} = ?`).join(', ')} WHERE ${pk.map((k) => `${q(k)} = ?`).join(' AND ')} RETURNING *`)
    .bind(...cols.map((c) => toDb(t, c, values[c])), ...pk.map((k) => row[k])));
  const results = await withCtx(a, statements);
  a.reset();
  return results.flatMap((r) => (r.results as Row[]).map((row) => fromDb(t, row)));
}

async function deleteRows(a: Access, spec: QuerySpec): Promise<Row[]> {
  const t = spec.table;
  const using = ruleFor(a, t)?.delete;
  if (!using) return [];
  const where = and(await using(a, 't'), ...(spec.filters ?? []).map((f) => filterSql(t, 't', f)));
  if (where.sql === '0') return [];
  const [r] = await withCtx(a, [a.db.prepare(`DELETE FROM ${q(t)} AS "t" WHERE ${where.sql} RETURNING *`).bind(...where.params)]);
  a.reset();
  return (r.results as Row[]).map((row) => fromDb(t, row));
}

// ---------- entry point ----------
export async function runQuery(a: Access, spec: QuerySpec): Promise<QueryResult> {
  if (!a.userId && !a.system) throw new QueryError('You were signed out. Sign in again to continue.', 401, 'PGRST301');
  const t = spec.table;
  tableInfo(t);
  if (spec.action === 'select') {
    const count = spec.count === 'exact' ? await countRows(a, t, spec) : null;
    if (spec.head) return { data: null, count, status: 200 };
    const rows = await readRows(a, t, parseSelect(spec.select), { filters: spec.filters ?? [], or: spec.or ?? [], order: spec.order, limit: spec.limit, offset: spec.offset });
    return { data: singleOut(rows, spec.single), count, status: 200 };
  }
  // a platform admin in a read-only support session can't change business data
  if (!a.system && SUPPORT_READ_ONLY.has(t) && (await a.isImpersonating())) throw new QueryError('Impersonation is read-only', 403, 'P0001');
  let written: Row[];
  if (spec.action === 'insert') written = await insertRows(a, spec);
  else if (spec.action === 'update') written = await updateRows(a, spec);
  else if (spec.action === 'delete') written = await deleteRows(a, spec);
  else throw new QueryError('Unknown action');
  if (!spec.returning) return { data: null, status: spec.action === 'insert' ? 201 : 204 };
  // return what the caller may see, in the shape it asked for
  const hidden = new Set(ruleFor(a, t)?.hidden ?? []);
  const node = parseSelect(spec.select);
  let rows: Row[] = written.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !hidden.has(k))));
  if (!node.columns.includes('*') || node.embeds.length) {
    const pk = tableInfo(t).primaryKey[0];
    rows = await readRows(a, t, node, { filters: [{ column: pk, op: 'in', value: written.map((r) => r[pk]) }], or: [], order: [] });
  }
  return { data: singleOut(rows, spec.single), status: spec.action === 'insert' ? 201 : 200 };
}
