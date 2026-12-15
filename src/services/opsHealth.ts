import { all, get, scalar } from '../db/core';
import type { ChannelCode } from '../db/types';
import { DAY, HOUR, MINUTE, iso, startOfDay, time24 } from '../lib/dates';
import { cedis } from '../lib/money';
import { openDecisionFor, openDecisions } from './decisions';
import { FAST_TRACK_HOLDER } from './onboarding';
import { processDef } from './opsCatalog';
import type { ProcessKey, StepDef } from './opsCatalog';

/**
 * Live health of the five processes, measured from records. The colours follow
 * the Control room legend: "Stuck" means a management decision is open for the
 * process, "Slowing down" means a step is over its target, "On track" otherwise.
 */

export type Health = 'ok' | 'slow' | 'stuck';

export interface StepHealth {
  n: number;
  /** "2.8 days", or the typical time when the step is not measured live. */
  avg: string;
  measured: boolean;
  waiting: number | null;
  state: Health;
}

export interface ProcessHealth {
  key: ProcessKey;
  state: Health;
  /** The step to fix first, shown as the bottleneck on the map. */
  bottleneck: number | null;
  wip: number;
  done: number;
  avg: string;
  target: string;
  onTime: number | null;
  delay: string;
}

const RANK: Record<Health, number> = { ok: 0, slow: 1, stuck: 2 };
const PAID_TARGET_SECONDS = 30;
const GO_LIVE_TARGET_HOURS = 5 * 24;
const CASE_TARGET_HOURS = 48;
const FIX_TARGET_HOURS = 4;
const HEALTHY_SUCCESS = 0.95;

/** "14 sec", "35 min", "1h 50m", "5 hours", "2.8 days". */
export function span(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return 'None yet';
  const minutes = hours * 60;
  if (minutes < 1) return `${Math.max(1, Math.round(minutes * 60))} sec`;
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (hours < 10) {
    const whole = Math.floor(hours);
    const rest = Math.round((hours - whole) * 60);
    if (rest === 0 || rest === 60) return `${Math.round(hours)} ${Math.round(hours) === 1 ? 'hour' : 'hours'}`;
    return `${whole}h ${rest}m`;
  }
  if (hours < 24) return `${Math.round(hours)} hours`;
  return `${(hours / 24).toFixed(1)} days`;
}

const ago = (at: Date, ms: number): string => iso(new Date(at.getTime() - ms));

function stepState(processNo: number, step: StepDef, avgHours: number | null): Health {
  if (openDecisionFor(processNo, step.n)) return 'stuck';
  if (avgHours !== null && step.targetHours !== undefined && avgHours > step.targetHours) return 'slow';
  return 'ok';
}

function typical(step: StepDef, state: Health = 'ok', waiting: number | null = null): StepHealth {
  return { n: step.n, avg: step.typical, measured: false, waiting, state };
}

/** The worst step decides the process colour; an open decision without a step still makes it stuck. */
function overall(processNo: number, steps: StepHealth[]): { state: Health; bottleneck: number | null } {
  const worst = steps.reduce<StepHealth | null>((w, s) => (s.state !== 'ok' && (!w || RANK[s.state] > RANK[w.state]) ? s : w), null);
  if (worst) return { state: worst.state, bottleneck: worst.n };
  const loose = openDecisions().some((d) => d.process_no === processNo && d.step === null);
  return { state: loose ? 'stuck' : 'ok', bottleneck: null };
}

/* ------------------------------------------------------------------------ */
/* Process 1: onboarding                                                    */
/* ------------------------------------------------------------------------ */

