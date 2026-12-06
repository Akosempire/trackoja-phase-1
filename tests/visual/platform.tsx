import type { ReactNode } from 'react';
import { platformUsesWideLayout } from '../../src/utils/navigation-layout';
import BusinessesArea from '../../src/pages/platform/areas/BusinessesArea';
import AuditArea from '../../src/pages/platform/areas/AuditArea';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { PlatformProvider } from '../../src/components/platform/PlatformContext';
import { ToastProvider } from '../../src/components/ui/Toast';
import { PlatformAdminService } from '../../src/services/platformAdmin.service';
import { PlatformService } from '../../src/services/platform.service';
import BillingArea from '../../src/pages/platform/areas/BillingArea';
import SupportArea from '../../src/pages/platform/areas/SupportArea';
import DeveloperArea from '../../src/pages/platform/areas/DeveloperArea';
import UsageArea from '../../src/pages/platform/areas/UsageArea';
import IntegrationsArea from '../../src/pages/platform/areas/IntegrationsArea';
import { IntegrationKeysService } from '../../src/services/integrationKeys.service';
import { AccountService } from '../../src/services/account.service';
import '../../src/styles/theme.css';
import '../../src/styles/app.css';
import '@fontsource-variable/figtree';
import '../../src/styles/tokens.css';
import '../../src/styles/waya.css';
import '../../src/styles/waya-components.css';
import '../../src/styles/form-controls.css';
import '../../src/styles/mobile.css';
import '../../src/styles/tally.css';
// Isolated presentation fixtures. Every service method is intercepted before rendering.
for (const service of [PlatformAdminService, PlatformService]) {
  for (const key of Object.getOwnPropertyNames(service)) {
    if (typeof (service as unknown as Record<string, unknown>)[key] === 'function' && key !== 'constructor') {
      Object.defineProperty(service, key, { value: async () => key.startsWith('list') || key.includes('ByPlan') ? [] : {}, configurable: true });
    }
  }
}
Object.defineProperty(PlatformAdminService, 'getMyAccess', { value: async () => ({ isSuperAdmin: true, permissions: [], level: 'owner' }) });
Object.defineProperty(PlatformAdminService, 'getActiveImpersonation', { value: async () => null });
Object.defineProperty(PlatformAdminService, 'getDeveloperStatus', { value: async () => ({ developerMode: false, activeSessionId: null }) });
const params = new URLSearchParams(location.search);
if (params.get('data') === 'paged') {
  Object.defineProperty(PlatformAdminService, 'listBusinesses', { value: async ({ limit = 25, offset = 0 } = {}) => Array.from({ length: limit }, (_, i) => ({
    orgId: `business-${offset + i}`, name: `Business ${offset + i + 1}`, slug: 'fixture', ownerEmail: 'fixture@example.test', businessCategory: 'general_retail', billingStatus: 'active', isSandbox: false, productKey: 'trackoja', productName: 'TrackOja', planKey: 'standard', planName: 'Standard', entitlementStatus: 'active', agreedUserLimit: 5, seatUsed: 1, expiresAt: null, trialEndsAt: null, storeCount: 1, createdAt: '2026-09-01T00:00:00Z',
  })) });
  Object.defineProperty(PlatformAdminService, 'listAuditLogs', { value: async ({ offset = 0 } = {}) => ({ total: 100, entries: [{ id: `audit-${offset}`, action: 'LOGIN', status: 'success', createdAt: '2026-09-01T00:00:00Z', actorEmail: 'fixture@example.test', resourceType: 'user', details: {}, changes: null }] }) });
}

