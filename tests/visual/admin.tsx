// Preview harness for the new admin console (/admin), with sample data.
// Usage: /tests/visual/admin.html?path=/admin/businesses  (gate=setup|code shows the two-step screens)
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../src/components/ui/Toast';
import { ConfirmProvider } from '../../src/components/ui/Confirm';
import { PlatformAdminService } from '../../src/services/platformAdmin.service';
import { supabase } from '../../src/config/supabase';
import { IntegrationKeysService } from '../../src/services/integrationKeys.service';
import { TwoStepGate } from '../../src/components/admin/TwoStepGate';
import AdminLayout from '../../src/pages/admin/AdminLayout';
import AdminOverview from '../../src/pages/admin/AdminOverview';
import AdminBusinesses from '../../src/pages/admin/AdminBusinesses';
import AdminBusiness from '../../src/pages/admin/AdminBusiness';
import AdminBilling from '../../src/pages/admin/AdminBilling';
import AdminSupport from '../../src/pages/admin/AdminSupport';
import AdminPlan from '../../src/pages/admin/AdminPlan';
import AdminIntegrations from '../../src/pages/admin/AdminIntegrations';
import AdminSignups from '../../src/pages/admin/AdminSignups';
import '../../src/styles/index.css';

const params = new URLSearchParams(location.search);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const shops = [
  ['Ada Supermarket', 'ada@adastores.ng', 'trialing', 'Standard', 2, 3, 1],
  ['Mama Nkechi Provisions', 'nkechi@gmail.com', 'active', 'Starter', 1, 2, 1],
  ['Kola Pharmacy', 'kola@kolapharm.ng', 'trialing', 'Premium', 5, 6, 2],
  ['Bisi Fabrics', 'bisi@fabrics.ng', 'past_due', 'Standard', 3, 4, 1],
  ['Emeka Phones', 'emeka@phonesng.com', 'active', 'Premium', 7, 9, 3],
  ['Tunde Building Materials', 'tunde@tbm.ng', 'suspended', 'Starter', 1, 1, 1],
  ['RAS Ventures', 'abdulsalamrasheedat60@gmail.com', 'trialing', 'Starter', 1, -22, 1],
  ['Idi Iobe', 'ibroakoss@gmail.com', 'trialing', 'Starter', 1, -5, 1],
] as const;
const businesses = shops.map(([name, email, status, plan, seats, trialDays, stores], i) => ({
  orgId: `org-${i}`, name, slug: name.toLowerCase().replace(/\s+/g, '-'), ownerEmail: email, businessCategory: 'supermarket', billingStatus: status,
  isSandbox: false, productKey: 'trackoja', productName: 'TrackOja', planKey: plan.toLowerCase(), planName: plan, entitlementStatus: status,
  agreedUserLimit: plan === 'Starter' ? 2 : plan === 'Standard' ? 5 : 10, seatUsed: seats, expiresAt: day(120), trialEndsAt: status === 'trialing' ? day(trialDays) : null,
  storeCount: stores, createdAt: day(-3 - i * 9),
}));
const payments = businesses.slice(0, 5).map((b, i) => ({
  reference: `TRK-${2041 - i}`, orgId: b.orgId, businessName: b.name, businessIsSandbox: false, productName: 'TrackOja', planName: b.planName, planKey: b.planKey,
  planVersion: 1, planVersionId: null, billingCycle: i % 2 ? 'monthly' : 'annual', amountMinor: [5000000, 500000, 30000000, 1500000, 3000000][i], currency: 'NGN',
  status: i === 3 ? 'failed' : 'success', paymentMode: 'live', environment: 'production', isTestData: false, failureReason: i === 3 ? 'Card declined by the bank' : null,
  createdAt: day(-i), paidAt: i === 3 ? null : day(-i), verifiedAt: null, settledBy: null, gatewayReference: null, providerReference: null, invoiceNumber: null, receiptNumber: null, subscriptionStatus: null,
}));
const plans = [['starter', 'Starter', 5000, 50000, 2, 14], ['standard', 'Standard', 15000, 150000, 5, 22], ['premium', 'Premium', 30000, 300000, 10, 9], ['enterprise', 'Enterprise', null, null, null, 2]].map(([key, name, m, a, u, subs], i) => ({
  id: `plan-${i}`, productId: 'p', productKey: 'trackoja', productName: 'TrackOja', key, name, description: 'For a shop', monthlyPrice: m, annualPrice: a, currency: 'NGN', userLimit: u,
  setupFee: null, trialDays: 14, storeLimit: null, features: [{ key: 'sales', label: 'Sales recording' }, { key: 'stock', label: 'Products and stock' }, { key: 'receipts', label: 'Receipts' }].slice(0, 3 - (i % 2)), onboardingNote: null, billingCycle: 'monthly', status: 'active', isDefault: i === 0, isPublic: true, sortOrder: i,
  subscriberCount: subs, updatedAt: day(i === 1 ? -1 : -30), publishedAt: day(-20), effectiveFrom: day(-20),
}));
const mock = (key: string, value: unknown) => Object.defineProperty(PlatformAdminService, key, { configurable: true, value: typeof value === 'function' ? value : async () => value });
mock('getOverview', { totalBusinesses: 56, activeSubscriptions: 31, trialingSubscriptions: 19, pastDueSubscriptions: 2, expiringWithin30d: 4, failedPayments30d: 1, revenue30d: 1145000, sandboxBusinesses: 0 });
mock('listBusinesses', async ({ search, status }: { search?: string; status?: string } = {}) => businesses.filter((b) => (!status || b.entitlementStatus === status) && (!search || b.name.toLowerCase().includes(search.toLowerCase()))));
mock('listCommercialTransactions', async ({ status }: { status?: string } = {}) => payments.filter((p) => !status || status === 'all' || p.status === status));
mock('listPlans', plans);
mock('getActivityTotals', { people: 214, peopleSelling30d: 131, salesCount: 48210, salesCount30d: 6904, moneyProcessed: 186450000, moneyProcessed30d: 24310500, products: 18372 });
mock('getBusinessActivity', async (id?: string) => businesses.map((b, i) => ({ b, i })).filter(({ b }) => !id || b.orgId === id).map(({ b, i }) => ({
  orgId: b.orgId, salesCount: [1240, 310, 4021, 88, 9120, 12, 0, 3][i] ?? 0, salesCount30d: [212, 41, 690, 0, 1530, 0, 0, 3][i] ?? 0,
  moneyProcessed: [4820000, 905000, 21400000, 230000, 61200000, 18000, 0, 9500][i] ?? 0, moneyProcessed30d: [812000, 120500, 3400000, 0, 9840000, 0, 0, 9500][i] ?? 0,
  products: [340, 85, 1210, 64, 520, 30, 0, 12][i] ?? 0, lastSaleAt: [day(-0.05), day(-1), day(-0.2), day(-34), day(-0.01), day(-60), null, day(-9)][i] ?? null,
  lastSeenAt: day(-0.02 - i), ownerPhone: i % 3 === 2 ? null : '0803 123 4567',
})));
mock('getBusiness', async (id: string) => {
  const b = businesses.find((x) => x.orgId === id) ?? businesses[0];
  return {
    organization: { id: b.orgId, name: b.name, owner_email: b.ownerEmail, owner_name: 'Adaeze Obi', created_at: b.createdAt, business_category: 'supermarket', is_sandbox: false },
    products: [{ id: 'ent-1', product_key: 'trackoja', plan_key: b.planKey, plan_name: b.planName, status: b.entitlementStatus, agreed_user_limit: b.agreedUserLimit, trial_ends_at: b.trialEndsAt, expires_at: b.expiresAt }],
    stores: [{ id: 's1', name: 'Ikeja branch' }, { id: 's2', name: 'Yaba branch' }],
    staff: [{ user_id: 'u1', email: b.ownerEmail, role: 'Owner', status: 'active', store_name: 'Ikeja branch' }, { user_id: 'u2', email: 'bayo@gmail.com', role: 'Cashier', status: 'active', store_name: 'Ikeja branch' }],
    payments: [{ reference: 'TRK-2041', amount: 150000, currency: 'NGN', status: 'success', created_at: day(-2), paid_at: day(-2) }],
    supportNotes: [{ id: 'n1', note_type: 'general', body: 'Called the owner about renewing. Pays on Friday.', admin_email: 'akorede@trackoja.cv', created_at: day(-1) },
      { id: 'n2', note_type: 'support_action', body: 'Subscription adjustment (extend_expiry): Founding', admin_email: 'ibroakoss@gmail.com', created_at: day(-27) }],
    adjustments: [{ id: 'a1', adjustment_type: 'extend_expiry', reason: 'Gave two extra weeks while they set up the printer.', created_at: day(-6) },
      { id: 'a2', adjustment_type: 'extend_expiry', reason: 'Founding', created_at: day(-27) }],
    seatUsed: b.seatUsed, billingEmail: null,
  };
});
mock('listSupportNotes', [{ id: 'n1', noteType: 'general', body: 'Owner couldn’t print receipts. Paired the printer again; working.', adminEmail: 'akorede@trackoja.cv', productKey: 'trackoja', isSandbox: false, createdAt: day(-1) }]);

