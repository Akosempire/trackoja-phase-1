// X (Twitter) ads conversion tracking. Only on trackoja.cv (and its
// subdomains), only once the IDs below are filled in, and never with personal
// data: no emails, names or phone numbers are ever passed to X. Tracking must
// never break the app, so every call is wrapped.

/** From X Ads → Tools → Events manager. Leave the placeholders to keep tracking off. */
export const X_PIXEL_ID = '<PIXEL_ID>';
export const X_EVENTS = {
  startSignup: '<EVENT_ID_START>',
  signup: '<EVENT_ID_SIGNUP>',
  firstSale: '<EVENT_ID_FIRST_SALE>',
} as const;

export type XEvent = keyof typeof X_EVENTS;
type Twq = ((...args: unknown[]) => void) & { exe?: (...args: unknown[]) => void; queue?: unknown[]; version?: string };
declare global { interface Window { twq?: Twq } }

/** A real ID, not an empty value or a <PLACEHOLDER> */
const isSet = (id: string) => Boolean(id) && !id.startsWith('<');

/** trackoja.cv or a subdomain: localhost and previews never report */
export function isTrackedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'trackoja.cv' || host.endsWith('.trackoja.cv');
}

const TWCLID_KEY = 'tk_twclid';
/** Where the sign-up journey happens: these keep the ad's click ID in the address */
const JOURNEY = /^\/($|signup|login|verify-email|onboarding|auth\/|welcome|demo)/;

/** Load the X base code once */
export function loadXPixel(): void {
  try {
    if (!isSet(X_PIXEL_ID) || typeof window === 'undefined' || !isTrackedHost(window.location.hostname) || window.twq) return;
    // never load on an address that carries an email (X would see the page address)
    if (/email=|%40|@/i.test(window.location.search)) return;
    const twq: Twq = (...args: unknown[]) => { if (twq.exe) twq.exe(...args); else twq.queue!.push(args); };
    twq.version = '1.1';
    twq.queue = [];
    window.twq = twq;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://static.ads-twitter.com/uwt.js';
    document.head.appendChild(script);
    twq('config', X_PIXEL_ID);
    rememberTwclid();
  } catch { /* tracking never breaks the app */ }
}

/** Report an event to X (no personal data in params) */
export function trackX(event: XEvent, params: Record<string, string | number> = {}): void {
  try {
    const id = X_EVENTS[event];
    if (!isSet(id) || typeof window === 'undefined' || !window.twq) return;
    window.twq('event', id, params);
  } catch { /* tracking never breaks the app */ }
}

/** Report an event only once on this device */
export function trackXOnce(event: XEvent, params: Record<string, string | number> = {}): void {
  try {
    if (!isSet(X_EVENTS[event]) || typeof window === 'undefined' || !window.twq) return;
    const key = `tk_x_${event}`;
    if (localStorage.getItem(key)) return;
    trackX(event, params);
    localStorage.setItem(key, new Date().toISOString());
  } catch { /* tracking never breaks the app */ }
}

/** Keep X's click ID (twclid) for this visit, so redirects can't lose it */
function rememberTwclid(): void {
  try {
    const id = new URLSearchParams(window.location.search).get('twclid');
    if (id) sessionStorage.setItem(TWCLID_KEY, id);
  } catch { /* private mode */ }
}

/**
 * After the app moves to another page of the sign-up journey, put twclid back
 * in the address if a redirect dropped it. Only the address changes; the page
 * and its history entry stay as they are.
 */
export function keepTwclid(pathname: string, search: string): void {
  try {
    if (typeof window === 'undefined' || !window.twq || !JOURNEY.test(pathname)) return;
    const id = sessionStorage.getItem(TWCLID_KEY);
    if (!id) return;
    const params = new URLSearchParams(search);
    if (params.get('twclid') === id) return;
    params.set('twclid', id);
    window.history.replaceState(window.history.state, '', `${pathname}?${params.toString()}${window.location.hash}`);
  } catch { /* tracking never breaks the app */ }
}
