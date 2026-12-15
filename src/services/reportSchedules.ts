import { all, get, run, transaction } from '../db/core';
import type { ReportFormat, ReportFrequency, ReportScheduleRow, Role } from '../db/types';
import { HOUR, addDays, dayKey, dayMonth, iso, startOfDay, weekdayDayMonth } from '../lib/dates';
import { audit, notify } from './notify';
import { access } from './permissions';
import { templateById } from './reportData';
import type { TemplateId } from './reportData';
import type { Period } from './reportFiles';
import { ReportError, buildReport, emailReport, periodOf, recordExport } from './reports';
import type { ReportActor } from './reports';

/** When each kind of schedule runs, as the design lists them. */
const RUN_HOUR: Record<ReportFrequency, number> = { daily: 7, weekly: 8, monthly: 8 };
const MONDAY = 1;
/** After a long gap (the demo closed for days) only the latest few missed runs are sent. */
const MAX_CATCH_UP = 3;
const MAX_RECIPIENTS = 10;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SCHEDULED_BY = 'Scheduled report';

export const FREQUENCY_LABEL: Record<ReportFrequency, string> = { daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };

/** "Every day, 07:00", "Weekly, Monday", "Monthly, 1st" */
export function scheduleTiming(frequency: ReportFrequency): string {
  if (frequency === 'daily') return `Every day, 0${RUN_HOUR.daily}:00`;
  if (frequency === 'weekly') return 'Weekly, Monday';
  return 'Monthly, 1st';
}

/** What each run covers, for the schedule dialog. */
export const FREQUENCY_COVERS: Record<ReportFrequency, string> = {
  daily: 'Sent at 07:00 with the day before.',
  weekly: 'Sent on Monday at 08:00 with the week before, Monday to Sunday.',
  monthly: 'Sent on the 1st at 08:00 with the month before.',
};

/** The first run strictly after the given time. */
export function nextRunAfter(frequency: ReportFrequency, after: Date): Date {
  const hour = RUN_HOUR[frequency] * HOUR;
  if (frequency === 'monthly') {
    const first = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), 1) + hour);
    return first > after ? first : new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth() + 1, 1) + hour);
  }
  let day = startOfDay(after);
  for (;;) {
    const candidate = new Date(day.getTime() + hour);
    if (candidate > after && (frequency === 'daily' || candidate.getUTCDay() === MONDAY)) return candidate;
    day = addDays(day, 1);
  }
}

/** The days a run covers: the day, week (Monday to Sunday) or month before it. */
export function schedulePeriod(frequency: ReportFrequency, runAt: Date): Period {
  const yesterday = addDays(startOfDay(runAt), -1);
  if (frequency === 'daily') return periodOf(dayKey(yesterday), dayKey(yesterday));
  if (frequency === 'weekly') {
    const start = addDays(yesterday, -6);
    return periodOf(dayKey(start), dayKey(yesterday), `w/c ${dayMonth(start)}`);
  }
  const first = new Date(Date.UTC(yesterday.getUTCFullYear(), yesterday.getUTCMonth(), 1));
  return periodOf(dayKey(first), dayKey(yesterday));
}

/** "Fri 4 Dec, 07:00" */
export function runLabel(value: string): string {
  return `${weekdayDayMonth(value)}, ${value.slice(11, 16)}`;
}

export function listSchedules(merchantId: number): ReportScheduleRow[] {
  return all<ReportScheduleRow>('SELECT * FROM report_schedules WHERE merchant_id = ? ORDER BY active DESC, next_run_at, id', [merchantId]);
}

export interface Recipient {
  name: string;
  email: string;
  role: Role;
}

/** Active team members a schedule can be sent to. */
export function scheduleRecipients(merchantId: number): Recipient[] {
  return all<Recipient>(
    "SELECT display_name AS name, email, role FROM memberships WHERE merchant_id = ? AND status = 'active' ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'finance' THEN 1 WHEN 'accountant' THEN 2 WHEN 'outlet_manager' THEN 3 ELSE 4 END, id",
    [merchantId],
  );
}

