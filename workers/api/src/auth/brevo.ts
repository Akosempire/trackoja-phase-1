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

/**
 * The six-digit code email: TrackOja's logo, the code large enough to read at a
 * glance, when it runs out, and what to do if it wasn't you. Tables and inline
 * styles only, so it looks the same in Gmail, Outlook and phone mail apps.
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
  const text = `${heading}\n\nYour TrackOja code is ${code}. ${intro} It expires in 10 minutes.\n\n${notYou}\n\nTrackOja · ${site.replace(/^https?:\/\//, '')}`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f5f2;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Your TrackOja code is ${code}. It expires in 10 minutes.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5f2;"><tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;">
    <tr><td style="padding:0 4px 20px;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:middle;"><img src="${site}/email-logo.png" width="32" height="32" alt="" style="display:block;border:0;"></td>
        <td style="vertical-align:middle;padding-left:10px;font:600 18px/1 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17171c;letter-spacing:-0.2px;">TrackOja</td>
      </tr></table>
    </td></tr>
    <tr><td style="background:#ffffff;border:1px solid #e7e5e0;border-radius:16px;padding:28px 22px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
      <h1 style="margin:0 0 8px;font:600 22px/1.3 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17171c;">${heading}</h1>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.55;color:#4b4b55;">${intro}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="background:#f0f1fe;border:1px solid #dcdffb;border-radius:12px;padding:20px 12px;">
        <div style="font:700 32px/1 'SF Mono',Menlo,Consolas,'Courier New',monospace;letter-spacing:8px;white-space:nowrap;color:#2f36b8;padding-left:8px;">${code}</div>
        <div style="margin-top:10px;font-size:13px;line-height:1.4;color:#6b6b76;">Expires in 10 minutes</div>
      </td></tr></table>
      <p style="margin:24px 0 0;font-size:13px;line-height:1.55;color:#6b6b76;">${notYou} Never share this code with anyone, including people who say they work for TrackOja.</p>
    </td></tr>
    <tr><td style="padding:20px 4px 0;font:12px/1.6 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#8a8a94;">
      TrackOja · Sales, stock and staff in one place<br>
      ${to ? `Sent to ${esc(to)} · ` : ''}<a href="${site}" style="color:#4a52e0;text-decoration:none;">${site.replace(/^https?:\/\//, '')}</a>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
}
