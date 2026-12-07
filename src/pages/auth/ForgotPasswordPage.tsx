import { useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link, useNavigate } from '../../routes/nav';
import { BACKEND } from '../../config/supabase';
import { AuthLayout, AuthNotice, authSubmitClass } from '../../components/AuthLayout';
import { FormField } from '../../components/ui/FormField';
import { Button } from '../../components/ui/Button';
import { AuthService } from '../../services/auth.service';
import { errorMessage } from '../../utils/errors';

export default function ForgotPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  // on Cloudflare the email has a six-digit code (not a link), typed in here
  const withCode = BACKEND === 'cloudflare';
  const moved = params.get('moved') === '1';
  const [email, setEmail] = useState(() => params.get('email') ?? '');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(moved);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');

  const setNewPassword = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\d{6}$/.test(code.trim())) { setError('Enter the six-digit code from the email.'); return; }
    if (password.length < 8) { setError('Password must be at least 8 characters.'); return; }
    setLoading(true);
    try {
      await AuthService.resetWithCode(email, code, password);
      navigate('/auth/continue', { replace: true });
    } catch (err) {
      setError(errorMessage(err, 'set your new password'));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      await AuthService.forgotPassword(email);
      setSent(true);
    } catch (err) {
      setError(errorMessage(err, 'send the reset email'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Reset your password"
      subtitle={withCode ? "We'll email you a code to set a new password" : "We'll email you a link to reset your password"}
      footer={
        <span>
          Remembered your password? <Link to="/login">Sign in</Link>
        </span>
      }
    >
      {error && <AuthNotice>{error}</AuthNotice>}
      {sent && withCode ? (
        <form onSubmit={setNewPassword}>
          <AuthNotice tone="success">
            {moved
              ? 'TrackOja has moved to a faster system. We emailed you a six-digit code: enter it and choose a new password.'
              : `If an account exists for ${email}, we emailed a six-digit code. Enter it and choose a new password.`}
          </AuthNotice>
          <FormField id="code" label="Code from the email" value={code} onChange={setCode} placeholder="123456" autoComplete="one-time-code" inputMode="numeric" maxLength={6} required />
          <FormField id="new-password" label="New password" type="password" value={password} onChange={setPassword} autoComplete="new-password" required />
          <Button type="submit" loading={loading} className={authSubmitClass}>
            Set new password
          </Button>
        </form>
      ) : sent ? (
        <AuthNotice tone="success">
          If an account exists for {email}, a password reset link has been sent. Check your inbox.
        </AuthNotice>
      ) : (
        <form onSubmit={handleSubmit}>
          <FormField
            id="email"
            label="Email address"
            type="email"
            value={email}
            onChange={setEmail}
            placeholder="you@example.com"
            autoComplete="email"
            required
          />
          <Button type="submit" loading={loading} className={authSubmitClass}>
            {withCode ? 'Send code' : 'Send reset link'}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