/** "Akosua Mensah, K. Ofori & Associates (accountant)" */
export function recipientsLabel(merchantId: number, emails: readonly string[]): string {
  const team = new Map(scheduleRecipients(merchantId).map((r) => [r.email.toLowerCase(), r]));
  return emails
    .map((email) => {
      const person = team.get(email.toLowerCase());
      if (!person) return email;
      return person.role === 'accountant' ? `${person.name} (accountant)` : person.name;
    })
    .join(', ');
}

export interface ScheduleInput {
  templateId: string;
  frequency: ReportFrequency;
  format: ReportFormat;
  outletId: number | null;
  emails: string[];
}

export type ScheduleErrors = Partial<Record<'templateId' | 'frequency' | 'format' | 'outletId' | 'emails', string>>;

export function validateSchedule(merchantId: number, input: ScheduleInput): ScheduleErrors {
  const errors: ScheduleErrors = {};
  const template = templateById(input.templateId);
  if (!template) errors.templateId = 'Choose a report.';
  if (!['daily', 'weekly', 'monthly'].includes(input.frequency)) errors.frequency = 'Choose how often it is sent.';
  if (!['pdf', 'xlsx', 'csv'].includes(input.format)) errors.format = 'Choose a format.';
  if (input.outletId !== null) {
    const known = get<{ id: number }>('SELECT id FROM outlets WHERE id = ? AND merchant_id = ?', [input.outletId, merchantId]);
    if (!known) errors.outletId = 'Choose one of your outlets.';
    else if (template && !template.byOutlet) errors.outletId = 'This report covers the whole business.';
  }
  if (input.emails.length === 0) errors.emails = 'Choose at least one person to send it to.';
  else if (input.emails.length > MAX_RECIPIENTS) errors.emails = `Send it to ${MAX_RECIPIENTS} people or fewer.`;
  else if (input.emails.some((e) => !EMAIL.test(e))) errors.emails = 'Check the email addresses.';
  else {
    // Business figures only go to people on the team, never to an address typed in.
    const team = new Set(scheduleRecipients(merchantId).map((r) => r.email.toLowerCase()));
    if (input.emails.some((e) => !team.has(e.trim().toLowerCase()))) errors.emails = 'Reports can only be sent to people on your team.';
  }
  return errors;
}

function requireScheduler(merchantId: number, actor: ReportActor): void {
  if (!actor.membership || actor.membership.merchant_id !== merchantId || access(actor.membership, 'schedule_reports', 'live') === 'no') {
    throw new ReportError('Only owners and finance can schedule reports.');
  }
}

function ownSchedule(id: number, merchantId: number): ReportScheduleRow {
  const row = get<ReportScheduleRow>('SELECT * FROM report_schedules WHERE id = ? AND merchant_id = ?', [id, merchantId]);
  if (!row) throw new ReportError('This schedule was not found.');
  return row;
}

