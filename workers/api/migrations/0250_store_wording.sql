-- Wording: these two staff rules said "branch"; the app calls it a store
-- (UX_PRINCIPLES.md glossary). Same rules, new words.
DROP TRIGGER IF EXISTS team_member_guard_insert;
CREATE TRIGGER IF NOT EXISTS team_member_guard_insert BEFORE INSERT ON store_members FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
BEGIN
  SELECT RAISE(ABORT, 'You cannot add staff in this store')
  WHERE NOT (EXISTS (SELECT 1 FROM _team_me_perms p WHERE p.store_id = NEW.store_id AND p.name = 'member:invite')
             AND NOT EXISTS (SELECT 1 FROM stores s JOIN _team_locked_orgs l ON l.org_id = s.org_id WHERE s.id = NEW.store_id))
    AND NOT EXISTS (SELECT 1 FROM _team_me_owner o WHERE o.store_id = NEW.store_id);
  SELECT RAISE(ABORT, 'Only the owner can add another owner')
  WHERE EXISTS (SELECT 1 FROM roles r WHERE r.id = NEW.role_id AND r.name = 'owner')
    AND NOT EXISTS (SELECT 1 FROM _team_me_owner o WHERE o.store_id = NEW.store_id);
END;

DROP TRIGGER IF EXISTS team_member_guard_update;
CREATE TRIGGER IF NOT EXISTS team_member_guard_update BEFORE UPDATE ON store_members FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
  AND (NEW.role_id IS NOT OLD.role_id OR NEW.status IS NOT OLD.status OR NEW.user_id IS NOT OLD.user_id OR NEW.store_id IS NOT OLD.store_id)
  AND NOT (NEW.user_id IS (SELECT v FROM _ctx WHERE k = 'uid') AND OLD.status = 'invited' AND NEW.status = 'active' AND NEW.role_id IS OLD.role_id)
BEGIN
  SELECT RAISE(ABORT, 'You cannot change staff in this store')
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
