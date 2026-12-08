// lookup_barcode: what a scanned barcode is, so the product form (and the
// till's quick add) can fill in the name and photo. Free sources only, first
// answer wins:
//   1. this business's own products (any of its stores)
//   2. remembered answers (barcode_lookups: 30 days found, 3 days not found)
//   3. Open Food Facts and its sister sites (beauty, other products, pet food)
//   4. UPCitemdb's free trial (about 100 lookups a day)
// Only real manufacturer barcodes (8, 12, 13 or 14 digits with a valid check
// digit) go outside. Never returns or uses a price.
import type { RpcHandler } from '../../data/rpc';
import { RpcError, one, str, type Row } from '../kit';

type Fetcher = typeof fetch;
let fetcher: Fetcher = (...a) => fetch(...a);
/** Tests swap the internet out */
export function useBarcodeFetcher(f: Fetcher | null) { fetcher = f ?? ((...a) => fetch(...a)); }

const FOUND_FOR_MS = 30 * 86_400_000;
const MISSING_FOR_MS = 3 * 86_400_000;
const OUTSIDE_PER_MINUTE = 20;
const WAIT_MS = 3500;
const UA = 'TrackOja/1.0 (https://trackoja.cv)';

export interface BarcodeAnswer {
  found: boolean; source: string | null; name: string | null; brand: string | null; quantity: string | null; image_url: string | null;
}
const NOTHING: BarcodeAnswer = { found: false, source: null, name: null, brand: null, quantity: null, image_url: null };

/** A real GTIN: 8, 12, 13 or 14 digits whose last digit checks out */
export function isGtin(code: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

const clean = (v: unknown, max = 160) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null);
const httpsUrl = (v: unknown) => { const s = clean(v, 500); return s && /^https:\/\//.test(s) ? s : null; };

/** "Peak" + "Full Cream Milk Powder" + "400 g" → "Peak Full Cream Milk Powder 400 g" (no repeats) */
export function productName(name: string | null, brand: string | null, quantity: string | null): string | null {
  if (!name) return null;
  let out = name;
  // add the brand only when it's short and the name doesn't already say it
  // ("COCA-COLA SERVICES SA/NV" stays out of "Coca-Cola Original")
  const firstBrand = brand?.split(',')[0]?.trim();
  const word = firstBrand?.toLowerCase().split(/\s+/)[0] ?? '';
  if (firstBrand && firstBrand.length <= 20 && !out.toLowerCase().includes(word)) out = `${firstBrand} ${out}`;
  if (quantity && !out.toLowerCase().replace(/\s/g, '').includes(quantity.toLowerCase().replace(/\s/g, ''))) out = `${out} ${quantity}`;
  return out.slice(0, 120);
}

async function getJson(url: string): Promise<Row | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), WAIT_MS);
  try {
    const r = await fetcher(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctl.signal });
    if (!r.ok) return null;
    return (await r.json()) as Row;
  } catch { return null; } finally { clearTimeout(t); }
}

const OPEN_FACTS: [string, string][] = [
  ['Open Food Facts', 'https://world.openfoodfacts.org'],
  ['Open Beauty Facts', 'https://world.openbeautyfacts.org'],
  ['Open Products Facts', 'https://world.openproductsfacts.org'],
  ['Open Pet Food Facts', 'https://world.openpetfoodfacts.org'],
];

async function fromOpenFacts(code: string): Promise<BarcodeAnswer | null> {
  const answers = await Promise.all(OPEN_FACTS.map(async ([source, base]) => {
    const j = await getJson(`${base}/api/v2/product/${code}.json?fields=product_name,product_name_en,brands,quantity,image_front_url,image_url`);
    const p = (j && Number(j.status) === 1 ? j.product : null) as Row | null;
    const name = p ? clean(p.product_name_en) ?? clean(p.product_name) : null;
    if (!p || !name) return null;
    const brand = clean(p.brands, 80), quantity = clean(p.quantity, 40);
    return { found: true, source, name: productName(name, brand, quantity), brand, quantity, image_url: httpsUrl(p.image_front_url) ?? httpsUrl(p.image_url) };
  }));
  return answers.find(Boolean) ?? null;
}

