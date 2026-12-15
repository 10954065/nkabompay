import { beforeAll, describe, expect, it } from 'vitest';
import { get, run, scalar } from '../db/core';
import type { ReportScheduleRow, Role } from '../db/types';
import { buildXlsx, columnName, xmlText } from '../lib/xlsx';
import { crc32, zipStore } from '../lib/zip';
import { ACCOUNTANT, ASANTEWAA, DEVELOPER, FINANCE, OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { reportSections } from './reportData';
import { escapeHtml, reportCsv, renderReport } from './reportFiles';
import { listSchedules, nextRunAfter, runDueSchedules, saveSchedule, schedulePeriod, setScheduleActive, validateSchedule } from './reportSchedules';
import { ReportError, buildReport, customPeriodError, downloadExport, generateReport, periodOf, recentExports, reportAccess, resolvePeriod } from './reports';
import type { ReportActor } from './reports';

beforeAll(() => openDemoDatabase(), 120_000);

type TeamActor = { userId: number; name: string; membership: { role: Role; outlet_id: number | null } };
const withMerchant = (actor: TeamActor): ReportActor => ({ ...actor, membership: { ...actor.membership, merchant_id: ASANTEWAA } });
const AKOSUA = withMerchant(OWNER);
const AMA = withMerchant(FINANCE);
const OFORI = withMerchant(ACCOUNTANT);
const KWESI = withMerchant(DEVELOPER);
const outletId = (name: string): number => get<{ id: number }>('SELECT id FROM outlets WHERE merchant_id = ? AND name = ?', [ASANTEWAA, name])!.id;
const at = (value: string): Date => new Date(value);
const NOVEMBER = periodOf('2026-11-01', '2026-11-30');

const u32 = (bytes: Uint8Array, offset: number): number => (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
const u16 = (bytes: Uint8Array, offset: number): number => bytes[offset] | (bytes[offset + 1] << 8);

describe('zip and Excel files', () => {
  it('computes the standard CRC-32 check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('writes a readable archive with a central directory', () => {
    const bytes = zipStore([
      { name: 'a.txt', data: 'hello' },
      { name: 'folder/b.xml', data: '<x/>' },
    ]);
    expect(u32(bytes, 0)).toBe(0x04034b50);
    const end = bytes.length - 22;
    expect(u32(bytes, end)).toBe(0x06054b50);
    expect(u16(bytes, end + 10)).toBe(2);
    const directory = u32(bytes, end + 16);
    expect(u32(bytes, directory)).toBe(0x02014b50);
    expect(new TextDecoder().decode(bytes)).toContain('hello');
  });

  it('names columns and escapes text the way Excel expects', () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
    expect(xmlText('Fish & <chips> "now"\u0007')).toBe('Fish &amp; &lt;chips&gt; &quot;now&quot;');
  });

  it('builds a workbook with one sheet per table and safe sheet names', () => {
    const text = new TextDecoder().decode(
      buildXlsx([
        { name: 'Refunds & disputes', rows: [[{ value: 'Amount', kind: 'text', bold: true }], [{ value: 12.5, kind: 'money' }]] },
        { name: 'Refunds & disputes', rows: [[{ value: '=1+1', kind: 'text' }]] },
        { name: 'A/B: [test]?', rows: [] },
      ]),
    );
    expect(text).toContain('name="Refunds &amp; disputes"');
    expect(text).toContain('name="Refunds &amp; disputes (2)"');
    expect(text).toContain('name="A B test"');
    expect(text).toContain('<c r="A2" s="2"><v>12.5</v></c>');
    // Text is always stored as text, never as a formula.
    expect(text).toContain('t="inlineStr"><is><t>=1+1</t>');
    expect(text).not.toContain('<f>');
    expect(() => buildXlsx([])).toThrow();
  });
});

