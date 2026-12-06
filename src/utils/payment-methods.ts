// One name and one colour for each payment method, used everywhere money is
// split by method (home, reports, sales), so Cash looks the same on every screen.
const LABELS: Record<string, string> = {
  cash: 'Cash', transfer: 'Transfer', card: 'Card', pos: 'POS', credit: 'Credit', other: 'Other',
  mobile_money: 'Mobile money', opay: 'OPay', moniepoint: 'Moniepoint',
};

const COLOURS: Record<string, string> = {
  transfer: 'var(--color-pay-transfer)', cash: 'var(--color-pay-cash)', pos: 'var(--color-pay-pos)', card: 'var(--color-pay-card)',
};

/** "mobile_money" -> "Mobile money" */
export function paymentLabel(method: string): string {
  return LABELS[method] ?? method.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** A CSS colour for the method; methods without their own colour are grey */
export function paymentColour(method: string): string {
  return COLOURS[method] ?? 'var(--color-pay-other)';
}