async function fromUpcItemDb(code: string): Promise<BarcodeAnswer | null> {
  const j = await getJson(`https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`);
  const item = (Array.isArray(j?.items) ? (j!.items as Row[])[0] : null) as Row | null;
  const name = item ? clean(item.title) : null;
  if (!item || !name) return null;
  const images = Array.isArray(item.images) ? (item.images as unknown[]) : [];
  const brand = clean(item.brand, 80), quantity = clean(item.size, 40);
  return { found: true, source: 'UPCitemdb', name: productName(name, brand, quantity), brand, quantity, image_url: images.map(httpsUrl).find(Boolean) ?? null };
}

export const lookupBarcode: RpcHandler = async (a, args) => {
  if (!a.userId) throw new RpcError('Sign in to continue', 401);
  const storeId = str(args, 'p_store_id');
  const code = (str(args, 'p_barcode') ?? '').replace(/\s/g, '');
  if (!storeId || !code) return NOTHING;
  const allowed = (await a.can(storeId, 'product:create')) || (await a.can(storeId, 'product:update')) || (await a.can(storeId, 'sales:create'));
  if (!allowed) throw new RpcError("You can't add products in this store", 403, '42501');

  // 1. this business already sells it (another store, or an archived product)
  const own = await one<Row>(a.db, `SELECT p.name, p.image_url FROM products p JOIN stores s ON s.id = p.store_id
    WHERE s.org_id = (SELECT org_id FROM stores WHERE id = ?) AND p.barcode = ? ORDER BY p.updated_at DESC LIMIT 1`, [storeId, code]);
  if (own?.name) return { found: true, source: 'Your products', name: String(own.name), brand: null, quantity: null, image_url: (own.image_url as string | null) ?? null };

  if (!isGtin(code)) return NOTHING;
  const now = Date.now();

  // 2. asked before
  const seen = await one<Row>(a.db, 'SELECT * FROM barcode_lookups WHERE barcode = ?', [code]);
  if (seen) {
    const age = now - Date.parse(String(seen.fetched_at));
    const fresh = Number(seen.found) === 1 ? age < FOUND_FOR_MS : age < MISSING_FOR_MS;
    if (fresh) return Number(seen.found) === 1
      ? { found: true, source: seen.source as string, name: seen.name as string, brand: seen.brand as string | null, quantity: seen.quantity as string | null, image_url: seen.image_url as string | null }
      : NOTHING;
  }

  // 3 and 4. the free databases, with a per-person limit so nobody can use us to scrape them
  const since = new Date(now - 60_000).toISOString();
  const recent = await one<{ n: number }>(a.db, 'SELECT count(*) AS n FROM barcode_lookups WHERE fetched_by = ? AND fetched_at > ?', [a.userId, since]);
  if (Number(recent?.n ?? 0) >= OUTSIDE_PER_MINUTE) return NOTHING;

  const answer = (await fromOpenFacts(code)) ?? (await fromUpcItemDb(code)) ?? NOTHING;
  await a.db.prepare(`INSERT INTO barcode_lookups (barcode, found, source, name, brand, quantity, image_url, fetched_by, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (barcode) DO UPDATE SET found = excluded.found, source = excluded.source, name = excluded.name, brand = excluded.brand,
      quantity = excluded.quantity, image_url = excluded.image_url, fetched_by = excluded.fetched_by, fetched_at = excluded.fetched_at`)
    .bind(code, answer.found ? 1 : 0, answer.source, answer.name, answer.brand, answer.quantity, answer.image_url, a.userId, new Date(now).toISOString()).run();
  return answer;
};