describe('report periods', () => {
  it('offers recent days, this month and the last three months', () => {
    expect(resolvePeriod('m:2026-11', SEEDED_AT)).toEqual({ start: '2026-11-01', end: '2026-11-30', label: 'November 2026' });
    expect(resolvePeriod('month', SEEDED_AT)).toEqual({ start: '2026-12-01', end: '2026-12-14', label: '1 to 14 Dec' });
    expect(resolvePeriod('yesterday', SEEDED_AT)).toMatchObject({ start: '2026-12-13', end: '2026-12-13' });
    expect(resolvePeriod('7d', SEEDED_AT)).toMatchObject({ start: '2026-12-08', end: '2026-12-14' });
    expect(resolvePeriod('m:2026-02', SEEDED_AT).end).toBe('2026-02-28');
  });

  it('checks custom dates', () => {
    expect(customPeriodError('2026-12-10', '2026-12-01', SEEDED_AT)).toMatch(/on or before/);
    expect(customPeriodError('2026-12-01', '2026-12-20', SEEDED_AT)).toMatch(/after today/);
    expect(customPeriodError('2026-02-30', '2026-03-01', SEEDED_AT)).toMatch(/start and an end/);
    expect(customPeriodError('2024-01-01', '2026-12-01', SEEDED_AT)).toMatch(/a year or less/);
    expect(customPeriodError('2026-12-01', '2026-12-05', SEEDED_AT)).toBeNull();
    expect(() => resolvePeriod('custom', SEEDED_AT, { from: '', to: '' })).toThrow(ReportError);
  });
});

describe('who can run reports', () => {
  it('gives owners every report and schedules, and accountants every report without schedules', () => {
    expect(reportAccess(AKOSUA.membership, 'live')).toMatchObject({ allowed: true, outletId: null, canSchedule: true });
    expect(reportAccess(AKOSUA.membership, 'live').templates).toHaveLength(6);
    expect(reportAccess(AMA.membership, 'live').canSchedule).toBe(true);
    expect(reportAccess(OFORI.membership, 'live')).toMatchObject({ allowed: true, canSchedule: false });
  });

  it('limits outlet managers to their outlet and developers to test data', () => {
    const osu = outletId('Osu');
    const manager = reportAccess({ role: 'outlet_manager', outlet_id: osu, merchant_id: ASANTEWAA }, 'live');
    expect(manager.templates.map((t) => t.id)).toEqual(['daily', 'outlet']);
    expect(manager.outletId).toBe(osu);
    expect(reportAccess(KWESI.membership, 'live').allowed).toBe(false);
    expect(reportAccess(KWESI.membership, 'test')).toMatchObject({ allowed: true, canSchedule: false });
  });
});

describe('report figures', () => {
  it('adds up the daily sales summary to the payments in the database', () => {
    const report = buildReport({ merchantId: ASANTEWAA, templateId: 'daily', period: NOVEMBER, outletId: null, mode: 'live' }, SEEDED_AT, 'Test');
    const [byDay, byChannel] = report.sections;
    expect(byDay.rows).toHaveLength(30);
    const collected = scalar<number>(
      "SELECT SUM(amount) FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'successful' AND created_at >= '2026-11-01' AND created_at < '2026-12-01'",
      [ASANTEWAA],
      0,
    );
    expect(byDay.total?.[3]).toBe(collected);
    expect(byChannel.total?.[4]).toBe(collected);
    expect(report.payments).toBe(byDay.rows.reduce((n, r) => n + Number(r[1]), 0));
    expect(report.name).toBe('Daily sales · November 2026');
  });

  it('limits a report to one outlet', () => {
    const osu = outletId('Osu');
    const report = buildReport({ merchantId: ASANTEWAA, templateId: 'daily', period: NOVEMBER, outletId: osu, mode: 'live' }, SEEDED_AT, 'Test');
    expect(report.name).toBe('Daily sales · Osu · November 2026');
    expect(report.sections[2].rows.map((r) => r[0])).toEqual(['Osu']);
    expect(() => buildReport({ merchantId: ASANTEWAA, templateId: 'daily', period: NOVEMBER, outletId: 999_999, mode: 'live' }, SEEDED_AT, 'Test')).toThrow('not part of this business');
  });

  it('reconciles each batch with its payments and differences', () => {
    const december = periodOf('2026-12-01', '2026-12-14');
    const data = reportSections('recon', { merchantId: ASANTEWAA, mode: 'live', from: '2026-12-01T00:00:00.000Z', to: SEEDED_AT.toISOString(), outletId: null });
    const [batches, payments, , differences] = data.sections;
    expect(batches.rows.length).toBeGreaterThan(5);
    expect(payments.rows).toHaveLength(data.payments);
    expect(payments.detail).toBe(true);
    expect(differences.rows.some((r) => r[6] === 'SUP-3318')).toBe(true);
    const report = buildReport({ merchantId: ASANTEWAA, templateId: 'recon', period: december, outletId: 7, mode: 'live' }, SEEDED_AT, 'Test');
    expect(report.outletName).toBeNull();
    const html = renderReport(report, 'pdf').html ?? '';
    expect(html).toContain('are in the Excel version');
  });

  it('shows fees by month with the plan charge included', () => {
    const report = buildReport({ merchantId: ASANTEWAA, templateId: 'fees', period: NOVEMBER, outletId: null, mode: 'live' }, SEEDED_AT, 'Test');
    expect(report.name).toBe('November 2026 statement');
    const [month] = report.sections[0].rows;
    expect(month[0]).toBe('November 2026');
    expect(month[5]).toBe('Included in plan');
    expect(Number(month[4])).toBeGreaterThan(0);
    expect(Number(month[4])).toBeLessThan(0.05);
  });

  it('says plainly that test payments are never paid out', () => {
    const report = buildReport({ merchantId: ASANTEWAA, templateId: 'recon', period: NOVEMBER, outletId: null, mode: 'test' }, SEEDED_AT, 'Test');
    expect(report.sections[0].rows).toHaveLength(0);
    expect(report.sections[0].empty).toMatch(/never paid out/);
  });
});