/** Creates a schedule, or updates one when an id is given. Returns its id. */
export function saveSchedule(merchantId: number, input: ScheduleInput, actor: ReportActor, at: Date, id?: number): number {
  requireScheduler(merchantId, actor);
  const errors = validateSchedule(merchantId, input);
  const first = Object.values(errors)[0];
  if (first) throw new ReportError(first);
  const emails = [...new Set(input.emails.map((e) => e.trim().toLowerCase()))];
  const label = recipientsLabel(merchantId, emails);
  const template = templateById(input.templateId);
  const outletId = template?.byOutlet ? input.outletId : null;
  return transaction(() => {
    if (id === undefined) {
      const created = run(
        `INSERT INTO report_schedules (merchant_id, template, frequency, recipients, recipient_emails, format, outlet_id, next_run_at, active, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [merchantId, input.templateId, input.frequency, label, emails.join(','), input.format, outletId, iso(nextRunAfter(input.frequency, at)), actor.name, iso(at)],
      ).lastId;
      audit(actor.name, 'Scheduled a report', { detail: `${template?.name} · ${scheduleTiming(input.frequency)}`, merchantId, at: iso(at) });
      return created;
    }
    const row = ownSchedule(id, merchantId);
    const next = row.frequency === input.frequency ? row.next_run_at : iso(nextRunAfter(input.frequency, at));
    run(
      'UPDATE report_schedules SET template = ?, frequency = ?, recipients = ?, recipient_emails = ?, format = ?, outlet_id = ?, next_run_at = ? WHERE id = ?',
      [input.templateId, input.frequency, label, emails.join(','), input.format, outletId, next, id],
    );
    audit(actor.name, 'Changed a report schedule', { detail: `${template?.name} · ${scheduleTiming(input.frequency)}`, merchantId, at: iso(at) });
    return id;
  });
}

/** Pauses or resumes a schedule. A resumed schedule starts from its next run, not from the runs it missed. */
export function setScheduleActive(id: number, merchantId: number, active: boolean, actor: ReportActor, at: Date): void {
  requireScheduler(merchantId, actor);
  const row = ownSchedule(id, merchantId);
  const next = active ? iso(nextRunAfter(row.frequency, at)) : row.next_run_at;
  run('UPDATE report_schedules SET active = ?, next_run_at = ? WHERE id = ?', [active ? 1 : 0, next, id]);
  audit(actor.name, active ? 'Resumed a report schedule' : 'Paused a report schedule', { detail: templateById(row.template)?.name ?? row.template, merchantId, at: iso(at) });
}

export function deleteSchedule(id: number, merchantId: number, actor: ReportActor, at: Date): void {
  requireScheduler(merchantId, actor);
  const row = ownSchedule(id, merchantId);
  run('DELETE FROM report_schedules WHERE id = ?', [id]);
  audit(actor.name, 'Deleted a report schedule', { detail: templateById(row.template)?.name ?? row.template, merchantId, at: iso(at) });
}

function sendScheduledReport(schedule: ReportScheduleRow, runAt: Date): void {
  const template = templateById(schedule.template);
  if (!template) return;
  const period = schedulePeriod(schedule.frequency, runAt);
  const request = { merchantId: schedule.merchant_id, templateId: template.id as TemplateId, period, outletId: schedule.outlet_id, mode: 'live' as const };
  const report = buildReport(request, runAt, SCHEDULED_BY);
  recordExport(schedule.merchant_id, report, schedule.format, template.byOutlet ? schedule.outlet_id : null, runAt);
  const emails = schedule.recipient_emails.split(',').map((e) => e.trim()).filter(Boolean);
  const team = new Map(scheduleRecipients(schedule.merchant_id).map((r) => [r.email.toLowerCase(), r.name]));
  const to = emails.map((email) => ({ email, name: team.get(email.toLowerCase()) ?? email }));
  emailReport(schedule.merchant_id, report, schedule.format, to, `Your scheduled report is ready (${scheduleTiming(schedule.frequency)}).`, runAt);
}

/** Sends every schedule that is due. Run by the background jobs. Returns how many reports were sent. */
export function runDueSchedules(at: Date): number {
  const due = all<ReportScheduleRow>('SELECT * FROM report_schedules WHERE active = 1 AND next_run_at <= ?', [iso(at)]);
  let sent = 0;
  for (const schedule of due) {
    const runs: Date[] = [];
    let next = new Date(schedule.next_run_at);
    while (next <= at) {
      runs.push(next);
      next = nextRunAfter(schedule.frequency, next);
    }
    const toSend = runs.slice(-MAX_CATCH_UP);
    try {
      transaction(() => {
        toSend.forEach((runAt) => sendScheduledReport(schedule, runAt));
        run('UPDATE report_schedules SET next_run_at = ?, last_run_at = ? WHERE id = ?', [iso(next), iso(runs[runs.length - 1]), schedule.id]);
      });
      sent += toSend.length;
    } catch (error) {
      // One broken schedule must not stop the others, or fail again on every tick.
      console.error(`Scheduled report ${schedule.id} could not be sent`, error);
      run('UPDATE report_schedules SET next_run_at = ? WHERE id = ?', [iso(next), schedule.id]);
      notify(schedule.merchant_id, 'warning', 'A scheduled report could not be sent', {
        body: `${templateById(schedule.template)?.name ?? 'A report'} was skipped this time. Check the schedule under Reports.`,
        link: '/reports',
        at: iso(at),
      });
    }
  }
  return sent;
}
