// Named calls for devices, POS payments (Moniepoint, OPay) and Usetally,
// rewritten from the Postgres functions. See kit.ts.
// The work lives in rpc/devices/*; the SQLite triggers (device and payment
// audit rows, the Moniepoint reversal guard, the Usetally outbox) are in
// migrations/0150_devices.sql.
//
// Two lists:
//   rpcs        what the app (or a server function acting as the signed-in
//               person) may call through /rest/v1/rpc.
//   serviceRpcs what only TrackOja's own server code may call (Postgres: the
//               service role). Call these straight from Worker code with an
//               Access for no user, e.g. serviceRpcs.usetally_claim_outbox(new
//               Access(db, null), {...}); never route them from the app.
// Every service call is also listed in rpcs, refusing with the error Postgres
// gave the app: 'Service role required' for those that checked auth.role(),
// and 'permission denied for function ...' for those it could not run at all.
import type { RpcHandler } from '../data/rpc';
import { endDeviceSession, handleOpayWebhook, platformMoniepointHealth, recordDeviceTransaction, setDefaultMoniepointTerminal, startDeviceSession, updateDeviceTransactionStatus } from './devices/terminals';
import {
  abandonPaymentAttempt, claimPosPaymentSend, claimPosStatusCheck, createPendingPosSale, createPosPaymentAttempt, recordPosReconciliationError,
  recordPosSendResult, recordPosStatusUnavailable, settlePosPaymentAttempt,
} from './devices/pos';
import {
  getUsetallyLinkStatus, usetallyApplyStock, usetallyClaimOutbox, usetallyRecordOutboxResult, usetallyRetryFailed, usetallyRevokeLink, usetallySalePayload, usetallySaveLink,
} from './devices/usetally';
import { notGranted, serviceOnly } from './devices/common';

export const serviceRpcs: Record<string, RpcHandler> = {
  claim_pos_payment_send: claimPosPaymentSend,
  claim_pos_status_check: claimPosStatusCheck,
  record_pos_send_result: recordPosSendResult,
  record_pos_status_unavailable: recordPosStatusUnavailable,
  record_pos_reconciliation_error: recordPosReconciliationError,
  settle_pos_payment_attempt: settlePosPaymentAttempt,
  abandon_payment_attempt: abandonPaymentAttempt,
  handle_opay_webhook: handleOpayWebhook,
  usetally_apply_stock: usetallyApplyStock,
  usetally_claim_outbox: usetallyClaimOutbox,
  usetally_record_outbox_result: usetallyRecordOutboxResult,
  usetally_retry_failed: usetallyRetryFailed,
  usetally_revoke_link: usetallyRevokeLink,
  usetally_save_link: usetallySaveLink,
  usetally_sale_payload: usetallySalePayload,
};

/** These checked auth.role() = 'service_role' themselves; the rest had no grant for app users */
const CHECKED_ROLE = new Set(['claim_pos_payment_send', 'claim_pos_status_check', 'record_pos_send_result', 'record_pos_status_unavailable', 'record_pos_reconciliation_error', 'settle_pos_payment_attempt']);

export const rpcs: Record<string, RpcHandler> = {
  ...Object.fromEntries(Object.keys(serviceRpcs).map((name) => [name, CHECKED_ROLE.has(name) ? serviceOnly : notGranted(name)])),
  record_device_transaction: recordDeviceTransaction,
  update_device_transaction_status: updateDeviceTransactionStatus,
  start_device_session: startDeviceSession,
  end_device_session: endDeviceSession,
  set_default_moniepoint_terminal: setDefaultMoniepointTerminal,
  platform_moniepoint_health: platformMoniepointHealth,
  get_usetally_link_status: getUsetallyLinkStatus,
  create_pending_pos_sale: createPendingPosSale,
  create_pos_payment_attempt: createPosPaymentAttempt,
};
