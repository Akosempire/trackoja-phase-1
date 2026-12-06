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

export function codeEmail(code: string, purpose: 'signup' | 'recovery'): Omit<Mail, 'to'> {
  const what = purpose === 'signup' ? 'confirm your email' : 'reset your password';
  const subject = purpose === 'signup' ? `${code} is your TrackOja code` : `${code} is your TrackOja password reset code`;
  const text = `Your TrackOja code is ${code}. Use it to ${what}. It expires in 10 minutes.\n\nIf you didn't ask for this, ignore this email.`;
  const html = `<p>Your TrackOja code is</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p><p>Use it to ${what}. It expires in 10 minutes.</p><p style="color:#666">If you didn't ask for this, ignore this email.</p>`;
  return { subject, text, html };
}