describe('report files', () => {
  it('writes the first table as CSV with units in the header', () => {
    const report = buildReport({ merchantId: ASANTEWAA, templateId: 'daily', period: NOVEMBER, outletId: null, mode: 'live' }, SEEDED_AT, 'Test');
    const lines = reportCsv(report).split('\r\n');
    expect(lines[0]).toBe('Day,Payments,Successful,Collected (GHS),Fees (GHS),Net (GHS),Failed,Reversed');
    expect(lines[1]).toMatch(/^2026-11-01,\d+,\d+,\d+\.\d{2},/);
    expect(lines.at(-1)).toMatch(/^Total,/);
  });

  it('escapes anything that came from customers or partners in the PDF', () => {
    run(
      `INSERT INTO transactions (reference, merchant_id, mode, channel, source, payer_name, payer_contact, amount, status, failure_reason, created_at, completed_at)
       VALUES ('NKP-XSS-0001', ?, 'live', 'momo_mtn', 'qr', 'Test', '024•••0000', 500, 'failed', '<script>alert(1)</script>', '2026-11-20T10:00:00.000Z', '2026-11-20T10:01:00.000Z')`,
      [ASANTEWAA],
    );
    const report = buildReport({ merchantId: ASANTEWAA, templateId: 'daily', period: NOVEMBER, outletId: null, mode: 'live' }, SEEDED_AT, 'Test');
    const html = renderReport(report, 'pdf').html ?? '';
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(escapeHtml(`"a" & 'b'`)).toBe('&quot;a&quot; &amp; &#39;b&#39;');
  });

  it('writes an Excel workbook with a sheet for each table and one about the report', async () => {
    const report = buildReport({ merchantId: ASANTEWAA, templateId: 'outlet', period: NOVEMBER, outletId: null, mode: 'live' }, SEEDED_AT, 'Test');
    const file = renderReport(report, 'xlsx');
    expect(file.fileName).toBe('nkabompay-outlet-comparison-2026-11-01-to-2026-11-30.xlsx');
    const text = new TextDecoder().decode(new Uint8Array(await file.blob!.arrayBuffer()));
    expect(text.match(/<sheet name=/g)).toHaveLength(report.sections.length + 1);
    expect(text).toContain('name="About this report"');
    expect(text).toContain('East Legon');
  });
});

