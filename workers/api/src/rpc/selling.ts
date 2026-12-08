// Named calls for selling, rewritten from the Postgres functions. See kit.ts.
// The work lives in rpc/selling/*; the SQLite triggers the selling tables need
// (stock movement actor, audit rows, variant stock, till tagging, price guard)
// are in migrations/0100_selling.sql.
import type { RpcHandler } from '../data/rpc';
import { allocateLotsForSale, createSale } from './selling/sale';
import { processRefund, processRefundWithPin, voidSale, voidSaleWithPin } from './selling/reverse';
import { clearCashier, clearStaffPin, currentCashier, identifyCashier, requestManagerOverride, setStaffPin, staffPinStatus } from './selling/cashier';
import { quickAddProduct } from './selling/quickAdd';
import { getProductCosts, listPendingSalePayments, listRecentRefunds, saleCashierName, setProductFavourite, verifySalePayment } from './selling/misc';

// for other areas that move stock or take lot stock the way selling does
export { addMovement, allocateLots, consumeApproval, recordApproval, pinMatch, pinWrong, personName } from './selling/common';
export type { Movement } from './selling/common';

export const rpcs: Record<string, RpcHandler> = {
  create_sale: createSale,
  allocate_lots_for_sale: allocateLotsForSale,
  void_sale: voidSale,
  void_sale_with_pin: voidSaleWithPin,
  process_refund: processRefund,
  process_refund_with_pin: processRefundWithPin,
  verify_sale_payment: verifySalePayment,
  list_pending_sale_payments: listPendingSalePayments,
  list_recent_refunds: listRecentRefunds,
  sale_cashier_name: saleCashierName,
  request_manager_override: requestManagerOverride,
  quick_add_product: quickAddProduct,
  set_staff_pin: setStaffPin,
  clear_staff_pin: clearStaffPin,
  staff_pin_status: staffPinStatus,
  identify_cashier: identifyCashier,
  current_cashier: currentCashier,
  clear_cashier: clearCashier,
  set_product_favourite: setProductFavourite,
  get_product_costs: getProductCosts,
};
