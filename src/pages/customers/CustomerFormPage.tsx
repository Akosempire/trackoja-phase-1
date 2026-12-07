import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Link, useNavigate } from '../../routes/nav';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import { CustomerService } from '../../services/customer.service';
import { Button } from '../../components/ui/Button';
import { FormField } from '../../components/ui/FormField';
import { PageLoader } from '../../components/ui/PageLoader';
import { Card, Page, PageHeader, btn, cn, inputClass } from '../../components/kit';
import { errorMessage } from '../../utils/errors';
import { useConfirm } from '../../components/ui/Confirm';

export default function CustomerFormPage() {
  const askConfirm = useConfirm();
  const { customerId } = useParams<{ customerId: string }>();
  const isNew = !customerId || customerId === 'new';
  const navigate = useNavigate();
  const { user, profile } = useAuth();
  const { hasPermission } = usePermissions();
  const storeId = profile?.currentStoreId;

  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [creditLimit, setCreditLimit] = useState('0');
  const [isWholesaler, setIsWholesaler] = useState(false);
  // optional fields stay behind a link until someone needs them
  const [moreContactOpen, setMoreContactOpen] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const linkBtn = 'text-[13px] font-semibold text-brand';

  const canUpdate = hasPermission('customer:update');
  // only owners and managers decide who gets wholesale prices
  const canMarkWholesaler = hasPermission('price:edit');
  const canDelete = hasPermission('customer:delete');

  useEffect(() => {
    if (isNew || !customerId) return;
    setLoading(true);
    CustomerService.getCustomer(customerId)
      .then((customer) => {
        setName(customer.name);
        setPhone(customer.phone ?? '');
        setEmail(customer.email ?? '');
        setAddress(customer.address ?? '');
        setNotes(customer.notes ?? '');
        setCreditLimit(String(customer.creditLimit));
        setIsWholesaler(Boolean(customer.isWholesaler));
      })
      .catch((err) => setError(errorMessage(err, 'load this customer')))
      .finally(() => setLoading(false));
  }, [isNew, customerId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!storeId || !user) return;

    setSaving(true);
    setError(null);
    try {
      if (isNew) {
        const customer = await CustomerService.createCustomer(storeId, user.id, {
          name,
          phone: phone || undefined,
          email: email || undefined,
          address: address || undefined,
          notes: notes || undefined,
          creditLimit: Number(creditLimit) || 0,
          ...(canMarkWholesaler ? { isWholesaler } : {}),
        });
        navigate(`/customers/${customer.id}`, { replace: true });
      } else if (customerId) {
        await CustomerService.updateCustomer(customerId, {
          name,
          phone: phone || undefined,
          email: email || undefined,
          address: address || undefined,
          notes: notes || undefined,
          creditLimit: Number(creditLimit) || 0,
          ...(canMarkWholesaler ? { isWholesaler } : {}),
        });
        navigate(`/customers/${customerId}`);
      }
    } catch (err: any) {
      setError(errorMessage(err, 'save the customer'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!customerId || isNew) return;
    if (!(await askConfirm({ title: 'Delete this customer?', consequence: 'Their past sales stay in your reports, but their details, credit and points are gone. This can\'t be undone.', confirmLabel: 'Delete customer', danger: true }))) return;
    setError(null);
    try {
      await CustomerService.deleteCustomer(customerId);
      navigate('/customers');
    } catch (err: any) {
      setError(errorMessage(err, 'delete the customer'));
    }
  };

  if (loading) return <PageLoader />;

  const readOnly = !isNew && !canUpdate;
  const label = 'mb-1.5 block text-[13px] font-medium text-ink-2';
  const backTo = isNew ? '/customers' : `/customers/${customerId}`;

  return (
    <Page width="form">
      <PageHeader
        title={isNew ? 'Add customer' : 'Edit customer'}
        subtitle={isNew ? 'Only a name is required. Add a phone number to find them quickly at checkout.' : readOnly ? 'You can view these details but not change them.' : 'Update contact details and credit settings.'}
      />

      {error && <div className="mb-4 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">{error}</div>}

      <form className="flex flex-col gap-4 lg:gap-6" onSubmit={handleSubmit}>
        <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0 lg:gap-6">
          <Card aria-labelledby="customer-contact-title">
            <div className="mb-4">
              <h2 id="customer-contact-title" className="m-0 text-[14px] font-medium text-ink">Contact</h2>
            </div>
            <FormField id="customer-name" label="Name" value={name} onChange={setName} required placeholder="e.g. Mrs Bisi Adeyemi" autoComplete="off" />
            <div className="[&>.form-group]:mb-0">
              <FormField id="customer-phone" label="Phone" type="tel" inputMode="tel" value={phone} onChange={setPhone} placeholder="Optional" autoComplete="off" />
            </div>
            {moreContactOpen || email !== '' || address !== '' ? (
              <div className="mt-4 [&>.form-group:last-child]:mb-0">
                <FormField id="customer-email" label="Email" type="email" value={email} onChange={setEmail} placeholder="Optional" autoComplete="off" />
                <FormField id="customer-address" label="Address" value={address} onChange={setAddress} placeholder="Optional" />
              </div>
            ) : (
              !readOnly && <button type="button" className={cn(linkBtn, 'mt-3 block')} onClick={() => setMoreContactOpen(true)}>+ Add email or address</button>
            )}
          </Card>

          <Card aria-labelledby="customer-options-title">
            <h2 id="customer-options-title" className="sr-only">Wholesale, credit and notes</h2>
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-accent)]" checked={isWholesaler} disabled={!canMarkWholesaler} onChange={(e) => setIsWholesaler(e.target.checked)} />
              <span>
                <span className="block text-[14px] font-medium text-ink">Wholesaler</span>
                <span className="block text-[13px] text-ink-3">{canMarkWholesaler
                  ? 'Gets wholesale prices on every sale.'
                  : 'Only an owner or manager can mark a customer as a wholesaler.'}</span>
              </span>
            </label>

            <div className="mt-4 border-t border-line pt-4">
              {creditOpen || Number(creditLimit) > 0 ? (
                <div className="max-w-60">
                  <div className="flex items-baseline justify-between gap-2">
                    <label className={label} htmlFor="customer-credit-limit">Credit limit</label>
                    {!readOnly && <button type="button" className="text-xs font-semibold text-ink-3 hover:text-ink" onClick={() => { setCreditLimit('0'); setCreditOpen(false); }}>Remove</button>}
                  </div>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-3" aria-hidden="true">₦</span>
                    <input id="customer-credit-limit" name="customer-credit-limit" className={cn(inputClass, 'pl-7 tabular-nums')} type="number" inputMode="decimal" min={0} step="any"
                      value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} />
                  </div>
                  <span className="mt-1 block text-xs text-ink-3">The most they can owe you at once.</span>
                </div>
              ) : (
                !readOnly && <button type="button" className={cn(linkBtn, 'block')} onClick={() => setCreditOpen(true)}>+ Let them buy on credit</button>
              )}

              {notesOpen || notes !== '' ? (
                <div className="mt-4">
                  <label className={label} htmlFor="customer-notes">Notes</label>
                  <textarea id="customer-notes" name="customer-notes" rows={3} className={cn(inputClass, 'h-auto min-h-20 py-2.5')}
                    value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
                </div>
              ) : (
                !readOnly && <button type="button" className={cn(linkBtn, 'mt-3 block')} onClick={() => setNotesOpen(true)}>+ Add a note</button>
              )}
            </div>
          </Card>
        </fieldset>

        {!readOnly && (
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              {!isNew && canDelete && (
                <Button type="button" variant="danger" onClick={handleDelete}>
                  Delete
                </Button>
              )}
            </div>
            <div className="flex gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
              <Link className={btn('outline')} to={backTo}>Cancel</Link>
              <Button type="submit" loading={saving}>
                {isNew ? 'Add customer' : 'Save changes'}
              </Button>
            </div>
          </div>
        )}
      </form>
    </Page>
  );
}
