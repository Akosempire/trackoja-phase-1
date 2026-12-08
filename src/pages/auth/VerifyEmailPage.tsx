import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link, useNavigate } from '../../routes/nav';
import { AuthLayout, AuthNotice, authSubmitClass } from '../../components/AuthLayout';
import { FormField } from '../../components/ui/FormField';
import { Button } from '../../components/ui/Button';
import { AuthService } from '../../services/auth.service';
import { errorMessage } from '../../utils/errors';
import { trackProblem, trackStep } from '../../utils/signupJourney';

function readVerifyEmail(): string {
  try { return sessionStorage.getItem('tk_verify_email') ?? ''; } catch { return ''; }
}

export default function VerifyEmailPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // from the address on older links; otherwise from sign-up in this tab (kept out of the address so ad trackers never see it)
  const email = searchParams.get('email') ?? readVerifyEmail();

  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);

  useEffect(() => { trackStep('code_page', { once: true, email: email || undefined }); }, [email]);

  // Persist email so /auth/callback can offer a resend if the link expires
  if (email) { try { sessionStorage.setItem('tk_verify_email', email); } catch { /* private mode */ } }

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setVerifying(true);

    try {
      await AuthService.verifyOtp(email, code);
      trackStep('email_confirmed');
      navigate('/auth/continue', { replace: true });
    } catch (err) {
      const message = errorMessage(err, 'check the code');
      setError(message);
      trackProblem('code_page', message, { email: email || undefined });
    } finally {
      setVerifying(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    setInfo(null);
    setResending(true);

    try {
      await AuthService.resendVerification(email);
      setInfo('Verification email sent. Check your inbox.');
    } catch (err) {
      const message = errorMessage(err, 'send the email again');
      setError(message);
      trackProblem('code_page', `Resend: ${message}`, { email: email || undefined });
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthLayout
      title="Verify your email"
      subtitle={email ? `We sent a verification link and code to ${email}` : 'Check your email for a verification link'}
      footer={
        <span>
          Wrong email? <Link to="/signup">Sign up again</Link>
        </span>
      }
    >
      {error && <AuthNotice>{error}</AuthNotice>}
      {info && <AuthNotice tone="success">{info}</AuthNotice>}

      <form onSubmit={handleVerify}>
        <FormField
          id="code"
          label="Verification code"
          value={code}
          onChange={setCode}
          placeholder="Enter the 6-digit code"
          autoComplete="one-time-code"
          inputMode="numeric"
          required
        />
        <Button type="submit" loading={verifying} disabled={!email} className={authSubmitClass}>
          Verify email
        </Button>
      </form>

      <div className="mt-3 flex justify-center">
        <Button type="button" variant="ghost" onClick={handleResend} loading={resending} disabled={!email} className="w-full">
          Resend verification email
        </Button>
      </div>
    </AuthLayout>
  );
}
