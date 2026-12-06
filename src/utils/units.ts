// How a product's unit reads in a sentence: "1 piece", "24 pieces", "3 boxes",
// "2.5 kg". Units come from business settings in mixed case ("Piece", "pcs",
// "unit", "kg"), so everything goes through here to read the same way.

/** Short codes that stand for a word */
const ALIASES: Record<string, string> = { pc: 'piece', pcs: 'piece', pce: 'piece', pieces: 'piece', unit: 'unit', units: 'unit', meter: 'metre', meters: 'metre', ltr: 'litre', liter: 'litre' };

/** Measures never take an "s": "1 kg", "5 kg" */
const MEASURES = new Set(['kg', 'g', 'mg', 'l', 'ml', 'cl', 'cm', 'mm', 'm', 'ft', 'in', 'lb', 'oz']);

const IRREGULAR: Record<string, string> = { glass: 'glasses', box: 'boxes', batch: 'batches', dozen: 'dozen', strip: 'strips', sheep: 'sheep' };

function base(unit: string | undefined): string {
  const u = (unit || 'piece').trim().toLowerCase();
  return ALIASES[u] ?? u;
}

/** The unit as a word for this quantity: unitNoun("Piece", 1) → "piece", unitNoun("Box", 3) → "boxes" */
export function unitNoun(unit: string | undefined, n: number): string {
  const word = base(unit);
  if (MEASURES.has(word) || Math.abs(n) === 1) return word;
  if (IRREGULAR[word]) return IRREGULAR[word];
  if (/(s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

/** For a menu or heading: "Piece", "Bottle", "kg" */
export function unitLabel(unit: string | undefined): string {
  const word = base(unit);
  return MEASURES.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1);
}

/** "24 pieces", "1 bottle", "2.5 kg" */
export function quantityOf(n: number, unit: string | undefined): string {
  return `${n.toLocaleString('en-NG', { maximumFractionDigits: 6 })} ${unitNoun(unit, n)}`;
}
