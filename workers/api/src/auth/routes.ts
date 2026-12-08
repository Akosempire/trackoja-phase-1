// /auth/v1/* — the sign-in endpoints, shaped like Supabase Auth's
import { AuthError } from './brevo';
import type { Auth } from './service';
import { bearer, CORS, json, readJson } from '../http';

const redirect = (to: string) => new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });

export async function handleAuth(req: Request, path: string, auth: Auth): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  const ua = req.headers.get('User-Agent');
  try {
    switch (`${req.method} ${path}`) {
      case 'POST signup': return json(await auth.signUp(await readJson(req) as never));
      case 'POST token': {
        const grant = url.searchParams.get('grant_type');
        if (grant === 'password') return json(await auth.signInWithPassword(await readJson(req) as never, ua));
        if (grant === 'refresh_token') return json(await auth.refresh(await readJson(req) as never));
        if (grant === 'google') return json(await auth.googleSession(await readJson(req) as never, ua));
        throw new AuthError('validation_failed', 'Unknown grant type.', 422);
      }
      // Continue with Google: off to Google, and back
      case 'GET authorize': {
        if (url.searchParams.get('provider') !== 'google') throw new AuthError('validation_failed', 'Unknown sign-in provider.', 422);
        return redirect(await auth.googleStart({ redirectTo: url.searchParams.get('redirect_to'), callbackUrl: `${url.origin}/auth/v1/callback` }));
      }
      case 'GET callback':
        return redirect(await auth.googleFinish({ code: url.searchParams.get('code'), state: url.searchParams.get('state'), error: url.searchParams.get('error'), callbackUrl: `${url.origin}/auth/v1/callback` }));
      case 'POST verify': return json(await auth.verifyOtp(await readJson(req) as never, ua));
      case 'POST resend': return json(await auth.resend(await readJson(req) as never));
      case 'POST recover': return json(await auth.recover(await readJson(req) as never));
      case 'GET user': case 'PUT user': case 'POST logout':
      case 'GET factors': case 'POST factors': case 'DELETE factors': case 'POST mfaverify': {
        const me = await auth.userFromToken(bearer(req));
        if (!me) throw new AuthError('not_authenticated', 'You were signed out. Sign in again to continue.', 401);
        if (path === 'logout') { await auth.signOut(me.claims); return new Response(null, { status: 204, headers: CORS }); }
        // two-step sign-in (authenticator app)
        if (path === 'factors') {
          if (req.method === 'GET') return json(await auth.listFactors(me.claims));
          if (req.method === 'POST') return json(await auth.enrollTotp(me.claims, await readJson(req) as never));
          return json(await auth.unenrollFactor(me.claims, { factor_id: url.searchParams.get('id') ?? undefined }));
        }
        if (path === 'mfaverify') return json(await auth.verifyFactor(me.claims, await readJson(req) as never));
        if (req.method === 'PUT') return json(await auth.updatePassword(me.claims, await readJson(req) as never));
        return json(me.user);
      }
      default: return json({ error: 'Not found' }, 404);
    }
  } catch (err) {
    if (err instanceof AuthError) return json({ error: err.code, error_code: err.code, msg: err.message, message: err.message }, err.status);
    console.error('auth failed', err);
    return json({ error: 'unexpected_failure', message: 'Something went wrong. Try again.' }, 500);
  }
}
