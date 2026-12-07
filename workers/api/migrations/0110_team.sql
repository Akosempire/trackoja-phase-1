-- Team area: businesses, branches, staff and user rows.
-- SQLite forms of the Postgres triggers on organizations, organization_members,
-- stores, store_members, users and store_settings (store_settings and
-- organization_members had none besides the impersonation block, which
-- guardWrite and query.ts handle; updated_at is done in 0004_core.sql).
--
-- Two kinds of write reach these tables:
--   * TrackOja's own code (named calls, Tx): the acting user is in _ctx 'uid'.
--   * Direct writes from the app (query.ts): _ctx 'uid' and _ctx 'direct' = '1'.
-- A write with no acting user at all is a system copy (data import, test
-- setup). The automatic follow-on rows (trial rows, audit rows) and the seat
-- limit only run when someone is acting, so copying existing businesses in
-- doesn't create a second set of them or refuse old staff lists.

-- ---------- helper views (prefixed _team_ so they never clash) ----------

-- _acting_member: the cashier a shared till account is acting as, for every
-- store of the same business
CREATE VIEW IF NOT EXISTS _team_acting AS
  SELECT a.account_id, s2.id AS store_id, a.cashier_id, a.set_at
  FROM till_acting_cashiers a
  JOIN stores s1 ON s1.id = a.store_id
  JOIN stores s2 ON s2.org_id = s1.org_id
  WHERE a.cashier_id <> a.account_id;

-- effective_user_id(store) for the acting user in _ctx
CREATE VIEW IF NOT EXISTS _team_me AS
  SELECT s.id AS store_id,
    COALESCE((SELECT x.cashier_id FROM _team_acting x WHERE x.account_id = c.v AND x.store_id = s.id ORDER BY x.set_at DESC LIMIT 1), c.v) AS me
  FROM stores s JOIN _ctx c ON c.k = 'uid';

-- _member_has_permission(effective_user_id(store), store, name)
CREATE VIEW IF NOT EXISTS _team_me_perms AS
  SELECT m.store_id, p.name
  FROM _team_me m
  JOIN store_members sm ON sm.user_id = m.me AND sm.store_id = m.store_id AND sm.status = 'active'
  JOIN role_permissions rp ON rp.role_id = sm.role_id
  JOIN permissions p ON p.id = rp.permission_id;

-- _effective_is_owner(store)
CREATE VIEW IF NOT EXISTS _team_me_owner AS
  SELECT m.store_id
  FROM _team_me m JOIN stores s ON s.id = m.store_id JOIN organizations o ON o.id = s.org_id
  WHERE o.owner_id = m.me
     OR EXISTS (SELECT 1 FROM _team_me_perms p WHERE p.store_id = m.store_id AND p.name = 'store:delete');

