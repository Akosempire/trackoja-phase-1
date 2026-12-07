// Devices on D1: sessions, device transactions, the default Moniepoint
// terminal, the platform's Moniepoint health numbers, the OPay webhook, and the
// device audit triggers in migrations/0150_devices.sql.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { serviceRpcs } from '../../workers/api/src/rpc/devices';

type R = Record<string, any>;

function addDevice(w: World, store: string, by: string, d: { name?: string; type?: string; provider?: string | null; serial?: string | null; status?: string } = {}) {
  const id = w.id('device');
  w.run('INSERT INTO devices (id, store_id, name, type, provider, serial_number, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, store, d.name ?? 'Front till terminal', d.type ?? 'payment_terminal', d.provider === undefined ? 'moniepoint' : d.provider,
    d.serial === undefined ? `SN-${id}` : d.serial, d.status ?? 'active', by);
  return id;
}

function setup() {
  const w = makeWorld();
  const biz = w.business('Device Shop', 'Ada');
  const cashier = w.staff(biz.store, 'cashier', 'Bayo');
  const manager = w.staff(biz.store, 'manager', 'Kemi');
  const stockist = w.staff(biz.store, 'inventory_officer', 'Tolu');
  const outsider = w.business('Other Shop', 'Chi').owner;
  const device = addDevice(w, biz.store, biz.owner);
  return { w, ...biz, cashier, manager, stockist, outsider, device };
}

describe('device audit triggers', () => {
  it('registering a device and changing its status write audit rows', () => {
    const t = setup();
    const reg = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'DEVICE_REGISTERED' AND resource_id = ?", t.device);
    expect(reg).toMatchObject({ actor_id: t.owner, org_id: t.org, store_id: t.store, resource_type: 'device', resource_name: 'Front till terminal' });
    expect(JSON.parse(reg.details)).toMatchObject({ id: t.device, type: 'payment_terminal', provider: 'moniepoint', status: 'active', metadata: {}, is_default_payment_terminal: false });
    t.w.run("INSERT INTO _ctx (k, v) VALUES ('uid', ?)", t.manager);
    t.w.run("UPDATE devices SET status = 'maintenance' WHERE id = ?", t.device);
    t.w.run("UPDATE devices SET name = 'Renamed' WHERE id = ?", t.device);
    t.w.run('DELETE FROM _ctx');
    const changes = t.w.rows<R>("SELECT * FROM audit_logs WHERE action = 'DEVICE_STATUS_CHANGED'");
    expect(changes).toHaveLength(1);
    expect(changes[0].actor_id).toBe(t.manager);
    expect(JSON.parse(changes[0].changes)).toEqual({ before: 'active', after: 'maintenance' });
  });
});

describe('start_device_session and end_device_session', () => {
  it('a cashier starts a 24-hour session and ends it; the device is marked seen', async () => {
    const t = setup();
    const s = await t.w.rpc<R>(t.cashier, 'start_device_session', { p_device_id: t.device });
    expect(s).toMatchObject({ device_id: t.device, store_id: t.store, user_id: t.cashier, status: 'active', ended_at: null, metadata: {} });
    expect(Date.parse(s.expires_at) - Date.parse(s.started_at)).toBe(86_400_000);
    expect(t.w.get<R>('SELECT last_seen_at FROM devices WHERE id = ?', t.device).last_seen_at).not.toBeNull();
    const ended = await t.w.rpc<R>(t.cashier, 'end_device_session', { p_session_id: s.id });
    expect(ended).toMatchObject({ id: s.id, status: 'ended' });
    expect(ended.ended_at).not.toBeNull();
    await expect(t.w.rpc(t.cashier, 'end_device_session', { p_session_id: s.id })).rejects.toThrow('Session is not active');
  });

  it('checks who may start and end sessions', async () => {
    const t = setup();
    await expect(t.w.rpc(null, 'start_device_session', { p_device_id: t.device })).rejects.toThrow('Authentication required');
    await expect(t.w.rpc(t.cashier, 'start_device_session', { p_device_id: 'nope' })).rejects.toThrow('Device not found');
    await expect(t.w.rpc(t.stockist, 'start_device_session', { p_device_id: t.device })).rejects.toThrow('Permission denied: devices:view required');
    await expect(t.w.rpc(t.outsider, 'start_device_session', { p_device_id: t.device })).rejects.toThrow('Permission denied: devices:view required');
    const old = addDevice(t.w, t.store, t.owner, { status: 'decommissioned', serial: null });
    await expect(t.w.rpc(t.cashier, 'start_device_session', { p_device_id: old })).rejects.toThrow('Cannot start a session on a decommissioned device');

    const s = await t.w.rpc<R>(t.cashier, 'start_device_session', { p_device_id: t.device });
    const other = t.w.staff(t.store, 'cashier', 'Ngozi');
    await expect(t.w.rpc(null, 'end_device_session', { p_session_id: s.id })).rejects.toThrow('Authentication required');
    await expect(t.w.rpc(t.cashier, 'end_device_session', { p_session_id: 'nope' })).rejects.toThrow('Session not found');
    await expect(t.w.rpc(other, 'end_device_session', { p_session_id: s.id })).rejects.toThrow('Permission denied: must be the session owner or hold devices:manage');
    // a manager may end anyone's session
    expect((await t.w.rpc<R>(t.manager, 'end_device_session', { p_session_id: s.id })).status).toBe('ended');
  });

  it('a read-only support session cannot start one', async () => {
    const t = setup();
    t.w.run("INSERT INTO impersonation_sessions (admin_user_id, target_user_id, target_org_id, status, expires_at, reason) VALUES (?, ?, ?, 'active', ?, 'help')", t.cashier, t.owner, t.org, '2999-01-01T00:00:00.000Z');
    await expect(t.w.rpc(t.cashier, 'start_device_session', { p_device_id: t.device })).rejects.toThrow('Impersonation is read-only');
  });
});

