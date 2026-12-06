// /auth/v1/* — the sign-in endpoints, shaped like Supabase Auth's
import { AuthError } from './brevo';
import type { Auth } from './service';
import { bearer, CORS, json, readJson } from '../http';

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
        throw new AuthError('validation_failed', 'Unknown grant type.', 422);
      }
      case 'POST verify': return json(await auth.verifyOtp(await readJson(req) as never, ua));
      case 'POST resend': return json(await auth.resend(await readJson(req) as never));
      case 'POST recover': return json(await auth.recover(await readJson(req) as never));
      case 'GET user': case 'PUT user': case 'POST logout': {
        const me = await auth.userFromToken(bearer(req));
        if (!me) throw new AuthError('not_authenticated', 'You were signed out. Sign in again to continue.', 401);
        if (path === 'logout') { await auth.signOut(me.claims); return new Response(null, { status: 204, headers: CORS }); }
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
