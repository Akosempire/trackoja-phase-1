// Keys for outside services in the platform dashboard: names and what's shown
import { describe, expect, it } from 'vitest';
import { INTEGRATION_KEY_GROUPS, KNOWN_KEY_NAMES, keyNameProblem, normaliseKeyName } from '../src/config/integrationKeys';
import { keyStatusText } from '../src/components/platform/IntegrationKeys';
import { isKeysNotSetUp } from '../src/services/integrationKeys.service';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

describe('integration keys', () => {
  it('lists every secret the server functions read, except the two that stay in Cloudflare', () => {
    const used = new Set<string>();
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts')) for (const m of readFileSync(p, 'utf8').matchAll(/['"]((?:PAYSTACK|BACHS|BILLING|OPAY|MONIEPOINT|USETALLY|R2|DIGEST|SUPABASE)_[A-Z_]+)['"]/g)) used.add(m[1]);
      }
    };
    walk('supabase/functions');
    used.delete('SUPABASE_URL'); used.delete('SUPABASE_SERVICE_ROLE_KEY');
    used.delete('PAYSTACK_SECRET_KEY'); // the old single-key name, still read as a fallback
    const missing = [...used].filter((n) => !KNOWN_KEY_NAMES.has(n));
    expect(missing).toEqual([]);
  });

  it('every listed key has a valid, unique name', () => {
    const names = INTEGRATION_KEY_GROUPS.flatMap((g) => g.keys.map((k) => k.name));
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(keyNameProblem(n)).toBeNull();
  });

  it('a typed name is tidied, and the bootstrap keys are refused', () => {
    expect(normaliseKeyName(' bachs api-key ')).toBe('BACHS_API_KEY');
    expect(keyNameProblem('SUPABASE_SERVICE_ROLE_KEY')).toMatch(/stays in Cloudflare/);
    expect(keyNameProblem('1KEY')).toMatch(/capital letters/);
  });

  it('status shows the last four characters at most, never the value', () => {
    expect(keyStatusText(undefined)).toBe('Not set here');
    const text = keyStatusText({ name: 'OPAY_SECRET_KEY', hint: '1234', updatedAt: '2026-12-06T10:00:00Z', updatedBy: 'Akorede Ibrahim' });
    expect(text).toMatch(/^Set · ends 1234 · /);
    expect(text).toMatch(/by Akorede Ibrahim$/);
    expect(keyStatusText({ name: 'MONIEPOINT_AMOUNT_UNIT', hint: null, updatedAt: '2026-12-06T10:00:00Z', updatedBy: null })).not.toMatch(/ends/);
  });

  it('knows when the database step has not been run', () => {
    expect(isKeysNotSetUp({ message: 'Could not find the function public.platform_integration_keys without parameters in the schema cache' })).toBe(true);
    expect(isKeysNotSetUp({ message: 'Platform integrations permission required' })).toBe(false);
  });
});