describe('record_device_transaction and update_device_transaction_status', () => {
  it('records a payment request with defaults, audits it, then settles it once', async () => {
    const t = setup();
    const s = await t.w.rpc<R>(t.cashier, 'start_device_session', { p_device_id: t.device });
    const tr = await t.w.rpc<R>(t.cashier, 'record_device_transaction', {
      p_device_id: t.device, p_transaction_type: 'payment_request', p_amount: 4500, p_currency: null, p_session_id: s.id, p_external_ref: 'OP-1', p_metadata: null,
    });
    expect(tr).toMatchObject({ device_id: t.device, store_id: t.store, session_id: s.id, transaction_type: 'payment_request', amount: 4500, currency: 'NGN',
      status: 'pending', external_ref: 'OP-1', metadata: {}, created_by: t.cashier, completed_at: null });
    const audit = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'DEVICE_TRANSACTION_RECORDED'");
    expect(audit).toMatchObject({ actor_id: t.cashier, resource_id: tr.id, resource_name: 'Front till terminal' });
    expect(JSON.parse(audit.changes)).toEqual({ transaction_type: 'payment_request', amount: 4500, status: 'pending' });
    expect(JSON.parse(audit.details)).toEqual({ device_id: t.device, sale_id: null });

    const done = await t.w.rpc<R>(t.cashier, 'update_device_transaction_status', { p_transaction_id: tr.id, p_status: 'success', p_metadata: { rrn: '123' } });
    expect(done).toMatchObject({ status: 'success', external_ref: 'OP-1', metadata: { rrn: '123' } });
    expect(done.completed_at).not.toBeNull();
    const changed = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'DEVICE_TRANSACTION_STATUS_CHANGED'");
    expect(changed.actor_id).toBe(t.cashier);
    expect(JSON.parse(changed.changes)).toEqual({ before: 'pending', after: 'success' });
    await expect(t.w.rpc(t.cashier, 'update_device_transaction_status', { p_transaction_id: tr.id, p_status: 'failed' })).rejects.toThrow('Only pending transactions can be updated');
  });

  it('refuses bad input and people without devices:view', async () => {
    const t = setup();
    const args = { p_device_id: t.device, p_transaction_type: 'refund' };
    await expect(t.w.rpc(null, 'record_device_transaction', args)).rejects.toThrow('Authentication required');
    await expect(t.w.rpc(t.cashier, 'record_device_transaction', { ...args, p_device_id: 'nope' })).rejects.toThrow('Device not found');
    await expect(t.w.rpc(t.stockist, 'record_device_transaction', args)).rejects.toThrow('Permission denied: devices:view required');
    await expect(t.w.rpc(t.cashier, 'record_device_transaction', { ...args, p_transaction_type: 'tip' })).rejects.toThrow('Invalid transaction type: tip');
    const otherDevice = addDevice(t.w, t.store, t.owner, { type: 'printer', provider: null, serial: null });
    const s = await t.w.rpc<R>(t.cashier, 'start_device_session', { p_device_id: otherDevice });
    await expect(t.w.rpc(t.cashier, 'record_device_transaction', { ...args, p_session_id: s.id })).rejects.toThrow('Session does not belong to this device');
    await expect(t.w.rpc(t.cashier, 'record_device_transaction', { ...args, p_session_id: 'missing' })).rejects.toThrow('Session does not belong to this device');

    const tr = await t.w.rpc<R>(t.cashier, 'record_device_transaction', args);
    await expect(t.w.rpc(null, 'update_device_transaction_status', { p_transaction_id: tr.id, p_status: 'success' })).rejects.toThrow('Authentication required');
    await expect(t.w.rpc(t.cashier, 'update_device_transaction_status', { p_transaction_id: tr.id, p_status: 'pending' })).rejects.toThrow('Invalid status: pending');
    await expect(t.w.rpc(t.cashier, 'update_device_transaction_status', { p_transaction_id: 'nope', p_status: 'success' })).rejects.toThrow('Device transaction not found');
    await expect(t.w.rpc(t.outsider, 'update_device_transaction_status', { p_transaction_id: tr.id, p_status: 'success' })).rejects.toThrow('Permission denied: devices:view required');
  });
});