export function onboardingSteps(at: Date): StepHealth[] {
  const def = processDef('onboarding');
  const averages = new Map(
    all<{ step: number; hours: number }>(
      `SELECT step, AVG((julianday(finished_at) - julianday(started_at)) * 24) AS hours FROM onboarding_timings
       WHERE finished_at >= ? AND handled_by <> ? GROUP BY step`,
      [ago(at, 30 * DAY), FAST_TRACK_HOLDER],
    ).map((r) => [r.step, r.hours]),
  );
  const waiting = new Map(
    all<{ step: number; n: number }>(
      `SELECT t.step, COUNT(*) AS n FROM onboarding_timings t JOIN merchants m ON m.id = t.merchant_id
       WHERE t.finished_at IS NULL AND m.status IN ('onboarding', 'live') GROUP BY t.step`,
    ).map((r) => [r.step, r.n]),
  );
  return def.steps.map((step) => {
    const hours = averages.get(step.n);
    if (hours === undefined) return typical(step, stepState(def.no, step, null), waiting.get(step.n) ?? (step.n === 1 ? null : 0));
    return { n: step.n, avg: span(hours), measured: true, waiting: waiting.get(step.n) ?? 0, state: stepState(def.no, step, hours) };
  });
}

export interface OnboardingFigures {
  inProgress: number;
  waitingOnMerchant: number;
  liveThisWeek: number;
  liveLastWeek: number;
  avgDays: number | null;
  onTime: number | null;
  onTimeCount: [number, number];
  docsLate: number | null;
}

/** Applications that went live in the window, leaving out the demo's instant approvals. */
const REAL_GO_LIVE = `m.status = 'live' AND m.submitted_at IS NOT NULL AND m.live_at >= ? AND m.live_at < ?
  AND NOT EXISTS (SELECT 1 FROM onboarding_timings t WHERE t.merchant_id = m.id AND t.handled_by = '${FAST_TRACK_HOLDER}')`;

export function onboardingFigures(at: Date): OnboardingFigures {
  const now = iso(at);
  const goLive = all<{ hours: number }>(`SELECT (julianday(m.live_at) - julianday(m.submitted_at)) * 24 AS hours FROM merchants m WHERE ${REAL_GO_LIVE}`, [ago(at, 30 * DAY), now]);
  const onTime = goLive.filter((g) => g.hours <= GO_LIVE_TARGET_HOURS).length;
  const docs = get<{ late: number; n: number }>(
    `SELECT SUM((julianday(finished_at) - julianday(started_at)) * 24 > 24) AS late, COUNT(*) AS n FROM onboarding_timings WHERE step = 2 AND finished_at >= ?`,
    [ago(at, 30 * DAY)],
  );
  return {
    inProgress: scalar<number>("SELECT COUNT(*) FROM merchants WHERE status = 'onboarding' AND submitted_at IS NOT NULL", [], 0),
    waitingOnMerchant: scalar<number>("SELECT COUNT(*) FROM merchants WHERE status = 'onboarding' AND submitted_at IS NOT NULL AND onboarding_step = 2", [], 0),
    liveThisWeek: scalar<number>(`SELECT COUNT(*) FROM merchants m WHERE ${REAL_GO_LIVE}`, [ago(at, 7 * DAY), now], 0),
    liveLastWeek: scalar<number>(`SELECT COUNT(*) FROM merchants m WHERE ${REAL_GO_LIVE}`, [ago(at, 14 * DAY), ago(at, 7 * DAY)], 0),
    avgDays: goLive.length ? goLive.reduce((s, g) => s + g.hours, 0) / goLive.length / 24 : null,
    onTime: goLive.length ? onTime / goLive.length : null,
    onTimeCount: [onTime, goLive.length],
    docsLate: docs && docs.n ? (docs.late ?? 0) / docs.n : null,
  };
}

function onboardingHealth(at: Date): ProcessHealth {
  const def = processDef('onboarding');
  const steps = onboardingSteps(at);
  const f = onboardingFigures(at);
  const { state, bottleneck } = overall(def.no, steps);
  const slowest = bottleneck ? def.steps[bottleneck - 1] : null;
  const delay = slowest
    ? `${slowest.title} (step ${slowest.n}) ${steps[slowest.n - 1].measured ? `takes ${steps[slowest.n - 1].avg} on average` : 'is behind'} against a ${slowest.target} target.`
    : 'No step is behind its target.';
  return {
    key: 'onboarding', state, bottleneck, wip: f.inProgress, done: f.liveThisWeek,
    avg: f.avgDays === null ? 'None yet' : `${f.avgDays.toFixed(1)} days`, target: '5 days', onTime: f.onTime, delay,
  };
}