// integrations: some keys saved, Bachs live
Object.defineProperty(IntegrationKeysService, 'list', { configurable: true, value: async () => ['BACHS_SECRET_KEY_LIVE', 'BACHS_WEBHOOK_SECRET_LIVE', 'BREVO_API_KEY', 'R2_ACCOUNT_ID', 'R2_BUCKET', 'MONIEPOINT_CREDENTIAL_ENCRYPTION_KEY']
  .map((name, i) => ({ name, hint: name.includes('KEY') || name.includes('SECRET') ? ['4f2a', '9c01', 'a7d3', null, null, 'e55b'][i] : null, updatedAt: day(-i - 2), updatedBy: 'akorede@trackoja.cv' })) });
Object.defineProperty(supabase.functions, 'invoke', { configurable: true, value: async (name: string) => (name === 'payments-config' ? { data: { gateway: 'bachs', available: true, mode: 'live' }, error: null } : { data: null, error: new Error('preview') }) });
const realRpc = supabase.rpc.bind(supabase);
Object.defineProperty(supabase, 'rpc', { configurable: true, value: (fn: string, args?: unknown) => (fn === 'platform_moniepoint_health'
  ? Promise.resolve({ data: { liveConnections: 3, liveTransactionsToday: 12, liveFailedToday: 1, liveNeedsReconciliation: 0 }, error: null })
  : fn === 'get_billing_availability' ? Promise.resolve({ data: { trial_enabled: true, trial_days: 14, payment_system: params.get('pay') ?? 'LIVE' }, error: null }) : realRpc(fn as never, args as never)) });

