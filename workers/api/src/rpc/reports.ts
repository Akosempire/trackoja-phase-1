// Named calls for the reports area (sales reports, expenses, tailoring jobs and
// the daily email), rewritten from the Postgres functions. See kit.ts.
// The work lives in rpc/reports/*. These tables had no triggers of their own in
// Postgres beyond updated_at (0004_core.sql) and the support-session write
// block (guardWrite); migrations/0160_reports.sql holds the indexes the
// reports lean on.
//
// Two lists:
//   rpcs        what the app may call through /rest/v1/rpc.
//   serviceRpcs what only TrackOja's own server code may call (Postgres: the
//               service role), e.g. the daily email cron:
//               serviceRpcs.daily_digest_data(new Access(db, null), { p_day: null }).
// The service calls are also listed in rpcs, refusing app users with the error
// Postgres gave them (they had no EXECUTE grant).
import type { RpcHandler } from '../data/rpc';
import { RpcError } from './kit';
import { getSalesByPaymentMethod, getSalesProfitSummary, getSalesSummary, getTopProducts } from './reports/sales';
import { createExpense, deleteExpense, expenseSummary, listExpenses } from './reports/expenses';
import { createTailoringJob, listTailoringJobs, recordJobPayment, scheduleFitting, tailoringJobSummary, updateJobStatus } from './reports/tailoring';
import { dailyDigestData, recordDigestSent } from './reports/digest';

export const serviceRpcs: Record<string, RpcHandler> = {
  daily_digest_data: dailyDigestData,
  record_digest_sent: recordDigestSent,
};

/** No EXECUTE grant for app users; a caller marked as the service role is let through */
function serviceOnly(name: string, handler: RpcHandler): RpcHandler {
  return async (a, args) => {
    if ((a as unknown as { service?: boolean }).service === true) return handler(a, args);
    throw new RpcError(`permission denied for function ${name}`, 403, '42501');
  };
}

export const rpcs: Record<string, RpcHandler> = {
  get_sales_summary: getSalesSummary,
  get_sales_by_payment_method: getSalesByPaymentMethod,
  get_top_products: getTopProducts,
  get_sales_profit_summary: getSalesProfitSummary,
  create_expense: createExpense,
  delete_expense: deleteExpense,
  list_expenses: listExpenses,
  expense_summary: expenseSummary,
  create_tailoring_job: createTailoringJob,
  update_job_status: updateJobStatus,
  record_job_payment: recordJobPayment,
  schedule_fitting: scheduleFitting,
  list_tailoring_jobs: listTailoringJobs,
  tailoring_job_summary: tailoringJobSummary,
  ...Object.fromEntries(Object.entries(serviceRpcs).map(([name, h]) => [name, serviceOnly(name, h)])),
};
