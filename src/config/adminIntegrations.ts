// The outside services TrackOja uses, as the new admin console shows them:
// one card each, in plain words, with only the keys that service needs. Key
// names and help come from config/integrationKeys.ts (what the server reads).
import { INTEGRATION_KEY_GROUPS, type IntegrationKeyInfo } from './integrationKeys';
import type { IntegrationKeyStatus } from '../services/integrationKeys.service';
import { formatDateTime } from '../utils/format';

export interface AdminIntegration {
  id: string;
  name: string;
  /** What breaks without it, in one line */
  forWhat: string;
  /** Where its keys come from */
  where?: string;
  /** Keys that must be saved for it to work */
  required: string[];
  keys: IntegrationKeyInfo[];
  /** Shown under "Other" */
  minor?: boolean;
}

const keysOf = (group: string, skip: string[] = []) =>
  (INTEGRATION_KEY_GROUPS.find((g) => g.id === group)?.keys ?? []).filter((k) => !skip.includes(k.name));

/** Where Bachs sends payment results: paste it in Bachs under Webhooks */
export const BACHS_WEBHOOK_URL = 'https://api.trackoja.cv/bachs-webhook';

/** What payments-config reports about the payment company */
export interface GatewayStatus {
  gateway?: 'bachs';
  available: boolean;
  mode?: 'live' | 'test' | 'mock';
  reason?: string;
}

/** "Bachs · live", "Bachs · sandbox", "Bachs · not ready" (Bachs is the only payment company) */
export function gatewayStatusText(status: GatewayStatus): string {
  if (!status.available) return 'Bachs · not ready';
  return `Bachs · ${status.mode === 'live' ? 'live' : status.mode === 'mock' ? 'mock (no money moves)' : 'sandbox'}`;
}

/** A saved key in words, never its value: "Set · ends 1234 · 6 Dec 2026, 11:00 by Ada" */
export function keyStatusText(status: IntegrationKeyStatus | undefined): string {
  if (!status) return 'Not set here';
  const ends = status.hint ? ` · ends ${status.hint}` : '';
  const by = status.updatedBy ? ` by ${status.updatedBy}` : '';
  return `Set${ends} · ${formatDateTime(status.updatedAt)}${by}`;
}

/** Settings that are choices, not keys: the Payments card shows them as switches */
export const PAYMENT_SETTINGS = { mode: 'PAYMENTS_ENVIRONMENT' } as const;

export const ADMIN_INTEGRATIONS: AdminIntegration[] = [
  {
    id: 'bachs', name: 'Bachs', forWhat: 'Shops pay you for their plan', where: 'Bachs dashboard → Developers',
    required: ['BACHS_SECRET_KEY_LIVE', 'BACHS_WEBHOOK_SECRET_LIVE'], keys: keysOf('bachs', [PAYMENT_SETTINGS.mode]),
  },
  {
    id: 'moniepoint', name: 'Moniepoint', forWhat: 'Shops take card payments on Moniepoint POS terminals',
    required: ['MONIEPOINT_CREDENTIAL_ENCRYPTION_KEY'], keys: keysOf('moniepoint'),
  },
  {
    id: 'email', name: 'Brevo email', forWhat: 'Sign-up codes, password resets and the end-of-day summary', where: 'Brevo → SMTP & API',
    required: ['BREVO_API_KEY', 'BREVO_SENDER_EMAIL'], keys: keysOf('email'),
  },
  {
    id: 'google', name: 'Google sign-in', forWhat: 'Continue with Google on the sign-up and sign-in pages', where: 'Google Cloud → APIs & Services → Credentials',
    required: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'], keys: keysOf('google'),
  },
  {
    id: 'photos', name: 'Cloudflare R2', forWhat: 'Product photos', where: 'Cloudflare → R2 → Manage API tokens',
    required: ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_PUBLIC_URL'], keys: keysOf('photos'),
  },
  {
    id: 'usetally', name: 'Usetally', forWhat: 'Support messages from shops, and sending sales and stock to Usetally',
    required: ['USETALLY_URL', 'USETALLY_LINK_SECRET'], keys: keysOf('usetally'),
  },
  {
    id: 'opay', name: 'OPay', forWhat: 'Payment requests to OPay', where: 'OPay merchant dashboard → API keys',
    required: ['OPAY_SECRET_KEY'], keys: keysOf('opay'), minor: true,
  },
  {
    id: 'supabase', name: 'Supabase', forWhat: 'Checking who is signed in', where: 'Supabase → Project settings → API keys',
    required: ['SUPABASE_ANON_KEY'], keys: keysOf('supabase'), minor: true,
  },
];