/* ------------------------------------------------------------------------ */
/* Process 2: payments                                                      */
/* ------------------------------------------------------------------------ */

export interface ChannelFigure {
  code: ChannelCode;
  label: string;
  attempts: number;
  share: number;
  success: number | null;
  seconds: number | null;
  incident: string | null;
  state: Health;
}

export interface PaymentFigures {
  attempts: number;
  volume: number;
  success: number | null;
  avgSeconds: number | null;
  onTime: number | null;
  pending: number;
  unclear: number;
  doneWeek: number;
  channels: ChannelFigure[];
  reasons: { reason: string; count: number; share: number }[];
}

export function paymentFigures(at: Date): PaymentFigures {
  const today = iso(startOfDay(at));
  const rows = all<{ channel: ChannelCode; label: string; ok: number; failed: number; seconds: number | null; fast: number; volume: number; incident: string | null }>(
    `SELECT c.code AS channel, c.label,
       SUM(t.status = 'successful') AS ok, SUM(t.status = 'failed') AS failed,
       AVG(CASE WHEN t.status = 'successful' THEN (julianday(t.completed_at) - julianday(t.created_at)) * 86400 END) AS seconds,
       SUM(t.status = 'successful' AND (julianday(t.completed_at) - julianday(t.created_at)) * 86400 <= ${PAID_TARGET_SECONDS}) AS fast,
       SUM(CASE WHEN t.status = 'successful' THEN t.amount ELSE 0 END) AS volume,
       (SELECT i.id FROM incidents i WHERE i.channel = c.code AND i.status <> 'resolved' LIMIT 1) AS incident
     FROM channels c LEFT JOIN transactions t ON t.channel = c.code AND t.mode = 'live' AND t.created_at >= ? AND t.status IN ('successful', 'failed')
     GROUP BY c.code ORDER BY c.rowid`,
    [today],
  );
  const attempts = rows.reduce((s, r) => s + (r.ok ?? 0) + (r.failed ?? 0), 0);
  const ok = rows.reduce((s, r) => s + (r.ok ?? 0), 0);
  const fast = rows.reduce((s, r) => s + (r.fast ?? 0), 0);
  const weighted = rows.reduce((s, r) => s + (r.seconds ?? 0) * (r.ok ?? 0), 0);
  const reasons = all<{ reason: string; count: number }>(
    "SELECT COALESCE(failure_reason, 'Other or unknown') AS reason, COUNT(*) AS count FROM transactions WHERE mode = 'live' AND status = 'failed' AND created_at >= ? GROUP BY 1 ORDER BY 2 DESC",
    [today],
  );
  const failed = reasons.reduce((s, r) => s + r.count, 0);
  return {
    attempts,
    volume: rows.reduce((s, r) => s + (r.volume ?? 0), 0),
    success: attempts ? ok / attempts : null,
    avgSeconds: ok ? weighted / ok : null,
    onTime: ok ? fast / ok : null,
    pending: scalar<number>("SELECT COUNT(*) FROM transactions WHERE mode = 'live' AND status = 'pending'", [], 0),
    unclear: scalar<number>("SELECT COUNT(*) FROM transactions WHERE mode = 'live' AND status = 'pending' AND created_at < ?", [ago(at, 30 * MINUTE)], 0),
    doneWeek: scalar<number>("SELECT COUNT(*) FROM transactions WHERE mode = 'live' AND status <> 'pending' AND created_at >= ?", [ago(at, 7 * DAY)], 0),
    channels: rows.map((r) => {
      const n = (r.ok ?? 0) + (r.failed ?? 0);
      const success = n ? (r.ok ?? 0) / n : null;
      const state: Health = r.incident || (success !== null && n >= 20 && success < HEALTHY_SUCCESS) ? 'slow' : 'ok';
      return { code: r.channel, label: r.label, attempts: n, share: attempts ? n / attempts : 0, success, seconds: r.seconds, incident: r.incident, state };
    }),
    reasons: reasons.map((r) => ({ ...r, share: failed ? r.count / failed : 0 })),
  };
}

