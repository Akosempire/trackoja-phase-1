import { describe, expect, it } from 'vitest';
import { paymentColour, paymentLabel } from '../src/utils/payment-methods';

describe('payment methods', () => {
  it('names each method once', () => {
    expect(paymentLabel('pos')).toBe('POS');
    expect(paymentLabel('mobile_money')).toBe('Mobile money');
    expect(paymentLabel('bank_draft')).toBe('Bank draft');
  });
  it('keeps one colour per method and grey for the rest', () => {
    expect(paymentColour('cash')).toBe('var(--color-pay-cash)');
    expect(paymentColour('transfer')).not.toBe(paymentColour('cash'));
    expect(paymentColour('credit')).toBe('var(--color-pay-other)');
  });
});
