import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from '../../routes/nav';
import { AuthLayout, AuthNotice, authSubmitClass } from '../../components/AuthLayout';
import { FormField } from '../../components/ui/FormField';
import { Button } from '../../components/ui/Button';
import { AuthService } from '../../services/auth.service';
import { errorMessage } from '../../utils/errors';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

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
      subtitle="We'll email you a link to reset your password"
      footer={
        <span>
          Remembered your password? <Link to="/login">Sign in</Link>
        </span>
      }
    >
      {error && <AuthNotice>{error}</AuthNotice>}
      {sent ? (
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
            Send reset link
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