export function paymentSteps(at: Date, figures: PaymentFigures = paymentFigures(at)): StepHealth[] {
  const def = processDef('payments');
  const troubled = figures.channels.some((c) => c.state !== 'ok');
  return def.steps.map((step) => {
    const decided = stepState(def.no, step, null);
    if (step.n === 3) return typical(step, decided, figures.pending);
    if (step.n === 4) return typical(step, decided === 'stuck' ? 'stuck' : troubled ? 'slow' : 'ok');
    return typical(step, decided, step.n === 1 || step.n === 8 ? null : 0);
  });
}

function paymentHealth(at: Date): ProcessHealth {
  const def = processDef('payments');
  const f = paymentFigures(at);
  const { state, bottleneck } = overall(def.no, paymentSteps(at, f));
  const trouble = f.channels.find((c) => c.incident) ?? f.channels.find((c) => c.state !== 'ok');
  const delay = trouble
    ? `Customers paying with ${trouble.label} are taking longer to approve${trouble.success !== null ? `, and only ${(trouble.success * 100).toFixed(1)}% succeed` : ''} (step 4).`
    : 'Every payment method is working normally.';
  return {
    key: 'payments', state, bottleneck, wip: f.pending, done: f.doneWeek,
    avg: f.avgSeconds === null ? 'None yet' : `${Math.round(f.avgSeconds)} sec`, target: `${PAID_TARGET_SECONDS} sec`, onTime: f.onTime, delay,
  };
}

/* ------------------------------------------------------------------------ */
/* Process 3: settlement                                                    */
/* ------------------------------------------------------------------------ */

export interface SettlementFigures {
  paidToday: number;
  paidTodayNet: number;
  paidOnTime: number | null;
  lateOrBounced: number;
  bounced: number;
  openDifferences: number;
  openAmount: number;
  openBatches: number;
  clearHours: number | null;
  clearMeasuredOn: 'resolved' | 'open' | 'none';
  dueUnpaid: number;
  doneWeek: number;
}