describe('set_default_moniepoint_terminal', () => {
  it('makes one terminal the default and clears the old one', async () => {
    const t = setup();
    const second = addDevice(t.w, t.store, t.owner, { name: 'Back terminal' });
    const first = await t.w.rpc<R>(t.manager, 'set_default_moniepoint_terminal', { p_terminal_id: t.device });
    expect(first).toMatchObject({ id: t.device, is_default_payment_terminal: true });
    const next = await t.w.rpc<R>(t.manager, 'set_default_moniepoint_terminal', { p_terminal_id: second });
    expect(next.is_default_payment_terminal).toBe(true);
    expect(t.w.rows<R>('SELECT id FROM devices WHERE is_default_payment_terminal = 1').map((r) => r.id)).toEqual([second]);
  });

  it('only an active Moniepoint terminal, only for device managers', async () => {
    const t = setup();
    const printer = addDevice(t.w, t.store, t.owner, { type: 'printer', provider: null, serial: null });
    const opay = addDevice(t.w, t.store, t.owner, { provider: 'opay' });
    const off = addDevice(t.w, t.store, t.owner, { status: 'offline' });
    for (const id of ['nope', printer, opay, off]) {
      await expect(t.w.rpc(t.manager, 'set_default_moniepoint_terminal', { p_terminal_id: id })).rejects.toThrow('Choose an active Moniepoint terminal');
    }
    await expect(t.w.rpc(null, 'set_default_moniepoint_terminal', { p_terminal_id: t.device })).rejects.toThrow('Permission denied: devices:manage required');
    await expect(t.w.rpc(t.cashier, 'set_default_moniepoint_terminal', { p_terminal_id: t.device })).rejects.toThrow('Permission denied: devices:manage required');
    await expect(t.w.rpc(t.outsider, 'set_default_moniepoint_terminal', { p_terminal_id: t.device })).rejects.toThrow('Permission denied: devices:manage required');
  });
});

describe('platform_moniepoint_health', () => {
  it('counts connections, attempts, terminals and provider events', async () => {
    const t = setup();
    const admin = t.w.user('Platform Pat');
    t.w.run("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'super_admin', 'active')", admin);
    await expect(t.w.rpc(t.owner, 'platform_moniepoint_health')).rejects.toThrow('Platform integrations permission required');
    await expect(t.w.rpc(null, 'platform_moniepoint_health')).rejects.toThrow('Platform integrations permission required');

    expect(await t.w.rpc(admin, 'platform_moniepoint_health')).toEqual({
      liveConnections: 0, sandboxConnections: 0, verifiedConnections: 0, lastVerifiedAt: null,
      livePending: 0, liveNeedsReconciliation: 0, sandboxPending: 0, sandboxNeedsReconciliation: 0,
      liveTransactionsToday: 0, liveSuccessfulToday: 0, liveFailedToday: 0, activeTerminals: 1,
      providerUnavailable24h: 0, providerRejected24h: 0, averageLatencyMs24h: null,
    });
    t.w.run(`INSERT INTO merchant_provider_connections (org_id, provider, environment, auth_mode, credential_ciphertext, credential_iv, status, last_verified_at, created_by, updated_by)
      VALUES (?, 'moniepoint', 'live', 'client', 'c', 'iv', 'connected', '2026-12-01T10:00:00.000Z', ?, ?)`, t.org, t.owner, t.owner);
    t.w.run(`INSERT INTO merchant_provider_events (org_id, provider, operation, outcome, latency_ms) VALUES (?, 'moniepoint', 'status', 'unavailable', 100), (?, 'moniepoint', 'push', 'failed', 201),
      (?, 'moniepoint', 'push', 'accepted', 50)`, t.org, t.org, t.org);
    t.w.run("INSERT INTO merchant_provider_events (org_id, provider, operation, outcome, latency_ms, created_at) VALUES (?, 'moniepoint', 'push', 'failed', 9000, '2020-01-01T00:00:00.000Z')", t.org);
    const h = await t.w.rpc<R>(admin, 'platform_moniepoint_health');
    expect(h).toMatchObject({ liveConnections: 1, verifiedConnections: 1, lastVerifiedAt: '2026-12-01T10:00:00.000Z', providerUnavailable24h: 1, providerRejected24h: 1, averageLatencyMs24h: 117 });
  });
});

