// Keys for outside services (Bachs, OPay, Brevo...), set from the platform
// dashboard. Postgres kept the values in Supabase Vault; on D1 they are kept in
// integration_key_secrets (migrations/0170_platform_admin.sql), encrypted with
// AES-GCM under a key made from the Worker secret KEYS_ENCRYPTION_KEY.
// The browser only ever sees the name and the last four characters.
// Rewritten from platform_integration_keys, platform_set_integration_key,
// platform_remove_integration_key and server_integration_keys.
import type { RpcHandler } from '../../data/rpc';
import type { D1Database } from '../../db';
import { RpcError, Tx, all, type Args, type Row } from '../kit';
import { fail, fullName, nowOf, pgTrim, text } from './common';

// ---------- encryption ----------

let encryptionSecret: string | null = null;
// only a finished key is kept between requests: on Workers a promise started by one
// request can't be awaited by another (it never settles once that request ends)
let cachedKey: { secret: string; key: CryptoKey } | null = null;

/** The Worker calls this with env.KEYS_ENCRYPTION_KEY before handling a request */
export function setKeysEncryptionKey(secret: string | null | undefined) {
  encryptionSecret = secret && secret.length > 0 ? secret : null;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function aesKey(): Promise<CryptoKey> | null {
  if (!encryptionSecret) return null;
  const secret = encryptionSecret;
  if (cachedKey?.secret === secret) return Promise.resolve(cachedKey.key);
  // any length of secret works: its SHA-256 is the 256-bit AES key
  return crypto.subtle.digest('SHA-256', enc.encode(secret))
    .then((raw) => crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']))
    .then((key) => { cachedKey = { secret, key }; return key; });
}

const toB64 = (b: Uint8Array) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** 'v1:<iv>:<ciphertext>', both base64. The key name is bound in, so a value can't be moved to another name. */
export async function encryptKeyValue(name: string, value: string): Promise<string> {
  const key = aesKey();
  if (!key) throw new RpcError("Keys can't be saved: the server has no KEYS_ENCRYPTION_KEY set", 500, 'P0001');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, await key, enc.encode(value));
  return `v1:${toB64(iv)}:${toB64(new Uint8Array(sealed))}`;
}

export async function decryptKeyValue(name: string, stored: string): Promise<string | null> {
  const key = aesKey();
  const m = /^v1:([^:]+):(.+)$/.exec(stored);
  if (!key || !m) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(m[1]), additionalData: enc.encode(name) }, await key, fromB64(m[2]));
    return dec.decode(plain);
  } catch {
    return null; // a different KEYS_ENCRYPTION_KEY, or a damaged row
  }
}

/** server_integration_keys: every key's value, for the Worker only. Never return this to the browser. */
export async function serverIntegrationKeys(db: D1Database): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!encryptionSecret) return out;
  const rows = await all<{ name: string; ciphertext: string }>(db, 'SELECT k.name, s.ciphertext FROM integration_keys k JOIN integration_key_secrets s ON s.name = k.name ORDER BY k.name');
  for (const r of rows) {
    const v = await decryptKeyValue(r.name, r.ciphertext);
    if (v != null && v !== '') out[r.name] = v;
  }
  return out;
}

// ---------- rules from _integration_key_check_name and _integration_key_hint ----------

/** Keys the Worker itself needs before it can read this table, or that guard sign-in */
const BOOTSTRAP = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'AUTH_JWT_SECRET', 'AUTH_CODE_PEPPER', 'KEYS_ENCRYPTION_KEY'];

export function checkKeyName(raw: unknown): string {
  const v = pgTrim(raw == null ? '' : String(raw)).toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(v)) fail('Key names use capital letters, numbers and _, like BACHS_SECRET_KEY_LIVE');
  if (BOOTSTRAP.includes(v)) fail(`${v} stays in Cloudflare: the server needs it to read these keys`);
  return v;
}

/** Last four characters of a long value; short values (a unit, a mode) show nothing */
export const keyHint = (value: string) => ([...value].length >= 12 ? [...value].slice(-4).join('') : null);

async function requireOwner(a: Parameters<RpcHandler>[0]): Promise<string> {
  if (!a.userId || !(await a.isPlatformSuperAdmin())) fail('Only a platform owner can change keys');
  return a.userId as string;
}

export const keyRpcs: Record<string, RpcHandler> = {
  async platform_integration_keys(a) {
    if (!a.userId || !((await a.platformCan('platform:manage_integrations')) || (await a.isPlatformSuperAdmin()))) fail('Platform integrations permission required');
    const rows = await all<Row>(a.db, `SELECT k.name, k.hint, k.updated_at, u.first_name, u.last_name, u.email
      FROM integration_keys k LEFT JOIN users u ON u.id = k.updated_by ORDER BY k.name`);
    return rows.map((r) => ({ name: r.name, hint: r.hint ?? null, updatedAt: r.updated_at, updatedBy: fullName(r.first_name, r.last_name) ?? r.email ?? null }));
  },

  async platform_set_integration_key(a, args: Args) {
    const actor = await requireOwner(a);
    const name = checkKeyName(args.p_name);
    const value = pgTrim(text(args, 'p_value') ?? '');
    if (value === '') fail('Enter the key');
    if ([...value].length > 8192) fail('That key is too long');
    const sealed = await encryptKeyValue(name, value);
    const hint = keyHint(value);
    const now = nowOf(a);
    const tx = new Tx(a.db, actor);
    tx.sql(`INSERT INTO integration_key_secrets (name, ciphertext, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`, name, sealed, now);
    // vault_id has no Vault on D1: it names the secrets row
    tx.sql(`INSERT INTO integration_keys (name, vault_id, hint, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET vault_id = excluded.vault_id, hint = excluded.hint, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    name, `d1:${name}`, hint, actor, now);
    tx.sql("INSERT INTO integration_key_events (name, action, hint, actor_id) VALUES (?, 'set', ?, ?)", name, hint, actor);
    await tx.run();
    return { name, hint, updatedAt: now };
  },

  async platform_remove_integration_key(a, args: Args) {
    const actor = await requireOwner(a);
    const name = checkKeyName(args.p_name);
    const tx = new Tx(a.db, actor);
    tx.sql('DELETE FROM integration_keys WHERE name = ?', name);
    // logged only when there was a key to remove
    tx.sql("INSERT INTO integration_key_events (name, action, actor_id) SELECT ?, 'removed', ? WHERE changes() > 0", name, actor);
    tx.sql('DELETE FROM integration_key_secrets WHERE name = ?', name);
    await tx.run();
    return null;
  },
};
