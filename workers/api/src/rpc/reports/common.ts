// Helpers shared by the reports, expenses, tailoring and daily email calls.
import { Access, RpcError, type Args } from '../kit';

/** A plain Postgres RAISE EXCEPTION, the way the app reads it */
export const fail = (message: string) => new RpcError(message, 400, 'P0001');

/** The request clock (tests can fix it); Access keeps it private */
export function clockMs(a: Access): number {
  const fn = (a as unknown as { now?: () => number }).now;
  return typeof fn === 'function' ? fn() : Date.now();
}

/** True when the app sent this argument at all (Postgres used the DEFAULT only when it was left out) */
export const given = (args: Args, key: string) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined;

/** Postgres trim(): spaces only, not tabs or new lines */
export const pgTrim = (s: string) => s.replace(/^ +| +$/g, '');

/** Quantities summed in SQLite can pick up float noise; Postgres NUMERIC was exact */
export const qty = (n: number) => Math.round((Number(n) + Number.EPSILON) * 1e6) / 1e6;

const LAGOS_MS = 3_600_000;

/**
 * A timestamptz argument as a UTC ISO string, comparable with the stored
 * created_at values. Postgres read a value with no offset (or a bare date) in
 * the database time zone, Africa/Lagos; the same is done here.
 */
export function timestampArg(v: unknown, key: string): string | null {
  if (v == null || v === '') return null;
  if (v instanceof Date) return v.toISOString();
  let s = String(v).trim().replace(' ', 'T');
  let ms: number;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) ms = Date.parse(`${s}T00:00:00Z`) - LAGOS_MS;
  else {
    s = s.replace(/([+-]\d{2})$/, '$1:00').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
    const hasZone = /(Z|[+-]\d{2}:\d{2})$/i.test(s);
    ms = Date.parse(hasZone ? s : `${s}+01:00`);
  }
  if (!Number.isFinite(ms)) throw new RpcError(`invalid input syntax for type timestamp with time zone: "${String(v)}"`, 400, '22007');
  return new Date(ms).toISOString();
}

/** A date argument as 'YYYY-MM-DD' (a timestamp keeps only its date, as ::date did) */
export function dateArg(v: unknown, key: string): string | null {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (!m || !Number.isFinite(Date.parse(`${m[1]}T00:00:00Z`))) throw new RpcError(`invalid input syntax for type date: "${s}"`, 400, '22007');
  void key;
  return m[1];
}

/** 'YYYY-MM-DD' plus n days */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (date - date in Postgres) */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** An integer argument; Postgres refused fractions for INTEGER parameters */
export function intArg(args: Args, key: string): number | null {
  const v = args[key];
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new RpcError(`invalid input syntax for type integer: "${String(v)}"`, 400, '22P02');
  return n;
}

// ---------- time zones (the daily email uses each store's own) ----------

/** Is this a time zone name the runtime knows? */
export function validZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** How far `tz` is ahead of UTC at instant `ms` */
export function zoneOffsetMs(tz: string, ms: number): number {
  if (tz === 'Africa/Lagos') return LAGOS_MS;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ms));
  const p = (t: string) => Number(parts.find((x) => x.type === t)?.value);
  const asUtc = Date.UTC(p('year'), p('month') - 1, p('day'), p('hour') % 24, p('minute'), p('second'));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The calendar day in `tz` at instant `ms` */
export const zonedDate = (ms: number, tz: string) => new Date(ms + zoneOffsetMs(tz, ms)).toISOString().slice(0, 10);

/** The UTC instant of midnight starting `day` in `tz` (day::timestamp AT TIME ZONE tz) */
export function zonedMidnight(day: string, tz: string): string {
  const guess = Date.parse(`${day}T00:00:00Z`);
  let t = guess - zoneOffsetMs(tz, guess);
  t = guess - zoneOffsetMs(tz, t);
  return new Date(t).toISOString();
}
