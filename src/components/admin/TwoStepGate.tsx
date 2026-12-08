// Two-step sign-in for the platform console. The first visit sets up an
// authenticator app (scan a QR code, type the code it shows); every visit after
// that asks for the 6-digit code. The database refuses platform data to a
// session that hasn't done this (migration 20261208001001), so this screen is
// the way in, not the only lock.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { supabase } from '../../config/supabase';
import { LogoLoader } from '../ui/LogoLoader';
import { BrandMark } from '../BrandMark';
import { Button } from '../ui/Button';
import { inputClass } from '../kit';
import { errorDetail } from '../../utils/errors';
import { AuthService } from '../../services/auth.service';

type State =
  | { step: 'checking' }
  | { step: 'ok' }
  | { step: 'setup'; factorId: string; qr: string; secret: string }
  | { step: 'code'; factorId: string }
  | { step: 'unavailable'; reason: string };

/** The two-step (MFA) calls: supabase-js on Supabase, workers/api/src/auth on Cloudflare (same shape) */
function mfa() {
  const api = (supabase.auth as unknown as { mfa?: typeof supabase.auth.mfa }).mfa;
  return api ?? null;
}

export function TwoStepGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ step: 'checking' });

  const check = useCallback(async () => {
    const api = mfa();
    if (!api) { setState({ step: 'unavailable', reason: 'Two-step sign-in isn’t set up on this server yet, so the console stays locked.' }); return; }
    try {
      const { data: level, error } = await api.getAuthenticatorAssuranceLevel();
      if (error) throw error;
      if (level.currentLevel === 'aal2') { setState({ step: 'ok' }); return; }
      const { data: factors, error: listError } = await api.listFactors();
      if (listError) throw listError;
      const ready = factors.totp.find((f) => f.status === 'verified');
      if (ready) { setState({ step: 'code', factorId: ready.id }); return; }
      // a half-finished setup from before can't be reused (its QR code is gone)
      for (const f of factors.all.filter((x) => x.status === 'unverified')) await api.unenroll({ factorId: f.id }).catch(() => undefined);
      const { data: added, error: enrollError } = await api.enroll({ factorType: 'totp', friendlyName: `TrackOja admin ${new Date().toISOString().slice(0, 10)}` });
      if (enrollError) throw enrollError;
      setState({ step: 'setup', factorId: added.id, qr: added.totp.qr_code, secret: added.totp.secret });
    } catch (cause) {
      setState({ step: 'unavailable', reason: `Two-step sign-in couldn’t start. ${errorDetail(cause)}` });
    }
  }, []);

  useEffect(() => { void check(); }, [check]);

  if (state.step === 'ok') return <>{children}</>;
  return <TwoStepScreen state={state} onDone={() => setState({ step: 'ok' })} onRetry={check} />;
}

function TwoStepScreen({ state, onDone, onRetry }: { state: State; onDone: () => void; onRetry: () => void }) {
  const signOut = async () => { await AuthService.logout().catch(() => undefined); window.location.assign('/login'); };
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const api = mfa();
    if (!api || (state.step !== 'setup' && state.step !== 'code')) return;
    setBusy(true); setError(null);
    try {
      const { error: verifyError } = await api.challengeAndVerify({ factorId: state.factorId, code: code.trim() });
      if (verifyError) throw verifyError;
      onDone();
    } catch {
      setError('That code didn’t match. Codes change every 30 seconds, so use the one showing now.');
      setCode('');
    } finally { setBusy(false); }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-[420px] rounded-xl border border-line bg-surface p-6 sm:p-8">
        <div className="flex items-center gap-2.5"><BrandMark className="size-8" /><span className="label-mono">Platform console</span></div>

        {state.step === 'checking' && <LogoLoader label="Checking your sign-in" showLabel className="mt-6" />}

        {state.step === 'unavailable' && (
          <>
            <h1 className="m-0 mt-6 font-serif text-[28px] font-normal leading-tight text-ink">Console locked</h1>
            <p className="m-0 mt-2 text-[14px] leading-6 text-ink-2">{state.reason}</p>
            <div className="mt-6 flex gap-2"><Button onClick={onRetry}>Try again</Button><Button variant="ghost" onClick={() => void signOut()}>Sign out</Button></div>
          </>
        )}

        {state.step === 'setup' && (
          <>
            <h1 className="m-0 mt-6 font-serif text-[28px] font-normal leading-tight text-ink">Set up two-step sign-in</h1>
            <p className="m-0 mt-2 text-[14px] leading-6 text-ink-2">The console now needs a code from an authenticator app as well as your password. You do this once.</p>
            <ol className="m-0 mt-5 list-decimal space-y-1.5 pl-5 text-[14px] leading-6 text-ink-2">
              <li>Open Google Authenticator, Microsoft Authenticator or 1Password on your phone.</li>
              <li>Add an account and scan this code.</li>
              <li>Type the 6-digit code the app shows.</li>
            </ol>
            <div className="mt-5 flex justify-center rounded-lg border border-line bg-white p-4"><img src={state.qr} alt="QR code for your authenticator app" className="size-44" /></div>
            <button type="button" className="mt-2 text-[13px] font-medium text-brand-ink" onClick={() => setShowKey((s) => !s)}>{showKey ? 'Hide the setup key' : 'Can’t scan? Type a key instead'}</button>
            {showKey && <p className="m-0 mt-1 break-all rounded-md bg-tray px-3 py-2 font-mono text-[13px] text-ink">{state.secret}</p>}
          </>
        )}

        {state.step === 'code' && (
          <>
            <h1 className="m-0 mt-6 font-serif text-[28px] font-normal leading-tight text-ink">Enter your code</h1>
            <p className="m-0 mt-2 text-[14px] leading-6 text-ink-2">Open your authenticator app and type the 6-digit code for TrackOja.</p>
          </>
        )}

        {(state.step === 'setup' || state.step === 'code') && (
          <form className="mt-5" onSubmit={submit}>
            <label className="label-mono block" htmlFor="two-step-code">Code</label>
            <input id="two-step-code" className={`${inputClass} mt-1.5 !h-12 text-center font-mono text-[22px] tracking-[0.4em]`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus
              value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(null); }} aria-describedby={error ? 'two-step-error' : undefined} />
            {error && <p id="two-step-error" className="m-0 mt-2 text-[13px] text-danger" role="alert">{error}</p>}
            <Button type="submit" className="btn-lg mt-4 w-full" loading={busy} disabled={code.length !== 6}>{state.step === 'setup' ? 'Turn on two-step sign-in' : 'Open the console'}</Button>
            <button type="button" className="mt-3 w-full text-center text-[13px] text-ink-3" onClick={() => void signOut()}>Sign out</button>
          </form>
        )}
      </div>
    </div>
  );
}
