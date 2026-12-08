import { useEffect, useState, type ReactNode } from 'react';
import { Link } from '../routes/nav';
import { useAuth } from '../contexts/AuthContext';
import { usePermissions } from '../hooks/usePermissions';
import { useBusinessContext } from '../contexts/BusinessContext';
import { StoreService } from '../services/store.service';
import { OrganizationService } from '../services/organization.service';
import { Button } from '../components/ui/Button';
import { FormField } from '../components/ui/FormField';
import { PageLoader } from '../components/ui/PageLoader';
import { StateBlock } from '../components/ui/StateBlock';
import { BUSINESS_CATEGORIES, type BusinessCategory } from '../config/businessModules';
import type { Store } from '../types';
import { ThemeSelect } from '../components/ThemeSelect';
import { TextSizeSelect } from '../components/TextSizeSelect';
import { UsetallyConnection } from '../components/UsetallyConnection';
import { DailyEmailCard, PrivacyDataCard } from '../components/PrivacyData';
import { DiscountLimitCard } from '../components/settings/DiscountLimitCard';
import { BankDetailsCard } from '../components/settings/BankDetailsCard';
import { BranchesCard } from '../components/settings/BranchesCard';
import { useToast } from '../components/ui/Toast';
import { Card, CardHead, Page, PageHeader, cn } from '../components/kit';
import { ChevronRightIcon } from '../components/icons';
import { errorMessage } from '../utils/errors';

