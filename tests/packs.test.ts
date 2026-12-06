// Cartons and pieces helpers (src/utils/packs.ts)
import { describe, it, expect } from 'vitest';
import { hasPack, packPriceOf, piecesOf, splitStock, stockText, toPieces } from '../src/utils/packs';

const indomie = { unit: 'pcs', sellingPrice: 250, packName: 'Carton', packSize: 24, packPrice: 5400 };

describe('cartons and pieces', () => {
  it('shows stock in pieces with whole cartons beside it', () => {
    expect(stockText(41, indomie)).toBe('41 pieces · 1 carton + 17 pieces');
    expect(stockText(48, indomie)).toBe('48 pieces · 2 cartons');
    expect(stockText(17, indomie)).toBe('17 pieces');
    expect(stockText(30, { unit: 'piece', packName: 'Crate', packSize: 12 })).toBe('30 pieces · 2 crates + 6 pieces');
    expect(splitStock(0, indomie)).toBe('');
  });
  it('turns cartons and loose pieces into pieces', () => {
    expect(toPieces(3, 0, indomie)).toBe(72);
    expect(toPieces(1, 5, indomie)).toBe(29);
    expect(toPieces(2, 0, { unit: 'pcs' })).toBe(2);
  });
  it('a carton line takes its pieces from stock', () => {
    expect(piecesOf({ quantity: 2, unit: 'pack', packSize: 24 })).toBe(48);
    expect(piecesOf({ quantity: 5 })).toBe(5);
  });
  it('carton price: its own, else pack size × piece price', () => {
    expect(packPriceOf(indomie)).toBe(5400);
    expect(packPriceOf({ ...indomie, packPrice: undefined })).toBe(6000);
    expect(hasPack(indomie)).toBe(true);
    expect(hasPack({ packSize: 1 })).toBe(false);
  });
});

describe('wholesale by the piece', () => {
  it('own wholesale price, else the carton price shared out, else none', async () => {
    const { wholesalePriceOf, lineName } = await import('../src/utils/packs');
    expect(wholesalePriceOf({ ...indomie, wholesalePrice: 230 })).toBe(230);
    expect(wholesalePriceOf(indomie)).toBe(225);
    expect(wholesalePriceOf({ sellingPrice: 100 })).toBe(null);
    expect(lineName({ productName: 'Indomie', priceTier: 'wholesale' })).toBe('Indomie (wholesale)');
  });
});

describe('pieces, packs and cartons', () => {
  // Rash's Fanta: N500 a bottle, 12 bottles a pack, 4 packs a carton
  const fanta = { unit: 'Bottle', sellingPrice: 500, packName: 'Pack', packSize: 12, cartonName: 'Carton', cartonSize: 4 };
  it('a pack is 12 bottles at the bottle price, a carton is 4 packs', async () => {
    const { cartonPieces, cartonPriceOf, hasCarton } = await import('../src/utils/packs');
    expect(packPriceOf(fanta)).toBe(6000);
    expect(cartonPieces(fanta)).toBe(48);
    expect(cartonPriceOf(fanta)).toBe(24000);
    expect(hasCarton(fanta)).toBe(true);
    expect(hasCarton({ ...fanta, packSize: undefined })).toBe(false);
  });
  it('a lower pack or carton price is a bulk discount; the carton follows the pack', async () => {
    const { cartonPriceOf, perPiece } = await import('../src/utils/packs');
    expect(cartonPriceOf({ ...fanta, packPrice: 5700 })).toBe(22800);
    expect(cartonPriceOf({ ...fanta, packPrice: 5700, cartonPrice: 22000 })).toBe(22000);
    expect(perPiece(5700, 12)).toBe(475);
  });
  it('stock shows cartons, packs and loose bottles', () => {
    expect(stockText(65, fanta)).toBe('65 bottles · 1 carton + 1 pack + 5 bottles');
    expect(stockText(96, fanta)).toBe('96 bottles · 2 cartons');
    expect(stockText(30, fanta)).toBe('30 bottles · 2 packs + 6 bottles');
    expect(splitStock(7, fanta)).toBe('');
  });
  it('cartons, packs and loose bottles add up to bottles', () => {
    expect(toPieces(1, 5, fanta, 2)).toBe(2 * 48 + 12 + 5);
    expect(piecesOf({ quantity: 2, unit: 'carton', packSize: 48 })).toBe(96);
  });
});
