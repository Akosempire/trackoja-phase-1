import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link, useNavigate } from '../../routes/nav';
import { BusinessCategoryPicker } from '../../components/BusinessCategoryPicker';
import { BusinessCategoryIllustration } from '../../components/BusinessCategoryIllustration';
import { Button } from '../../components/ui/Button';
import { FormField } from '../../components/ui/FormField';
import { PageLoader } from '../../components/ui/PageLoader';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { BrandLockup } from '../../components/AuthLayout';
import { Card, Pill, cn } from '../../components/kit';
import { APP_NAME } from '../../config/brand';
import { CONTACT_PATH } from '../landing/landingContent';
import { BrandMark } from '../../components/BrandMark';
import { useToast } from '../../components/ui/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { BUSINESS_CATEGORIES, type BusinessCategory } from '../../config/businessModules';
import { OrganizationService } from '../../services/organization.service';
import {
  SubscriptionService,
  type CheckoutPreview,
  type PublishedPlan,
  type BillingAvailability,
  type TrialActivation,
} from '../../services/subscription.service';
import { formatDate, formatMoney, formatSeatLimit } from '../../utils/format';
import { errorDetail, errorMessage } from '../../utils/errors';
import { trackProblem, trackStep, type JourneyStep } from '../../utils/signupJourney';

type Step = 'welcome' | 'category' | 'business' | 'plan' | 'preview' | 'payment' | 'verifying' | 'complete';
type Cycle = 'monthly' | 'annual';

function versionFor(plan: PublishedPlan, cycle: Cycle) {
  return cycle === 'monthly' ? plan.monthlyVersionId : plan.annualVersionId;
}

function failureMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error) return cause.message;
  if (cause && typeof cause === 'object' && 'message' in cause && typeof cause.message === 'string') {
    return cause.message;
  }
  return fallback;
}

