import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { Navigate, Route, Routes, useLocation, type Location } from 'react-router-dom';
import { AuthEntryRedirect, ProtectedRoute, GuestRoute, OnboardingRoute, PlatformAdminRoute, WorkspaceRoute } from './routes/ProtectedRoute';
import { AppLayout } from './components/AppLayout';
import { RegisterLayout } from './components/register/RegisterLayout';
import { PageLoader } from './components/ui/PageLoader';
import { PlatformProvider } from './components/platform/PlatformContext';
import { PlatformLayout } from './components/platform/PlatformLayout';
import { TwoStepGate } from './components/admin/TwoStepGate';
import { keepTwclid } from './utils/x-pixel';
import { withTimeout } from './utils/session-continuity';
import { DrawerRoute } from './components/DrawerRoute';

const pageModules = import.meta.glob<{ default: ComponentType }>([
  './pages/**/*.tsx',
  '!./pages/legal/LegalLayout.tsx',
  '!./pages/landing/LandingIcons.tsx',
  '!./pages/landing/LegalPlaceholderPage.tsx',
]);
const lazyPage = (path: string) => {
  const loader = pageModules[`${path}.tsx`];
  if (!loader) throw new Error(`Unknown page module: ${path}`);
  // After a new release the old page may ask for a screen file that no longer
  // exists. Reload once to pick up the new release instead of showing a broken page.
  return lazy(() => withTimeout(loader(), 20000).catch((error: unknown) => {
    const key = 'trackoja.chunk-reload';
    let reloaded = false;
    try { reloaded = sessionStorage.getItem(key) === '1'; sessionStorage.setItem(key, '1'); } catch { /* storage blocked */ }
    if (!reloaded && /dynamically imported module|Importing a module script failed|Failed to fetch/i.test(String((error as Error)?.message ?? error))) {
      window.location.reload();
      return new Promise<never>(() => undefined);
    }
    throw error;
  }));
};
const WelcomePage = lazyPage('./pages/WelcomePage');
const LoginPage = lazyPage('./pages/auth/LoginPage');
const SignUpPage = lazyPage('./pages/auth/SignUpPage');
const ForgotPasswordPage = lazyPage('./pages/auth/ForgotPasswordPage');
const ResetPasswordPage = lazyPage('./pages/auth/ResetPasswordPage');
const VerifyEmailPage = lazyPage('./pages/auth/VerifyEmailPage');
const AuthCallbackPage = lazyPage('./pages/auth/AuthCallbackPage');
const OnboardingPage = lazyPage('./pages/onboarding/OnboardingPage');
const DashboardPage = lazyPage('./pages/DashboardPage');
const ProductsPage = lazyPage('./pages/inventory/ProductsPage');
const ProductFormPage = lazyPage('./pages/inventory/ProductFormPage');
const BulkImportPage = lazyPage('./pages/inventory/BulkImportPage');
const CategoriesPage = lazyPage('./pages/inventory/CategoriesPage');
const StockAdjustmentPage = lazyPage('./pages/inventory/StockAdjustmentPage');
const StockLotsPage = lazyPage('./pages/inventory/StockLotsPage');
const CheckoutPage = lazyPage('./pages/sales/CheckoutPage');
const ReceiptPage = lazyPage('./pages/sales/ReceiptPage');
const SalesHubPage = lazyPage('./pages/sales/SalesHubPage');
const SalesHistoryPage = lazyPage('./pages/sales/SalesHistoryPage');
const CustomersListPage = lazyPage('./pages/customers/CustomersListPage');
const CustomerFormPage = lazyPage('./pages/customers/CustomerFormPage');
const CustomerDetailPage = lazyPage('./pages/customers/CustomerDetailPage');
const PaymentsPage = lazyPage('./pages/payments/PaymentsPage');
const MoniepointSettingsPage = lazyPage('./pages/payments/MoniepointSettingsPage');
const MerchantTransactionPage = lazyPage('./pages/payments/MerchantTransactionPage');
const ReconciliationPage = lazyPage('./pages/payments/ReconciliationPage');
const ExpensesPage = lazyPage('./pages/expenses/ExpensesPage');
const BusinessActivityPage = lazyPage('./pages/BusinessActivityPage');
const JobsPage = lazyPage('./pages/jobs/JobsPage');
const DevicesPage = lazyPage('./pages/devices/DevicesPage');
const DeviceDetailPage = lazyPage('./pages/devices/DeviceDetailPage');
const StaffPage = lazyPage('./pages/staff/StaffPage');
const ReportsPage = lazyPage('./pages/reports/ReportsPage');
const BillingPage = lazyPage('./pages/billing/BillingPage');
const BillingDocumentPage = lazyPage('./pages/billing/BillingDocumentPage');
const MorePage = lazyPage('./pages/MorePage');
const SettingsPage = lazyPage('./pages/SettingsPage');
const TillPage = lazyPage('./pages/till/TillPage');
const TillHistoryPage = lazyPage('./pages/till/TillHistoryPage');
const TillReportPage = lazyPage('./pages/till/TillReportPage');
const RestockHubPage = lazyPage('./pages/inventory/restock/RestockHubPage');
const ReceiveStockPage = lazyPage('./pages/inventory/restock/ReceiveStockPage');
const SuppliersPage = lazyPage('./pages/inventory/restock/SuppliersPage');
const SupplierDetailPage = lazyPage('./pages/inventory/restock/SupplierDetailPage');
const PurchaseDetailPage = lazyPage('./pages/inventory/restock/PurchaseDetailPage');
const StockCountPage = lazyPage('./pages/inventory/restock/StockCountPage');
const TransfersPage = lazyPage('./pages/inventory/restock/TransfersPage');
const TransferDetailPage = lazyPage('./pages/inventory/restock/TransferDetailPage');
const LowStockPage = lazyPage('./pages/inventory/restock/LowStockPage');
const UsetallyCallbackPage = lazyPage('./pages/UsetallyCallbackPage');
const PrivacyPage = lazyPage('./pages/legal/PrivacyPage');
const TermsPage = lazyPage('./pages/legal/TermsPage');
const SupportThreadPage = lazyPage('./pages/support/SupportThreadPage');
const LabelsPage = lazyPage('./pages/inventory/LabelsPage');
const WhoOwesPage = lazyPage('./pages/customers/WhoOwesPage');
const SupportPage = lazyPage('./pages/SupportPage');
const KitchenPage = lazyPage('./pages/restaurant/KitchenPage');
const ExpiryAlertsPage = lazyPage('./pages/pharmacy/ExpiryAlertsPage');
const LandingPage = lazyPage('./pages/landing/LandingPage');
const DemoPage = lazyPage('./pages/landing/DemoPage');
const WorkspaceSelectionPage = lazyPage('./pages/WorkspaceSelectionPage');
const OverviewArea = lazyPage('./pages/platform/areas/OverviewArea');
const BusinessesArea = lazyPage('./pages/platform/areas/BusinessesArea');
const BusinessDetailArea = lazyPage('./pages/platform/areas/BusinessDetailArea');
const BillingArea = lazyPage('./pages/platform/areas/BillingArea');
const ActivationArea = lazyPage('./pages/platform/areas/ActivationArea');
const SupportArea = lazyPage('./pages/platform/areas/SupportArea');
const HealthArea = lazyPage('./pages/platform/areas/HealthArea');
const DeveloperArea = lazyPage('./pages/platform/areas/DeveloperArea');
const AuditArea = lazyPage('./pages/platform/areas/AuditArea');
const SettingsArea = lazyPage('./pages/platform/areas/SettingsArea');
const UsageArea = lazyPage('./pages/platform/areas/UsageArea');
const AdminLayout = lazyPage('./pages/admin/AdminLayout');
const AdminOverview = lazyPage('./pages/admin/AdminOverview');
const AdminBusinesses = lazyPage('./pages/admin/AdminBusinesses');
const AdminBusiness = lazyPage('./pages/admin/AdminBusiness');
const AdminBilling = lazyPage('./pages/admin/AdminBilling');
const AdminSupport = lazyPage('./pages/admin/AdminSupport');
const AdminPlan = lazyPage('./pages/admin/AdminPlan');
const AdminIntegrations = lazyPage('./pages/admin/AdminIntegrations');

