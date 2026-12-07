import { useBillingAvailability } from '../../hooks/useBillingAvailability';
import { useCallback, useEffect, useState } from 'react';
import { usePlatform } from './PlatformContext';
import { DefList } from '../ui/DefList';
import { SectionHead } from '../ui/SectionHead';
import { SectionState } from '../ui/StateBlock';
import { Button } from '../ui/Button';
import { supabase } from '../../config/supabase';
import { formatDateTime } from '../../utils/format';
import { IntegrationKeys } from './IntegrationKeys';

type MoniepointHealth = Record<string, number | string | null>;

/** What the server says about subscription payments (payments-config): never a key */
interface GatewayStatus {
  gateway?: 'paystack' | 'bachs';
  available: boolean;
  mode?: 'live' | 'test' | 'mock';
  reason?: string;
}

export const BACHS_WEBHOOK_URL = 'https://api.trackoja.cv/bachs-webhook';

const GATEWAY_NAME = { paystack: 'Paystack', bachs: 'Bachs' } as const;

export function gatewayStatusText(status: GatewayStatus): string {
  const name = GATEWAY_NAME[status.gateway ?? 'bachs'];
  if (!status.available) return `${name} · not ready`;
  const mode = status.mode === 'live' ? 'live' : status.mode === 'mock' ? 'mock (no money moves)' : (status.gateway ?? 'bachs') === 'bachs' ? 'sandbox' : 'test';
  return `${name} · ${mode}`;
}