// two-step sign-in: done already, or show setup / code screens
const gate = params.get('gate');
const qr = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/><path d="M1 1h7v7H1zM13 1h7v7h-7zM1 13h7v7H1z" fill="none" stroke="#000" stroke-width="1.4"/><path d="M10 2h1v3h-1zM10 10h3v1h-3zM15 12h2v2h-2zM12 16h3v1h-3zM18 15h1v4h-1z"/></svg>')}`;
Object.defineProperty(supabase.auth, 'mfa', { configurable: true, value: {
  getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: gate ? 'aal1' : 'aal2', nextLevel: gate === 'code' ? 'aal2' : 'aal1' }, error: null }),
  listFactors: async () => ({ data: { all: [], totp: gate === 'code' ? [{ id: 'f1', status: 'verified' }] : [] }, error: null }),
  enroll: async () => ({ data: { id: 'f1', totp: { qr_code: qr, secret: 'JBSWY3DPEHPK3PXP', uri: '' } }, error: null }),
  unenroll: async () => ({ error: null }),
  challengeAndVerify: async ({ code }: { code: string }) => ({ error: code === '123456' ? null : new Error('bad code') }),
} });

document.documentElement.dataset.theme = params.get('theme') ?? 'light';

// sample sign-up journey
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
(PlatformAdminService as any).getSignupJourney = async (days: number) => ({
  days,
  stages: [['visited', 'Visited the website', 412], ['signup_page', 'Opened sign-up', 96], ['signup_sent', 'Sent the sign-up form', 61], ['confirmed', 'Confirmed their email', 38],
    ['onboarding', 'Started setup', 36], ['business_type', 'Chose a business type', 33], ['business', 'Created their business', 27], ['plans', 'Saw the plans', 26],
    ['access', 'Started a trial or paid', 21], ['dashboard', 'Reached the dashboard', 20]].map(([key, label, people]) => ({ key, label, people })),
  errors: [
    { stage: 'Sent the sign-up form', message: 'That code has expired or is wrong. Ask for a new one.', count: 19, people: 11, lastAt: ago(40) },
    { stage: 'Sent the sign-up form', message: "Couldn't send the email. Try again in a minute.", count: 9, people: 7, lastAt: ago(300) },
    { stage: 'Opened sign-up', message: 'Passwords do not match.', count: 6, people: 5, lastAt: ago(800) },
    { stage: 'Created their business', message: 'Business name is required', count: 2, people: 2, lastAt: ago(2000) },
  ],
  people: [
    { email: 'bola@shop.ng', device: 'phone', firstAt: ago(90), lastAt: ago(80), reached: 'Sent the sign-up form', stuckAt: 'Confirmed their email', finished: false, errorCount: 2, lastError: 'That code has expired or is wrong. Ask for a new one.' },
    { email: 'ada@adastores.ng', device: 'computer', firstAt: ago(300), lastAt: ago(260), reached: 'Reached the dashboard', stuckAt: null, finished: true, errorCount: 0, lastError: null },
    { email: null, device: 'phone', firstAt: ago(500), lastAt: ago(498), reached: 'Opened sign-up', stuckAt: 'Sent the sign-up form', finished: false, errorCount: 1, lastError: 'Passwords do not match.' },
    { email: 'kola@kolapharm.ng', device: 'tablet', firstAt: ago(1500), lastAt: ago(1400), reached: 'Saw the plans', stuckAt: 'Started a trial or paid', finished: false, errorCount: 0, lastError: null },
  ],
  medianMinutesToDashboard: 14,
});

createRoot(document.getElementById('root')!).render(
  <MemoryRouter initialEntries={[params.get('path') ?? '/admin']}><ToastProvider><ConfirmProvider>
    <Routes>
      <Route path="/admin" element={<TwoStepGate><AdminLayout /></TwoStepGate>}>
        <Route index element={<AdminOverview />} />
        <Route path="businesses" element={<AdminBusinesses />} />
        <Route path="businesses/:orgId" element={<AdminBusiness />} />
        <Route path="billing" element={<AdminBilling />} />
        <Route path="signups" element={<AdminSignups />} />
        <Route path="billing/plans/:planKey" element={<AdminPlan />} />
        <Route path="support" element={<AdminSupport />} />
        <Route path="integrations" element={<AdminIntegrations />} />
      </Route>
    </Routes>
  </ConfirmProvider></ToastProvider></MemoryRouter>
);
