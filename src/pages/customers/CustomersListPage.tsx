import { readScreen, saveScreen } from '../../utils/screenCache';
import { formatMoney } from '../../utils/format';
import { useEffect, useState } from 'react';
import { Link, useRefreshOnDrawerClose } from '../../routes/nav';
import { useSearchParams } from 'react-router-dom';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { RemindButton, useStoreName } from '../../components/RemindButton';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import { useBusinessContext } from '../../contexts/BusinessContext';
import { getBusinessExperience } from '../../config/businessExperience';
import { CustomerService } from '../../services/customer.service';
import { PageLoader } from '../../components/ui/PageLoader';
import { SectionState } from '../../components/ui/StateBlock';
import { Avatar, Card, Page, PageHeader, Stat, btn, cn, inputClass } from '../../components/kit';
import { SearchIcon } from '../../components/icons';
import type { Customer } from '../../types';
import { errorMessage } from '../../utils/errors';

export default function CustomersListPage() {
  const { profile } = useAuth();
  const { hasPermission, loading: permsLoading } = usePermissions();
  const { category } = useBusinessContext();
  const customerLabel = getBusinessExperience(category).terminology.customer.toLowerCase();
  const customersLabel = `${customerLabel}s`;
  const storeId = profile?.currentStoreId;

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  // "Owes you" is a view of this list (it used to be its own page, /customers/owing)
  const [params, setParams] = useSearchParams();
  const show: 'all' | 'owing' = params.get('show') === 'owing' ? 'owing' : 'all';
  const setShow = (v: 'all' | 'owing') => { const next = new URLSearchParams(params); if (v === 'owing') next.set('show', 'owing'); else next.delete('show'); setParams(next, { replace: true }); };
  const storeName = useStoreName();

  const canCreate = hasPermission('customer:create');

  useEffect(() => {
    if (!storeId) {
      setCustomers([]);
      setLoading(false);
      setError(`Choose a store to see ${customersLabel}.`);
      return;
    }
    let active = true;
    // the full list from last time shows at once; fresh data replaces it
    const key = search ? '' : `customers:${storeId}`;
    const shown = key ? readScreen<Customer[]>(key) : null;
    if (shown) { setCustomers(shown); setLoading(false); } else { setLoading(true); setCustomers([]); }
    setError(null);
    CustomerService.getCustomers(storeId, { search: search || undefined, isActive: true })
      .then((data) => { if (active) { setCustomers(data); if (key) saveScreen(key, data); } })
      .catch((err) => { if (active && !shown) setError(errorMessage(err, 'load customers')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [storeId, search, loadAttempt, customersLabel]);
  useRefreshOnDrawerClose(() => setLoadAttempt((n) => n + 1));

  if (permsLoading) return <PageLoader />;

  const title = `${customersLabel[0].toUpperCase()}${customersLabel.slice(1)}`;
  const owing = customers.filter((customer) => customer.balance > 0);
  const totalOwed = owing.reduce((sum, customer) => sum + customer.balance, 0);
  const totalPoints = customers.reduce((sum, customer) => sum + (customer.loyaltyPoints ?? 0), 0);

  return (
    <Page>
      <PageHeader
        title={title}
        subtitle={loading ? `Loading ${customersLabel}…` : error ? `${title} unavailable` : `${customers.length} ${customerLabel}${customers.length === 1 ? '' : 's'}`}
        actions={<>
          {canCreate && <Link className={btn('primary')} to="/customers/new">Add {customerLabel}</Link>}
        </>}
      />

      {!loading && !error && customers.length > 0 && !search && (
        <section className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4" aria-label={`${title} summary`}>
          <Stat label="Owed to you" value={formatMoney(totalOwed)} tone={totalOwed > 0 ? 'warn' : undefined}
            hint={owing.length ? `${owing.length} with a balance` : 'Nobody owes you'} />
          <Stat label={title} value={customers.length.toLocaleString('en-NG')} />
          <div className="hidden lg:block">
            <Stat label="Loyalty points held" value={totalPoints.toLocaleString('en-NG')} />
          </div>
        </section>
      )}

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <SegmentedControl label="Show" value={show} onChange={setShow}
          options={[{ value: 'all', label: 'All' }, { value: 'owing', label: owing.length ? `Owes you · ${owing.length}` : 'Owes you' }]} />
      <div className="relative min-w-0 flex-1">
        <SearchIcon width={17} height={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
        <input type="search" className={cn(inputClass, 'pl-9')} aria-label={`Search ${customersLabel}`}
          placeholder="Search by name, phone, or email" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      </div>

      <SectionState
        loading={loading}
        error={error}
        onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
        empty={show === 'owing' ? owing.length === 0 : customers.length === 0}
        emptyTitle={show === 'owing' ? (search ? `No matching ${customersLabel} owe you` : 'Nobody owes you') : search ? `No matching ${customersLabel}` : `No ${customersLabel} yet`}
        emptyBody={show === 'owing' ? 'Credit sales that aren\'t paid yet show here.' : search ? 'Try a different name, phone number, or email.' : `Add a ${customerLabel} to track purchases, balances, and loyalty.`}
      >
        {show === 'owing' ? (
          <Card padded={false} className="overflow-hidden">
            <ul className="m-0 list-none divide-y divide-line p-0">
              {[...owing].sort((a, b) => b.balance - a.balance).map((c) => (
                <li key={c.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
                  <Link to={`/customers/${c.id}`} className="flex min-w-0 flex-1 items-center gap-3 text-inherit no-underline">
                    <Avatar name={c.name} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-ink">{c.name}</span>
                      <span className="block truncate text-xs text-ink-3">{c.phone || 'No phone number'}</span>
                    </span>
                    <span className="ml-auto text-right text-sm font-semibold tabular-nums text-warn-ink">{formatMoney(c.balance)}<span className="sr-only"> owed</span></span>
                  </Link>
                  {c.phone ? <RemindButton customer={c} storeName={storeName} size="sm" className="self-end sm:self-auto" /> : <span className="self-end text-xs text-ink-3 sm:self-auto">Add a phone number to remind</span>}
                </li>
              ))}
            </ul>
          </Card>
        ) : (
        <Card padded={false} className="overflow-hidden">
          <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] gap-4 border-b border-line bg-subtle px-5 py-2.5 text-xs font-semibold uppercase tracking-[.06em] text-ink-3 md:grid" aria-hidden="true">
            <span>{customerLabel}</span><span>Contact</span><span className="text-right">Loyalty</span><span className="text-right">Owes you</span>
          </div>
          <ul className="m-0 list-none divide-y divide-line p-0">
            {customers.map((customer) => {
              const contact = customer.phone || customer.email || 'No contact info';
              const owes = customer.balance > 0;
              return (
                <li key={customer.id}>
                  <Link to={`/customers/${customer.id}`}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-3 text-inherit no-underline transition-colors hover:bg-subtle sm:px-5 md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
                    <span className="flex min-w-0 items-center gap-3">
                      <Avatar name={customer.name} />
                      <span className="min-w-0">
                        <span className="flex min-w-0 items-center gap-1.5"><span className="truncate text-sm font-medium text-ink">{customer.name}</span>{customer.isWholesaler && <span className="shrink-0 rounded-full bg-brand-soft px-1.5 py-0.5 text-[11px] font-semibold text-brand-ink">Wholesaler</span>}</span>
                        <span className="block truncate text-xs text-ink-3 md:hidden">{contact}</span>
                      </span>
                    </span>
                    <span className="hidden min-w-0 md:block">
                      <span className={cn('block truncate text-sm', customer.phone || customer.email ? 'text-ink-2' : 'text-ink-3')}>{contact}</span>
                      {customer.phone && customer.email && <span className="block truncate text-xs text-ink-3">{customer.email}</span>}
                    </span>
                    <span className="hidden text-right text-sm tabular-nums text-ink-2 md:block">
                      {customer.loyaltyPoints > 0 ? `${customer.loyaltyPoints.toLocaleString('en-NG')} pts` : '—'}
                    </span>
                    <span className="flex flex-col items-end gap-0.5 text-right">
                      {owes ? (
                        <span className="inline-flex h-7 items-center rounded-full bg-warn-soft px-2.5 text-[13px] font-semibold tabular-nums text-warn-ink">
                          {formatMoney(customer.balance)}<span className="sr-only"> owed</span>
                        </span>
                      ) : (
                        <span className="text-[13px] tabular-nums text-ink-3">{formatMoney(customer.balance)}<span className="sr-only"> owed</span></span>
                      )}
                      {customer.loyaltyPoints > 0 && <span className="text-xs tabular-nums text-ink-3 md:hidden">{customer.loyaltyPoints.toLocaleString('en-NG')} pts</span>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
        )}
      </SectionState>
    </Page>
  );
}
