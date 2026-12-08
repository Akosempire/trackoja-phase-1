// Email through Brevo (transactional API). The key and sender come from env:
// BREVO_API_KEY (set in the platform dashboard or Cloudflare), BREVO_SENDER_EMAIL.
export interface Mail { to: string; subject: string; text: string; html: string }
export type Mailer = (mail: Mail) => Promise<void>;

export function brevoMailer(apiKey: string | undefined, senderEmail: string | undefined, fetcher: typeof fetch = fetch): Mailer {
  return async (mail) => {
    if (!apiKey || !senderEmail) throw new AuthError('email_not_set_up', 'Email sending is not set up yet. Contact TrackOja support.', 503);
    const res = await fetcher('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: senderEmail, name: 'TrackOja' },
        to: [{ email: mail.to }],
        subject: mail.subject,
        textContent: mail.text,
        htmlContent: mail.html,
      }),
    });
    if (!res.ok) {
      console.error('brevo send failed', res.status);
      throw new AuthError('email_failed', "Couldn't send the email. Try again in a minute.", 502);
    }
  };
}

export class AuthError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const SANS = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const SERIF = "Georgia,'Times New Roman',serif";

/**
 * The six-digit code email, in the landing page's look: the striped awning
 * across the top, a serif heading, the code large in its own box, and the
 * dark "Your shop, counted." footer. Tables and inline styles only, so it looks
 * the same in Gmail, Outlook and phone mail apps.
 */
