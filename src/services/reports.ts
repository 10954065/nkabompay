import { all, get, run } from '../db/core';
import type { MembershipRow, Mode, ReportExportRow, ReportFormat } from '../db/types';
import { now } from '../lib/clock';
import { DAY, addDays, dayKey, dayMonth, fromDayKey, iso, monthLong, periodLabel, shortDate, startOfDay, time24 } from '../lib/dates';
import { audit, sendMessage } from './notify';
import { access, outletScope } from './permissions';
import { REPORT_TEMPLATES, reportSections, templateById } from './reportData';
import type { ReportTemplate, TemplateId } from './reportData';
import { FORMAT_LABEL, fileStats, renderReport } from './reportFiles';
import type { Period, Report, ReportFile } from './reportFiles';

export class ReportError extends Error {}

export interface ReportActor {
  userId: number;
  name: string;
  membership: Pick<MembershipRow, 'role' | 'outlet_id' | 'merchant_id'> | null;
}

const MAX_PERIOD_DAYS = 366;
const RECENT_EXPORTS = 8;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

// ---------- Periods ----------

const lastDayOfMonth = (year: number, month: number): string => dayKey(addDays(new Date(Date.UTC(year, month + 1, 1)), -1));

/** A period with its label: "November 2026" for a whole month, otherwise "1 to 14 Dec". */
export function periodOf(start: string, end: string, label?: string): Period {
  if (label) return { start, end, label };
  const s = fromDayKey(start);
  const wholeMonth = start.endsWith('-01') && end === lastDayOfMonth(s.getUTCFullYear(), s.getUTCMonth());
  return { start, end, label: wholeMonth ? monthLong(s) : periodLabel(start, end) };
}

export interface PeriodChoice {
  value: string;
  label: string;
}

/** The Period select on the Generate panel: recent days, this month, the last three months, or custom dates. */
export function periodChoices(at: Date): PeriodChoice[] {
  const today = startOfDay(at);
  const months = [1, 2, 3].map((back) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1)));
  return [
    { value: 'yesterday', label: `Yesterday, ${dayMonth(addDays(today, -1))}` },
    { value: '7d', label: 'Last 7 days' },
    { value: 'month', label: `${monthLong(today)} so far` },
    ...months.map((m) => ({ value: `m:${dayKey(m).slice(0, 7)}`, label: monthLong(m) })),
    { value: 'custom', label: 'Custom dates' },
  ];
}

/** Last month, as the design shows by default. */
export function defaultPeriodChoice(at: Date): string {
  return periodChoices(at)[3].value;
}

/** Why custom dates cannot be used, or null when they are fine. */
export function customPeriodError(from: string, to: string, at: Date): string | null {
  const valid = (key: string): boolean => DAY_KEY.test(key) && dayKey(fromDayKey(key)) === key;
  if (!valid(from) || !valid(to)) return 'Enter a start and an end date.';
  if (from > to) return 'The start date must be on or before the end date.';
  if (to > dayKey(at)) return 'The end date cannot be after today.';
  if ((fromDayKey(to).getTime() - fromDayKey(from).getTime()) / DAY + 1 > MAX_PERIOD_DAYS) return 'Choose a period of a year or less.';
  return null;
}

/** Turns a Period choice into dates. Throws ReportError for bad custom dates. */
export function resolvePeriod(value: string, at: Date, custom: { from: string; to: string } = { from: '', to: '' }): Period {
  const today = dayKey(at);
  if (value === 'yesterday') {
    const day = dayKey(addDays(at, -1));
    return periodOf(day, day);
  }
  if (value === '7d') return periodOf(dayKey(addDays(at, -6)), today);
  if (value === 'month') return periodOf(`${today.slice(0, 8)}01`, today);
  const month = /^m:(\d{4})-(\d{2})$/.exec(value);
  if (month) {
    const year = Number(month[1]);
    const index = Number(month[2]) - 1;
    const end = lastDayOfMonth(year, index);
    return periodOf(`${month[1]}-${month[2]}-01`, end > today ? today : end);
  }
  if (value === 'custom') {
    const error = customPeriodError(custom.from, custom.to, at);
    if (error) throw new ReportError(error);
    return periodOf(custom.from, custom.to);
  }
  throw new ReportError('Choose a period.');
}