export default function SettingsPage() {
  const toast = useToast();
  const { profile } = useAuth();
  const { hasPermission, roleName, loading: permsLoading } = usePermissions();
  const { category: currentCategory, config, refresh: refreshBusiness } = useBusinessContext();
  const storeId = profile?.currentStoreId;
  const orgId = profile?.currentOrgId;
  const canUpdate = hasPermission('store:update');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [store, setStore] = useState<Store | null>(null);
  // the details show as a summary; the form opens on Edit
  const [editingDetails, setEditingDetails] = useState(false);

  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [pendingCategory, setPendingCategory] = useState<BusinessCategory | ''>(currentCategory);
  const [savingCategory, setSavingCategory] = useState(false);

  useEffect(() => {
    setPendingCategory(currentCategory);
  }, [currentCategory]);

  useEffect(() => {
    if (!storeId) {
      setLoading(false);
      return;
    }
    StoreService.getStore(storeId)
      .then((s) => {
        setStore(s);
        setName(s.name);
        setPhone(s.phone ?? '');
        setEmail(s.email ?? '');
        setAddress(s.address ?? '');
        setCity(s.city ?? '');
        setState(s.state ?? '');
      })
      .catch((err) => setError(errorMessage(err, 'load your store')))
      .finally(() => setLoading(false));
  }, [storeId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!storeId) return;

    setSaving(true);
    setError(null);
    const toastId = toast.loading('Saving store settings…', { dedupeKey: 'store-settings' });
    try {
      const updated = await StoreService.updateStore(storeId, {
        name,
        phone: phone || undefined,
        email: email || undefined,
        address: address || undefined,
        city: city || undefined,
        state: state || undefined,
      });
      setStore(updated);
      setEditingDetails(false);
      toast.update(toastId, { variant: 'success', message: 'Settings saved', description: 'Your store details are up to date.' });
    } catch (err: any) {
      const message = errorMessage(err, 'save settings');
      setError(message);
      toast.update(toastId, { variant: 'error', message: 'Settings not saved', description: message });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCategory = async () => {
    if (!orgId || !pendingCategory || pendingCategory === currentCategory) {
      setShowCategoryPicker(false);
      return;
    }
    setSavingCategory(true);
    setError(null);
    const toastId = toast.loading('Updating business type…', { dedupeKey: 'business-type' });
    try {
      await OrganizationService.updateBusinessCategory(orgId, pendingCategory);
      await refreshBusiness();
      setShowCategoryPicker(false);
      toast.update(toastId, { variant: 'success', message: 'Business type updated' });
    } catch (err: any) {
      const message = errorMessage(err, 'change the business type');
      setError(message);
      toast.update(toastId, { variant: 'error', message: 'Business type was not updated', description: message });
    } finally {
      setSavingCategory(false);
    }
  };

  if (permsLoading || loading) return <PageLoader />;

  return (
    <Page width="form">
      <PageHeader title="Settings" subtitle="Your store, how you sell, and this device" />

      {error && <div className="mb-4 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">{error}</div>}

      <div className="flex flex-col gap-8">
        <Group label="Store">
        {!store ? (
          <Card>
            <StateBlock variant="unavailable" title="No store selected" body="Choose a store first." />
          </Card>
        ) : (
          <Card>
            {editingDetails ? (
              <form onSubmit={handleSubmit} aria-labelledby="store-details-title">
                <CardHead title={<span id="store-details-title">Store details</span>} hint="Shown on receipts and invoices" />
                <FormField id="store-name" label="Store name" value={name} onChange={setName} required />
                <div className="grid gap-x-4 sm:grid-cols-2">
                  <FormField id="store-phone" label="Phone" value={phone} onChange={setPhone} placeholder="Optional" />
                  <FormField id="store-email" label="Email" type="email" value={email} onChange={setEmail} placeholder="Optional" />
                </div>
                <FormField id="store-address" label="Address" value={address} onChange={setAddress} placeholder="Optional" />
                <div className="grid gap-x-4 sm:grid-cols-2">
                  <FormField id="store-city" label="City" value={city} onChange={setCity} placeholder="Optional" />
                  <FormField id="store-state" label="State" value={state} onChange={setState} placeholder="Optional" />
                </div>
                <div className="mt-2 flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
                  <Button type="button" variant="ghost" onClick={() => setEditingDetails(false)}>Cancel</Button>
                  <Button type="submit" loading={saving} className="w-full sm:w-auto">Save changes</Button>
                </div>
              </form>
            ) : (
              <section aria-labelledby="store-details-title">
                <div className="flex items-start justify-between gap-3">
                  <CardHead title={<span id="store-details-title">Store details</span>}
                    hint={canUpdate ? 'Shown on receipts and invoices' : 'Only managers with store access can change these details'} />
                  {canUpdate && <Button variant="outline" onClick={() => setEditingDetails(true)} className="shrink-0">Edit</Button>}
                </div>
                <div className="text-sm text-ink-2">
                  <p className="m-0 font-medium text-ink">{store.name}</p>
                  {[store.phone, store.email].filter(Boolean).length > 0 && <p className="m-0 mt-0.5">{[store.phone, store.email].filter(Boolean).join(' · ')}</p>}
                  {[store.address, store.city, store.state].filter(Boolean).length > 0 && <p className="m-0 mt-0.5">{[store.address, store.city, store.state].filter(Boolean).join(', ')}</p>}
                  {canUpdate && !store.phone && !store.address && <button type="button" className="mt-2 text-[13px] font-semibold text-brand" onClick={() => setEditingDetails(true)}>+ Add phone and address for receipts</button>}
                  <p className="m-0 mt-2 text-xs text-ink-3">{store.currency} · {store.timezone}</p>
                </div>
              </section>
            )}
          </Card>
        )}

        {/* only the business owner opens or switches branches here */}
        {roleName === 'owner' && <BranchesCard />}

        {canUpdate && (
          <Card aria-labelledby="business-type-title">
            {showCategoryPicker ? (
              <>
                <CardHead title={<span id="business-type-title">Business type</span>} hint="Changes the words, menus and reports TrackOja shows you" />
                <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Business types">
                  {BUSINESS_CATEGORIES.map((cat) => {
                    const selected = pendingCategory === cat.value;
                    return (
                      <button
                        key={cat.value}
                        type="button"
                        aria-pressed={selected}
                        className={cn('flex min-h-[56px] flex-col items-start justify-center rounded-lg border px-3.5 py-2.5 text-left transition-colors',
                          selected ? 'border-brand bg-brand-soft ring-1 ring-brand' : 'border-line-strong bg-surface hover:bg-subtle')}
                        onClick={() => setPendingCategory(cat.value)}
                      >
                        <span className={cn('text-sm font-semibold', selected ? 'text-brand-ink' : 'text-ink')}>{cat.label}</span>
                        <span className="mt-0.5 text-xs leading-4 text-ink-3">{cat.description}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button variant="ghost" onClick={() => { setShowCategoryPicker(false); setPendingCategory(currentCategory); }}>
                    Cancel
                  </Button>
                  <Button variant="outline" onClick={handleSaveCategory} loading={savingCategory} disabled={!pendingCategory}>
                    Save business type
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="business-type-title" className="m-0 text-sm font-medium text-ink">Business type</h2>
                  <p className="m-0 mt-0.5 truncate text-[13px] text-ink-3">{config.label}</p>
                </div>
                <Button variant="outline" onClick={() => setShowCategoryPicker(true)} className="btn-sm shrink-0">
                  Change
                </Button>
              </div>
            )}
          </Card>
        )}

        {store && storeId && <DiscountLimitCard storeId={storeId} canUpdate={canUpdate} />}
        {store && storeId && <BankDetailsCard storeId={storeId} canUpdate={canUpdate} />}
        </Group>

        <Group label="Plan, devices and payments">
          {canUpdate && <LinkRow to="/billing" title="Subscription" body="Your TrackOja plan, payments and receipts" />}
          {hasPermission('devices:view') && <LinkRow to="/devices" title="Devices" body="Phones, tablets and card terminals that can sell for this store" />}
          <LinkRow to="/settings/payments/moniepoint" title="Moniepoint POS" body="Connect card terminals for customer payments" />
        </Group>

        {store && storeId && (
          <Group label="Connections and email">
            {canUpdate && <UsetallyConnection storeId={storeId} storeName={store.name} />}
            <DailyEmailCard storeId={storeId} canUpdate={canUpdate} />
          </Group>
        )}

        {store && storeId && (
          <Group label="Your data">
            <PrivacyDataCard storeId={storeId} storeName={store.name} orgId={orgId} canExport={canUpdate} />
          </Group>
        )}

        <Group label="This device">
          <div><ThemeSelect /></div>
          <div><TextSizeSelect /></div>
        </Group>
      </div>
    </Page>
  );
}

/** A settings group: a small label, then one panel of rows */
function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label}>
      <h2 className="label-mono m-0 mb-2.5">{label}</h2>
      <div className="settings-panel">{children}</div>
    </section>
  );
}

/** A row that opens another screen */
function LinkRow({ to, title, body }: { to: string; title: string; body: string }) {
  return (
    <Link to={to} className="flex min-h-14 items-center gap-3 text-inherit no-underline hover:bg-hover!">
      <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-ink">{title}</span><span className="block text-[13px] text-ink-3">{body}</span></span>
      <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3" />
    </Link>
  );
}
