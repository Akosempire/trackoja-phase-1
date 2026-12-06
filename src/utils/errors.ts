// One place that turns any error into a sentence a shop owner can act on.
// Our own database functions raise readable messages ("That PIN is not right"),
// and those pass through. Raw database, network and auth errors don't: they
// become plain English that says what happened and what to do next.

const OFFLINE = /failed to fetch|networkerror|network request failed|load failed|err_internet|timeout|timed out|fetch failed/i;
const SESSION = /jwt|token (has )?expired|refresh token|not authenticated|auth session missing/i;
const DENIED = /permission denied|row-level security|42501/i;
/** A server function (Supabase Edge Function) that isn't deployed, crashed on start, or can't be reached */
const SERVER_FUNCTION = /failed to send a request to the edge function|requested function was not found|relay error invoking the edge function|boot_error|worker failed to boot|function failed to start/i;
const DUPLICATE = /duplicate key|unique constraint|23505/i;
const TECHNICAL = /violates|check constraint|relation "|column "|syntax error|null value|invalid input syntax|pgrst|function .*does not exist|\bundefined\b|status code|unexpected token|is not valid json|edge function returned/i;

/** Known auth and account messages, said plainly */
const FRIENDLY: [RegExp, string][] = [
  [/invalid login credentials/i, "That email and password don't match. Check them and try again."],
  [/email not confirmed/i, 'Confirm your email first. Open the link we sent to your inbox.'],
  [/user already registered|already been registered/i, 'An account with this email already exists. Sign in instead.'],
  [/password should be at least/i, 'Use a longer password: at least 8 characters.'],
  [/rate limit|too many requests/i, 'Too many tries in a short time. Wait a minute, then try again.'],
  [/token has expired or is invalid|otp.*expired|invalid.*otp/i, 'That code has expired or is wrong. Ask for a new one.'],
];

function rawMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') return (err as { message: string }).message;
  return '';
}

/** Tidy a readable message into the app's voice: no "Please", no "ERROR:" prefix, ends with a full stop */
function tidy(message: string): string {
  let text = message.replace(/^.*?ERROR:\s*/, '').trim();
  text = text.replace(/\bPlease\s+(\w)/g, (_m, c: string) => c.toUpperCase()).replace(/\s*!+$/, '.');
  // "Failed to save product" → "Couldn't save product."
  text = text.replace(/^Failed to /i, "Couldn't ").replace(/^Unable to /i, "Couldn't ").replace(/^Could not /i, "Couldn't ");
  text = text.replace(/^(\w[\w ]*) not found$/i, (_m, thing: string) => `This ${thing.toLowerCase()} no longer exists. It may have been deleted.`);
  if (text && !/[.?)]$/.test(text)) text += '.';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A message for the person, given whatever was thrown.
 * `action` finishes the sentence "Couldn't …", e.g. errorMessage(err, 'save the product').
 */
export function errorMessage(err: unknown, action: string): string {
  const raw = rawMessage(err);
  const lead = `Couldn't ${action}.`;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return `${lead} You're offline. Check your connection and try again.`;
  if (!raw) return `${lead} Try again.`;
  for (const [match, text] of FRIENDLY) if (match.test(raw)) return text;
  if (SERVER_FUNCTION.test(raw)) return `${lead} This part of TrackOja isn't running on the server yet. Contact TrackOja support.`;
  if (OFFLINE.test(raw)) return `${lead} Check your internet connection and try again.`;
  if (SESSION.test(raw)) return 'You were signed out. Sign in again to continue.';
  if (DENIED.test(raw)) return `You don't have permission to ${action}. Ask the business owner.`;
  if (DUPLICATE.test(raw)) return `${lead} Something with the same name or code already exists.`;
  // a bare "Failed to …" from our services: the screen's own wording is clearer
  if (/^(failed to|unable to|something went wrong)$|^(failed to|unable to) \w+( \w+)?$/i.test(raw.trim())) return `${lead} Try again.`;
  if (TECHNICAL.test(raw) && !/^.*?ERROR:/.test(raw)) return `${lead} Try again in a moment.`;
  return tidy(raw);
}

/**
 * The reason only, for a toast whose title already says what failed
 * ("Settings not saved" + errorDetail(err)). Readable messages pass through.
 */
export function errorDetail(err: unknown): string {
  const raw = rawMessage(err);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return "You're offline. Check your connection and try again.";
  if (!raw) return 'Try again.';
  for (const [match, text] of FRIENDLY) if (match.test(raw)) return text;
  if (SERVER_FUNCTION.test(raw)) return "This part of TrackOja isn't running on the server yet. Contact TrackOja support.";
  if (OFFLINE.test(raw)) return 'Check your internet connection and try again.';
  if (SESSION.test(raw)) return 'You were signed out. Sign in again to continue.';
  if (DENIED.test(raw)) return "You don't have permission to do this. Ask the business owner.";
  if (DUPLICATE.test(raw)) return 'Something with the same name or code already exists.';
  if (/^(failed to|unable to|something went wrong)$|^(failed to|unable to) \w+( \w+)?$/i.test(raw.trim())) return 'Try again.';
  if (TECHNICAL.test(raw) && !/^.*?ERROR:/.test(raw)) return 'Try again in a moment.';
  return tidy(raw);
}