/**
 * Public front door. The landing page replaced the old "/" -> /welcome redirect;
 * /welcome is still reachable on its own route.
 */
function LandingRoute() {
  // Supabase sends errors to the site root when the redirect URL isn't in the
  // allowed list. Forward the hash to /auth/callback so it's handled there.
  if (window.location.hash.includes('error=')) {
    return <Navigate to={`/auth/callback${window.location.hash}`} replace />;
  }
  return <LandingPage />;
}


export default function App() {
  const location = useLocation();
  // X ads: keep the click ID in the address through the sign-up journey's redirects
  useEffect(() => { keepTwclid(location.pathname, location.search); }, [location.pathname, location.search]);
  // a detail page opened over another page: that page stays underneath, the detail goes in the drawer
  const background = (location.state as { background?: Location } | null)?.background;
  return (
    <Suspense fallback={<PageLoader />}>
    {background && (
      <Routes>
        <Route element={<ProtectedRoute />}>
          <Route element={<DrawerRoute />}>
            <Route path="/inventory/products/new" element={<ProductFormPage />} />
            <Route path="/inventory/products/:productId" element={<ProductFormPage />} />
            <Route path="/inventory/suppliers/:supplierId" element={<SupplierDetailPage />} />
            <Route path="/inventory/purchases/:purchaseId" element={<PurchaseDetailPage />} />
            <Route path="/inventory/transfers/:transferId" element={<TransferDetailPage />} />
            <Route path="/customers/new" element={<CustomerFormPage />} />
            <Route path="/customers/:customerId" element={<CustomerDetailPage />} />
            <Route path="/customers/:customerId/edit" element={<CustomerFormPage />} />
            <Route path="/sales/:saleId" element={<ReceiptPage />} />
            <Route path="/payments/transactions/:attemptId" element={<MerchantTransactionPage />} />
            <Route path="/devices/:deviceId" element={<DeviceDetailPage />} />
            <Route path="/till/:sessionId" element={<TillReportPage />} />
            <Route path="/support/messages/:threadId" element={<SupportThreadPage />} />
          </Route>
        </Route>
        <Route path="*" element={null} />
      </Routes>
    )}
    <Routes location={background ?? location}>
      <Route element={<GuestRoute />}>
        <Route path="/" element={<LandingRoute />} />
        <Route path="/welcome" element={<WelcomePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignUpPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      </Route>

      {/* Reachable while authenticated or not, since they manage the user's session directly */}
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/auth/callback" element={<AuthCallbackPage />} />
      <Route path="/auth/continue" element={<AuthEntryRedirect />} />

      {/* Public legal pages linked from the landing page footer */}
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/terms" element={<TermsPage />} />
      {/* The sample sell screen, linked from the landing page */}
      <Route path="/demo" element={<DemoPage />} />

      <Route element={<OnboardingRoute />}>
        <Route path="/onboarding" element={<OnboardingPage />} />
      </Route>

      <Route element={<WorkspaceRoute />}>
        <Route path="/workspace" element={<WorkspaceSelectionPage />} />
      </Route>

      <Route element={<ProtectedRoute />}>
        {/* the register: full-screen, no admin chrome */}
        <Route element={<RegisterLayout />}>
          <Route path="/sales/checkout" element={<CheckoutPage />} />
        </Route>
        <Route element={<AppLayout />}>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/inventory/products" element={<ProductsPage />} />
          <Route path="/inventory/products/bulk-import" element={<BulkImportPage />} />
          <Route path="/inventory/products/new" element={<ProductFormPage />} />
          <Route path="/inventory/products/:productId" element={<ProductFormPage />} />
          <Route path="/inventory/categories" element={<CategoriesPage />} />
          <Route path="/inventory/stock" element={<StockAdjustmentPage />} />
          <Route path="/inventory/lots" element={<StockLotsPage />} />
          <Route path="/inventory/restock" element={<RestockHubPage />} />
          <Route path="/inventory/receive" element={<ReceiveStockPage />} />
          <Route path="/inventory/suppliers" element={<SuppliersPage />} />
          <Route path="/inventory/suppliers/:supplierId" element={<SupplierDetailPage />} />
          <Route path="/inventory/purchases/:purchaseId" element={<PurchaseDetailPage />} />
          <Route path="/inventory/count" element={<StockCountPage />} />
          <Route path="/inventory/transfers" element={<TransfersPage />} />
          <Route path="/inventory/transfers/:transferId" element={<TransferDetailPage />} />
          <Route path="/inventory/low-stock" element={<LowStockPage />} />
          <Route path="/inventory/labels" element={<LabelsPage />} />
          <Route path="/sales" element={<SalesHubPage />} />
          <Route path="/sales/history" element={<SalesHistoryPage />} />
          <Route path="/sales/:saleId" element={<ReceiptPage />} />
          <Route path="/customers" element={<CustomersListPage />} />
          <Route path="/customers/new" element={<CustomerFormPage />} />
          <Route path="/customers/owing" element={<WhoOwesPage />} />
          <Route path="/customers/:customerId" element={<CustomerDetailPage />} />
          <Route path="/customers/:customerId/edit" element={<CustomerFormPage />} />
          <Route path="/payments" element={<PaymentsPage />} />
          <Route path="/payments/transactions/:attemptId" element={<MerchantTransactionPage />} />
          <Route path="/payments/reconciliation" element={<ReconciliationPage />} />
          <Route path="/settings/payments/moniepoint" element={<MoniepointSettingsPage />} />
          <Route path="/expenses" element={<ExpensesPage />} />
          <Route path="/activity" element={<BusinessActivityPage />} />
          <Route path="/jobs" element={<JobsPage />} />
          <Route path="/devices" element={<DevicesPage />} />
          <Route path="/devices/:deviceId" element={<DeviceDetailPage />} />
          <Route path="/staff" element={<StaffPage />} />
          <Route path="/reports" element={<ReportsPage />} />
          <Route path="/billing" element={<BillingPage />} />
          {/* The printable invoice or receipt, opened from the billing list. Inside
              the merchant shell so it inherits the same auth and access guard as
              the rest of the customer app; the shell's chrome is removed by the
              print stylesheet rather than by a second, unprotected layout. */}
          <Route path="/billing/documents/:number" element={<BillingDocumentPage />} />
          <Route path="/more" element={<MorePage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/till" element={<TillPage />} />
          <Route path="/till/history" element={<TillHistoryPage />} />
          <Route path="/till/:sessionId" element={<TillReportPage />} />
          <Route path="/settings/usetally/callback" element={<UsetallyCallbackPage />} />
          <Route path="/support" element={<SupportPage />} />
          <Route path="/support/messages/:threadId" element={<SupportThreadPage />} />
          <Route path="/kitchen" element={<KitchenPage />} />
          <Route path="/pharmacy/expiry" element={<ExpiryAlertsPage />} />
        </Route>

        {/* The platform console is a sibling of the merchant shell, not a child of
            it: a platform operator has no store, so the merchant sidebar, store
            switcher and bottom tabs must not render around these screens. */}
        <Route element={<PlatformAdminRoute />}>
          <Route
            path="/platform"
            element={
              <TwoStepGate>
                <PlatformProvider>
                  <PlatformLayout />
                </PlatformProvider>
              </TwoStepGate>
            }
          >
            <Route index element={<OverviewArea />} />
            <Route path="businesses" element={<BusinessesArea />} />
            <Route path="businesses/:orgId" element={<BusinessDetailArea />} />
            {/* Activation is the last area still being implemented. It routes to
                an honest stand-in rather than a blank page or a mock-up, so the
                navigation can never dead-end. */}
            <Route path="billing" element={<BillingArea />} />
            <Route path="activation" element={<ActivationArea />} />
            <Route path="support" element={<SupportArea />} />
            <Route path="integrations" element={<Navigate to="/platform/settings" replace />} />
            <Route path="health" element={<HealthArea />} />
            <Route path="developer" element={<DeveloperArea />} />
            <Route path="audit" element={<AuditArea />} />
            <Route path="usage" element={<UsageArea />} />
            <Route path="settings" element={<SettingsArea />} />
          </Route>

          {/* The new console: four areas, two-step sign-in. Replaces /platform once it's settled. */}
          <Route path="/admin" element={<TwoStepGate><AdminLayout /></TwoStepGate>}>
            <Route index element={<AdminOverview />} />
            <Route path="businesses" element={<AdminBusinesses />} />
            <Route path="businesses/:orgId" element={<AdminBusiness />} />
            <Route path="billing" element={<AdminBilling />} />
            <Route path="billing/plans/:planKey" element={<AdminPlan />} />
            <Route path="support" element={<AdminSupport />} />
            <Route path="integrations" element={<AdminIntegrations />} />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
    </Suspense>
  );
}
