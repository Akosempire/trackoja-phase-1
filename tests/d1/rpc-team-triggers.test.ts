// Team triggers (migrations/0110_team.sql): staff changes from the app, seat
// limit, self-promotion guards and audit rows. Cases from roles.test.mjs and
// self_promotion.test.mjs.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { runQuery } from '../../workers/api/src/data/query';
import { Tx } from '../../workers/api/src/rpc/kit';

type R = Record<string, any>;
const direct = (w: World, userId: string, spec: R) => runQuery(w.access(userId), spec as never);
const setRole = (w: World, as: string, store: string, user: string, role: string) =>
  direct(w, as, { table: 'store_members', action: 'update', values: { role_id: role }, filters: [{ column: 'store_id', op: 'eq', value: store }, { column: 'user_id', op: 'eq', value: user }], returning: true });

describe('guard_member_change', () => {
  it('nobody raises their own role, managers can\'t touch the owner', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const manager = w.staff(store, 'manager');
    const cashier = w.staff(store, 'cashier');
    await expect(setRole(w, cashier, store, cashier, w.roleId('owner'))).rejects.toThrow('You cannot change staff in this branch');
    await expect(setRole(w, manager, store, cashier, w.roleId('owner'))).rejects.toThrow("Only the owner can change an owner's role");
    await expect(setRole(w, manager, store, owner, w.roleId('cashier'))).rejects.toThrow("Only the owner can change an owner's role");
    await expect(setRole(w, manager, store, manager, w.roleId('cashier'))).rejects.toThrow('You cannot change your own role');
    const r = await setRole(w, manager, store, cashier, w.roleId('inventory_officer'));
    expect((r.data as R[])[0].role_id).toBe(w.roleId('inventory_officer'));
    // the owner may make someone an owner
    await setRole(w, owner, store, cashier, w.roleId('owner'));
    expect(w.get<R>('SELECT role_id FROM store_members WHERE store_id = ? AND user_id = ?', store, cashier).role_id).toBe(w.roleId('owner'));
  });

  it('adding staff from the app needs member:invite; only the owner adds an owner', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const manager = w.staff(store, 'manager');
    const cashier = w.staff(store, 'cashier');
    const kemi = w.user('Kemi');
    const add = (as: string, role: string, extra: R = {}) => direct(w, as, { table: 'store_members', action: 'insert', values: { store_id: store, role_id: role, status: 'invited', invited_email: `x${Math.random()}@a.test`, ...extra } });
    await expect(add(cashier, w.roleId('cashier'))).rejects.toThrow('You cannot add staff in this branch');
    await expect(add(manager, w.roleId('owner'))).rejects.toThrow('Only the owner can add another owner');
    await add(manager, w.roleId('cashier'));
    await add(owner, w.roleId('owner'), { user_id: kemi, status: 'active' });
    expect(w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'STAFF_INVITED' AND store_id = ?", store).n).toBe(1);
  });

  it('accepting your own invitation is allowed', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const kemi = w.user('Kemi');
    const id = w.id('m');
    w.run("INSERT INTO store_members (id, store_id, user_id, role_id, status, invited_by) VALUES (?, ?, ?, ?, 'invited', ?)", id, store, kemi, w.roleId('cashier'), owner);
    await direct(w, kemi, { table: 'store_members', action: 'update', values: { status: 'active' }, filters: [{ column: 'id', op: 'eq', value: id }] });
    expect(w.get<R>('SELECT status FROM store_members WHERE id = ?', id).status).toBe('active');
  });

  it('TrackOja\'s own code is not checked', async () => {
    const w = makeWorld();
    const { store } = w.business();
    const cashier = w.staff(store, 'cashier');
    await new Tx(w.db, cashier).sql('UPDATE store_members SET role_id = ? WHERE user_id = ?', w.roleId('manager'), cashier).run();
    expect(w.get<R>('SELECT role_id FROM store_members WHERE user_id = ?', cashier).role_id).toBe(w.roleId('manager'));
  });
});