export default function OnboardingPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, refreshProfile } = useAuth();
  const toast = useToast();
  const [step, setStep] = useState<Step>('welcome');
  const [selectedCategory, setSelectedCategory] = useState<BusinessCategory | ''>('');
  const [organizationName, setOrganizationName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [billingEmail, setBillingEmail] = useState(user?.email ?? '');
  // the account's email arrives a moment after the first paint
  useEffect(() => { if (user?.email) setBillingEmail((v) => v || user.email!); }, [user?.email]);
  const [plans, setPlans] = useState<PublishedPlan[]>([]);
  const [cycle, setCycle] = useState<Cycle>('monthly');
  const [selectedPlan, setSelectedPlan] = useState<PublishedPlan | null>(null);
  const [preview, setPreview] = useState<CheckoutPreview | null>(null);
  const [billing, setBilling] = useState<BillingAvailability | null>(null);
  const [trial, setTrial] = useState<TrialActivation | null>(null);
  const canPay = billing?.paymentSystem === 'LIVE';
  const canTrial = Boolean(billing?.trialEnabled);
  // a free trial is always offered when it's switched on; paying now is optional
  const [mode, setMode] = useState<'trial' | 'pay'>('trial');
  const trialFlow = mode === 'trial';
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [pendingReference, setPendingReference] = useState<string | null>(null);

  const callbackReference = searchParams.get('reference') ?? searchParams.get('trxref');

  // the sign-up journey for the admin console: where they are, and what went wrong there
  const journeyStep: JourneyStep = step === 'welcome' || step === 'category' ? 'business_type'
    : step === 'business' ? 'business_created' : step === 'complete' ? 'dashboard' : 'plan_page';
  useEffect(() => { if (!loading) trackStep('onboarding', { once: true }); }, [loading]);
  useEffect(() => { if (step === 'plan') trackStep('plan_page', { once: true }); }, [step]);
  useEffect(() => { if (error) trackProblem(journeyStep, error); }, [error]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    Promise.all([SubscriptionService.getOnboarding(), SubscriptionService.getPublishedPlans(), SubscriptionService.getBillingAvailability()])
      .then(([progress, catalogue, availability]) => {
        if (!alive) return;
        setPlans(catalogue);
        setBilling(availability);
        if (progress.businessCategory && BUSINESS_CATEGORIES.some((item) => item.value === progress.businessCategory)) {
          setSelectedCategory(progress.businessCategory as BusinessCategory);
        }
        if (callbackReference) setStep('verifying');
        else if (availability.paymentSystem === 'LIVE' && progress.state === 'payment_pending' && progress.checkoutReference) {
          setPendingReference(progress.checkoutReference);
          setStep('payment');
        } else if (progress.orgId) setStep('plan');
        else if (progress.businessCategory) setStep('business');
      })
      .catch((cause) => setError(errorMessage(cause, 'load your setup')))
      .finally(() => setLoading(false));
    return () => { alive = false; };
  }, [callbackReference, loadAttempt]);

  useEffect(() => {
    if (!callbackReference || step !== 'verifying') return;
    const toastId = toast.loading('Verifying your payment…', { dedupeKey: 'onboarding-verification' });
    SubscriptionService.verifyPayment(callbackReference)
      .then(async (result) => {
        if (!result.settled) throw new Error("Your payment isn't confirmed yet. Check again in a minute.");
        toast.update(toastId, {
          variant: 'success',
          message: result.testData ? 'Test payment verified' : 'Payment verified',
          description: `${APP_NAME} access is active for this business.`,
        });
        setPendingReference(callbackReference);
        trackStep('paid');
        setStep('complete');
      })
      .catch((cause) => {
        const message = errorMessage(cause, 'check your payment');
        setError(message);
        setPendingReference(callbackReference);
        setStep('payment');
        toast.update(toastId, { variant: 'error', message: 'Payment not verified', description: message });
      });
  }, [callbackReference, step, navigate, refreshProfile, toast]);

  const chosen = useMemo(
    () => BUSINESS_CATEGORIES.find((item) => item.value === selectedCategory),
    [selectedCategory],
  );

  async function createBusiness(event: FormEvent) {
    event.preventDefault();
    if (!selectedCategory) return;
    setBusy(true);
    setError(null);
    const toastId = toast.loading('Creating your business…', { dedupeKey: 'onboarding-business' });
    try {
      await OrganizationService.createOnboardingBusiness({
        businessName: organizationName,
        storeName,
        businessCategory: selectedCategory,
        billingEmail,
      });
    } catch (cause) {
      const message = failureMessage(cause, 'Business could not be created.');
      setError(message);
      toast.update(toastId, { variant: 'error', message: 'Business was not created', description: message });
      setBusy(false);
      return;
    }

    // The database has already committed. A profile refresh error cannot
    // truthfully be reported as a failed business creation.
    let profileRefreshed = true;
    try {
      await refreshProfile();
    } catch {
      profileRefreshed = false;
    }
    toast.update(toastId, {
      variant: 'success',
      message: 'Business created',
      description: profileRefreshed
        ? 'Now choose a plan for your business.'
        : 'Choose a plan. Your account details will refresh when you next sign in.',
    });
    trackStep('business_created');
    setStep('plan');
    setBusy(false);
  }

  function continueFromCategory() {
    if (!selectedCategory) return;
    setError(null);
    // The category is saved atomically by create_onboarding_business together
    // with the business profile. No separate RPC is needed at this step.
    trackStep('business_type');
    setStep('business');
  }

  async function review(plan: PublishedPlan, how: 'trial' | 'pay') {
    const planVersionId = versionFor(plan, cycle);
    if (!planVersionId) return;
    setMode(how);
    setBusy(true);
    setSelectedPlan(plan);
    setError(null);
    try {
      const value = await SubscriptionService.getCheckoutPreview(planVersionId);
      setSelectedPlan(plan);
      setPreview(value);
      setStep('preview');
    } catch (cause) {
      const message = errorMessage(cause, 'load the price summary');
      setError(message);
      toast.error('Billing preview unavailable', { description: message });
    } finally {
      setBusy(false);
    }
  }

  async function startCheckout() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const toastId = toast.loading(trialFlow ? 'Starting your free trial…' : 'Opening secure checkout…', { dedupeKey: 'onboarding-checkout' });
    try {
      if (trialFlow) {
        setTrial(await SubscriptionService.startTrial(preview.planVersionId));
        toast.update(toastId, { variant: 'success', message: 'Your free trial has started' });
        trackStep('trial_started');
        setStep('complete');
        setBusy(false);
        return;
      }
      const result = await SubscriptionService.startPlanCheckout(
        preview.planVersionId,
        `${window.location.origin}/onboarding`,
      );
      toast.dismiss(toastId);
      trackStep('payment_started');
      window.location.assign(result.authorizationUrl);
    } catch (cause) {
      const message = errorDetail(cause);
      setError(message);
      toast.update(toastId, { variant: 'error', message: 'Checkout unavailable', description: message });
      setBusy(false);
    }
  }

  /** "Skip for now": a free trial on the recommended plan, nothing to pay */
  async function skipToTrial() {
    const plan = plans.find((p) => p.isDefault && versionFor(p, cycle)) ?? plans.find((p) => versionFor(p, cycle));
    const planVersionId = plan && versionFor(plan, cycle);
    if (!plan || !planVersionId) return;
    setMode('trial');
    setSelectedPlan(plan);
    setBusy(true);
    setError(null);
    const toastId = toast.loading('Starting your free trial…', { dedupeKey: 'onboarding-checkout' });
    try {
      setTrial(await SubscriptionService.startTrial(planVersionId));
      toast.update(toastId, { variant: 'success', message: 'Your free trial has started' });
      trackStep('trial_started');
      setStep('complete');
    } catch (cause) {
      const message = errorDetail(cause);
      setError(message);
      toast.update(toastId, { variant: 'error', message: "Your trial didn't start", description: message });
    } finally { setBusy(false); }
  }

  async function checkPendingPayment() {
    if (!pendingReference) return;
    setBusy(true);
    setError(null);
    const toastId = toast.loading('Checking payment…', { dedupeKey: 'onboarding-payment-check' });
    try {
      const result = await SubscriptionService.verifyPayment(pendingReference);
      if (!result.settled) throw new Error("Your payment isn't confirmed yet. Check again in a minute.");
      toast.update(toastId, { variant: 'success', message: 'Payment verified' });
      trackStep('paid');
      setStep('complete');
    } catch (cause) {
      const message = errorMessage(cause, 'check your payment');
      setError(message);
      toast.update(toastId, { variant: 'error', message: 'Payment not verified', description: message });
    } finally { setBusy(false); }
  }

  async function enterTrackOja() {
    setBusy(true);
    try {
      await refreshProfile();
      trackStep('dashboard');
      navigate('/dashboard', { replace: true });
    } catch {
      setError("Your plan is active, but your business didn't open. Try again.");
    } finally { setBusy(false); }
  }

  if (!loading && !billing) {
    return (
      <OnboardingShell>
        <div className="mx-auto max-w-[520px]">
          <Card className="text-center">
            <h1 className="m-0 text-ink font-serif font-normal tracking-[-0.01em] text-[26px] leading-[32px]">Couldn't load your setup</h1>
            <p role="alert" className="m-0 mt-2 text-sm text-danger">{error ?? 'Plan availability could not be loaded.'}</p>
            <div className="mt-5 flex justify-center"><Button onClick={() => setLoadAttempt((value) => value + 1)}>Try again</Button></div>
          </Card>
        </div>
      </OnboardingShell>
    );
  }

  if (loading || step === 'verifying') return <PageLoader />;

  const currentStep = { welcome: 0, category: 0, business: 0, plan: 1, preview: 2, payment: 3, verifying: 3, complete: 3 }[step];
  const wide = step === 'category' || step === 'plan';

  return (
    <OnboardingShell
      progress={
        <ol className="m-0 flex list-none items-center gap-1.5 p-0 sm:gap-2" aria-label="Onboarding progress">
          {['Business', 'Plan', 'Review', 'Activate'].map((label, index) => {
            const done = index < currentStep;
            const active = index === currentStep;
            return (
              <li key={label} className="flex min-w-0 items-center gap-1.5 sm:gap-2" aria-current={active ? 'step' : undefined}>
                {index > 0 && <span aria-hidden="true" className={cn('h-px w-3 sm:w-6', index <= currentStep ? 'bg-brand' : 'bg-line-strong')} />}
                <span aria-hidden="true" className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums',
                  done && 'bg-brand text-white', active && 'bg-brand-soft text-brand-ink ring-1 ring-brand', !done && !active && 'bg-tray text-ink-3')}>{index + 1}</span>
                <span className={cn('text-[13px] font-medium', active ? 'text-ink' : 'hidden text-ink-3 md:inline')}>{label}</span>
              </li>
            );
          })}
        </ol>
      }
    >
      <div className={cn('mx-auto w-full', step === 'plan' && plans.length >= 4 ? 'max-w-[1160px]' : wide ? 'max-w-[960px]' : 'max-w-[560px]')}>
        {error && <div className="mb-5 rounded-md bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger" role="alert">{error}</div>}

        {step === 'welcome' && (
          <Card className="px-6 py-8 text-center sm:px-10 sm:py-12">
            <BrandMark className="mx-auto size-14" />
            <p className="m-0 mt-6 text-[13px] font-medium text-ink-3">{APP_NAME}</p>
            <h1 className="m-0 mt-1 text-ink font-serif font-normal tracking-[-0.01em] text-[30px] leading-[36px] sm:text-[40px] sm:leading-[48px] text-balance">Welcome to {APP_NAME}</h1>
            <p className="m-0 mx-auto mt-2 max-w-[420px] text-sm leading-[22px] text-ink-2">Set up your business, choose your plan, and start working. Once your business is created, you can leave and continue later.</p>
            <ul className="m-0 mx-auto mt-6 grid max-w-[420px] list-none gap-2 p-0 text-left sm:grid-cols-3">
              {['Pick your business type', 'Name your first store', 'Choose a plan'].map((item, index) => (
                <li key={item} className="flex items-center gap-2.5 rounded-lg bg-subtle px-3 py-2.5 text-[13px] text-ink-2 sm:flex-col sm:items-start sm:gap-1.5">
                  <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface text-xs font-semibold text-ink shadow-card">{index + 1}</span>{item}
                </li>
              ))}
            </ul>
            <div className="mt-8 flex justify-center"><Button className="btn-lg w-full sm:w-auto" onClick={() => setStep('category')}>Set up my business</Button></div>
          </Card>
        )}

        {step === 'category' && (
          <>
            <StepHeader title="What type of business do you run?" subtitle={`This sets the words and tools ${APP_NAME} shows you. It doesn't choose a paid plan.`} />
            <BusinessCategoryPicker value={selectedCategory} onChange={setSelectedCategory} />
            <div className="sticky bottom-0 z-10 -mx-4 mt-6 border-t border-line bg-canvas/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
              <div className="flex items-center justify-between gap-3">
                <p className="m-0 min-w-0 truncate text-[13px] text-ink-2">{chosen ? <>Selected: <span className="font-semibold text-ink">{chosen.label}</span></> : 'Choose one to continue'}</p>
                <Button className="btn-lg shrink-0" onClick={continueFromCategory} disabled={!selectedCategory}>Continue</Button>
              </div>
            </div>
          </>
        )}

        {step === 'business' && (
          <>
            <BackButton onClick={() => setStep('category')}>Back</BackButton>
            <StepHeader
              title="Create your business"
              subtitle="We send your TrackOja invoices and receipts to your billing email."
              badge={chosen && (
                <span className="mb-3 inline-flex items-center gap-2 rounded-full border border-line bg-surface py-1 pl-1 pr-3 text-[13px] font-medium text-ink shadow-card">
                  <span className="inline-flex size-8 items-center justify-center overflow-hidden rounded-full bg-subtle"><BusinessCategoryIllustration category={chosen.value} compact /></span>
                  <span>{chosen.label}</span>
                </span>
              )}
            />
            <Card>
              <form onSubmit={createBusiness}>
                <FormField id="organizationName" label="Business name" value={organizationName} onChange={setOrganizationName} autoComplete="organization" required />
                <FormField id="storeName" label="First store name" value={storeName} onChange={setStoreName} required />
                <FormField id="billingEmail" label="Billing email" type="email" value={billingEmail} onChange={setBillingEmail} autoComplete="email" required hint="Where we send your subscription invoices and receipts." />
                <Button type="submit" loading={busy} className="btn-lg mt-2 w-full">Create business</Button>
              </form>
            </Card>
          </>
        )}

        {step === 'plan' && (
          <>
            <StepHeader
              title={canTrial ? <>Try {APP_NAME} free for {billing?.trialDays} days</> : `Choose your ${APP_NAME} plan`}
              subtitle={canTrial
                ? (canPay ? 'Pick a plan to try. You pay nothing now, and you can pay any time from Billing. Or pay now if you prefer.' : 'Pick a plan to try. You pay nothing now and no card is needed.')
                : (canPay ? 'Choose the plan that fits your business.' : `You can't pay online yet. Contact support to get access.`)}
            />
            <div className="mb-6 flex flex-col items-center gap-3">
              <SegmentedControl label="Billing cycle" value={cycle} options={[{ value: 'monthly', label: 'Monthly' }, { value: 'annual', label: 'Yearly' }]} onChange={setCycle} />
              {canTrial && (
                <button type="button" onClick={skipToTrial} disabled={busy}
                  className="text-[13px] font-medium text-brand-ink underline-offset-2 hover:underline disabled:opacity-50">
                  Skip for now and start the free trial
                </button>
              )}
            </div>
            <div className={cn('grid gap-5 sm:grid-cols-2', plans.length >= 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3')}>
              {plans.map((plan) => {
                const price = cycle === 'monthly' ? plan.monthlyPrice : plan.annualPrice;
                const setup = cycle === 'monthly' ? plan.monthlySetupFee : plan.annualSetupFee;
                const dark = plan.isDefault;
                const usable = Boolean(versionFor(plan, cycle)) && price !== null && Boolean(billing);
                const working = busy && selectedPlan?.id === plan.id;
                return (
                  <article key={plan.id} className={cn('relative flex flex-col rounded-[22px] border p-6 transition-transform duration-200 hover:-translate-y-0.5',
                    dark ? 'border-brand bg-[#0b0f1a] text-white shadow-pop' : 'border-line bg-surface text-ink shadow-card')}>
                    {dark && <span className="absolute -top-3 left-6 rounded-full bg-[#f5a524] px-3 py-1 text-[12px] font-bold text-[#0b0f1a]">Most popular</span>}
                    <h2 className="m-0 font-serif text-[26px] font-normal tracking-[-0.02em]">{plan.name}</h2>
                    {plan.description && <p className={cn('m-0 mt-1 text-[13.5px] leading-5', dark ? 'text-white/65' : 'text-ink-2')}>{plan.description}</p>}
                    <p className="m-0 mt-5 flex flex-wrap items-baseline gap-1.5">
                      <span className="text-[32px] font-semibold leading-none tracking-[-0.03em] tabular-nums">{price === null ? 'Custom' : formatMoney(price, plan.currency)}</span>
                      {price !== null && <span className={cn('text-[13.5px]', dark ? 'text-white/55' : 'text-ink-3')}>/ {cycle === 'monthly' ? 'month' : 'year'}</span>}
                    </p>
                    <p className={cn('m-0 mt-1.5 text-[13px]', dark ? 'text-white/55' : 'text-ink-3')}>
                      {plan.userLimit == null && price !== null ? 'Unlimited users' : formatSeatLimit(plan.userLimit)} · {setup ? `setup ${formatMoney(setup, plan.currency)}` : 'no setup fee'}
                    </p>
                    <ul className={cn('m-0 mt-5 flex-1 list-none space-y-2.5 border-t p-0 pt-5 text-[13.5px]', dark ? 'border-white/10 text-white/80' : 'border-line text-ink-2')}>
                      {plan.features.map((feature) => (
                        <li key={feature.key} className="flex gap-2.5">
                          <svg aria-hidden="true" viewBox="0 0 16 16" className={cn('mt-0.5 size-4 shrink-0', dark ? 'text-[#f5a524]' : 'text-brand')} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>
                          <span>{feature.label}{feature.upcoming ? ' (coming soon)' : ''}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="mt-6 grid gap-2">
                      {price === null && (
                        <Link className={cn('inline-flex h-[34px] w-full items-center justify-center rounded-md border text-[13px] font-medium no-underline', dark ? 'border-white/20 text-white' : 'border-line-strong text-ink hover:bg-subtle')}
                          to={CONTACT_PATH}>Talk to us</Link>
                      )}
                      {price !== null && canTrial && (
                        <Button className={cn('w-full', dark && '!bg-white !text-[#0b0f1a] hover:!bg-white/90')} variant={dark ? 'primary' : 'outline'}
                          onClick={() => review(plan, 'trial')} loading={working && mode === 'trial'} disabled={busy || !usable}>
                          Start {billing?.trialDays}-day free trial
                        </Button>
                      )}
                      {price !== null && canPay && (
                        canTrial ? (
                          <button type="button" onClick={() => review(plan, 'pay')} disabled={busy || !usable}
                            className={cn('h-9 text-[13px] font-medium underline-offset-2 hover:underline disabled:opacity-50', dark ? 'text-white/75' : 'text-ink-2')}>
                            {working && mode === 'pay' ? 'Loading…' : 'Pay now instead'}
                          </button>
                        ) : (
                          <Button className="w-full" variant={dark ? 'primary' : 'outline'} onClick={() => review(plan, 'pay')} loading={working} disabled={busy || !usable}>Pay now</Button>
                        )
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
            {canTrial && <p className="m-0 mt-6 text-center text-[13px] text-ink-3">No card needed for the trial. When it ends, choose a plan in Billing to keep going.</p>}
          </>
        )}

        {step === 'preview' && preview && (
          <>
            <BackButton onClick={() => setStep('plan')}>Back to plans</BackButton>
            <StepHeader title={trialFlow ? 'Confirm your free trial' : 'Review your billing'} subtitle={trialFlow ? `${billing?.trialDays} days to try your plan. No payment or card required.` : 'Check your plan and total before continuing.'} />
            <Card>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><h2 className="m-0 text-[17px] font-semibold text-ink">{preview.planName}</h2><p className="m-0 mt-0.5 text-[13px] capitalize text-ink-3">{preview.billingCycle}</p></div>
                <Pill tone="brand">{preview.currency}</Pill>
              </div>
              <dl className="m-0 mt-4 divide-y divide-line text-sm">
                <div className="flex justify-between gap-3 py-3"><dt className="text-ink-2">Subscription</dt><dd className="m-0 font-medium tabular-nums text-ink">{formatMoney(preview.recurringAmountMinor / 100, preview.currency)}</dd></div>
                <div className="flex justify-between gap-3 py-3"><dt className="text-ink-2">Setup fee</dt><dd className="m-0 font-medium tabular-nums text-ink">{preview.setupFeeMinor ? formatMoney(preview.setupFeeMinor / 100, preview.currency) : 'None'}</dd></div>
                {trialFlow && <div className="flex justify-between gap-3 py-3"><dt className="text-ink-2">Free trial</dt><dd className="m-0 font-medium text-ink">{billing?.trialDays} days</dd></div>}
                <div className="billing-preview-total flex justify-between gap-3 py-3 text-base"><dt className="font-semibold text-ink">Total due now</dt><dd className="m-0 font-semibold tabular-nums text-ink">{formatMoney(trialFlow ? 0 : preview.amountDueMinor / 100, preview.currency)}</dd></div>
              </dl>
              <div className="mt-2 flex flex-col gap-1 rounded-lg bg-subtle px-3.5 py-3 text-[13px] text-ink-2">
                <p className="m-0">Billing email: {preview.billingEmail ?? 'Not set'}</p>
                {!trialFlow && preview.nextBillingDate && <p className="m-0">Next billing date: {formatDate(preview.nextBillingDate)}</p>}
              </div>
              <Button onClick={startCheckout} loading={busy} className="btn-lg mt-5 w-full">{trialFlow ? 'Confirm free trial' : 'Continue to secure payment'}</Button>
            </Card>
          </>
        )}

        {step === 'payment' && (
          <Card className="sm:p-8">
            <Pill tone="warn">Payment verification</Pill>
            <h1 className="m-0 mt-3 text-ink font-serif font-normal tracking-[-0.01em] text-[30px] leading-[36px] sm:text-[40px] sm:leading-[48px] text-balance">Your setup is saved</h1>
            <p className="m-0 mt-2 text-sm leading-[22px] text-ink-2">Your business and choices are saved. Check the payment again, or go back to the plans.</p>
            {pendingReference && <p className="m-0 mt-4 break-all rounded-lg bg-subtle px-3.5 py-2.5 text-[13px] text-ink-2">Reference: <span className="font-mono text-ink">{pendingReference}</span></p>}
            <div className="mt-6 flex flex-col gap-2 sm:flex-row">
              <Button onClick={() => void checkPendingPayment()} loading={busy}>Check payment status</Button>
              <Button variant="outline" onClick={() => { setError(null); setStep('plan'); }}>Back to plans</Button>
            </div>
          </Card>
        )}

        {step === 'complete' && (
          <Card className="px-6 py-8 text-center sm:px-10 sm:py-12">
            <span aria-hidden="true" className="mx-auto inline-flex size-14 items-center justify-center rounded-full bg-success-soft text-success">
              <svg viewBox="0 0 24 24" className="size-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            </span>
            <p className="m-0 mt-5 text-[13px] font-medium text-ink-3">Setup complete</p>
            <h1 className="m-0 mt-1 text-ink font-serif font-normal tracking-[-0.01em] text-[30px] leading-[36px] sm:text-[40px] sm:leading-[48px] text-balance">{trial ? 'Your free trial has started' : <>You’re ready to use {APP_NAME}</>}</h1>
            <p className="m-0 mx-auto mt-2 max-w-[400px] text-sm leading-[22px] text-ink-2">{trial ? `You now have access to ${trial.planName} for ${trial.trialDays} days.` : 'Your business is set up and your access is active.'}</p>
            {trial && <p className="m-0 mt-1 text-[13px] text-ink-3">Trial ends {formatDate(trial.trialEndsAt)}</p>}
            <div className="mt-8 flex justify-center"><Button onClick={() => void enterTrackOja()} loading={busy} className="btn-lg w-full sm:w-auto">Go to dashboard</Button></div>
          </Card>
        )}
      </div>
    </OnboardingShell>
  );
}

function OnboardingShell({ children, progress }: { children: ReactNode; progress?: ReactNode }) {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-16 max-w-[960px] items-center justify-between gap-4 px-4 sm:px-6">
          <BrandLockup size="sm" className="shrink-0" />
          {progress}
        </div>
      </header>
      <main className="px-4 pb-16 pt-6 sm:px-6 sm:pt-10">{children}</main>
    </div>
  );
}

function StepHeader({ title, subtitle, badge }: { title: ReactNode; subtitle?: ReactNode; badge?: ReactNode }) {
  return (
    <div className="mb-6 text-center">
      {badge}
      <h1 className="m-0 text-ink font-serif font-normal tracking-[-0.01em] text-[30px] leading-[36px] sm:text-[40px] sm:leading-[48px] text-balance">{title}</h1>
      {subtitle && <p className="m-0 mx-auto mt-2 max-w-[560px] text-sm leading-[22px] text-ink-2">{subtitle}</p>}
    </div>
  );
}

function BackButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="-ml-2 mb-3 inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-ink-2 hover:bg-hover hover:text-ink">
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3.5L5.5 8l4.5 4.5" /></svg>
      {children}
    </button>
  );
}
