import { describe, expect, it, vi } from 'vitest';
import { errorDetail, errorMessage } from '../src/utils/errors';

describe('errorMessage', () => {
  it('says when a server function is not running, instead of a vague "try again"', () => {
    for (const raw of ['Failed to send a request to the Edge Function', 'Requested function was not found', 'Relay Error invoking the Edge Function', 'BOOT_ERROR']) {
      expect(errorMessage(new Error(raw), 'load payment settings')).toBe(
        "Couldn't load payment settings. This part of TrackOja isn't running on the server yet. Contact TrackOja support.");
    }
    expect(errorDetail(new Error('Requested function was not found'))).toMatch(/isn't running on the server/);
  });

  it('keeps specific messages from the server', () => {
    expect(errorMessage(new Error('Could not load Moniepoint configuration'), 'load payment settings')).toBe("Couldn't load Moniepoint configuration.");
    expect(errorMessage(new Error('ERROR:  Discounts above 10% need a manager'), 'record the sale')).toBe('Discounts above 10% need a manager.');
  });

  it('replaces bare service failures with the screen\'s own wording', () => {
    expect(errorMessage(new Error('Failed to create product'), 'save the product')).toBe("Couldn't save the product. Try again.");
    expect(errorMessage(undefined, 'load customers')).toBe("Couldn't load customers. Try again.");
  });

  it('hides raw database errors', () => {
    expect(errorMessage(new Error('duplicate key value violates unique constraint "products_sku_key"'), 'save the product'))
      .toBe("Couldn't save the product. Something with the same name or code already exists.");
    expect(errorMessage(new Error('new row violates row-level security policy for table "products"'), 'save the product'))
      .toBe("You don't have permission to save the product. Ask the business owner.");
    expect(errorMessage(new Error('invalid input syntax for type uuid: "x"'), 'load this sale')).toBe("Couldn't load this sale. Try again in a moment.");
  });

  it('explains being offline and signed out', () => {
    expect(errorMessage(new Error('Failed to fetch'), 'load sales')).toBe("Couldn't load sales. Check your internet connection and try again.");
    expect(errorMessage(new Error('JWT expired'), 'load sales')).toBe('You were signed out. Sign in again to continue.');
    vi.stubGlobal('navigator', { onLine: false });
    expect(errorMessage(new Error('anything'), 'load sales')).toBe("Couldn't load sales. You're offline. Check your connection and try again.");
    vi.unstubAllGlobals();
  });
});
