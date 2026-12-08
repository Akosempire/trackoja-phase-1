// add_branch: the owner opens another branch, within the plan's branch limit.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';

type R = Record<string, any>;

function setup(storeLimit: number | null) {
  const w = makeWorld();
  const { owner, store, org } = w.business('Branch Shop', 'Ada');
  const planId = w.id('plan');
  w.run("INSERT INTO product_plans (id, product_id, key, name, store_limit) SELECT ?, id, ?, 'Starter', ? FROM platform_products WHERE key = 'trackoja'", planId, `starter-${planId}`, storeLimit);
  w.run("UPDATE organization_products SET plan_id = ? WHERE org_id = ?", planId, org);
  return { w, owner, store, org };
}

describe('add_branch', () => {
  it('opens a branch with its own settings and the owner in it', async () => {
    const t = setup(3);
    const b = await t.w.rpc<R>(t.owner, 'add_branch', { p_name: 'Ikeja', p_address: '12 Allen Ave' });
    expect(b).toMatchObject({ name: 'Ikeja', org_id: t.org, status: 'active', address: '12 Allen Ave' });
    expect(t.w.get<R>('SELECT count(*) AS n FROM store_settings WHERE store_id = ?', b.id).n).toBe(1);
    expect(t.w.get<R>("SELECT r.name FROM store_members m JOIN roles r ON r.id = m.role_id WHERE m.store_id = ? AND m.user_id = ?", b.id, t.owner).name).toBe('owner');
    await expect(t.w.rpc(t.owner, 'add_branch', { p_name: 'ikeja' })).rejects.toThrow('You already have a branch called ikeja');
  });

  it('stops at the plan limit, and only the owner may add one', async () => {
    const t = setup(1);
    await expect(t.w.rpc(t.owner, 'add_branch', { p_name: 'Lekki' })).rejects.toThrow('Your Starter plan includes 1 branch. Choose a bigger plan in Billing to add another.');
    const u = setup(-1);
    const manager = u.w.staff(u.store, 'manager', 'Musa');
    u.w.run('UPDATE users SET current_org_id = ? WHERE id = ?', u.org, manager);
    await expect(u.w.rpc(manager, 'add_branch', { p_name: 'Lekki' })).rejects.toThrow('Only the business owner can add a branch');
    await expect(u.w.rpc(u.owner, 'add_branch', { p_name: 'Lekki' })).resolves.toMatchObject({ name: 'Lekki' });
  });
});