-- (billing.payment_system is JSON text such as '"LIVE"'; a value that is not
-- valid JSON is read as plain text instead of stopping the write.)
-- Businesses whose TrackOja trial ended without payment (user_has_permission is
-- false in their stores): product_entitlement_has_access is false for a
-- started trial
CREATE VIEW IF NOT EXISTS _team_locked_orgs AS
  SELECT op.org_id
  FROM organization_products op JOIN platform_products pp ON pp.id = op.product_id AND pp.key = 'trackoja'
  WHERE op.source = 'trial' AND op.trial_started_at IS NOT NULL
    AND NOT (
      (op.status = 'active' AND (op.expires_at IS NULL OR op.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
      OR (op.status = 'trialing' AND op.trial_ends_at IS NOT NULL
          AND (op.trial_ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
               OR COALESCE((SELECT CASE WHEN json_valid(ps.value) THEN json_extract(ps.value, '$') ELSE ps.value END FROM platform_settings ps WHERE ps.key = 'billing.payment_system'), 'DISABLED') <> 'LIVE'))
    );

-- TrackOja entitlements that count as live for adding staff (enforce_seat_limit),
-- with their user limit (-1 means no limit)
CREATE VIEW IF NOT EXISTS _team_live_entitlements AS
  SELECT op.org_id, NULLIF(op.agreed_user_limit, -1) AS user_limit
  FROM organization_products op JOIN platform_products pp ON pp.id = op.product_id AND pp.key = 'trackoja'
  WHERE (op.status = 'active' AND (op.expires_at IS NULL OR op.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
     OR (op.status = 'trialing' AND op.source = 'trial' AND op.trial_ends_at IS NOT NULL
         AND (op.trial_ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              OR COALESCE((SELECT CASE WHEN json_valid(ps.value) THEN json_extract(ps.value, '$') ELSE ps.value END FROM platform_settings ps WHERE ps.key = 'billing.payment_system'), 'DISABLED') <> 'LIVE'))
     OR (op.status = 'pending' AND op.trial_ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- ---------- organizations ----------

-- handle_new_organization_subscription: a new business starts on Starter, trialing
CREATE TRIGGER IF NOT EXISTS team_org_new_subscription AFTER INSERT ON organizations FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO subscriptions (org_id, plan_id, status, trial_end, current_period_start, current_period_end)
  SELECT NEW.id, sp.id, 'trialing', NEW.trial_ends_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NEW.trial_ends_at
  FROM subscription_plans sp WHERE sp.name = 'Starter' AND sp.status = 'active' LIMIT 1;
END;

-- handle_new_organization_product_entitlement: a pending TrackOja row on the default plan
CREATE TRIGGER IF NOT EXISTS team_org_new_entitlement AFTER INSERT ON organizations FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO organization_products (org_id, product_id, plan_id, status, source, agreed_monthly_price, agreed_annual_price, agreed_user_limit, currency, trial_ends_at, metadata)
  SELECT NEW.id, tp.id, pp.id, 'pending', 'trial', pp.monthly_price, pp.annual_price, pp.user_limit, COALESCE(pp.currency, 'NGN'), NEW.trial_ends_at,
    json_object('auto', 'new_organization', 'product_key', tp.key)
  FROM platform_products tp
  LEFT JOIN product_plans pp ON pp.product_id = tp.id AND pp.is_default = 1 AND pp.status = 'active'
  WHERE tp.key = 'trackoja'
  LIMIT 1;
END;

-- guard_organization_row (insert): a business made straight from the app starts
-- with no billing perks. SQLite can't change NEW, so the row is corrected just
-- after it is written; 'team_guard_off' lets that correction past the update guard.
CREATE TRIGGER IF NOT EXISTS team_org_guard_insert AFTER INSERT ON organizations FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
BEGIN
  INSERT OR REPLACE INTO _ctx (k, v) VALUES ('team_guard_off', '1');
  UPDATE organizations SET billing_status = 'suspended', is_sandbox = 0, trial_ends_at = NULL, subscription_plan_id = NULL,
    deletion_requested_at = NULL, deletion_due_at = NULL, deletion_requested_by = NULL
  WHERE id = NEW.id;
  DELETE FROM _ctx WHERE k = 'team_guard_off';
END;

-- guard_organization_row (update): billing, plan and ownership are TrackOja's to change
CREATE TRIGGER IF NOT EXISTS team_org_guard_update BEFORE UPDATE ON organizations FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
  AND (SELECT v FROM _ctx WHERE k = 'team_guard_off') IS NULL
  AND (NEW.id IS NOT OLD.id
    OR NEW.owner_id IS NOT OLD.owner_id
    OR NEW.billing_status IS NOT OLD.billing_status
    OR NEW.is_sandbox IS NOT OLD.is_sandbox
    OR NEW.trial_ends_at IS NOT OLD.trial_ends_at
    OR NEW.subscription_plan_id IS NOT OLD.subscription_plan_id
    OR NEW.deletion_requested_at IS NOT OLD.deletion_requested_at
    OR NEW.deletion_due_at IS NOT OLD.deletion_due_at
    OR NEW.deletion_requested_by IS NOT OLD.deletion_requested_by
    OR NEW.created_at IS NOT OLD.created_at)
BEGIN
  SELECT RAISE(ABORT, 'Billing, plan and ownership can only be changed by TrackOja');
END;

-- ---------- stores ----------

-- handle_store_created_audit
CREATE TRIGGER IF NOT EXISTS team_store_created_audit AFTER INSERT ON stores FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name)
  VALUES (NEW.created_by, NEW.org_id, NEW.id, 'STORE_CREATED', 'store', NEW.id, NEW.name);
END;

-- ---------- store_members ----------

-- enforce_seat_limit: staff can only be added while the business has a live
-- TrackOja plan, and not past the plan's user limit. The owner's first
-- membership is always allowed.
CREATE TRIGGER IF NOT EXISTS team_member_seat_limit BEFORE INSERT ON store_members FOR EACH ROW
WHEN NEW.status = 'active' AND NEW.user_id IS NOT NULL AND (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'This business has no active subscription. Choose a plan before adding users.')
  FROM stores s JOIN organizations o ON o.id = s.org_id
  WHERE s.id = NEW.store_id AND o.is_sandbox = 0
    AND NOT (o.owner_id = NEW.user_id AND NOT EXISTS (
      SELECT 1 FROM store_members sm JOIN stores s2 ON s2.id = sm.store_id
      WHERE s2.org_id = o.id AND sm.user_id = NEW.user_id AND sm.status = 'active'))
    AND NOT EXISTS (SELECT 1 FROM _team_live_entitlements e WHERE e.org_id = o.id);

  SELECT RAISE(ABORT, 'Seat limit reached for this plan (' || x.lim || '). Upgrade to add more users.')
  FROM (
    SELECT o.id AS org_id, (SELECT MAX(e.user_limit) FROM _team_live_entitlements e WHERE e.org_id = o.id) AS lim
    FROM stores s JOIN organizations o ON o.id = s.org_id
    WHERE s.id = NEW.store_id AND o.is_sandbox = 0
      AND NOT (o.owner_id = NEW.user_id AND NOT EXISTS (
        SELECT 1 FROM store_members sm JOIN stores s2 ON s2.id = sm.store_id
        WHERE s2.org_id = o.id AND sm.user_id = NEW.user_id AND sm.status = 'active'))
  ) x
  WHERE x.lim IS NOT NULL
    AND (SELECT COUNT(DISTINCT sm.user_id) FROM store_members sm JOIN stores s3 ON s3.id = sm.store_id
         WHERE s3.org_id = x.org_id AND sm.status = 'active' AND sm.user_id IS NOT NULL AND sm.user_id <> NEW.user_id) + 1 > x.lim;
END;

-- guard_member_change (insert, straight from the app only)
CREATE TRIGGER IF NOT EXISTS team_member_guard_insert BEFORE INSERT ON store_members FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
BEGIN
  SELECT RAISE(ABORT, 'You cannot add staff in this branch')
  WHERE NOT (EXISTS (SELECT 1 FROM _team_me_perms p WHERE p.store_id = NEW.store_id AND p.name = 'member:invite')
             AND NOT EXISTS (SELECT 1 FROM stores s JOIN _team_locked_orgs l ON l.org_id = s.org_id WHERE s.id = NEW.store_id))
    AND NOT EXISTS (SELECT 1 FROM _team_me_owner o WHERE o.store_id = NEW.store_id);
  SELECT RAISE(ABORT, 'Only the owner can add another owner')
  WHERE EXISTS (SELECT 1 FROM roles r WHERE r.id = NEW.role_id AND r.name = 'owner')
    AND NOT EXISTS (SELECT 1 FROM _team_me_owner o WHERE o.store_id = NEW.store_id);
END;

-- guard_member_change (update, straight from the app only). Accepting your own
-- invitation is the one change you make to yourself.
CREATE TRIGGER IF NOT EXISTS team_member_guard_update BEFORE UPDATE ON store_members FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
  AND (NEW.role_id IS NOT OLD.role_id OR NEW.status IS NOT OLD.status OR NEW.user_id IS NOT OLD.user_id OR NEW.store_id IS NOT OLD.store_id)
  AND NOT (NEW.user_id IS (SELECT v FROM _ctx WHERE k = 'uid') AND OLD.status = 'invited' AND NEW.status = 'active' AND NEW.role_id IS OLD.role_id)
BEGIN
  SELECT RAISE(ABORT, 'You cannot change staff in this branch')
  WHERE NOT (EXISTS (SELECT 1 FROM _team_me_perms p WHERE p.store_id = NEW.store_id AND p.name = 'member:manage')
             AND NOT EXISTS (SELECT 1 FROM stores s JOIN _team_locked_orgs l ON l.org_id = s.org_id WHERE s.id = NEW.store_id))
    AND NOT EXISTS (SELECT 1 FROM _team_me_owner o WHERE o.store_id = NEW.store_id);
  SELECT RAISE(ABORT, 'You cannot change your own role')
  WHERE OLD.user_id IS (SELECT m.me FROM _team_me m WHERE m.store_id = NEW.store_id)
    AND NEW.role_id IS NOT OLD.role_id;
  SELECT RAISE(ABORT, 'Only the owner can change an owner''s role')
  WHERE EXISTS (SELECT 1 FROM roles r WHERE r.id IN (OLD.role_id, NEW.role_id) AND r.name = 'owner')
    AND NOT EXISTS (SELECT 1 FROM _team_me_owner o WHERE o.store_id = NEW.store_id);
END;

-- handle_staff_invited_audit
CREATE TRIGGER IF NOT EXISTS team_member_invited_audit AFTER INSERT ON store_members FOR EACH ROW
WHEN NEW.status = 'invited' AND (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.invited_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'STAFF_INVITED', 'store_member', NEW.id, NEW.invited_email,
    json_object('role_id', NEW.role_id));
END;

-- handle_staff_accepted_audit
CREATE TRIGGER IF NOT EXISTS team_member_accepted_audit AFTER UPDATE ON store_members FOR EACH ROW
WHEN OLD.status = 'invited' AND NEW.status = 'active' AND (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name)
  VALUES (NEW.user_id, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'STAFF_ACCEPTED', 'store_member', NEW.id,
    (SELECT name FROM stores WHERE id = NEW.store_id));
END;

-- ---------- users ----------

-- handle_store_switched_audit
CREATE TRIGGER IF NOT EXISTS team_user_store_switched_audit AFTER UPDATE OF current_store_id ON users FOR EACH ROW
WHEN OLD.current_store_id IS NOT NEW.current_store_id AND OLD.current_store_id IS NOT NULL AND NEW.current_org_id IS NOT NULL
  AND (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, changes)
  VALUES (NEW.id, NEW.current_org_id, (SELECT id FROM stores WHERE id = NEW.current_store_id), 'STORE_SWITCHED', 'store', NEW.current_store_id,
    json_object('from_store_id', OLD.current_store_id, 'to_store_id', NEW.current_store_id));
END;

-- guard_user_row (insert): a profile made straight from the app gets no perks
CREATE TRIGGER IF NOT EXISTS team_user_guard_insert AFTER INSERT ON users FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
BEGIN
  INSERT OR REPLACE INTO _ctx (k, v) VALUES ('team_guard_off', '1');
  UPDATE users SET is_platform_admin = 0, is_platform_super_admin = 0, status = 'active', email_verified_at = NULL WHERE id = NEW.id;
  DELETE FROM _ctx WHERE k = 'team_guard_off';
END;

-- guard_user_row (update): only name, phone, photo and current business
CREATE TRIGGER IF NOT EXISTS team_user_guard_update BEFORE UPDATE ON users FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
  AND (SELECT v FROM _ctx WHERE k = 'team_guard_off') IS NULL
  AND (NEW.id IS NOT OLD.id
    OR NEW.email IS NOT OLD.email
    OR NEW.status IS NOT OLD.status
    OR NEW.email_verified_at IS NOT OLD.email_verified_at
    OR NEW.is_platform_admin IS NOT OLD.is_platform_admin
    OR NEW.is_platform_super_admin IS NOT OLD.is_platform_super_admin
    OR NEW.created_at IS NOT OLD.created_at)
BEGIN
  SELECT RAISE(ABORT, 'You can only change your name, phone, photo and current business');
END;
