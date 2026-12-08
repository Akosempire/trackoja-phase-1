// Named calls for tills, customer credit and loyalty, and the branch settings
// switches, rewritten from the Postgres functions. See kit.ts.
// The work lives in rpc/tills/*; the SQLite triggers for customers and their
// credit and loyalty ledgers are in migrations/0120_tills.sql.
import type { RpcHandler } from '../data/rpc';
import { tillCashMove, tillClose, tillCurrent, tillHistory, tillOpen, tillReport, tillSetRequired } from './tills/session';
import { adjustCustomerCredit, adjustCustomerLoyalty, getCustomerBalancesSummary, logCreditReminder } from './tills/customers';
import { getDailyEmail, setAutoPrintReceipt, setBankDetails, setDailyEmail, setDiscountLimit } from './tills/settings';

// for other areas (daily email, reports) that add up a till the same way
export { tillNumbers } from './tills/session';

export const rpcs: Record<string, RpcHandler> = {
  till_open: tillOpen,
  till_close: tillClose,
  till_current: tillCurrent,
  till_history: tillHistory,
  till_report: tillReport,
  till_cash_move: tillCashMove,
  till_set_required: tillSetRequired,
  adjust_customer_credit: adjustCustomerCredit,
  adjust_customer_loyalty: adjustCustomerLoyalty,
  get_customer_balances_summary: getCustomerBalancesSummary,
  log_credit_reminder: logCreditReminder,
  set_discount_limit: setDiscountLimit,
  set_bank_details: setBankDetails,
  set_auto_print_receipt: setAutoPrintReceipt,
  set_daily_email: setDailyEmail,
  get_daily_email: getDailyEmail,
};