if (params.get('data') === 'populated') {
  Object.defineProperty(PlatformAdminService, 'listPlans', { value: async () => [{
    id: 'plan-1', productId: 'product-1', productKey: 'trackoja', productName: 'TrackOja', key: 'standard', name: 'Standard', description: 'Fixture plan',
    monthlyPrice: 22500, annualPrice: 225000, currency: 'NGN', userLimit: 5, setupFee: 0, trialDays: 14, storeLimit: 1, features: [], onboardingNote: null,
    billingCycle: 'monthly', status: 'active', isDefault: true, isPublic: true, sortOrder: 1, subscriberCount: 2, updatedAt: '2026-09-01T00:00:00Z', publishedAt: '2026-09-01T00:00:00Z', effectiveFrom: '2026-09-01T00:00:00Z',
  }] });
}

// Platform → Usage sample: 30 days, three stores
Object.defineProperty(AccountService, 'platformUsage', { configurable: true, value: async (days: number) => {
  const AREAS: [string, number][] = [['/sales/checkout', 900], ['/dashboard', 300], ['/inventory/products', 420], ['/inventory/products/:id', 260], ['/sales/history', 180], ['/customers', 120], ['/reports', 90], ['/settings', 40]];
  const STORES = [['s1', 'Ikeja branch', 'Ada Supermarket'], ['s2', 'Yaba branch', 'Ada Supermarket'], ['s3', 'Main shop', 'Kemi Pharmacy']];
  const rows = [];
  for (let k = 0; k < days; k++) for (const [n, [sid, store, business]] of STORES.entries()) for (let u = 0; u < 2; u++) {
    if ((k + n + u) % 5 === 4) continue;
    for (const [area, base] of AREAS) rows.push({ user_id: `${sid}-u${u}`, store_id: sid, store, business, day: new Date(Date.now() - k * 86400000).toISOString().slice(0, 10), area, seconds: Math.round(base * (0.4 + ((k * 3 + n * 7 + u + area.length) % 9) / 8)) });
  }
  return rows;
} });

// Platform → Integrations: a few keys set, values never present
Object.defineProperty(IntegrationKeysService, 'list', { configurable: true, value: async () => [
  { name: 'PAYSTACK_SECRET_KEY_LIVE', hint: 'f3a9', updatedAt: '2026-12-06T09:12:00Z', updatedBy: 'Akorede Ibrahim' },
  { name: 'PAYMENTS_ENVIRONMENT', hint: null, updatedAt: '2026-12-06T09:10:00Z', updatedBy: 'Akorede Ibrahim' },
  { name: 'R2_ACCESS_KEY_ID', hint: '7c2e', updatedAt: '2026-12-05T18:40:00Z', updatedBy: 'Akorede Ibrahim' },
  { name: 'BACHS_API_KEY', hint: '0d11', updatedAt: '2026-12-06T10:02:00Z', updatedBy: 'Akorede Ibrahim' },
] });

document.documentElement.dataset.theme = params.get('theme') ?? 'light';
function PageFrame({ children }: { children: ReactNode }) { const { pathname } = useLocation(); return <main className={`page plat-page${platformUsesWideLayout(pathname) ? ' is-wide' : ''}`}>{children}</main>; }
createRoot(document.getElementById('root')!).render(<MemoryRouter initialEntries={[params.get('route') ?? '/platform/billing']}><ToastProvider><PlatformProvider>
  <PageFrame><Routes>
    <Route path="/platform/billing" element={<BillingArea />} />
    <Route path="/platform/businesses" element={<BusinessesArea />} />
    <Route path="/platform/audit" element={params.get('data') === 'paged' ? <AuditArea /> : <h1>Audit destination</h1>} />
    <Route path="/platform/support" element={<SupportArea />} />
    <Route path="/platform/developer" element={<DeveloperArea />} />
    <Route path="/platform/usage" element={<UsageArea />} />
    <Route path="/platform/integrations" element={<IntegrationsArea />} />
    <Route path="/platform/activation" element={<h1>Activation destination</h1>} />
    <Route path="/platform/settings" element={<h1>Settings destination</h1>} />
  </Routes></PageFrame>
</PlatformProvider></ToastProvider></MemoryRouter>);
