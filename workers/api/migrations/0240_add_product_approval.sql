-- A manager or the owner can approve a cashier adding a product at the
-- register ('add_product'). SQLite can't change a CHECK in place, so the
-- approvals table is rebuilt with the new action allowed; rows are kept.

CREATE TABLE "manager_approvals_new" (
  "id" TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
  "store_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "acting_user_id" TEXT,
  "approver_id" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "context" TEXT NOT NULL DEFAULT '{}',
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  "expires_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+120 seconds')),
  "used_at" TEXT,
  "used_for" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "manager_approvals_account_id_fkey" FOREIGN KEY (account_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT "manager_approvals_acting_user_id_fkey" FOREIGN KEY (acting_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "manager_approvals_approver_id_fkey" FOREIGN KEY (approver_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT "manager_approvals_store_id_fkey" FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT "manager_approvals_action_check" CHECK ((action IN ('void', 'refund', 'discount', 'price_override', 'remove_after_payment', 'open_drawer', 'exit_register', 'wholesale', 'add_product')))
);

INSERT INTO "manager_approvals_new" (id, store_id, account_id, acting_user_id, approver_id, action, context, created_at, expires_at, used_at, used_for)
  SELECT id, store_id, account_id, acting_user_id, approver_id, action, context, created_at, expires_at, used_at, used_for FROM "manager_approvals";

DROP TABLE "manager_approvals";
ALTER TABLE "manager_approvals_new" RENAME TO "manager_approvals";

CREATE INDEX IF NOT EXISTS "manager_approvals_open" ON "manager_approvals" (store_id, account_id, action, created_at DESC) WHERE (used_at IS NULL);