/** Payment and email keys and provider status, shown as a section of Settings */
export function IntegrationsSection() {
  const { can, access } = usePlatform();
  const isOwner = access?.isSuperAdmin ?? false;
  const { billing, error: billingError, reload: reloadBilling } = useBillingAvailability();
  const canManage = can('platform:manage_integrations');
  const [moniepointHealth, setMoniepointHealth] = useState<MoniepointHealth | null>(null);
  const [moniepointError, setMoniepointError] = useState<string | null>(null);
  const [moniepointLoading, setMoniepointLoading] = useState(canManage);
  const [gateway, setGateway] = useState<GatewayStatus | null>(null);
  const [copied, setCopied] = useState(false);

  const refreshGateway = useCallback(async () => {
    try {
      const { data, error } = await supabase.functions.invoke('payments-config');
      setGateway(error || !data ? null : (data as GatewayStatus));
    } catch {
      setGateway(null);
    }
  }, []);

  const refreshBilling = useCallback(() => { reloadBilling(); void refreshGateway(); }, [reloadBilling, refreshGateway]);

  async function copyWebhook() {
    try { await navigator.clipboard.writeText(BACHS_WEBHOOK_URL); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* no clipboard */ }
  }

  const refreshMoniepoint = useCallback(async () => {
    setMoniepointLoading(true);
    setMoniepointError(null);
    try {
      const { data, error } = await supabase.rpc('platform_moniepoint_health');
      if (error) {
        setMoniepointError(error.message);
      } else {
        setMoniepointHealth(data as MoniepointHealth);
      }
    } catch {
      setMoniepointError('Could not reach merchant payment diagnostics.');
    } finally {
      setMoniepointLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canManage) void refreshMoniepoint();
  }, [canManage, refreshMoniepoint]);

  useEffect(() => {
    if (canManage || isOwner) void refreshGateway();
  }, [canManage, isOwner, refreshGateway]);


  if (!canManage && !isOwner && !can('platform:view')) return null;

  return (
    <section id="integrations" className="flex min-w-0 flex-col gap-4 lg:gap-6" aria-label="Integrations">

      {(canManage || isOwner) && <IntegrationKeys canEdit={isOwner} />}

      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-2 lg:gap-6">
      <section className="min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card [&>*+*]:mt-4 [&>.section-head+*]:mt-0" aria-labelledby="paystack-billing-title">
        <SectionHead id="paystack-billing-title" title="Subscription billing" sub="How businesses pay for TrackOja" actions={<Button variant="outline" className="btn-sm" onClick={refreshBilling}>Refresh status</Button>} />
        {billingError ? <p className="m-0 text-sm text-danger" role="alert">{billingError}</p> : billing ? <>
          <DefList rows={[
            { term: 'Payment system', value: billing.paymentSystem === 'DISABLED' ? 'Off' : billing.paymentSystem === 'TEST' ? 'Test (sandbox businesses only)' : 'Live' },
            { term: 'Free trials', value: billing.trialEnabled ? `${billing.trialDays} days` : 'Disabled' },
            { term: 'Payment company', value: gateway ? gatewayStatusText(gateway) : 'Not checked', muted: !gateway },
          ]} />
          {gateway && !gateway.available && gateway.reason && <p className="m-0 text-[13px] text-warn-ink">{gateway.reason}</p>}
          {gateway?.gateway === 'bachs' && (
            <div className="flex flex-col gap-1.5">
              <span className="label-mono">Bachs webhook address</span>
              <div className="flex min-w-0 items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-tray px-2 py-1.5 font-mono text-[12px] text-ink">{BACHS_WEBHOOK_URL}</code>
                <Button variant="outline" className="btn-sm shrink-0" onClick={() => void copyWebhook()}>{copied ? 'Copied' : 'Copy'}</Button>
              </div>
              <p className="m-0 text-[13px] text-ink-3">Add it in Bachs under Webhooks for checkout.completed and checkout.expired.</p>
            </div>
          )}
        </> : <p className="m-0 text-[13px] text-ink-3" role="status">Loading billing availability...</p>}
      </section>
      {canManage && (
        <section className="min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card [&>*+*]:mt-4 [&>.section-head+*]:mt-0" aria-labelledby="moniepoint-platform-title">
          <SectionHead
            id="moniepoint-platform-title"
            title="Moniepoint merchant POS"
            sub="Card payments businesses take from their customers"
            actions={<Button variant="outline" className="btn-sm" loading={moniepointLoading} onClick={refreshMoniepoint}>Refresh</Button>}
          />
          <SectionState
            loading={moniepointLoading}
            error={moniepointError}
            unavailable={!moniepointHealth ? 'Merchant payment diagnostics have not been returned.' : null}
            onRetry={refreshMoniepoint}
          >
            {moniepointHealth && <DefList rows={[
              { term: 'Live merchant connections', value: moniepointHealth.liveConnections ?? 0 },
              { term: 'Verified connections', value: moniepointHealth.verifiedConnections ?? 0 },
              { term: 'Active terminals', value: moniepointHealth.activeTerminals ?? 0 },
              { term: 'Live transactions today', value: moniepointHealth.liveTransactionsToday ?? 0 },
              { term: 'Successful today', value: moniepointHealth.liveSuccessfulToday ?? 0 },
              { term: 'Failed today', value: moniepointHealth.liveFailedToday ?? 0 },
              { term: 'Live requests awaiting status', value: moniepointHealth.livePending ?? 0 },
              { term: 'Live requests needing reconciliation', value: moniepointHealth.liveNeedsReconciliation ?? 0 },
              { term: 'Sandbox connections', value: moniepointHealth.sandboxConnections ?? 0 },
              { term: 'Sandbox requests awaiting status', value: moniepointHealth.sandboxPending ?? 0 },
              { term: 'Provider unavailable calls (24h)', value: moniepointHealth.providerUnavailable24h ?? 0 },
              { term: 'Provider rejected calls (24h)', value: moniepointHealth.providerRejected24h ?? 0 },
              {
                term: 'Average provider latency (24h)',
                value: moniepointHealth.averageLatencyMs24h == null ? 'No calls' : `${moniepointHealth.averageLatencyMs24h} ms`,
                muted: moniepointHealth.averageLatencyMs24h == null,
              },
              {
                term: 'Last credential verification',
                value: moniepointHealth.lastVerifiedAt ? formatDateTime(String(moniepointHealth.lastVerifiedAt)) : 'No verified connection',
                muted: !moniepointHealth.lastVerifiedAt,
              },
            ]} />}
          </SectionState>
        </section>
      )}
      </div>

    </section>
  );
}
