# Sign-in setup: email codes through Brevo, and Google

Both are settings in Brevo, Google Cloud and Supabase. The code is ready;
nothing works until the settings below are saved. Keys and passwords go
straight into those dashboards and your password manager, never into the code.

## 1. Email codes through Brevo

Supabase's own email sender is for testing: a few emails an hour, and only to
people on your Supabase team. Real shops need Brevo.

**Brevo**

1. SMTP & API → SMTP: copy the **SMTP login** (like `xxxx@smtp-brevo.com`).
   Create an **SMTP key** and save it in your password manager.
2. Senders, domains & dedicated IPs → Senders: add `no-reply@trackoja.cv`
   and verify it. Brevo may ask for DNS records on trackoja.cv so emails don't
   land in spam: those are DNS changes, so check before adding them.

**Supabase** (your TrackOja project)

1. Authentication → Emails → SMTP Settings → turn on custom SMTP:
   - Sender email `no-reply@trackoja.cv`, sender name `TrackOja`
   - Host `smtp-relay.brevo.com`, port `587`
   - Username: the Brevo SMTP login. Password: the SMTP key.
2. Authentication → Rate limits → emails sent per hour: **100** (raise it if
   ads bring more sign-ups than that in an hour).
3. Authentication → Emails → Templates:
   - **Confirm signup**: subject `Your TrackOja code`, body: paste
     `supabase/templates/confirm-signup.html`.
   - **Reset password**: subject `Your TrackOja reset code`, body: paste
     `supabase/templates/reset-password.html`.
   Both show the 6-digit code (`{{ .Token }}`) the app asks for.

**Check**: sign up with a new email on trackoja.cv. The code should arrive in
under a minute, in the inbox, not spam.

## 2. Continue with Google

**Google Cloud** (console.cloud.google.com, signed in as the business account)

1. Create a project called TrackOja (or use one you have).
2. APIs & Services → OAuth consent screen: External, app name `TrackOja`,
   support email, logo (`public/email-logo.png`), home page
   `https://www.trackoja.cv`, privacy `https://www.trackoja.cv/privacy`,
   terms `https://www.trackoja.cv/terms`. Scopes: email, profile, openid.
   Publish the app (Testing mode only lets listed test users in).
3. APIs & Services → Credentials → Create credentials → OAuth client ID →
   Web application:
   - Authorised JavaScript origins: `https://www.trackoja.cv`, `https://trackoja.cv`
   - Authorised redirect URI: `https://wgcolmnlieefqvtzfvjt.supabase.co/auth/v1/callback`
   Copy the **Client ID** and **Client secret** into your password manager.

**Supabase**

1. Authentication → Sign In / Providers → Google: turn on, paste the Client ID
   and Client secret, save.
2. Authentication → URL Configuration: Site URL `https://www.trackoja.cv`;
   Redirect URLs include `https://www.trackoja.cv/auth/callback` and
   `https://trackoja.cv/auth/callback`.
3. Apply `supabase/migrations/20261208003001_google_sign_up_names.sql` so
   people who join with Google get their name on their profile.

**Check**: on trackoja.cv/signup press Continue with Google, pick an account,
and you should land on shop setup. Someone who signed up with email and later
uses Google with the same address gets the same account.

## When TrackOja moves to Cloudflare

The Cloudflare sign-in (`workers/api/src/auth`) sends its codes through Brevo
already, but has no Google sign-in yet. The Google button hides itself there
until that's added.
