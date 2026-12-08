import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from '../../routes/nav';
import { AuthLayout, AuthNotice, authSubmitClass } from '../../components/AuthLayout';
import { APP_NAME } from '../../config/brand';
import { FormField } from '../../components/ui/FormField';
import { Button } from '../../components/ui/Button';
import { AuthService } from '../../services/auth.service';
import { errorMessage } from '../../utils/errors';
import { trackProblem, trackStep } from '../../utils/signupJourney';
import { trackX } from '../../utils/x-pixel';
import { GoogleButton } from '../../components/auth/GoogleButton';

export default function SignUpPage() {
  const navigate = useNavigate();
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => { trackX('startSignup'); trackStep('signup_page', { once: true }); }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const stop = (message: string) => { setError(message); trackProblem('signup_sent', message, { email }); };
    if (password !== confirmPassword) { stop('Passwords do not match.'); return; }
    if (password.length < 8) { stop('Password must be at least 8 characters.'); return; }
    setLoading(true);
    try {
      const { session } = await AuthService.signup({ email, password, firstName, lastName });
      trackX('signup', { status: 'completed' });
      trackStep('signup_sent', { email });
      if (session) navigate('/onboarding', { replace: true });
      else {
        sessionStorage.setItem('tk_verify_email', email);
        navigate('/verify-email', { replace: true });
      }
    } catch (cause) {
      stop(errorMessage(cause, 'create your account'));
    } finally { setLoading(false); }
  }

  return <AuthLayout title="Create your account" subtitle={`Start managing your business with ${APP_NAME}`}
    footer={<span>Already have an account? <Link to="/login">Sign in</Link></span>}>
    {error && <AuthNotice>{error}</AuthNotice>}
    <GoogleButton onError={(message) => { setError(message); trackProblem('google_started', message); }} />
    <form onSubmit={handleSubmit}>
      <div className="grid gap-x-4 sm:grid-cols-2">
        <FormField id="firstName" label="First name" value={firstName} onChange={setFirstName} autoComplete="given-name" required />
        <FormField id="lastName" label="Last name" value={lastName} onChange={setLastName} autoComplete="family-name" required />
      </div>
      <FormField id="email" label="Email address" type="email" value={email} onChange={setEmail} autoComplete="email" required />
      <FormField id="password" label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" required hint="At least 8 characters." />
      <FormField id="confirmPassword" label="Confirm password" type="password" value={confirmPassword} onChange={setConfirmPassword} autoComplete="new-password" required />
      <Button type="submit" loading={loading} className={authSubmitClass}>Create account</Button>
    </form>
  </AuthLayout>;
}
