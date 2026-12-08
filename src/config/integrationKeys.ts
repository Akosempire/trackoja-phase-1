// The keys the server functions read, grouped by service, for the platform
// dashboard (Integrations → Keys). Values are set there and kept in Supabase
// Vault; this list only says what each one is for.

export interface IntegrationKeyInfo {
  name: string;
  label: string;
  hint?: string;
  /** Changing it after it's in use breaks something: ask first */
  warning?: string;
  /** Not a secret (a mode, a unit, an address) */
  plain?: boolean;
}

export interface IntegrationKeyGroup {
  id: string;
  title: string;
  usedFor: string;
  keys: IntegrationKeyInfo[];
}

export const INTEGRATION_KEY_GROUPS: IntegrationKeyGroup[] = [
  {
    id: 'paystack',
    title: 'Paystack',
    usedFor: 'Businesses paying for their TrackOja plan, when Payment company is set to paystack',
    keys: [
      { name: 'PAYMENTS_ENVIRONMENT', label: 'Payment mode', plain: true, hint: 'production for real money, staging or development for tests. Also used by Bachs' },
      { name: 'PAYSTACK_SECRET_KEY_LIVE', label: 'Live secret key', hint: 'Starts with sk_live_. Paystack → Settings → API keys' },
      { name: 'PAYSTACK_SECRET_KEY_TEST', label: 'Test secret key', hint: 'Starts with sk_test_' },
    ],
  },
  {
    id: 'bachs',
    title: 'Bachs',
    usedFor: 'Businesses paying for their TrackOja plan (the default payment company)',
    keys: [
      { name: 'BILLING_GATEWAY', label: 'Payment company', plain: true, hint: 'bachs or paystack. Empty means bachs', warning: 'Checkouts already started with the other company can only be confirmed by its webhook. Switch when no one is paying.' },
      { name: 'BACHS_SECRET_KEY_LIVE', label: 'Live secret key', hint: 'Starts with sk_live_. Bachs dashboard → Developers → API keys' },
      { name: 'BACHS_SECRET_KEY_SANDBOX', label: 'Sandbox secret key', hint: 'Starts with sk_sandbox_' },
      { name: 'BACHS_WEBHOOK_SECRET_LIVE', label: 'Live webhook secret', hint: 'Shown when you add the webhook address in Bachs' },
      { name: 'BACHS_WEBHOOK_SECRET_SANDBOX', label: 'Sandbox webhook secret' },
    ],
  },
  {
    id: 'opay',
    title: 'OPay',
    usedFor: 'Payment requests to OPay',
    keys: [{ name: 'OPAY_SECRET_KEY', label: 'Secret key', hint: 'OPay merchant dashboard → API keys' }],
  },
  {
    id: 'moniepoint',
    title: 'Moniepoint',
    usedFor: 'Card payments on Moniepoint POS terminals',
    keys: [
      {
        name: 'MONIEPOINT_CREDENTIAL_ENCRYPTION_KEY',
        label: 'Credential lock key',
        hint: 'Locks the Moniepoint logins businesses save',
        warning: 'Businesses that already connected Moniepoint will have to connect again. Use the same value as before unless you mean to reset them.',
      },
      { name: 'MONIEPOINT_RECONCILE_TOKEN', label: 'Check-up token', hint: 'Lets the scheduled check-up ask about unfinished payments' },
      { name: 'MONIEPOINT_AMOUNT_UNIT', label: 'Amount unit', plain: true, hint: 'naira or kobo' },
      { name: 'MONIEPOINT_APPROVED_CODES', label: 'Approved codes', plain: true, hint: 'Comma-separated response codes that mean paid' },
      { name: 'MONIEPOINT_DECLINED_CODES', label: 'Declined codes', plain: true, hint: 'Comma-separated response codes that mean declined' },
    ],
  },
  {
    id: 'usetally',
    title: 'Usetally',
    usedFor: 'Sending sales and stock to Usetally',
    keys: [
      { name: 'USETALLY_URL', label: 'Usetally address', plain: true, hint: 'https://…' },
      { name: 'USETALLY_LINK_SECRET', label: 'Link secret' },
      { name: 'USETALLY_SUPPORT_SECRET', label: 'Support secret' },
      { name: 'USETALLY_SYNC_TOKEN', label: 'Sync token', hint: 'Also saved in the database Vault as usetally_sync_token for the scheduled sync' },
    ],
  },
  {
    id: 'photos',
    title: 'Product photos (Cloudflare R2)',
    usedFor: 'Uploading product photos',
    keys: [
      { name: 'R2_ACCOUNT_ID', label: 'Account ID', plain: true },
      { name: 'R2_BUCKET', label: 'Bucket', plain: true, hint: 'trackoja-media' },
      { name: 'R2_ACCESS_KEY_ID', label: 'Access key ID' },
      { name: 'R2_SECRET_ACCESS_KEY', label: 'Secret access key' },
      { name: 'R2_PUBLIC_URL', label: 'Public address', plain: true, hint: 'https://media.trackoja.cv' },
    ],
  },
  {
    id: 'supabase',
    title: 'Supabase',
    usedFor: 'Checking who is signed in',
    keys: [{ name: 'SUPABASE_ANON_KEY', label: 'Anon (public) key', hint: 'Supabase → Project settings → API keys' }],
  },
  {
    id: 'google',
    title: 'Google sign-in',
    usedFor: 'Continue with Google on the sign-up and sign-in pages',
    keys: [
      { name: 'GOOGLE_CLIENT_ID', label: 'Client ID', plain: true, hint: 'Ends in .apps.googleusercontent.com. Google Cloud → APIs & Services → Credentials' },
      { name: 'GOOGLE_CLIENT_SECRET', label: 'Client secret', hint: 'Starts with GOCSPX-. Shown when you create the OAuth client' },
    ],
  },
  {
    id: 'email',
    title: 'Email (Brevo)',
    usedFor: 'Sign-up and password reset codes, and the end-of-day summary',
    keys: [
      { name: 'BREVO_API_KEY', label: 'Brevo API key', hint: 'Starts with xkeysib-. Brevo → SMTP & API → API keys' },
      { name: 'BREVO_SENDER_EMAIL', label: 'Send from', plain: true, hint: 'A sender verified in Brevo, like no-reply@trackoja.cv' },
      { name: 'DIGEST_TOKEN', label: 'Digest token' },
    ],
  },
];

/** Names that can't be set from the dashboard: the server needs them to read the rest */
export const HOST_ONLY_KEYS = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];

export const KNOWN_KEY_NAMES = new Set(INTEGRATION_KEY_GROUPS.flatMap((g) => g.keys.map((k) => k.name)));

/** PAYSTACK_SECRET_KEY_LIVE style: capitals, numbers and _ */
export function normaliseKeyName(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s.-]+/g, '_');
}

/** Why a name can't be used, or null when it's fine */
export function keyNameProblem(name: string): string | null {
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) return 'Use capital letters, numbers and _, like BACHS_API_KEY.';
  if (HOST_ONLY_KEYS.includes(name)) return `${name} stays in Cloudflare: the server needs it to read these keys.`;
  return null;
}
