// The parts of Cloudflare D1 the API uses, so tests can run on node:sqlite.
export interface D1Result<T = Record<string, unknown>> { results: T[]; meta?: { changes?: number; last_row_id?: number } }
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

export const nowIso = (ms = Date.now()) => new Date(ms).toISOString();

export function uuid(): string { return crypto.randomUUID(); }
