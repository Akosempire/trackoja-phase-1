// Staff PIN hashing with Web Crypto.
//
// New PINs are stored as PBKDF2-SHA256 with a random salt:
//   pbkdf2-sha256$<iterations>$<salt, base64>$<hash, base64>
// PINs copied over from Postgres were stored by pgcrypto as bcrypt
// ($2a$08$...). Web Crypto has no bcrypt, so it is written out here (verify
// only), so staff keep their PINs after the move. A matched bcrypt PIN is
// re-stored as PBKDF2 by the caller (see needsRehash).

const ITERATIONS = 20_000;
const enc = new TextEncoder();

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** A new hash for a PIN */
export async function hashPin(pin: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(pin, salt, ITERATIONS))}`;
}

/** True when the PIN matches the stored hash (PBKDF2, or bcrypt from Postgres) */
export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  if (stored.startsWith('$2')) return bcryptVerify(pin, stored);
  const [kind, iter, salt, hash] = stored.split('$');
  if (kind !== 'pbkdf2-sha256' || !iter || !salt || !hash) return false;
  const got = await pbkdf2(pin, unb64(salt), Number(iter));
  const want = unb64(hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

/** A stored hash in the old format, to replace once the PIN is known to be right */
export const needsRehash = (stored: string) => !stored.startsWith(`pbkdf2-sha256$${ITERATIONS}$`);

// ---------- bcrypt (verify only) ----------
// Blowfish starts from the hexadecimal digits of pi: 18 words for P, then
// 4 x 256 words for the S-boxes. Worked out once with BigInt (Machin's
// formula) the first time an old PIN is checked, instead of a 4 KB table.
let PI_WORDS: Uint32Array | null = null;
function piWords(): Uint32Array {
  if (PI_WORDS) return PI_WORDS;
  const count = 18 + 1024;
  const bits = count * 32;
  const guard = 64;
  const one = 1n << BigInt(bits + guard);
  const atanInv = (x: bigint) => {
    let sum = 0n, term = one / x, k = 1n, positive = true;
    const x2 = x * x;
    while (term !== 0n) { sum += positive ? term / k : -(term / k); term /= x2; k += 2n; positive = !positive; }
    return sum;
  };
  const pi = 4n * (4n * atanInv(5n) - atanInv(239n));
  const frac = (pi - 3n * one) >> BigInt(guard);
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) out[i] = Number((frac >> BigInt(bits - 32 * (i + 1))) & 0xffffffffn);
  PI_WORDS = out;
  return out;
}

const BCRYPT_ALPHABET = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function bcryptEncode(d: Uint8Array, len: number): string {
  let out = '', off = 0;
  while (off < len) {
    let c1 = d[off++];
    out += BCRYPT_ALPHABET[(c1 >> 2) & 0x3f];
    c1 = (c1 & 0x03) << 4;
    if (off >= len) { out += BCRYPT_ALPHABET[c1]; break; }
    let c2 = d[off++];
    c1 |= (c2 >> 4) & 0x0f;
    out += BCRYPT_ALPHABET[c1];
    c1 = (c2 & 0x0f) << 2;
    if (off >= len) { out += BCRYPT_ALPHABET[c1]; break; }
    c2 = d[off++];
    c1 |= (c2 >> 6) & 0x03;
    out += BCRYPT_ALPHABET[c1];
    out += BCRYPT_ALPHABET[c2 & 0x3f];
  }
  return out;
}

function bcryptDecode(s: string, maxLen: number): Uint8Array {
  const v = (i: number) => BCRYPT_ALPHABET.indexOf(s[i] ?? '');
  const out: number[] = [];
  let off = 0;
  while (off < s.length - 1 && out.length < maxLen) {
    const c1 = v(off++), c2 = v(off++);
    if (c1 < 0 || c2 < 0) break;
    out.push(((c1 << 2) | ((c2 & 0x30) >> 4)) & 0xff);
    if (out.length >= maxLen || off >= s.length) break;
    const c3 = v(off++);
    if (c3 < 0) break;
    out.push((((c2 & 0x0f) << 4) | ((c3 & 0x3c) >> 2)) & 0xff);
    if (out.length >= maxLen || off >= s.length) break;
    const c4 = v(off++);
    if (c4 < 0) break;
    out.push((((c3 & 0x03) << 6) | c4) & 0xff);
  }
  return Uint8Array.from(out);
}

class Blowfish {
  P: Uint32Array;
  S: Uint32Array;
  constructor() {
    const pi = piWords();
    this.P = pi.slice(0, 18);
    this.S = pi.slice(18);
  }
  private f(x: number): number {
    const S = this.S;
    return ((((S[x >>> 24] + S[256 | ((x >>> 16) & 0xff)]) >>> 0) ^ S[512 | ((x >>> 8) & 0xff)]) + S[768 | (x & 0xff)]) >>> 0;
  }
  encipher(lr: Uint32Array, off: number) {
    const P = this.P;
    let l = lr[off] ^ P[0], r = lr[off + 1];
    for (let i = 1; i <= 16; i += 2) {
      r ^= this.f(l) ^ P[i];
      l ^= this.f(r >>> 0) ^ P[i + 1];
      l >>>= 0; r >>>= 0;
    }
    lr[off] = (r ^ P[17]) >>> 0;
    lr[off + 1] = l >>> 0;
  }
  private static word(data: Uint8Array, pos: { i: number }): number {
    let w = 0;
    for (let k = 0; k < 4; k++) { w = ((w << 8) | data[pos.i]) >>> 0; pos.i = (pos.i + 1) % data.length; }
    return w;
  }
  expand(key: Uint8Array, salt?: Uint8Array) {
    const kp = { i: 0 }, sp = { i: 0 };
    for (let i = 0; i < 18; i++) this.P[i] = (this.P[i] ^ Blowfish.word(key, kp)) >>> 0;
    const lr = new Uint32Array(2);
    const step = (target: Uint32Array, i: number) => {
      if (salt) { lr[0] ^= Blowfish.word(salt, sp); lr[1] ^= Blowfish.word(salt, sp); }
      this.encipher(lr, 0);
      target[i] = lr[0]; target[i + 1] = lr[1];
    };
    for (let i = 0; i < 18; i += 2) step(this.P, i);
    for (let i = 0; i < 1024; i += 2) step(this.S, i);
  }
}

/** bcrypt of `pin` with the cost and salt of `stored`, compared with it */
export function bcryptVerify(pin: string, stored: string): boolean {
  const m = stored.match(/^\$2([abxy]?)\$(\d{2})\$([./A-Za-z0-9]{22})([./A-Za-z0-9]{31})$/);
  if (!m) return false;
  const cost = Number(m[2]);
  if (cost < 4 || cost > 16) return false;
  const salt = bcryptDecode(m[3], 16);
  if (salt.length !== 16) return false;
  // the key is the PIN's bytes with a closing NUL, at most 72 bytes
  const pw = enc.encode(pin);
  const key = new Uint8Array(Math.min(pw.length + 1, 72));
  key.set(pw.subarray(0, key.length));
  const bf = new Blowfish();
  bf.expand(key, salt);
  for (let r = 0, rounds = 2 ** cost; r < rounds; r++) { bf.expand(key); bf.expand(salt); }
  const text = enc.encode('OrpheanBeholderScryDoubt');
  const c = new Uint32Array(6);
  for (let i = 0; i < 6; i++) c[i] = ((text[i * 4] << 24) | (text[i * 4 + 1] << 16) | (text[i * 4 + 2] << 8) | text[i * 4 + 3]) >>> 0;
  for (let i = 0; i < 64; i++) for (let j = 0; j < 6; j += 2) bf.encipher(c, j);
  const out = new Uint8Array(24);
  for (let i = 0; i < 6; i++) { out[i * 4] = c[i] >>> 24; out[i * 4 + 1] = (c[i] >>> 16) & 0xff; out[i * 4 + 2] = (c[i] >>> 8) & 0xff; out[i * 4 + 3] = c[i] & 0xff; }
  return bcryptEncode(out, 23) === m[4];
}
