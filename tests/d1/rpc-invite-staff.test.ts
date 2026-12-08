// invite_staff_member: records the invitation and emails the person.
import { afterEach, describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { useMailer } from '../../workers/api/src/mail';
import type { Mail } from '../../workers/api/src/auth/brevo';

type R = Record<string, any>;

afterEach(() => useMailer(null));

describe('invite_staff_member', () => {
  it('saves the invitation and sends the email in the house style', async () => {
    const sent: Mail[] = [];
    useMailer(async (m) => { sent.push(m); }, 'https://trackoja.cv');
    const w = makeWorld();
    const { owner, store } = w.business('Mama Put', 'Ada');
    const cashier = w.get<R>("SELECT id FROM roles WHERE name = 'cashier' AND is_system = 1").id;
    const inv = await w.rpc<R>(owner, 'invite_staff_member', { p_store_id: store, p_email: ' Bola@Example.com ', p_role_id: cashier });
    expect(inv).toMatchObject({ store_id: store, invited_email: 'bola@example.com', status: 'invited', emailed: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('bola@example.com');
    expect(sent[0].subject).toBe('Ada invited you to Mama Put on TrackOja');
    expect(sent[0].html).toContain('https://www.trackoja.cv/signup');
    expect(sent[0].text).toContain('as a cashier');
    await expect(w.rpc(owner, 'invite_staff_member', { p_store_id: store, p_email: 'bola@example.com', p_role_id: cashier }))
      .rejects.toThrow('This person already has an invitation');
  });

  it('still saves when email is not set up, and checks who may invite', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const roleOf = (n: string) => w.get<R>('SELECT id FROM roles WHERE name = ? AND is_system = 1', n).id;
    const inv = await w.rpc<R>(owner, 'invite_staff_member', { p_store_id: store, p_email: 'tunde@example.com', p_role_id: roleOf('manager') });
    expect(inv.emailed).toBe(false);
    await expect(w.rpc(owner, 'invite_staff_member', { p_store_id: store, p_email: 'x@example.com', p_role_id: roleOf('owner') }))
      .rejects.toThrow('A branch can only have one owner');
    await expect(w.rpc(owner, 'invite_staff_member', { p_store_id: store, p_email: 'not-an-email', p_role_id: roleOf('cashier') }))
      .rejects.toThrow('Enter a valid email address');
    const cashier = w.staff(store, 'cashier', 'Kemi');
    await expect(w.rpc(cashier, 'invite_staff_member', { p_store_id: store, p_email: 'y@example.com', p_role_id: roleOf('cashier') }))
      .rejects.toThrow('You can’t invite staff to this branch');
  });
});