export function settlementFigures(at: Date): SettlementFigures {
  const today = iso(startOfDay(at));
  const week = all<{ on_time: number; n: number }>("SELECT SUM(paid_at <= due_at) AS on_time, COUNT(*) AS n FROM settlements WHERE status = 'paid' AND paid_at >= ?", [ago(at, 7 * DAY)])[0];
  const open = get<{ n: number; amount: number; batches: number; age: number | null }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount, COUNT(DISTINCT settlement_id) AS batches, AVG((julianday(?) - julianday(found_at)) * 24) AS age
     FROM settlement_differences WHERE status = 'checking'`,
    [iso(at)],
  );
  const resolved = get<{ hours: number | null }>(
    "SELECT AVG((julianday(resolved_at) - julianday(found_at)) * 24) AS hours FROM settlement_differences WHERE status = 'resolved' AND resolved_at >= ?",
    [ago(at, 60 * DAY)],
  )?.hours ?? null;
  return {
    paidToday: scalar<number>("SELECT COUNT(*) FROM settlements WHERE status = 'paid' AND paid_at >= ?", [today], 0),
    paidTodayNet: scalar<number>("SELECT COALESCE(SUM(net), 0) FROM settlements WHERE status = 'paid' AND paid_at >= ?", [today], 0),
    paidOnTime: week && week.n ? (week.on_time ?? 0) / week.n : null,
    lateOrBounced: week && week.n ? week.n - (week.on_time ?? 0) : 0,
    bounced: scalar<number>("SELECT COUNT(*) FROM settlements WHERE status = 'bounced'", [], 0),
    openDifferences: open?.n ?? 0,
    openAmount: open?.amount ?? 0,
    openBatches: open?.batches ?? 0,
    clearHours: resolved ?? open?.age ?? null,
    clearMeasuredOn: resolved !== null ? 'resolved' : open?.age != null ? 'open' : 'none',
    dueUnpaid: scalar<number>("SELECT COUNT(*) FROM settlements WHERE status = 'scheduled' AND due_at <= ?", [iso(at)], 0),
    doneWeek: week?.n ?? 0,
  };
}

export function settlementSteps(at: Date, f: SettlementFigures = settlementFigures(at)): StepHealth[] {
  const def = processDef('settlement');
  return def.steps.map((step) => {
    if (step.n === 3) return typical(step, stepState(def.no, step, null), f.dueUnpaid);
    if (step.n === 6) {
      if (f.clearHours === null) return typical(step, stepState(def.no, step, null), f.openDifferences);
      return { n: 6, avg: span(f.clearHours), measured: true, waiting: f.openDifferences, state: stepState(def.no, step, f.clearHours) };
    }
    return typical(step, stepState(def.no, step, null));
  });
}

function settlementHealth(at: Date): ProcessHealth {
  const def = processDef('settlement');
  const f = settlementFigures(at);
  const { state, bottleneck } = overall(def.no, settlementSteps(at, f));
  const delay = f.openDifferences
    ? `${f.openBatches} ${f.openBatches === 1 ? 'batch has' : 'batches have'} open differences totalling ${cedis(f.openAmount)} (step 6).`
    : 'Every payout this week matched.';
  return {
    key: 'settlement', state, bottleneck, wip: f.openBatches + f.dueUnpaid, done: f.doneWeek,
    avg: f.clearHours === null ? 'None open' : span(f.clearHours), target: '2 days', onTime: f.paidOnTime, delay,
  };
}

/* ------------------------------------------------------------------------ */
/* Process 4: support                                                       */
/* ------------------------------------------------------------------------ */

export interface SupportFigures {
  open: number;
  withPartner: number;
  waitingOnMerchant: number;
  newToday: number;
  incidentToday: number;
  firstReplyHours: number | null;
  resolvedWeek: number;
  resolveHours: number | null;
  onTime: number | null;
  rating: number | null;
  ratings: number;
  partnerOldestHours: number | null;
}

export function supportFigures(at: Date): SupportFigures {
  const today = iso(startOfDay(at));
  const counts = get<{ open: number; partner: number; merchant: number; fresh: number; linked: number }>(
    `SELECT SUM(status NOT IN ('resolved', 'closed')) AS open, SUM(status = 'with_partner') AS partner, SUM(status = 'waiting_on_merchant') AS merchant,
       SUM(created_at >= ?) AS fresh, SUM(created_at >= ? AND incident_id IS NOT NULL) AS linked FROM cases`,
    [today, today],
  );
  const reply = get<{ hours: number | null }>(
    `SELECT AVG(h) AS hours FROM (SELECT (julianday(MIN(m.created_at)) - julianday(c.created_at)) * 24 AS h FROM cases c
       JOIN case_messages m ON m.case_id = c.id AND m.author_kind IN ('staff', 'partner') AND m.internal = 0
       WHERE c.created_at >= ? GROUP BY c.id)`,
    [ago(at, 60 * DAY)],
  )?.hours ?? null;
  const resolved = all<{ hours: number }>("SELECT (julianday(resolved_at) - julianday(created_at)) * 24 AS hours FROM cases WHERE resolved_at >= ?", [ago(at, 60 * DAY)]);
  const rating = get<{ avg: number | null; n: number }>('SELECT AVG(rating) AS avg, COUNT(rating) AS n FROM cases WHERE rating IS NOT NULL');
  const partnerOldest = get<{ hours: number | null }>("SELECT MAX((julianday(?) - julianday(updated_at)) * 24) AS hours FROM cases WHERE status = 'with_partner'", [iso(at)])?.hours ?? null;
  return {
    open: counts?.open ?? 0,
    withPartner: counts?.partner ?? 0,
    waitingOnMerchant: counts?.merchant ?? 0,
    newToday: counts?.fresh ?? 0,
    incidentToday: counts?.linked ?? 0,
    firstReplyHours: reply,
    resolvedWeek: scalar<number>('SELECT COUNT(*) FROM cases WHERE resolved_at >= ?', [ago(at, 7 * DAY)], 0),
    resolveHours: resolved.length ? resolved.reduce((s, r) => s + r.hours, 0) / resolved.length : null,
    onTime: resolved.length ? resolved.filter((r) => r.hours <= CASE_TARGET_HOURS).length / resolved.length : null,
    rating: rating?.avg ?? null,
    ratings: rating?.n ?? 0,
    partnerOldestHours: partnerOldest,
  };
}

export function supportSteps(at: Date, f: SupportFigures = supportFigures(at)): StepHealth[] {
  const def = processDef('support');
  const waiting = (status: string): number => scalar<number>('SELECT COUNT(*) FROM cases WHERE status = ?', [status], 0);
  return def.steps.map((step) => {
    if (step.n === 2) return typical(step, stepState(def.no, step, null), waiting('new'));
    if (step.n === 3 && f.firstReplyHours !== null) {
      return { n: 3, avg: span(f.firstReplyHours), measured: true, waiting: null, state: stepState(def.no, step, f.firstReplyHours) };
    }
    if (step.n === 4) return typical(step, stepState(def.no, step, null), waiting('in_progress'));
    if (step.n === 5) {
      const state = stepState(def.no, step, f.partnerOldestHours);
      return f.partnerOldestHours === null ? typical(step, state, 0) : { n: 5, avg: `${span(f.partnerOldestHours)} (oldest)`, measured: true, waiting: f.withPartner, state };
    }
    if (step.n === 9) return typical(step, stepState(def.no, step, null), waiting('waiting_on_merchant'));
    return typical(step, stepState(def.no, step, null));
  });
}

function supportHealth(at: Date): ProcessHealth {
  const def = processDef('support');
  const f = supportFigures(at);
  const { state, bottleneck } = overall(def.no, supportSteps(at, f));
  const delay = f.withPartner
    ? `Partner investigations (step 5): ${f.withPartner} ${f.withPartner === 1 ? 'case is' : 'cases are'} waiting on partners${f.partnerOldestHours !== null ? `, the oldest for ${span(f.partnerOldestHours)}` : ''}.`
    : 'No case is waiting on a partner.';
  return {
    key: 'support', state, bottleneck, wip: f.open, done: f.resolvedWeek,
    avg: f.resolveHours === null ? 'None yet' : span(f.resolveHours), target: '2 days', onTime: f.onTime, delay,
  };
}

/* ------------------------------------------------------------------------ */
/* Process 5: incidents                                                     */
/* ------------------------------------------------------------------------ */

export interface IncidentFigures {
  open: { id: string; title: string; level: number; opened_at: string; status: string }[];
  quarter: number;
  quarterPartner: number;
  warnMinutes: number | null;
  fixHours: number | null;
  fixOnTime: number | null;
  reviews: [number, number];
  doneWeek: number;
}

export function incidentFigures(at: Date): IncidentFigures {
  const quarter = ago(at, 90 * DAY);
  const fixes = all<{ hours: number; lesson: string | null }>(
    "SELECT (julianday(resolved_at) - julianday(opened_at)) * 24 AS hours, lesson FROM incidents WHERE status = 'resolved' AND resolved_at >= ?",
    [quarter],
  );
  const warn = get<{ minutes: number | null }>(
    `SELECT AVG(w) AS minutes FROM (SELECT (julianday(MIN(u.created_at)) - julianday(i.opened_at)) * 1440 AS w FROM incidents i
       JOIN incident_updates u ON u.incident_id = i.id AND u.source = 'nkabompay' AND u.body LIKE '%merchants%'
       WHERE i.opened_at >= ? GROUP BY i.id)`,
    [quarter],
  )?.minutes ?? null;
  return {
    open: all("SELECT id, title, level, opened_at, status FROM incidents WHERE status <> 'resolved' ORDER BY opened_at"),
    quarter: scalar<number>('SELECT COUNT(*) FROM incidents WHERE opened_at >= ?', [quarter], 0),
    quarterPartner: scalar<number>('SELECT COUNT(*) FROM incidents WHERE opened_at >= ? AND partner_id IS NOT NULL', [quarter], 0),
    warnMinutes: warn,
    fixHours: fixes.length ? fixes.reduce((s, f) => s + f.hours, 0) / fixes.length : null,
    fixOnTime: fixes.length ? fixes.filter((f) => f.hours <= FIX_TARGET_HOURS).length / fixes.length : null,
    reviews: [fixes.filter((f) => f.lesson).length, fixes.length],
    doneWeek: scalar<number>("SELECT COUNT(*) FROM incidents WHERE status = 'resolved' AND resolved_at >= ?", [ago(at, 7 * DAY)], 0),
  };
}

export function incidentSteps(at: Date, f: IncidentFigures = incidentFigures(at)): StepHealth[] {
  const def = processDef('incidents');
  const investigating = f.open.filter((i) => i.status === 'open');
  const longest = investigating.length ? Math.max(...investigating.map((i) => (at.getTime() - new Date(i.opened_at).getTime()) / HOUR)) : null;
  return def.steps.map((step) => {
    if (step.n === 4) {
      const state = stepState(def.no, step, longest);
      return longest === null ? typical(step, state, 0) : { n: 4, avg: `${span(longest)} so far`, measured: true, waiting: investigating.length, state };
    }
    if (step.n === 5 && f.fixHours !== null) return { n: 5, avg: span(f.fixHours), measured: true, waiting: null, state: stepState(def.no, step, f.fixHours) };
    if (step.n === 6) return typical(step, stepState(def.no, step, null), f.open.filter((i) => i.status === 'monitoring').length);
    return typical(step, stepState(def.no, step, null));
  });
}

function incidentHealth(at: Date): ProcessHealth {
  const def = processDef('incidents');
  const f = incidentFigures(at);
  const { state, bottleneck } = overall(def.no, incidentSteps(at, f));
  const first = f.open[0];
  const delay = first
    ? `${first.title}, open since ${time24(first.opened_at)}. ${first.status === 'monitoring' ? 'Checking recovery (step 6).' : 'Partner is investigating (step 4).'}`
    : 'No incident is open.';
  return {
    key: 'incidents', state, bottleneck, wip: f.open.length, done: f.doneWeek,
    avg: f.fixHours === null ? 'None yet' : span(f.fixHours), target: '4 hours', onTime: f.fixOnTime, delay,
  };
}

const HEALTH: Record<ProcessKey, (at: Date) => ProcessHealth> = {
  onboarding: onboardingHealth,
  payments: paymentHealth,
  settlement: settlementHealth,
  support: supportHealth,
  incidents: incidentHealth,
};

export function processHealth(key: ProcessKey, at: Date): ProcessHealth {
  return HEALTH[key](at);
}

export function allProcessHealth(at: Date): ProcessHealth[] {
  return (Object.keys(HEALTH) as ProcessKey[]).map((key) => HEALTH[key](at));
}

export function stepHealth(key: ProcessKey, at: Date): StepHealth[] {
  if (key === 'onboarding') return onboardingSteps(at);
  if (key === 'payments') return paymentSteps(at);
  if (key === 'settlement') return settlementSteps(at);
  if (key === 'support') return supportSteps(at);
  return incidentSteps(at);
}

