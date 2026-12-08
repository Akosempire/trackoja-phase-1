// Branch settings the owner or a manager switches: set_discount_limit,
// set_auto_print_receipt, set_daily_email and get_daily_email.
// store_settings has no Postgres triggers of its own besides updated_at
// (0004_core.sql) and the support-session block (store_settings is not one of
// the tables that block covers).
import { Access, Tx, nowIso, num, one, str, type Args } from '../kit';
import { fail } from './session';

/** A boolean argument, or `fallback` when it is null or missing */
function flag(args: Args, key: string, fallback: boolean): boolean {
  const v = args[key];
  if (v == null) return fallback;
  return v === true || v === 'true' || v === 1 || v === 't';
}

async function requireStoreUpdate(a: Access, storeId: string | null) {
  if (!(await a.can(storeId, 'store:update'))) throw fail('Only an owner or manager can change this');
}

// ---------- set_discount_limit ----------
export async function setDiscountLimit(a: Access, args: Args): Promise<null> {
  const storeId = str(args, 'p_store_id');
  await requireStoreUpdate(a, storeId);
  const percent = num(args, 'p_percent');
  if (percent != null && (percent < 0 || percent > 100)) throw fail('Enter a percentage from 0 to 100');
  await new Tx(a.db, a.userId).sql(`INSERT INTO store_settings (store_id, discount_limit_percent) VALUES (?, ?)
    ON CONFLICT (store_id) DO UPDATE SET discount_limit_percent = excluded.discount_limit_percent, updated_at = ?`, storeId, percent, nowIso()).run();
  return null;
}

// ---------- set_bank_details ----------
/** The shop's bank account for reminders and receipts: all three parts, or none to remove it */
export async function setBankDetails(a: Access, args: Args): Promise<null> {
  const storeId = str(args, 'p_store_id');
  await requireStoreUpdate(a, storeId);
  const clean = (v: string | null) => (v ?? '').trim() || null;
  const bank = clean(str(args, 'p_bank_name'));
  const number = (str(args, 'p_account_number') ?? '').replace(/\D/g, '') || null;
  const name = clean(str(args, 'p_account_name'));
  if ((bank == null) !== (number == null) || (bank == null) !== (name == null)) throw fail('Enter the bank, the account number and the account name');
  if (number != null && number.length !== 10) throw fail('An account number has 10 digits');
  if ((bank ?? '').length > 60 || (name ?? '').length > 100) throw fail('That name is too long');
  await new Tx(a.db, a.userId).sql(`INSERT INTO store_settings (store_id, bank_name, bank_account_number, bank_account_name) VALUES (?, ?, ?, ?)
    ON CONFLICT (store_id) DO UPDATE SET bank_name = excluded.bank_name, bank_account_number = excluded.bank_account_number,
      bank_account_name = excluded.bank_account_name, updated_at = ?`, storeId, bank, number, name, nowIso()).run();
  return null;
}

// ---------- set_auto_print_receipt ----------
export async function setAutoPrintReceipt(a: Access, args: Args): Promise<boolean> {
  const storeId = str(args, 'p_store_id');
  await requireStoreUpdate(a, storeId);
  const on = flag(args, 'p_on', false);
  await new Tx(a.db, a.userId).sql(`INSERT INTO store_settings (store_id, auto_print_receipt) VALUES (?, ?)
    ON CONFLICT (store_id) DO UPDATE SET auto_print_receipt = excluded.auto_print_receipt`, storeId, on ? 1 : 0).run();
  return on;
}

// ---------- set_daily_email ----------
export async function setDailyEmail(a: Access, args: Args): Promise<boolean> {
  const storeId = str(args, 'p_store_id');
  await requireStoreUpdate(a, storeId);
  const on = flag(args, 'p_on', true);
  await new Tx(a.db, a.userId).sql(`INSERT INTO store_settings (store_id, daily_email) VALUES (?, ?)
    ON CONFLICT (store_id) DO UPDATE SET daily_email = excluded.daily_email, updated_at = ?`, storeId, on ? 1 : 0, nowIso()).run();
  return on;
}

// ---------- get_daily_email ----------
// null for someone who is not an active member of the branch, as in Postgres
export async function getDailyEmail(a: Access, args: Args): Promise<boolean | null> {
  const storeId = str(args, 'p_store_id');
  if (!a.userId || !storeId) return null;
  const member = await one(a.db, "SELECT 1 AS ok FROM store_members WHERE store_id = ? AND user_id = ? AND status = 'active'", [storeId, a.userId]);
  if (!member) return null;
  const r = await one<{ daily_email: number | null }>(a.db, 'SELECT daily_email FROM store_settings WHERE store_id = ?', [storeId]);
  return r?.daily_email == null ? true : Boolean(r.daily_email);
}