describe('generating and downloading exports', () => {
  it('records the export, emails the accountant and lists it first', () => {
    const before = scalar<number>("SELECT COUNT(*) FROM messages WHERE recipient = 'audit@kofori.com.gh'", [], 0);
    const result = generateReport({ merchantId: ASANTEWAA, templateId: 'recon', period: NOVEMBER, outletId: null, mode: 'live', format: 'xlsx', emailAccountant: true }, AKOSUA, SEEDED_AT);
    expect(result.emailedTo).toEqual(['K. Ofori & Associates']);
    expect(scalar<number>("SELECT COUNT(*) FROM messages WHERE recipient = 'audit@kofori.com.gh'", [], 0)).toBe(before + 1);
    const [latest] = recentExports(ASANTEWAA, 'live', null);
    expect(latest).toMatchObject({ id: result.exportId, template: 'recon', format: 'xlsx', created_by: 'Akosua Mensah', pages: null });
    expect(latest.row_count).toBeGreaterThan(1000);
  });

  it('runs an outlet manager report for their own outlet only', () => {
    const eastLegon = outletId('East Legon');
    const esi: ReportActor = { userId: 12, name: 'Esi Mensah', membership: { role: 'outlet_manager', outlet_id: eastLegon, merchant_id: ASANTEWAA } };
    const result = generateReport({ merchantId: ASANTEWAA, templateId: 'daily', period: NOVEMBER, outletId: null, mode: 'live', format: 'csv', emailAccountant: false }, esi, SEEDED_AT);
    expect(result.report.outletName).toBe('East Legon');
    expect(() => generateReport({ merchantId: ASANTEWAA, templateId: 'recon', period: NOVEMBER, outletId: null, mode: 'live', format: 'csv', emailAccountant: false }, esi, SEEDED_AT)).toThrow('not available for your role');
    expect(recentExports(ASANTEWAA, 'live', eastLegon).every((e) => e.outlet_id === eastLegon)).toBe(true);
    const osuExport = recentExports(ASANTEWAA, 'live', outletId('Osu'))[0];
    expect(() => downloadExport(osuExport.id, ASANTEWAA, esi, 'live')).toThrow('outside your access');
  });

  it('keeps developers to test data and other businesses out', () => {
    const live = { merchantId: ASANTEWAA, templateId: 'daily' as const, period: NOVEMBER, outletId: null, mode: 'live' as const, format: 'csv' as const, emailAccountant: false };
    expect(() => generateReport(live, KWESI, SEEDED_AT)).toThrow('cannot export live');
    expect(generateReport({ ...live, mode: 'test', emailAccountant: true }, KWESI, SEEDED_AT).emailedTo).toEqual([]);
    expect(() => generateReport(live, { ...AKOSUA, membership: { ...AKOSUA.membership!, merchant_id: 10311 } }, SEEDED_AT)).toThrow('your own business');
  });

  it('downloads a seeded export again with the figures as they were at its cut-off', () => {
    const seeded = recentExports(ASANTEWAA, 'live', null, 50).find((e) => e.name === 'November 2026 statement');
    expect(seeded).toMatchObject({ format: 'pdf', created_by: 'Scheduled report' });
    expect(seeded!.pages).toBeGreaterThan(0);
    const file = downloadExport(seeded!.id, ASANTEWAA, OFORI, 'live');
    expect(file.html).toContain('November 2026 statement');
    expect(file.html).toContain('Data cut-off 1 Dec 2026, 08:00');
    expect(() => downloadExport(seeded!.id, ASANTEWAA, OFORI, 'test')).toThrow('not found');
  });
});