// ---------- Who can run what ----------

export interface ReportAccess {
  allowed: boolean;
  templates: readonly ReportTemplate[];
  /** The outlet the person is limited to, or null for every outlet. */
  outletId: number | null;
  canSchedule: boolean;
}

export function reportAccess(membership: ReportActor['membership'], mode: Mode): ReportAccess {
  if (access(membership, 'export', mode) === 'no') return { allowed: false, templates: [], outletId: null, canSchedule: false };
  const outletId = outletScope(membership, 'export', mode);
  return {
    allowed: true,
    templates: outletId === null ? REPORT_TEMPLATES : REPORT_TEMPLATES.filter((t) => t.forManagers),
    outletId,
    canSchedule: mode === 'live' && access(membership, 'schedule_reports', mode) !== 'no',
  };
}

/** The outlet the report may cover for this person. Throws when they may not run it at all. */
function permittedOutlet(merchantId: number, templateId: string, outletId: number | null, actor: ReportActor, mode: Mode): number | null {
  if (!actor.membership || actor.membership.merchant_id !== merchantId) throw new ReportError('You can only run reports for your own business.');
  const rights = reportAccess(actor.membership, mode);
  if (!rights.allowed) throw new ReportError(mode === 'live' ? 'Your role cannot export live reports.' : 'Your role cannot export reports.');
  const template = rights.templates.find((t) => t.id === templateId);
  if (!template) throw new ReportError('This report is not available for your role.');
  if (!template.byOutlet) return null;
  return rights.outletId ?? outletId;
}

// ---------- Building ----------

export interface ReportRequest {
  merchantId: number;
  templateId: TemplateId;
  period: Period;
  outletId: number | null;
  mode: Mode;
}

/** "November 2026 statement", "Daily sales · Osu · November 2026", "Settlement reconciliation · w/c 23 Nov". */
export function exportName(template: ReportTemplate, period: Period, outletName: string | null): string {
  const wholeMonth = period.label === monthLong(fromDayKey(period.start));
  if (template.id === 'fees' && wholeMonth && !outletName) return `${period.label} statement`;
  return [template.short, outletName, period.label].filter(Boolean).join(' · ');
}

/** Reads the data for a report, up to the cut-off. Nothing is saved. */
export function buildReport(req: ReportRequest, cutoff: Date, generatedBy: string, name?: string): Report {
  const template = templateById(req.templateId);
  if (!template) throw new ReportError('Choose a report.');
  const merchant = get<{ trading_name: string }>('SELECT trading_name FROM merchants WHERE id = ?', [req.merchantId]);
  if (!merchant) throw new ReportError('This business was not found.');
  const outletId = template.byOutlet ? req.outletId : null;
  const outletName = outletId === null ? null : get<{ name: string }>('SELECT name FROM outlets WHERE id = ? AND merchant_id = ?', [outletId, req.merchantId])?.name;
  if (outletId !== null && !outletName) throw new ReportError('That outlet is not part of this business.');
  const periodEnd = iso(addDays(fromDayKey(req.period.end), 1));
  const to = periodEnd < iso(cutoff) ? periodEnd : iso(cutoff);
  const data = reportSections(template.id, { merchantId: req.merchantId, mode: req.mode, from: `${req.period.start}T00:00:00.000Z`, to, outletId });
  return {
    template,
    name: name ?? exportName(template, req.period, outletName ?? null),
    merchantName: merchant.trading_name,
    outletName: outletName ?? null,
    period: req.period,
    cutoff: iso(cutoff),
    mode: req.mode,
    generatedBy,
    sections: data.sections,
    payments: data.payments,
  };
}