describe('enforce_seat_limit', () => {
  it('needs a live plan, and stops at the user limit', async () => {
    const w = makeWorld();
    const { owner, org, store } = w.business();
    const addActive = (u: string) => new Tx(w.db, owner).sql("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", store, u, w.roleId('cashier')).run();
    w.run('UPDATE organization_products SET agreed_user_limit = 2 WHERE org_id = ?', org);
    await addActive(w.user('One'));
    await expect(addActive(w.user('Two'))).rejects.toThrow('Seat limit reached for this plan (2). Upgrade to add more users.');
    w.run('UPDATE organization_products SET agreed_user_limit = -1 WHERE org_id = ?', org);
    await addActive(w.user('Three'));
    // invitations don't take a seat until accepted
    w.run("UPDATE organization_products SET status = 'expired' WHERE org_id = ?", org);
    await new Tx(w.db, owner).sql("INSERT INTO store_members (store_id, role_id, status, invited_email) VALUES (?, ?, 'invited', 'z@a.test')", store, w.roleId('cashier')).run();
    await expect(addActive(w.user('Four'))).rejects.toThrow('This business has no active subscription. Choose a plan before adding users.');
    // sandbox businesses are exempt
    w.run('UPDATE organizations SET is_sandbox = 1 WHERE id = ?', org);
    await addActive(w.user('Five'));
  });

  it('the owner\'s first membership is always allowed', async () => {
    const w = makeWorld();
    const owner = w.user('Ada');
    const r = await w.rpc<R>(owner, 'create_onboarding_business', { p_business_name: 'Ada Stores', p_store_name: 'Main', p_business_category: 'general_retail' });
    expect(w.get<R>('SELECT count(*) AS n FROM store_members WHERE store_id = ?', r.store_id).n).toBe(1);
    // but staff can't join until the plan is on
    const kemi = w.user('Kemi');
    await expect(new Tx(w.db, owner).sql("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", r.store_id, kemi, w.roleId('cashier')).run())
      .rejects.toThrow('This business has no active subscription');
  });
});

describe('guard_user_row and guard_organization_row (self_promotion.test.mjs)', () => {
  it('a user cannot make themselves a platform admin, nor change email or status', async () => {
    const w = makeWorld();
    const { owner, org } = w.business();
    // rules.ts already refuses these columns; the trigger refuses them too
    await expect(direct(w, owner, { table: 'users', action: 'update', values: { is_platform_admin: true }, filters: [{ column: 'id', op: 'eq', value: owner }] })).rejects.toThrow();
    await expect(new Tx(w.db, owner).ctx('direct', '1').sql('UPDATE users SET is_platform_admin = 1 WHERE id = ?', owner).run()).rejects.toThrow('You can only change your name, phone, photo and current business');
    await expect(new Tx(w.db, owner).ctx('direct', '1').sql("UPDATE users SET email = 'boss@trackoja.cv' WHERE id = ?", owner).run()).rejects.toThrow('You can only change your name');
    await direct(w, owner, { table: 'users', action: 'update', values: { first_name: 'Ada', phone: '0803', current_org_id: org }, filters: [{ column: 'id', op: 'eq', value: owner }] });
    expect(w.get<R>('SELECT first_name, is_platform_admin FROM users WHERE id = ?', owner)).toEqual({ first_name: 'Ada', is_platform_admin: 0 });
  });

  it('an owner cannot switch their own billing, sandbox, trial or plan', async () => {
    const w = makeWorld();
    const { owner, org } = w.business();
    for (const set of ["billing_status = 'suspended'", 'is_sandbox = 1', "trial_ends_at = '2099-01-01'", "deletion_due_at = '2099-01-01'"]) {
      await expect(new Tx(w.db, owner).ctx('direct', '1').sql(`UPDATE organizations SET ${set} WHERE id = ?`, org).run()).rejects.toThrow('Billing, plan and ownership can only be changed by TrackOja');
    }
    await direct(w, owner, { table: 'organizations', action: 'update', values: { name: 'Ada Stores Ltd', timezone: 'Africa/Lagos' }, filters: [{ column: 'id', op: 'eq', value: org }] });
    expect(w.get<R>('SELECT name FROM organizations WHERE id = ?', org).name).toBe('Ada Stores Ltd');
    // TrackOja's own code is not blocked
    await new Tx(w.db, owner).sql("UPDATE organizations SET billing_status = 'past_due' WHERE id = ?", org).run();
  });

  it('a business made by the app starts with no billing perks', async () => {
    const w = makeWorld();
    const me = w.user('Me');
    const r = await new Tx(w.db, me).ctx('direct', '1')
      .sql("INSERT INTO organizations (id, name, slug, owner_id, billing_status, is_sandbox) VALUES ('o2', 'Two', 'two', ?, 'active', 1)", me).run();
    expect(r).toHaveLength(1);
    expect(w.get<R>("SELECT billing_status, is_sandbox FROM organizations WHERE id = 'o2'")).toEqual({ billing_status: 'suspended', is_sandbox: 0 });
    // and like any new business it gets the pending plan rows
    expect(w.get<R>("SELECT status, source FROM organization_products WHERE org_id = 'o2'")).toEqual({ status: 'pending', source: 'trial' });
  });
});
