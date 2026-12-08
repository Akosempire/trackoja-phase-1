import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '../../routes/nav';
import { BACKEND, supabase } from '../../config/supabase';
import { trackProblem, trackStep } from '../../utils/signupJourney';
import { AuthService } from '../../services/auth.service';
import { AuthLayout, AuthNotice, authSubmitClass } from '../../components/AuthLayout';
import { FormField } from '../../components/ui/FormField';
import { Button } from '../../components/ui/Button';
import { trackX } from '../../utils/x-pixel';
import { btn } from '../../components/kit';
import { LogoLoader } from '../../components/ui/LogoLoader';

function parseHashError(): { code: string; description: string } | null {
  const hash = window.location.hash.slice(1);
  if (!hash.includes('error=')) return null;
  const params = new URLSearchParams(hash);
  return {
    code: params.get('error_code') ?? '',
    description: params.get('error_description') ?? 'Verification failed.',
  };
}

/** Errors the Google sign-in sends back (workers/api/src/auth/service.ts) */
const GOOGLE_ERRORS = new Set(['access_denied', 'provider_disabled', 'google_failed', 'bad_oauth_state', 'email_not_verified', 'user_banned', 'bad_code']);

export default function AuthCallbackPage() {
  const navigate = useNavigate();
  const navigated = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [resendEmail, setResendEmail] = useState('');
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);

  useEffect(() => {
    const err = parseHashError();
    if (err && GOOGLE_ERRORS.has(err.code)) {
      setGoogleError(err.description.replace(/\+/g, ' '));
      trackProblem('google_started', err.description.replace(/\+/g, ' '));
      return;
    }
    if (err) {
      const saved = sessionStorage.getItem('tk_verify_email') ?? '';
      setResendEmail(saved);
      if (err.code === 'otp_expired') {
        setErrorMsg('Your verification link has expired.');
      } else {
        setErrorMsg(err.description.replace(/\+/g, ' '));
      }
      return;
    }

    const go = (session?: { user?: { created_at?: string; app_metadata?: { provider?: string } } } | null) => {
      if (!navigated.current) {
        navigated.current = true;
        // X ads: a Google account made in the last few minutes is a new sign-up
        const user = session?.user;
        if (user?.app_metadata?.provider === 'google' && user.created_at && Date.now() - Date.parse(user.created_at) < 5 * 60_000) {
          trackX('signup', { status: 'completed' });
          trackStep('email_confirmed');
        }
        navigate('/auth/continue', { replace: true });
      }
    };

    // Cloudflare: Google sign-in comes back with a one-time ?code= to swap for a session
    const code = BACKEND === 'cloudflare' ? new URLSearchParams(window.location.search).get('code') : null;
    if (code) {
      window.history.replaceState(window.history.state, '', window.location.pathname);
      void supabase.auth.exchangeCodeForSession(code).then(({ error }) => {
        if (error) {
          const message = error.message || 'That sign-in link has expired. Try Continue with Google again.';
          setGoogleError(message);
          trackProblem('google_started', message);
        }
      });
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) go(session);
    });

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) go(session);
    });

    return () => subscription.unsubscribe();
  }, [navigate]);

  const handleResend = async () => {
    if (!resendEmail) return;
    setResending(true);
    try {
      await AuthService.resendVerification(resendEmail);
      setResent(true);
    } catch {
      // show generic message
      setResent(true);
    } finally {
      setResending(false);
    }
  };

  if (googleError) {
    return (
      <AuthLayout title="Google sign-in didn’t finish" subtitle={googleError} footer={<Link to="/signup">Sign up with email instead</Link>}>
        <Link to="/login" className={`${btn('primary', 'lg')} w-full`}>Back to sign in</Link>
      </AuthLayout>
    );
  }

  if (errorMsg) {
    return (
      <AuthLayout
        title="Link expired"
        subtitle={errorMsg}
        footer={<Link to="/login">Back to sign in</Link>}
      >
        {resent ? (
          <AuthNotice tone="success">
            New verification email sent to {resendEmail}. Check your inbox.
          </AuthNotice>
        ) : (
          <>
            {resendEmail ? (
              <>
                <p className="m-0 mb-4 text-sm text-ink-2">
                  We&apos;ll send a fresh link to <strong className="font-semibold text-ink">{resendEmail}</strong>
                </p>
                <Button onClick={handleResend} loading={resending} className={authSubmitClass}>
                  Resend verification email
                </Button>
              </>
            ) : (
              <>
                <p className="m-0 mb-4 text-sm text-ink-2">
                  Enter your email to get a new verification link.
                </p>
                <FormField
                  id="resendEmail"
                  label="Email address"
                  type="email"
                  value={resendEmail}
                  onChange={setResendEmail}
                  placeholder="you@example.com"
                  autoComplete="email"
                />
                <Button onClick={handleResend} loading={resending} disabled={!resendEmail} className={authSubmitClass}>
                  Resend verification email
                </Button>
              </>
            )}
            <div className="mt-4 text-center">
              <Link
                to={`/verify-email${resendEmail ? `?email=${encodeURIComponent(resendEmail)}` : ''}`}
                className="text-[13px] font-medium text-ink-2 no-underline hover:text-ink hover:underline"
              >
                Enter code manually instead
              </Link>
            </div>
          </>
        )}
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Signing you in…" subtitle="This takes a few seconds.">
      <LogoLoader label="Signing you in" className="py-6" />
    </AuthLayout>
  );
}