/** Adds the report to Recent exports. */
export function recordExport(merchantId: number, report: Report, format: ReportFormat, outletId: number | null, at: Date): number {
  const stats = fileStats(report, format);
  return run(
    `INSERT INTO report_exports (merchant_id, mode, template, name, format, period_start, period_end, outlet_id, row_count, pages, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [merchantId, report.mode, report.template.id, report.name, format, report.period.start, report.period.end, outletId, stats.rows, stats.pages, report.generatedBy, iso(at)],
  ).lastId;
}

/** "15 Dec 2026, 10:42" */
export const cutoffLabel = (value: string): string => `${shortDate(value)}, ${time24(value)}`;

/** Emails a report to the given people. Returns who it went to. */
export function emailReport(merchantId: number, report: Report, format: ReportFormat, to: { name: string; email: string }[], intro: string, at: Date): string[] {
  for (const person of to) {
    sendMessage(
      'email',
      person.email,
      `${intro}\n\n${report.template.name} for ${report.merchantName}, ${report.period.label}. Data cut-off ${cutoffLabel(report.cutoff)}.\n\nThe ${FORMAT_LABEL[format]} file is attached. You can also download it from Reports in the NkabomPay dashboard.`,
      { subject: report.name, merchantId, at: iso(at) },
    );
  }
  return to.map((p) => p.name);
}

/** The business's accountants, who can be sent a copy. */
export function accountants(merchantId: number): { name: string; email: string }[] {
  return all<{ name: string; email: string }>(
    "SELECT display_name AS name, email FROM memberships WHERE merchant_id = ? AND role = 'accountant' AND status = 'active' ORDER BY id",
    [merchantId],
  );
}

export interface GenerateInput extends ReportRequest {
  format: ReportFormat;
  emailAccountant: boolean;
}

export interface Generated {
  report: Report;
  file: ReportFile;
  exportId: number;
  emailedTo: string[];
}

/** Builds the report for the person, records it under Recent exports and, if asked, emails the accountant. */
export function generateReport(input: GenerateInput, actor: ReportActor, at: Date = now()): Generated {
  const outletId = permittedOutlet(input.merchantId, input.templateId, input.outletId, actor, input.mode);
  const report = buildReport({ ...input, outletId }, at, actor.name);
  const file = renderReport(report, input.format);
  const exportId = recordExport(input.merchantId, report, input.format, outletId, at);
  const copyTo = input.emailAccountant && input.mode === 'live' ? accountants(input.merchantId).filter((a) => a.name !== actor.name) : [];
  const emailedTo = emailReport(input.merchantId, report, input.format, copyTo, `${actor.name} sent you a report from NkabomPay.`, at);
  audit(actor.name, 'Generated a report', { detail: `${report.name} (${FORMAT_LABEL[input.format]})`, merchantId: input.merchantId, at: iso(at) });
  return { report, file, exportId, emailedTo };
}

// ---------- Recent exports ----------

/** Latest exports in this mode. People limited to one outlet see only that outlet's exports. */
export function recentExports(merchantId: number, mode: Mode, outletId: number | null, limit = RECENT_EXPORTS): ReportExportRow[] {
  const outlet = outletId === null ? '' : ' AND outlet_id = ?';
  return all<ReportExportRow>(
    `SELECT * FROM report_exports WHERE merchant_id = ? AND mode = ?${outlet} ORDER BY created_at DESC, id DESC LIMIT ?`,
    [merchantId, mode, ...(outletId === null ? [] : [outletId]), limit],
  );
}

/** Rebuilds an earlier export with the data as it was at its cut-off. Nothing new is recorded. */
export function downloadExport(exportId: number, merchantId: number, actor: ReportActor, mode: Mode): ReportFile {
  const row = get<ReportExportRow>('SELECT * FROM report_exports WHERE id = ? AND merchant_id = ? AND mode = ?', [exportId, merchantId, mode]);
  if (!row || !row.period_start || !row.period_end) throw new ReportError('This export was not found.');
  const template = templateById(row.template);
  if (!template) throw new ReportError('This export was not found.');
  const outletId = permittedOutlet(merchantId, template.id, row.outlet_id, actor, mode);
  if (outletId !== row.outlet_id) throw new ReportError('This export covers outlets outside your access.');
  const period = periodOf(row.period_start, row.period_end);
  const report = buildReport({ merchantId, templateId: template.id, period, outletId, mode }, new Date(row.created_at), row.created_by, row.name);
  return renderReport(report, row.format);
}
