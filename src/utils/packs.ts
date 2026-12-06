// Pieces, packs and cartons. Stock always counts in pieces (the product's
// unit); a product can also be sold and restocked by the pack (12 pieces) and
// by the carton (4 packs = 48 pieces). Prices start from the piece: a pack is
// pieces × piece price and a carton is packs × pack price, unless the owner
// set a lower price of its own (a bulk discount).
import { stockQuantity } from './business-activity';
import { unitNoun } from './units';

export interface PackInfo { unit?: string; sellingPrice?: number; packName?: string; packSize?: number; packPrice?: number; wholesalePrice?: number; cartonName?: string; cartonSize?: number; cartonPrice?: number }

export const hasPack = (p: PackInfo | null | undefined): p is PackInfo & { packSize: number } => Number(p?.packSize) > 1;

/** Price of one pack: its own (wholesale) price, else pack size × piece price */
export const packPriceOf = (p: PackInfo): number =>
  p.packPrice != null ? Number(p.packPrice) : Math.round(Number(p.packSize ?? 1) * Number(p.sellingPrice ?? 0) * 100) / 100;

/** The unit as a word for this quantity: "piece" / "pieces", "box" / "boxes", "kg" */
export const unitWord = (unit: string | undefined, n: number): string => unitNoun(unit, n);

export const packWord = (p: PackInfo, n: number): string => unitNoun(p.packName || 'pack', n);

/** A carton above the pack: 4 packs of 12 */
export const hasCarton = (p: PackInfo | null | undefined): p is PackInfo & { packSize: number; cartonSize: number } => hasPack(p) && Number(p?.cartonSize) > 1;

/** Pieces in one carton: packs in it × pieces in a pack */
export const cartonPieces = (p: PackInfo): number => (hasCarton(p) ? Math.round(p.cartonSize * p.packSize * 1000) / 1000 : 0);

/** Price of one carton: its own, else packs in it × the pack price */
export const cartonPriceOf = (p: PackInfo): number =>
  p.cartonPrice != null ? Number(p.cartonPrice) : Math.round(Number(p.cartonSize ?? 1) * packPriceOf(p) * 100) / 100;

export const cartonWord = (p: PackInfo, n: number): string => unitNoun(p.cartonName || 'carton', n);

/** What a pack or carton price works out to per piece */
export const perPiece = (price: number, pieces: number): number => (pieces > 0 ? Math.round((price / pieces) * 100) / 100 : 0);

/** 41 pieces with a pack of 24 → "1 pack + 17 pieces"; with cartons too → "1 carton + 2 packs + 5 bottles" */
export function splitStock(pieces: number, p: PackInfo): string {
  if (!hasPack(p) || pieces <= 0) return '';
  let rest = pieces;
  const parts: string[] = [];
  if (hasCarton(p)) {
    const cartons = Math.floor(rest / cartonPieces(p));
    if (cartons) { parts.push(`${cartons} ${cartonWord(p, cartons)}`); rest = Math.round((rest - cartons * cartonPieces(p)) * 1000) / 1000; }
  }
  const packs = Math.floor(rest / p.packSize);
  if (packs) { parts.push(`${packs} ${packWord(p, packs)}`); rest = Math.round((rest - packs * p.packSize) * 1000) / 1000; }
  if (!parts.length) return '';
  if (rest) parts.push(`${rest} ${unitWord(p.unit, rest)}`);
  return parts.join(' + ');
}

/** "41 pcs · 1 carton + 17 pcs" (or just "41 pcs") */
export function stockText(pieces: number, p: PackInfo): string {
  const base = stockQuantity(pieces, p.unit || 'pcs');
  const split = splitStock(pieces, p);
  return split && split !== base ? `${base} · ${split}` : base;
}

/** packs + loose pieces (+ cartons) → pieces */
export const toPieces = (packs: number, loose: number, p: PackInfo, cartons = 0): number =>
  Math.round(((Number(cartons) || 0) * cartonPieces(p) + (Number(packs) || 0) * (hasPack(p) ? p.packSize : 1) + (Number(loose) || 0)) * 1000) / 1000;

/** How many pieces a sale line takes (packSize: pieces in the pack or carton sold) */
export const piecesOf = (line: { quantity: number; unit?: 'pack' | 'carton'; packSize?: number }): number =>
  line.unit === 'pack' || line.unit === 'carton' ? Math.round(line.quantity * Number(line.packSize || 1) * 1000) / 1000 : line.quantity;

/** "2 × Carton (24)" for a sale line sold by the pack */
export const packLineLabel = (qty: number, name: string, size: number): string => `${qty} × ${name} of ${size}`;

/** A sale line as the customer reads it: cartons as cartons, pieces as pieces */
export const lineQty = (i: { quantity: number; packQty?: number }): number => i.packQty ?? i.quantity;
export const lineName = (i: { productName: string; packQty?: number; packName?: string; packSize?: number; priceTier?: 'wholesale' }): string =>
  i.packQty != null ? `${i.productName} (${i.packName || 'Pack'} of ${i.packSize})` : i.priceTier === 'wholesale' ? `${i.productName} (wholesale)` : i.productName;
export const lineUnitPrice = (i: { unitPrice: number; packQty?: number; packPrice?: number }): number => (i.packQty != null && i.packPrice != null ? i.packPrice : i.unitPrice);

/** Wholesale price per piece: its own, else the pack price shared out per piece; null = none */
export function wholesalePriceOf(p: PackInfo): number | null {
  if (p.wholesalePrice != null) return Number(p.wholesalePrice);
  if (hasPack(p)) return Math.round((packPriceOf(p) / p.packSize) * 100) / 100;
  return null;
}
