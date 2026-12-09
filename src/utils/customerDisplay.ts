// The customer screen: what the till shows the person paying, on a second
// screen (the back screen of a two-screen POS machine, or a second monitor on
// a computer till). Only what a customer should see: item names, quantities,
// line totals, the total and how to pay. Never costs, profit, stock or other
// customers.
//
// The till and the customer view talk on the same device through a browser
// channel (BroadcastChannel). The TrackOja Android app for two-screen machines
// relays the same messages to its back screen. Nothing goes to the server.

import type { PayTo } from './whatsapp';

export interface DisplayLine { name: string; quantity: number; unit: string; total: number }

export type DisplayState =
  | { kind: 'idle'; store: string }
  | { kind: 'cart'; store: string; lines: DisplayLine[]; subtotal: number; discount: number; tax: number; total: number; method: string; payTo: PayTo | null }
  | { kind: 'paid'; store: string; total: number; change: number };

type Message = { type: 'state'; state: DisplayState } | { type: 'hello' };

const CHANNEL = 'trackoja-customer-screen';

function open(): BroadcastChannel | null {
  try { return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL); } catch { return null; }
}

/**
 * The till's side: send what to show, and answer a customer view that opens
 * later with the current state. Returns { send, close }.
 */
export function customerDisplaySender(current: () => DisplayState) {
  const ch = open();
  if (ch) ch.onmessage = (e: MessageEvent<Message>) => { if (e.data?.type === 'hello') ch.postMessage({ type: 'state', state: current() } satisfies Message); };
  return {
    send(state: DisplayState) { try { ch?.postMessage({ type: 'state', state } satisfies Message); } catch { /* nothing listening */ } },
    close() { try { ch?.close(); } catch { /* already closed */ } },
  };
}

/** The customer view's side: get every state, starting with the current one. */
export function listenToTill(onState: (s: DisplayState) => void): () => void {
  const ch = open();
  if (!ch) return () => undefined;
  ch.onmessage = (e: MessageEvent<Message>) => { if (e.data?.type === 'state' && e.data.state) onState(e.data.state); };
  ch.postMessage({ type: 'hello' } satisfies Message);
  return () => { try { ch.close(); } catch { /* fine */ } };
}

/**
 * Open the customer view in its own window. With a second monitor and the
 * browser's permission (Chrome's window placement), it opens on the other
 * screen; otherwise the cashier drags it there. Returns false when popups are
 * blocked.
 */
export async function openCustomerScreen(): Promise<boolean> {
  let features = 'popup,width=1024,height=640';
  try {
    const getScreens = (window as unknown as { getScreenDetails?: () => Promise<{ screens: Array<{ isPrimary: boolean; availLeft: number; availTop: number; availWidth: number; availHeight: number }>; currentScreen: unknown }> }).getScreenDetails;
    if (getScreens) {
      const details = await getScreens();
      const other = details.screens.find((s) => s !== details.currentScreen) ?? details.screens.find((s) => !s.isPrimary);
      if (other) features = `popup,left=${other.availLeft},top=${other.availTop},width=${other.availWidth},height=${other.availHeight}`;
    }
  } catch { /* no permission or one screen: open beside the till */ }
  const w = window.open('/customer-screen', 'trackoja-customer-screen', features);
  return Boolean(w);
}
