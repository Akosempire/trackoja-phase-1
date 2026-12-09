// Public landing page content.
//
// Copy here is the single source of truth for the marketing page so it can be
// reviewed without reading JSX. Everything is plain data plus a few pure
// helpers, which keeps it testable in tests/landing.test.ts.
//
// Prices are deliberately NOT in this file. The plan ladder is typed into the
// platform console, which writes `product_plans`, so a price literal here is a
// duplicate that no admin edit can reach and that drifts from what customers are
// actually charged. The page reads the published catalogue
// (`list_published_plans` through `SubscriptionService.getPublishedPlans`) and
// shapes it for the pricing section with `toPricingPlans` below.
//
// Accuracy rule for this file: a feature marked `upcoming: true` is not shown
// as included on a public pricing card until it actually ships.

import type { PublishedPlan } from '../../services/subscription.service';

export type BillingCycle = 'monthly' | 'annual';

export interface PlanFeature {
  /** The catalogue's own feature key, so a card keys its list by identity. */
  key?: string;
  label: string;
  /** Catalogue flag for a feature that has not shipped yet. */
  upcoming?: boolean;
}

/** Expenses and suppliers shipped after the catalogue was seeded with an old flag. */
const SHIPPED_FEATURE_KEYS = new Set(['expenses']);

/** Public cards list available features only; an unchecked promise is not an inclusion. */
export function visiblePricingFeatures(features: PlanFeature[]): PlanFeature[] {
  return features.filter((feature) => !feature.upcoming || (feature.key != null && SHIPPED_FEATURE_KEYS.has(feature.key)));
}

/**
 * A published plan, shaped for what the pricing section renders.
 *
 * Every figure is carried over from the catalogue and none is derived from copy
 * in this file: a null price pair means the tier is published without a listed
 * price and is sold by conversation, not that a price was unavailable.
 */
export interface PricingPlan {
  id: string;
  name: string;
  description: string;
  /** null means custom/negotiated pricing. */
  monthlyPrice: number | null;
  annualPrice: number | null;
  userLimit: string;
  features: PlanFeature[];
  /** The catalogue's own onboarding terms, or null when it states none. */
  onboardingNote: string | null;
  ctaLabel: string;
  ctaHref: string;
  /** Visually emphasised card. */
  featured: boolean;
}

/** The price fields any published plan exposes. `PublishedPlan` satisfies this. */
export interface PricedPlan {
  monthlyPrice: number | null;
  annualPrice: number | null;
}

/** A plan the catalogue publishes without prices is sold by conversation. */
export function isCustomPriced(plan: PricedPlan): boolean {
  return plan.monthlyPrice === null || plan.annualPrice === null;
}

/**
 * The published contact address. Deliberately the operating company's address
 * rather than a personal mailbox: this is what appears on the pricing section's
 * "Talk to Sales" button and on the Privacy and Terms pages.
 */
/** Where to reach us: the Support page in the app (no email address is published) */
export const CONTACT_PATH = '/support';
export const COMPANY_NAME = 'Mercurius Merchandise Limited';

// ---------------------------------------------------------------- pricing