export function codeEmail(code: string, purpose: 'signup' | 'recovery', to = '', appUrl = 'https://www.trackoja.cv'): Omit<Mail, 'to'> {
  const signup = purpose === 'signup';
  const subject = signup ? `${code} is your TrackOja code` : `${code} is your TrackOja password reset code`;
  const heading = signup ? 'Confirm your email' : 'Reset your password';
  const intro = signup ? 'Enter this code in TrackOja to finish creating your account.' : 'Enter this code in TrackOja, then choose a new password.';
  const notYou = signup
    ? 'Didn’t sign up? You can ignore this email. No account is made without the code.'
    : 'Didn’t ask for this? You can ignore this email. Your password stays the same.';
  const site = appUrl.replace(/\/+$/, '');
  const host = site.replace(/^https?:\/\//, '');
  const text = `${heading}\n\nYour TrackOja code is ${code}. ${intro} It expires in 10 minutes.\n\n${notYou} Never share this code with anyone.\n\nTrackOja · Your shop, counted. · ${host}`;
  const link = (href: string, label: string) => `<a href="${href}" style="color:#c9ccf8;text-decoration:none;">${label}</a>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f3ef;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Your TrackOja code is ${code}. It expires in 10 minutes.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3ef;"><tr><td align="center" style="padding:28px 12px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e6e4de;border-radius:18px;overflow:hidden;">
    <tr><td style="line-height:0;font-size:0;"><img src="${site}/email-awning.png" width="520" height="36" alt="" style="display:block;width:100%;height:auto;border:0;"></td></tr>
    <tr><td style="padding:22px 28px 0;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:middle;"><img src="${site}/email-logo.png" width="28" height="28" alt="" style="display:block;border:0;"></td>
        <td style="vertical-align:middle;padding-left:9px;font:600 16px/1 ${SANS};color:#0b0f1a;letter-spacing:-0.2px;">TrackOja</td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:22px 28px 30px;font-family:${SANS};">
      <h1 style="margin:0 0 10px;font:400 30px/1.1 ${SERIF};letter-spacing:-0.5px;color:#0b0f1a;">${heading}</h1>
      <p style="margin:0 0 22px;font-size:15px;line-height:1.55;color:#4a5061;">${intro}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="background:#f3f4ff;border:1px solid #e0e2fd;border-radius:14px;padding:22px 12px 18px;">
        <div style="font:700 32px/1 'SF Mono',Menlo,Consolas,'Courier New',monospace;letter-spacing:8px;white-space:nowrap;color:#343bb8;padding-left:8px;">${code}</div>
        <div style="margin-top:12px;font:500 11px/1 ${SANS};letter-spacing:1.2px;text-transform:uppercase;color:#7b8091;">Expires in 10 minutes</div>
      </td></tr></table>
      <p style="margin:22px 0 0;font-size:13px;line-height:1.6;color:#7b8091;">${notYou} Never share this code with anyone, including people who say they work for TrackOja.</p>
    </td></tr>
    <tr><td style="background:#080c14;padding:26px 28px 24px;font-family:${SANS};">
      <p style="margin:0;font:400 26px/1.1 ${SERIF};letter-spacing:-0.5px;color:#ffffff;">Your shop, <span style="color:#a3a8ff;">counted.</span></p>
      <p style="margin:8px 0 18px;font-size:13px;line-height:1.55;color:rgba(255,255,255,0.6);">Sales, stock and staff in one place, on the phone you already have.</p>
      <p style="margin:0;font-size:13px;line-height:1.6;">${link(`${site}/login`, 'Sign in')}<span style="color:rgba(255,255,255,0.25);"> &nbsp;·&nbsp; </span>${link(`${site}/privacy`, 'Privacy')}<span style="color:rgba(255,255,255,0.25);"> &nbsp;·&nbsp; </span>${link(site, esc(host))}</p>
      ${to ? `<p style="margin:14px 0 0;padding-top:14px;border-top:1px solid rgba(255,255,255,0.1);font-size:12px;line-height:1.5;color:rgba(255,255,255,0.45);">Sent to ${esc(to)} because it was used on TrackOja.</p>` : ''}
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
}

/**
 * The staff invitation, in the same look as the code email: who invited them,
 * to which business and branch, as what, and a button to join (sign up or sign
 * in with this same email address; the invitation is picked up automatically).
 */
export function inviteEmail(p: { business: string; branch: string; inviter: string; role: string; to: string; appUrl?: string }): Omit<Mail, 'to'> {
  const site = (p.appUrl ?? 'https://www.trackoja.cv').replace(/\/+$/, '');
  const host = site.replace(/^https?:\/\//, '');
  const subject = `${p.inviter} invited you to ${p.business} on TrackOja`;
  const heading = `Join ${p.business}`;
  const intro = `${p.inviter} added you to ${p.branch} as ${p.role}. Sign up or sign in with this email address (${p.to}) and you’ll go straight in.`;
  const text = `${heading}\n\n${intro}\n\nJoin: ${site}/signup\nAlready have an account? Sign in: ${site}/login\n\nNot expecting this? You can ignore this email.\n\nTrackOja · Your shop, counted. · ${host}`;
  const link = (href: string, label: string) => `<a href="${href}" style="color:#c9ccf8;text-decoration:none;">${label}</a>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f3ef;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(p.inviter)} added you to ${esc(p.business)} as ${esc(p.role)}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3ef;"><tr><td align="center" style="padding:28px 12px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e6e4de;border-radius:18px;overflow:hidden;">
    <tr><td style="line-height:0;font-size:0;"><img src="${site}/email-awning.png" width="520" height="36" alt="" style="display:block;width:100%;height:auto;border:0;"></td></tr>
    <tr><td style="padding:22px 28px 0;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:middle;"><img src="${site}/email-logo.png" width="28" height="28" alt="" style="display:block;border:0;"></td>
        <td style="vertical-align:middle;padding-left:9px;font:600 16px/1 ${SANS};color:#0b0f1a;letter-spacing:-0.2px;">TrackOja</td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:22px 28px 30px;font-family:${SANS};">
      <h1 style="margin:0 0 10px;font:400 30px/1.1 ${SERIF};letter-spacing:-0.5px;color:#0b0f1a;">${esc(heading)}</h1>
      <p style="margin:0 0 22px;font-size:15px;line-height:1.55;color:#4a5061;">${esc(intro)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#4a52e0;border-radius:999px;">
        <a href="${site}/signup" style="display:inline-block;padding:13px 24px;font:600 15px/1 ${SANS};color:#ffffff;text-decoration:none;">Join ${esc(p.business)}</a>
      </td></tr></table>
      <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#7b8091;">Already have a TrackOja account? <a href="${site}/login" style="color:#343bb8;">Sign in</a> with this email instead.</p>
      <p style="margin:18px 0 0;font-size:13px;line-height:1.6;color:#7b8091;">Not expecting this? You can ignore this email. Nobody gets into your account without your password.</p>
    </td></tr>
    <tr><td style="background:#080c14;padding:26px 28px 24px;font-family:${SANS};">
      <p style="margin:0;font:400 26px/1.1 ${SERIF};letter-spacing:-0.5px;color:#ffffff;">Your shop, <span style="color:#a3a8ff;">counted.</span></p>
      <p style="margin:8px 0 18px;font-size:13px;line-height:1.55;color:rgba(255,255,255,0.6);">Sales, stock and staff in one place, on the phone you already have.</p>
      <p style="margin:0;font-size:13px;line-height:1.6;">${link(`${site}/login`, 'Sign in')}<span style="color:rgba(255,255,255,0.25);"> &nbsp;·&nbsp; </span>${link(`${site}/privacy`, 'Privacy')}<span style="color:rgba(255,255,255,0.25);"> &nbsp;·&nbsp; </span>${link(site, esc(host))}</p>
      <p style="margin:14px 0 0;padding-top:14px;border-top:1px solid rgba(255,255,255,0.1);font-size:12px;line-height:1.5;color:rgba(255,255,255,0.45);">Sent to ${esc(p.to)} because ${esc(p.inviter)} invited this address.</p>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
}
