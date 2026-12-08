// Cloudflare D1 on node:sqlite, for tests. Loads the D1 migrations.
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import type { D1Database, D1PreparedStatement, D1Result } from '../../workers/api/src/db';

// required at run time: Vite doesn't know node:sqlite yet
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

const MIGRATIONS = 'workers/api/migrations';

export function testD1(): D1Database & { raw: DatabaseSyncType } {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) raw.exec(readFileSync(`${MIGRATIONS}/${f}`, 'utf8'));
  const norm = (v: unknown) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const statement = (sql: string, values: unknown[] = []): D1PreparedStatement => ({
    bind: (...v: unknown[]) => statement(sql, v),
    async first<T>() { return (raw.prepare(sql).get(...(values.map(norm) as never[])) as T) ?? null; },
    async all<T>() { return { results: raw.prepare(sql).all(...(values.map(norm) as never[])) as T[] } as D1Result<T>; },
    async run() {
      // like D1: a statement with RETURNING gives its rows back from run() and batch()
      if (/\bRETURNING\b/i.test(sql)) { const rows = raw.prepare(sql).all(...(values.map(norm) as never[])); return { results: rows as never[], meta: { changes: rows.length } }; }
      // like D1: a read gives its rows back from run() and batch() too
      if (/^\s*(SELECT|WITH)\b/i.test(sql)) { const rows = raw.prepare(sql).all(...(values.map(norm) as never[])); return { results: rows as never[], meta: { changes: 0 } }; }
      const r = raw.prepare(sql).run(...(values.map(norm) as never[]));
      return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  return {
    raw,
    prepare: (sql) => statement(sql),
    async batch(list) {
      raw.exec('BEGIN');
      try { const out = []; for (const s of list) out.push(await s.run()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
  };
}