describe('scheduled reports', () => {
  it('runs daily at 07:00, weekly on Monday and monthly on the 1st', () => {
    expect(nextRunAfter('daily', at('2026-12-14T06:00:00.000Z')).toISOString()).toBe('2026-12-14T07:00:00.000Z');
    expect(nextRunAfter('daily', at('2026-12-14T07:00:00.000Z')).toISOString()).toBe('2026-12-15T07:00:00.000Z');
    expect(nextRunAfter('weekly', at('2026-12-15T09:00:00.000Z')).toISOString()).toBe('2026-12-21T08:00:00.000Z');
    expect(nextRunAfter('monthly', at('2026-12-14T10:42:00.000Z')).toISOString()).toBe('2027-01-01T08:00:00.000Z');
    expect(schedulePeriod('weekly', at('2026-12-14T08:00:00.000Z'))).toEqual({ start: '2026-12-07', end: '2026-12-13', label: 'w/c 7 Dec' });
    expect(schedulePeriod('monthly', at('2027-01-01T08:00:00.000Z'))).toMatchObject({ start: '2026-12-01', end: '2026-12-31', label: 'December 2026' });
  });

  it('checks a schedule before saving it', () => {
    const input = { templateId: 'fees', frequency: 'monthly' as const, format: 'pdf' as const, outletId: outletId('Osu'), emails: [] };
    const errors = validateSchedule(ASANTEWAA, input);
    expect(errors.outletId).toMatch(/whole business/);
    expect(errors.emails).toMatch(/at least one/);
    expect(validateSchedule(ASANTEWAA, { ...input, outletId: null, emails: ['not-an-email'] }).emails).toMatch(/Check/);
    expect(validateSchedule(ASANTEWAA, { ...input, outletId: null, emails: ['someone@example.com'] }).emails).toMatch(/people on your team/);
    expect(() => saveSchedule(ASANTEWAA, { ...input, outletId: null, emails: ['audit@kofori.com.gh'] }, OFORI, SEEDED_AT)).toThrow('Only owners and finance');
  });

  it('sends due schedules, records them and moves to the next run', () => {
    const id = saveSchedule(ASANTEWAA, { templateId: 'channel', frequency: 'daily', format: 'csv', outletId: null, emails: ['audit@kofori.com.gh', 'FINANCE@asantewaakitchen.com.gh'] }, AMA, SEEDED_AT);
    const created = listSchedules(ASANTEWAA).find((s) => s.id === id) as ReportScheduleRow;
    expect(created).toMatchObject({ next_run_at: '2026-12-15T07:00:00.000Z', recipients: 'K. Ofori & Associates (accountant), Ama Kyei', created_by: 'Ama Kyei', active: 1 });

    const scheduled = "SELECT COUNT(*) FROM report_exports WHERE created_by = 'Scheduled report' AND template = 'channel'";
    const exportsBefore = scalar<number>(scheduled, [], 0);
    // The seeded daily sales schedule is due at the same time.
    expect(runDueSchedules(at('2026-12-15T07:05:00.000Z'))).toBe(2);
    expect(scalar<number>(scheduled, [], 0)).toBe(exportsBefore + 1);
    const mail = get<{ subject: string; body: string }>("SELECT subject, body FROM messages WHERE recipient = 'finance@asantewaakitchen.com.gh' ORDER BY id DESC LIMIT 1");
    expect(mail?.subject).toBe('Channel performance · 14 Dec');
    expect(mail?.body).toContain('scheduled report is ready');
    expect(get<ReportScheduleRow>('SELECT * FROM report_schedules WHERE id = ?', [id])).toMatchObject({ next_run_at: '2026-12-16T07:00:00.000Z', last_run_at: '2026-12-15T07:00:00.000Z' });

    // Ten days later only the three latest missed runs are sent.
    expect(runDueSchedules(at('2026-12-25T08:00:00.000Z'))).toBeGreaterThanOrEqual(3);
    expect(get<ReportScheduleRow>('SELECT * FROM report_schedules WHERE id = ?', [id])?.next_run_at).toBe('2026-12-26T07:00:00.000Z');

    setScheduleActive(id, ASANTEWAA, false, AKOSUA, at('2026-12-25T09:00:00.000Z'));
    expect(runDueSchedules(at('2026-12-27T09:00:00.000Z'))).toBeGreaterThanOrEqual(0);
    expect(get<ReportScheduleRow>('SELECT * FROM report_schedules WHERE id = ?', [id])?.last_run_at).toBe('2026-12-25T07:00:00.000Z');
    setScheduleActive(id, ASANTEWAA, true, AKOSUA, at('2026-12-27T09:00:00.000Z'));
    expect(get<ReportScheduleRow>('SELECT * FROM report_schedules WHERE id = ?', [id])?.next_run_at).toBe('2026-12-28T07:00:00.000Z');
  });

  it('skips a schedule that cannot be built without stopping the others', () => {
    const foreignOutlet = scalar<number>('SELECT id FROM outlets WHERE merchant_id <> ? ORDER BY id LIMIT 1', [ASANTEWAA], 0);
    const broken = run(
      `INSERT INTO report_schedules (merchant_id, template, frequency, recipients, recipient_emails, format, outlet_id, next_run_at, created_at)
       VALUES (?, 'daily', 'daily', 'Akosua Mensah', 'akosua@asantewaakitchen.com.gh', 'csv', ?, '2026-12-28T07:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      [ASANTEWAA, foreignOutlet],
    ).lastId;
    const sent = runDueSchedules(at('2026-12-28T07:30:00.000Z'));
    expect(sent).toBeGreaterThanOrEqual(1);
    expect(get<ReportScheduleRow>('SELECT * FROM report_schedules WHERE id = ?', [broken])).toMatchObject({ next_run_at: '2026-12-29T07:00:00.000Z', last_run_at: null });
    expect(scalar<number>("SELECT COUNT(*) FROM notifications WHERE merchant_id = ? AND title = 'A scheduled report could not be sent'", [ASANTEWAA], 0)).toBe(1);
  });
});
