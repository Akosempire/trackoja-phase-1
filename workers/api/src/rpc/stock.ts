// Named calls for stock, rewritten from the Postgres functions. See kit.ts.
// The work lives in rpc/stock/*. The tables this area owns (purchases,
// suppliers, stock counts and transfers) had no Postgres triggers beyond
// handle_updated_at and block_writes_while_impersonating, which 0004_core.sql
// and the Worker cover; see migrations/0130_stock.sql.
import type { RpcHandler } from '../data/rpc';
import { adjustStockLot, applyInventoryMovement, getInventoryValuation, getStockLotCosts, receiveStockLot, sweepExpiredLots } from './stock/lots';
import { applyStockCount, cancelStockCount, getStockCountCosts, setStockCountLine } from './stock/counts';
import { cancelStockTransfer, receiveStockTransfer } from './stock/transfers';
import { ensureProductBarcodes, saveProductVariants } from './stock/variants';
import { createSupplier, listSuppliers, recordSupplierPayment } from './stock/suppliers';

// for other areas that move stock through the ledger the same way
export { moveStock, hashtext } from './stock/common';
export type { Move } from './stock/common';

export const rpcs: Record<string, RpcHandler> = {
  receive_stock_lot: receiveStockLot,
  adjust_stock_lot: adjustStockLot,
  sweep_expired_lots: sweepExpiredLots,
  get_stock_lot_costs: getStockLotCosts,
  apply_inventory_movement: applyInventoryMovement,
  apply_stock_count: applyStockCount,
  set_stock_count_line: setStockCountLine,
  cancel_stock_count: cancelStockCount,
  get_stock_count_costs: getStockCountCosts,
  receive_stock_transfer: receiveStockTransfer,
  cancel_stock_transfer: cancelStockTransfer,
  save_product_variants: saveProductVariants,
  ensure_product_barcodes: ensureProductBarcodes,
  create_supplier: createSupplier,
  list_suppliers: listSuppliers,
  record_supplier_payment: recordSupplierPayment,
  get_inventory_valuation: getInventoryValuation,
};