describe('handle_opay_webhook (server only)', () => {
  it('settles the pending transaction and its sale payment; a repeat delivery changes nothing', async () => {
    const t = setup();
    const milk = t.w.product(t.store, t.owner, { price: 3200 });
    const sale = await t.w.rpc<R>(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: milk, quantity: 1 }], p_payments: [{ method: 'card', amount: 3200, verificationStatus: 'pending' }] });
    const pay = t.w.get<R>('SELECT id FROM sale_payments WHERE sale_id = ?', sale.id).id;
    const tr = await t.w.rpc<R>(t.cashier, 'record_device_transaction', { p_device_id: t.device, p_transaction_type: 'payment_request', p_amount: 3200, p_sale_id: sale.id, p_sale_payment_id: pay, p_external_ref: 'OPAY-77', p_metadata: { by: 'app' } });

    await expect(t.w.rpc(t.owner, 'handle_opay_webhook', { p_external_ref: 'OPAY-77', p_status: 'success' })).rejects.toThrow('permission denied for function handle_opay_webhook');
    const svc = t.w.access(null);
    await expect(serviceRpcs.handle_opay_webhook(svc, { p_external_ref: 'OPAY-77', p_status: 'done' })).rejects.toThrow('Invalid status: done');
    await expect(serviceRpcs.handle_opay_webhook(svc, { p_external_ref: 'NOPE', p_status: 'success' })).rejects.toThrow('Device transaction not found for reference: NOPE');

    const r = await serviceRpcs.handle_opay_webhook(svc, { p_external_ref: 'OPAY-77', p_status: 'success', p_payload: { amount: 3200 } }) as R;
    expect(r).toMatchObject({ id: tr.id, status: 'success', metadata: { by: 'app', opay_webhook: { amount: 3200 } } });
    expect(t.w.get<R>('SELECT verification_status, verified_at FROM sale_payments WHERE id = ?', pay)).toMatchObject({ verification_status: 'verified' });
    // the actor falls back to whoever recorded it
    expect(t.w.get<R>("SELECT actor_id FROM audit_logs WHERE action = 'DEVICE_TRANSACTION_STATUS_CHANGED'").actor_id).toBe(t.cashier);

    const again = await serviceRpcs.handle_opay_webhook(svc, { p_external_ref: 'OPAY-77', p_status: 'failed', p_payload: { late: true } }) as R;
    expect(again).toMatchObject({ status: 'success', metadata: { by: 'app', opay_webhook: { amount: 3200 } } });
    expect(t.w.get<R>('SELECT verification_status FROM sale_payments WHERE id = ?', pay).verification_status).toBe('verified');
  });

  it('a failed payment rejects the sale payment', async () => {
    const t = setup();
    const milk = t.w.product(t.store, t.owner, { price: 3200 });
    const sale = await t.w.rpc<R>(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: milk, quantity: 1 }], p_payments: [{ method: 'card', amount: 3200, verificationStatus: 'pending' }] });
    const pay = t.w.get<R>('SELECT id FROM sale_payments WHERE sale_id = ?', sale.id).id;
    await t.w.rpc(t.cashier, 'record_device_transaction', { p_device_id: t.device, p_transaction_type: 'payment_request', p_sale_payment_id: pay, p_external_ref: 'OPAY-78' });
    await serviceRpcs.handle_opay_webhook(t.w.access(null), { p_external_ref: 'OPAY-78', p_status: 'failed' });
    expect(t.w.get<R>('SELECT verification_status FROM sale_payments WHERE id = ?', pay).verification_status).toBe('rejected');
  });
});