/** `₦1234` -> `₦1,234`. Deterministic (no locale data needed). */
export function formatNaira(value: number): string {
  return `₦${Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

/**
 * How many monthly payments the annual price saves. The pricing baseline is
 * "two months free", i.e. annual = monthly x 10. Returns 0 for custom plans.
 */
export function monthsFree(monthlyPrice: number | null, annualPrice: number | null): number {
  if (!monthlyPrice || !annualPrice || monthlyPrice <= 0) return 0;
  return Math.round((monthlyPrice * 12 - annualPrice) / monthlyPrice);
}

export interface PriceDisplay {
  amount: string;
  suffix: string;
}

export function priceFor(plan: PricedPlan, cycle: BillingCycle): PriceDisplay {
  const { monthlyPrice, annualPrice } = plan;
  if (monthlyPrice === null || annualPrice === null) {
    return { amount: 'Custom pricing', suffix: '' };
  }
  return cycle === 'annual'
    ? { amount: formatNaira(annualPrice), suffix: '/year' }
    : { amount: formatNaira(monthlyPrice), suffix: '/month' };
}

/**
 * The seat line, from the plan's published seat limit. A plan published without
 * one has no number to quote, so it says so instead of guessing a figure.
 */
export function seatLabel(userLimit: number | null): string {
  if (userLimit === null || userLimit <= 0) return 'Custom users';
  return `Up to ${userLimit} user${userLimit === 1 ? '' : 's'}`;
}

/** The annual discount is exactly two monthly payments on every paid plan. */
export const ANNUAL_SAVINGS_LABEL = '2 months free';

/** Short line under the toggle so the saving is explicit on both settings. */
export function billingNote(cycle: BillingCycle): string {
  return cycle === 'annual'
    ? `Billed once a year · ${ANNUAL_SAVINGS_LABEL}`
    : 'Billed every month';
}

export interface PlanCta {
  label: string;
  href: string;
}

/**
 * The call to action for a published plan. A tier published without prices has
 * no checkout to send anyone to, so it goes to Support instead.
 */
export function ctaFor(plan: Pick<PublishedPlan, 'name' | 'key'> & PricedPlan): PlanCta {
  if (isCustomPriced(plan)) {
    return {
      label: 'Talk to our team',
      href: CONTACT_PATH,
    };
  }
  return { label: `Choose ${plan.name}`, href: `/signup?plan=${plan.key}` };
}

/**
 * Shapes one published plan for the pricing section.
 *
 * Nothing is invented: a description, onboarding note or seat limit the
 * catalogue does not state stays absent rather than being filled with plausible
 * copy, and no price is ever produced from anything but the plan itself.
 */
export function toPricingPlan(plan: PublishedPlan, featured = false): PricingPlan {
  const cta = ctaFor(plan);
  return {
    id: plan.id,
    name: plan.name,
    description: plan.description ?? '',
    monthlyPrice: plan.monthlyPrice,
    annualPrice: plan.annualPrice,
    userLimit: seatLabel(plan.userLimit),
    features: plan.features.map((feature) => ({
      key: feature.key,
      label: feature.label,
      upcoming: feature.upcoming === true,
    })),
    onboardingNote: plan.onboardingNote,
    ctaLabel: cta.label,
    ctaHref: cta.href,
    featured,
  };
}

/**
 * Which card carries the "Recommended" marker: the dearest published plan that
 * has a price.
 *
 * The catalogue holds no marketing flag, so emphasis is a presentation choice
 * and this keeps the one the page already made — its top buyable tier. It is
 * deliberately not `isDefault`, which in the catalogue is the cheapest plan new
 * signups get and is not what the page recommends.
 */
export function recommendedPlanId(plans: PublishedPlan[]): string | null {
  let best: PublishedPlan | null = null;
  for (const plan of plans) {
    if (isCustomPriced(plan)) continue;
    if (best === null || (plan.monthlyPrice ?? 0) > (best.monthlyPrice ?? 0)) best = plan;
  }
  return best?.id ?? null;
}

/**
 * Shapes the published catalogue for the pricing section, in the order the
 * catalogue returns (its own `sort_order`, cheapest first, negotiated last).
 */
export function toPricingPlans(plans: PublishedPlan[]): PricingPlan[] {
  const featuredId = recommendedPlanId(plans);
  return plans.map((plan) => toPricingPlan(plan, plan.id === featuredId));
}

// ---------------------------------------------------------- business types

export interface BusinessPreviewRow {
  label: string;
  meta: string;
  value?: string;
  tone?: 'ok' | 'warn' | 'info';
}

export interface LandingBusinessType {
  /** Matches a BusinessCategory key in src/config/businessModules.ts. */
  id: string;
  tabLabel: string;
  heading: string;
  workflow: string;
  previewTitle: string;
  rows: BusinessPreviewRow[];
}

export const BUSINESS_TYPES: LandingBusinessType[] = [
  {
    id: 'general_retail',
    tabLabel: 'Retail shop',
    heading: 'Retail shop',
    workflow:
      'Add your products, record sales at checkout, and let stock update as you sell.',
    previewTitle: 'Products',
    rows: [
      { label: 'Golden Penny Semovita 1kg', meta: '3 left', value: '₦4,200', tone: 'warn' },
      { label: 'Peak Milk Sachet', meta: '18 left', value: '₦700', tone: 'ok' },
      { label: 'Indomie Chicken (carton)', meta: '2 left', value: '₦9,500', tone: 'warn' },
    ],
  },
  {
    id: 'restaurant',
    tabLabel: 'Restaurant',
    heading: 'Restaurant',
    workflow:
      'Set up menu items, take orders for dine-in or takeaway, and move them through the kitchen queue.',
    previewTitle: 'Kitchen queue',
    rows: [
      { label: 'Table 4 · 2 items', meta: 'New order', tone: 'info' },
      { label: 'Takeaway · 1 item', meta: 'Preparing', tone: 'warn' },
      { label: 'Table 7 · 3 items', meta: 'Ready to serve', tone: 'ok' },
    ],
  },
  {
    id: 'fashion_store',
    tabLabel: 'Fashion business',
    heading: 'Fashion business',
    workflow:
      'List items with their sizes and colours, and keep your stock count in one place.',
    previewTitle: 'Items',
    rows: [
      { label: 'Ankara Midi Dress', meta: 'Sizes S, M, L, XL · Black, Wine', value: '₦18,500' },
      { label: 'Denim Jacket', meta: 'Sizes M, L · Blue', value: '₦24,000' },
      { label: 'Kaftan Set', meta: 'Sizes L, XL · Cream', value: '₦32,000' },
    ],
  },
  {
    id: 'pharmacy',
    tabLabel: 'Pharmacy',
    heading: 'Pharmacy',
    workflow:
      'Record batch numbers and expiry dates on medicines, and see what is expiring before it does.',
    previewTitle: 'Expiry alerts',
    rows: [
      { label: 'Paracetamol 500mg · BN2026-014', meta: 'Expires 12 Oct 2026', tone: 'warn' },
      { label: 'Amoxicillin 250mg · BN2026-021', meta: 'Expires 03 Nov 2026', tone: 'info' },
      { label: 'Vitamin C 100mg · BN2026-009', meta: 'Expires 28 Dec 2026', tone: 'ok' },
    ],
  },
];

/**
 * Other business types TrackOja can be set up for. These are the categories the
 * product actually ships in src/config/businessModules.ts, so the page never
 * promises a specialised workflow that does not exist.
 */
export const OTHER_BUSINESSES = [
  'Supermarkets',
  'Electronics and gadget shops',
  'Beauty and cosmetics sellers',
  'Fabric and textile sellers',
  'Stationery stores',
  'Building material dealers',
  'Tailors and fashion designers',
];

// --------------------------------------------------------------- workflow

export interface LandingStep {
  title: string;
  detail: string;
}

export const STEPS: LandingStep[] = [
  {
    title: 'Create your business account',
    detail:
      'Sign up with your email, name your business, and confirm your address. You are in your own workspace straight away.',
  },
  {
    title: 'Choose your business type and add your products',
    detail:
      'Pick the type of business you run so TrackOja shows the right labels and fields, then add products or services. Add them yourself or import a spreadsheet.',
  },
  {
    title: 'Record sales and manage daily activity',
    detail:
      'Sell from your phone, watch stock move, keep customer records, and check how the day went.',
  },
];

// ----------------------------------------------------------- capabilities

export interface Capability {
  title: string;
  copy: string;
  fragment: { label: string; meta: string; value?: string; tone?: 'ok' | 'warn' | 'info' }[];
  note?: string;
}

export const CAPABILITIES: Capability[] = [
  {
    title: 'Make every sale count',
    copy: 'Record sales and manage checkout.',
    fragment: [
      { label: 'Cart · 3 items', meta: 'Semovita, Peak Milk, Indomie', value: '₦14,400' },
      { label: 'Payment', meta: 'Cash received', value: '₦15,000', tone: 'ok' },
    ],
  },
  {
    title: "Know what's in stock",
    copy: 'Organise products and identify items running low.',
    fragment: [
      { label: 'Golden Penny Semovita 1kg', meta: 'At or below the warning level', value: '3 left', tone: 'warn' },
      { label: 'Peak Milk Sachet', meta: 'Healthy stock', value: '18 left', tone: 'ok' },
    ],
  },
  {
    title: 'Keep customers close',
    copy: 'Keep customer and supplier records together.',
    fragment: [
      { label: 'Chidinma Okafor', meta: 'Owes on credit', value: '₦12,000' },
      { label: 'Walk-in customers', meta: '23 sales today', value: '₦96,300' },
    ],
  },
  {
    title: 'See the full picture',
    copy: 'Understand sales, expenses, and business performance through reports.',
    fragment: [
      { label: 'This week', meta: '184 sales', value: '₦1,284,500' },
      { label: 'Top product', meta: 'Best seller by revenue', value: 'Indomie carton' },
    ],
  },
];

// ------------------------------------------------------- hero / team views

export const OWNER_VIEW_ROWS = [
  { label: 'Sales today', value: '₦184,500' },
  { label: 'Number of sales', value: '27' },
  { label: 'Average sale', value: '₦6,833' },
  { label: 'Low stock items', value: '3', tone: 'warn' as const },
];

export const STAFF_VIEW_ROWS = [
  { label: 'Rice 50kg', meta: '1 x ₦62,000', value: '₦62,000' },
  { label: 'Peak Milk Sachet', meta: '4 x ₦700', value: '₦2,800' },
  { label: 'Golden Penny Semovita', meta: '2 x ₦4,200', value: '₦8,400' },
];

export const STAFF_VIEW_TOTAL = '₦73,200';

export const TEAM_ROLES = [
  { role: 'Owner', detail: 'Sees every store, sales, stock, staff, and report.' },
  { role: 'Manager', detail: 'Runs day-to-day operations for the stores they are assigned.' },
  { role: 'Cashier', detail: 'Records sales and takes payment without seeing reports.' },
  { role: 'Inventory officer', detail: 'Manages products and stock adjustments.' },
];

export const NAV_LINKS = [
  { label: 'Live demo', href: '/demo' },
  { label: 'Features', href: '#features' },
  { label: 'Shops', href: '#shops' },
  { label: 'Pricing', href: '#pricing' },
  { label: 'FAQ', href: '#faq' },
];

// ------------------------------------------------------------- the new page
// Written to the shop owner, in plain words. Everything here is something
// TrackOja does today: no app-store listing, language count or integration we
// don't have.

/** The pill above the headline (the owner's own figure) */
export const SOCIAL_PROOF = 'Over 50 shops and business owners';

/** The word that turns in the headline: "Know where every ___ in your shop goes." */
export const HERO_WORDS = ['naira', 'carton', 'sachet', 'bottle'];

/** The scrolling strip under the hero */
export const MARQUEE = [
  'Know what you made today',
  'Stock that counts itself',
  'See who owes you',
  'Remind them on WhatsApp',
  'Keep selling when the network goes',
  'Packs and cartons',
  'Staff sell, you see everything',
  'Cash in the till, checked',
  'Moniepoint card terminals',
  'Receipts printed or on WhatsApp',
];

/** The counter, the shelf and the books */
export const CONNECTED = [
  { id: 'counter', eyebrow: 'At the counter', title: 'Serve the next customer faster.', copy: 'Search or scan, tap, take the money. Done before the queue gets long.', cta: 'Try a sale', href: '/demo' },
  { id: 'shelf', eyebrow: 'On the shelf', title: 'Stop counting your shelf by hand.', copy: "Every sale takes stock off for you, so you see what's left, what's running low and what to buy next.", cta: 'See how', href: '#story' },
  { id: 'books', eyebrow: 'In the books', title: 'Never forget who owes you again.', copy: "Every credit sale is saved with the customer's name and amount, and one tap sends them a reminder on WhatsApp.", cta: "What's included", href: '#pricing' },
];

export interface StoryStep {
  title: string;
  copy: string;
  bullets: string[];
  cta: { label: string; href: string };
  toast: string;
  screen: 'sell' | 'stock' | 'reports';
}

export const STORY: StoryStep[] = [
  {
    title: 'Sell, print, done.',
    copy: "Your customer is waiting. Find the item by name or barcode, take cash, transfer or card, and hand them a receipt. That's it.",
    bullets: ["Scan with your phone's camera or a scanner", 'Part cash, part transfer? No problem', 'Print the receipt or send it on WhatsApp'],
    cta: { label: 'Try it now', href: '/demo' },
    toast: 'Sale recorded. Stock updated.',
    screen: 'sell',
  },
  {
    title: 'Stock that keeps up.',
    copy: "No more guessing what's left. Every sale takes stock off, by the piece, the pack or the carton, so the count is right.",
    bullets: ["See what's running low before it runs out", 'Record deliveries and what you owe suppliers', 'Move stock between your shops'],
    cta: { label: 'Start free', href: '/signup' },
    toast: 'Peak Milk Tin: only 3 left.',
    screen: 'stock',
  },
  {
    title: 'Close the day clearly.',
    copy: 'At closing time, know exactly how the day went: what you sold, what you made, and whether the cash in the till matches.',
    bullets: ['Count the till against the sales', 'See your profit after what things cost you', 'Get yesterday summed up in your email each morning'],
    cta: { label: 'See the plans', href: '#pricing' },
    toast: 'Till closed. Cash matches.',
    screen: 'reports',
  },
];

/** One interactive block instead of four long ones */
export const WORKS = [
  { id: 'offline', label: 'Network down', title: 'Network gone? Keep selling.', copy: "When the internet drops, your sales are kept on your phone and sent the moment it's back. Each one is recorded once, even if it's sent twice." },
  { id: 'counter', label: 'Your counter', title: "Can't afford a computer setup? Just use your phone.", copy: "You and your staff sell from your own phones. Add a barcode scanner, a receipt printer or a Moniepoint card terminal whenever you're ready. Nothing to install from a store." },
  { id: 'receipts', label: 'Receipts', title: 'A receipt they can keep.', copy: "Print it on any printer your phone or computer can use, or send it to the customer's WhatsApp in one tap." },
  { id: 'screens', label: 'Any screen', title: 'Phone, tablet or computer.', copy: 'Sell at the counter on a computer and check today\'s sales on your phone. Same shop, same numbers.' },
] as const;

export interface ShopType {
  /** A BusinessCategory key, which also names its picture */
  id: string;
  label: string;
  line: string;
}

export const SHOP_TYPES: ShopType[] = [
  { id: 'supermarket', label: 'Supermarkets', line: 'Many tills, many staff. See every sale as it happens.' },
  { id: 'general_retail', label: 'Retail shops', line: 'Everything a neighbourhood shop sells.' },
  { id: 'restaurant', label: 'Restaurants', line: 'Orders straight to the kitchen.' },
  { id: 'fashion_store', label: 'Fashion', line: 'Sizes and colours, sorted.' },
  { id: 'pharmacy', label: 'Pharmacies', line: 'Batches and expiry dates in view.' },
  { id: 'electronics_gadget', label: 'Phones and gadgets', line: 'Serial numbers and warranties.' },
  { id: 'beauty_cosmetics', label: 'Beauty', line: 'Shades and brands on the shelf.' },
  { id: 'fabric_textile', label: 'Fabrics', line: 'Sell by the yard.' },
  { id: 'building_materials', label: 'Building materials', line: 'Bags, bundles and bulk orders.' },
  { id: 'tailor', label: 'Tailors', line: 'Jobs, fittings and quotes.' },
];

export interface Review { quote: string; name: string; shop: string; city: string }

/**
 * Real words from real shop owners only. The reviews block stays hidden until
 * this list has entries: add them as you collect them (with each person's OK).
 */
export const REVIEWS: Review[] = [];

export const FAQ = [
  { q: 'What if the internet goes?', a: "Keep selling. Sales wait on your phone and go up as soon as you're back online. Adding products, settings and reports need a connection." },
  { q: 'Can my staff see my profit?', a: 'Only if you let them. Each person gets a role: a cashier can sell without seeing your reports or your money.' },
  { q: 'Do I need a computer?', a: 'No. Your phone is enough, and your staff can sell from theirs. Add a scanner, a receipt printer or a Moniepoint card terminal later if you like.' },
  { q: 'Can I bring in the products I already sell?', a: 'Yes. Fill in our Excel template or upload a CSV. You see every row before anything is saved.' },
  { q: 'Can I stop any time?', a: 'Yes. You pay for a month or a year at a time and nothing renews on its own, so there is nothing to cancel.' },
  { q: 'Is my shop data private?', a: 'Yes. It is kept online behind your sign-in, and each business only ever sees its own records.' },
];
