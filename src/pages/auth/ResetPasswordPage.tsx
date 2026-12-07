import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from '../../routes/nav';
import { AuthLayout, AuthNotice, authSubmitClass } from '../../components/AuthLayout';
import { FormField } from '../../components/ui/FormField';
import { Button } from '../../components/ui/Button';
import { AuthService } from '../../services/auth.service';
import { errorMessage } from '../../utils/errors';

export default function ResetPasswordPage() {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // The recovery link establishes a session via the URL hash
    // (detectSessionInUrl: true). Confirm a session exists before
    // allowing the user to set a new password.
    AuthService.getSession().then((session) => {
      setReady(Boolean(session));
    });
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setLoading(true);
    try {
      await AuthService.resetPassword(password);
      setSuccess(true);
      setTimeout(() => navigate('/login', { replace: true }), 2000);
    } catch (err) {
      setError(errorMessage(err, 'reset your password'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Set a new password"
      subtitle="Choose a new password for your account"
      footer={
        <span>
          Back to <Link to="/login">sign in</Link>
        </span>
      }
    >
      {error && <AuthNotice>{error}</AuthNotice>}
      {success && <AuthNotice tone="success">Password changed. Taking you to sign in&hellip;</AuthNotice>}
      {!ready && !success && (
        <AuthNotice>
          This page must be opened from the password reset link in your email.
        </AuthNotice>
      )}
      {ready && !success && (
        <form onSubmit={handleSubmit}>
          <FormField
            id="password"
            label="New password"
            type="password"
            value={password}
            onChange={setPassword}
            placeholder="At least 8 characters"
            autoComplete="new-password"
            required
          />
          <FormField
            id="confirmPassword"
            label="Confirm new password"
            type="password"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            required
          />
          <Button type="submit" loading={loading} className={authSubmitClass}>
            Update password
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
