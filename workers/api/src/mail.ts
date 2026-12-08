// Email for named calls (staff invitations). The Worker sets the sender for each
// request from the Brevo keys; tests set their own.
import type { Mailer } from './auth/brevo';

let sender: Mailer | null = null;
let site = 'https://www.trackoja.cv';

export function useMailer(m: Mailer | null, appUrl?: string) {
  sender = m;
  if (appUrl) site = appUrl.replace('://trackoja.cv', '://www.trackoja.cv');
}
export function mailer(): Mailer | null { return sender; }
export function appSite(): string { return site; }
