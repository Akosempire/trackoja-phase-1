// The admin console's Sign-ups page: how far new owners get, where they stop,
// and what went wrong for them. Read from signup_events (see src/track.ts).
import type { RpcHandler } from '../../data/rpc';
import { all, num, type Args, type Row } from '../kit';
import { clockMs, requirePlatformPermission } from './common';

const DAY = 86_400_000;

/** The funnel. Someone counts at a stage when they reached it or anything after it. */
export const SIGNUP_STAGES: { key: string; label: string; steps: string[] }[] = [
  { key: 'visited', label: 'Visited the website', steps: ['landing'] },
  { key: 'signup_page', label: 'Opened sign-up', steps: ['signup_page'] },
  { key: 'signup_sent', label: 'Sent the sign-up form', steps: ['signup_sent', 'google_started'] },
  { key: 'confirmed', label: 'Confirmed their email', steps: ['email_confirmed'] },
  { key: 'onboarding', label: 'Started setup', steps: ['onboarding'] },
  { key: 'business_type', label: 'Chose a business type', steps: ['business_type'] },
  { key: 'business', label: 'Created their business', steps: ['business_created'] },
  { key: 'plans', label: 'Saw the plans', steps: ['plan_page', 'payment_started'] },
  { key: 'access', label: 'Started a trial or paid', steps: ['trial_started', 'paid'] },
  { key: 'dashboard', label: 'Reached the dashboard', steps: ['dashboard'] },
];
const STAGE_OF = new Map(SIGNUP_STAGES.flatMap((s, i) => s.steps.map((step) => [step, i] as const)));
// 'code_page' sits between sending the form and confirming
STAGE_OF.set('code_page', 2);

interface Person {
  key: string; email: string | null; device: string | null; first: string; last: string;
  furthest: number; errors: { step: string; detail: string | null; at: string }[];
  sentAt: string | null; doneAt: string | null;
}

export const signupRpcs: Record<string, RpcHandler> = {
  /** p_days: 7, 30 or 90 (default 30) */
  async get_platform_signup_journey(a, args: Args) {
    await requirePlatformPermission(a, 'platform:view');
    const days = Math.min(365, Math.max(1, Math.trunc(num(args, 'p_days') ?? 30)));
    const since = new Date(clockMs(a) - days * DAY).toISOString();
    const rows = await all<Row>(a.db, `SELECT visitor_id, user_id, email, step, kind, detail, device, created_at FROM signup_events
      WHERE visitor_id IN (SELECT visitor_id FROM signup_events GROUP BY visitor_id HAVING MIN(created_at) >= ?)
      ORDER BY created_at LIMIT 50000`, [since]);

    // one person per user; a visitor who later signed in joins that user
    const userOfVisitor = new Map<string, string>();
    for (const r of rows) if (r.user_id) userOfVisitor.set(String(r.visitor_id), String(r.user_id));
    const people = new Map<string, Person>();
    for (const r of rows) {
      const key = (r.user_id as string | null) ?? userOfVisitor.get(String(r.visitor_id)) ?? `v:${r.visitor_id}`;
      const at = String(r.created_at);
      let p = people.get(key);
      if (!p) { p = { key, email: null, device: null, first: at, last: at, furthest: -1, errors: [], sentAt: null, doneAt: null }; people.set(key, p); }
      p.last = at;
      if (r.email) p.email = String(r.email);
      if (r.device && r.device !== 'unknown') p.device = String(r.device);
      const step = String(r.step);
      if (r.kind === 'error') { p.errors.push({ step, detail: (r.detail as string | null) ?? null, at }); continue; }
      p.furthest = Math.max(p.furthest, STAGE_OF.get(step) ?? -1);
      if ((step === 'signup_sent' || step === 'google_started') && !p.sentAt) p.sentAt = at;
      if (step === 'dashboard' && !p.doneAt) p.doneAt = at;
    }
    const list = [...people.values()];

    const stages = SIGNUP_STAGES.map((s, i) => ({ key: s.key, label: s.label, people: list.filter((p) => p.furthest >= i).length }));

    // the same message at the same stage is one row
    const errorMap = new Map<string, { stage: string; message: string; count: number; people: Set<string>; lastAt: string }>();
    for (const p of list) {
      for (const e of p.errors) {
        const stage = SIGNUP_STAGES[Math.max(0, STAGE_OF.get(e.step) ?? 0)].label;
        const message = e.detail ?? 'Something went wrong';
        const id = `${stage}|${message}`;
        const row = errorMap.get(id) ?? { stage, message, count: 0, people: new Set<string>(), lastAt: e.at };
        row.count += 1; row.people.add(p.key); if (e.at > row.lastAt) row.lastAt = e.at;
        errorMap.set(id, row);
      }
    }
    const errors = [...errorMap.values()].sort((x, y) => y.people.size - x.people.size || y.count - x.count).slice(0, 50)
      .map((e) => ({ stage: e.stage, message: e.message, count: e.count, people: e.people.size, last_at: e.lastAt }));

    const minutes = list.filter((p) => p.sentAt && p.doneAt).map((p) => (Date.parse(p.doneAt!) - Date.parse(p.sentAt!)) / 60_000).sort((x, y) => x - y);
    const median = minutes.length ? minutes[Math.floor(minutes.length / 2)] : null;

    const recent = list.filter((p) => p.furthest >= 1 || p.errors.length)
      .sort((x, y) => y.last.localeCompare(x.last)).slice(0, 200)
      .map((p) => {
        const done = p.furthest >= SIGNUP_STAGES.length - 1;
        const last = p.errors[p.errors.length - 1];
        return {
          email: p.email, device: p.device, first_at: p.first, last_at: p.last,
          reached: p.furthest >= 0 ? SIGNUP_STAGES[p.furthest].label : 'Visited the website',
          stuck_at: done ? null : SIGNUP_STAGES[Math.min(SIGNUP_STAGES.length - 1, p.furthest + 1)].label,
          finished: done, error_count: p.errors.length, last_error: last?.detail ?? null,
        };
      });

    return {
      days, stages, errors, people: recent,
      median_minutes_to_dashboard: median == null ? null : Math.round(median),
    };
  },
};
