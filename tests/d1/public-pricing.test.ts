// The landing page shows prices and the free trial to visitors who aren't
// signed in, so those two calls work without a token; nothing else does.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { createAuth } from '../../workers/api/src/auth/service';
import { handleData } from '../../workers/api/src/data/routes';

const call = (name: string, body: unknown = {}) => new Request(`https://api.trackoja.cv/rest/v1/rpc/${name}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('calls a visitor can make', () => {
  const w = makeWorld();
  const auth = createAuth({ db: w.db, jwtSecret: 'test-secret-test-secret-test-secret', codePepper: 'p', mail: async () => {} });

  it('reads the price list and the free-trial setting without signing in', async () => {
    const plans = await handleData(call('list_published_plan_versions', { p_product_key: 'trackoja' }), 'rpc/list_published_plan_versions', w.db, auth);
    expect(plans.status).toBe(200);
    expect(Array.isArray((await plans.json()).data)).toBe(true);
    const billing = await handleData(call('get_billing_availability'), 'rpc/get_billing_availability', w.db, auth);
    expect(billing.status).toBe(200);
    expect((await billing.json()).data).toHaveProperty('trial_enabled');
  });

  it('still needs sign-in for everything else', async () => {
    const res = await handleData(call('get_platform_signup_journey', { p_days: 30 }), 'rpc/get_platform_signup_journey', w.db, auth);
    expect(res.status).toBe(401);
  });
});
