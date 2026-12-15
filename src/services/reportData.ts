import { all } from '../db/core';
import type { ChannelKind, Mode, SettlementRow } from '../db/types';
import { monthLong, periodLabel } from '../lib/dates';
import { cedis } from '../lib/money';
import { DIFFERENCE_TITLE } from './payouts';
import { KIND_LABEL } from './transactions';

/** The six report templates on the Reports page, in the design's order. */
export type TemplateId = 'daily' | 'recon' | 'channel' | 'outlet' | 'fees' | 'refunds';

export interface ReportTemplate {
  id: TemplateId;
  name: string;
  /** Used in file and export names: "Daily sales · Osu · November 2026". */
  short: string;
  description: string;
  audience: string;
  /** The report can be limited to one outlet. */
  byOutlet: boolean;
  /** Outlet managers may run it for their own outlet. */
  forManagers: boolean;
}

export const REPORT_TEMPLATES: readonly ReportTemplate[] = [
  { id: 'daily', name: 'Daily sales summary', short: 'Daily sales', description: 'Totals by channel, outlet and hour, with failed and reversed payments.', audience: 'For owners and outlet managers', byOutlet: true, forManagers: true },
  { id: 'recon', name: 'Settlement reconciliation', short: 'Settlement reconciliation', description: 'Each batch matched to its transactions, fees and the bank partner payout.', audience: 'For accountants', byOutlet: false, forManagers: false },
  { id: 'channel', name: 'Channel performance', short: 'Channel performance', description: 'Success rates and failure reasons per mobile network, card scheme and bank.', audience: 'For owners', byOutlet: true, forManagers: false },
  { id: 'outlet', name: 'Outlet comparison', short: 'Outlet comparison', description: 'Side-by-side collections, average ticket and peak hours per outlet.', audience: 'For owners and outlet managers', byOutlet: true, forManagers: true },
  { id: 'fees', name: 'Fees statement', short: 'Fees statement', description: 'Partner processing fees and NkabomPay plan charges, by month.', audience: 'For accountants', byOutlet: false, forManagers: false },
  { id: 'refunds', name: 'Refunds & disputes', short: 'Refunds & disputes', description: 'Refund requests, customer disputes and their outcome with the PSP partner.', audience: 'For owners', byOutlet: false, forManagers: false },
];

export function templateById(id: string): ReportTemplate | undefined {
  return REPORT_TEMPLATES.find((t) => t.id === id);
}

export type ColumnKind = 'text' | 'money' | 'count' | 'percent';
export interface ReportColumn {
  label: string;
  kind: ColumnKind;
}
/** Money cells hold pesewas; percent cells hold a ratio (0.962). */
export type ReportCell = string | number | null;

export interface ReportSection {
  name: string;
  columns: ReportColumn[];
  rows: ReportCell[][];
  total?: ReportCell[];
  /** A long list of single payments, left out of the PDF. */
  detail?: boolean;
  /** Shown when there are no rows. */
  empty: string;
}

/** Whose data, and the time window: from is inclusive, to (the data cut-off) is exclusive. */
export interface ReportWindow {
  merchantId: number;
  mode: Mode;
  from: string;
  to: string;
  outletId: number | null;
}

export interface ReportData {
  sections: ReportSection[];
  /** Payments (or refunds and disputes) the report covers. */
  payments: number;
}

const NO_OUTLET = 'Links and API (no outlet)';
const BATCH_STATUS: Record<SettlementRow['status'], string> = { scheduled: 'Scheduled', paid: 'Paid', under_review: 'Under review', bounced: 'Returned' };
const RECONCILIATION: Record<SettlementRow['reconciliation'], string> = { pending: 'Waiting for bank file', matched: 'Matched', differences: 'Differences found' };
const REFUND_STATUS: Record<string, string> = { awaiting_approval: 'Awaiting approval', with_partner: 'With PSP partner', processed: 'Processed', declined: 'Declined' };
const DISPUTE_STATUS: Record<string, string> = { evidence_needed: 'Evidence needed', with_partner: 'With PSP partner', won: 'Won', lost: 'Lost', accepted: 'Accepted' };
const TXN_STATUS: Record<string, string> = { successful: 'Successful', failed: 'Failed', reversed: 'Reversed', pending: 'Pending' };

const col = (label: string, kind: ColumnKind = 'text'): ReportColumn => ({ label, kind });
/** "2026-12-14 10:42" */
const stamp = (value: string | null): string => (value ? value.slice(0, 16).replace('T', ' ') : '');
const day = (value: string | null): string => (value ? value.slice(0, 10) : '');
const hourLabel = (h: number): string => `${String(h).padStart(2, '0')}:00`;
const ratio = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);

interface Scope {
  sql: string;
  params: (string | number)[];
}

function txnScope(w: ReportWindow): Scope {
  const params: (string | number)[] = [w.merchantId, w.mode, w.from, w.to];
  if (w.outletId !== null) params.push(w.outletId);
  return { sql: `t.merchant_id = ? AND t.mode = ? AND t.created_at >= ? AND t.created_at < ?${w.outletId === null ? '' : ' AND t.outlet_id = ?'}`, params };
}

const TOTALS = `COUNT(*) AS payments,
  SUM(t.status = 'successful') AS ok, SUM(t.status = 'failed') AS failed,
  SUM(t.status = 'reversed') AS reversed, SUM(t.status = 'pending') AS pending,
  SUM(CASE WHEN t.status = 'successful' THEN t.amount ELSE 0 END) AS collected,
  SUM(CASE WHEN t.status = 'successful' THEN t.fee ELSE 0 END) AS fees,
  SUM(CASE WHEN t.status = 'successful' THEN t.net ELSE 0 END) AS net`;

interface Totals {
  payments: number;
  ok: number;
  failed: number;
  reversed: number;
  pending: number;
  collected: number;
  fees: number;
  net: number;
}

function sumTotals(rows: readonly Totals[]): Totals {
  const add = (key: keyof Totals): number => rows.reduce((sum, r) => sum + (Number(r[key]) || 0), 0);
  return {
    payments: add('payments'), ok: add('ok'), failed: add('failed'), reversed: add('reversed'),
    pending: add('pending'), collected: add('collected'), fees: add('fees'), net: add('net'),
  };
}

/** Share of decided payments (not still pending) that succeeded. */
const successRate = (t: Totals): number | null => ratio(t.ok, t.payments - t.pending);

function grouped<K extends string>(w: ReportWindow, key: string, join: string, extra = ''): (Totals & Record<K, string | number | null>)[] {
  const s = txnScope(w);
  return all(`SELECT ${key}, ${TOTALS}${extra} FROM transactions t ${join} WHERE ${s.sql} GROUP BY 1 ORDER BY 1`, s.params);
}

function dailyReport(w: ReportWindow): ReportData {
  const s = txnScope(w);
  const days = grouped<'day'>(w, 'substr(t.created_at, 1, 10) AS day', '');
  const channels = grouped<'label'>(w, 'c.label AS label', 'JOIN channels c ON c.code = t.channel').sort((a, b) => b.collected - a.collected);
  const outlets = grouped<'outlet'>(w, 'o.name AS outlet', 'LEFT JOIN outlets o ON o.id = t.outlet_id').sort((a, b) => b.collected - a.collected);
  const hours = grouped<'hour'>(w, 'CAST(substr(t.created_at, 12, 2) AS INTEGER) AS hour', '');
  const problems = all<{ created_at: string; reference: string; outlet: string | null; channel: string; amount: number; status: string; failure_reason: string | null }>(
    `SELECT t.created_at, t.reference, o.name AS outlet, c.label AS channel, t.amount, t.status, t.failure_reason
     FROM transactions t JOIN channels c ON c.code = t.channel LEFT JOIN outlets o ON o.id = t.outlet_id
     WHERE ${s.sql} AND t.status IN ('failed', 'reversed') ORDER BY t.created_at`,
    s.params,
  );
  const total = sumTotals(days);
  return {
    payments: total.payments,
    sections: [
      {
        name: 'By day',
        columns: [col('Day'), col('Payments', 'count'), col('Successful', 'count'), col('Collected', 'money'), col('Fees', 'money'), col('Net', 'money'), col('Failed', 'count'), col('Reversed', 'count')],
        rows: days.map((d) => [String(d.day), d.payments, d.ok, d.collected, d.fees, d.net, d.failed, d.reversed]),
        total: ['Total', total.payments, total.ok, total.collected, total.fees, total.net, total.failed, total.reversed],
        empty: 'No payments in this period.',
      },
      {
        name: 'By channel',
        columns: [col('Channel'), col('Payments', 'count'), col('Successful', 'count'), col('Success rate', 'percent'), col('Collected', 'money'), col('Fees', 'money')],
        rows: channels.map((c) => [String(c.label), c.payments, c.ok, successRate(c), c.collected, c.fees]),
        total: ['Total', total.payments, total.ok, successRate(total), total.collected, total.fees],
        empty: 'No payments in this period.',
      },
      {
        name: 'By outlet',
        columns: [col('Outlet'), col('Payments', 'count'), col('Successful', 'count'), col('Collected', 'money'), col('Average ticket', 'money')],
        rows: outlets.map((o) => [o.outlet === null ? NO_OUTLET : String(o.outlet), o.payments, o.ok, o.collected, o.ok ? Math.round(o.collected / o.ok) : null]),
        empty: 'No payments in this period.',
      },
      {
        name: 'By hour',
        columns: [col('Hour'), col('Payments', 'count'), col('Successful', 'count'), col('Collected', 'money')],
        rows: hours.map((h) => [hourLabel(Number(h.hour)), h.payments, h.ok, h.collected]),
        empty: 'No payments in this period.',
      },
      {
        name: 'Failed and reversed',
        columns: [col('Time'), col('Reference'), col('Outlet'), col('Channel'), col('Amount', 'money'), col('Status'), col('Reason')],
        rows: problems.map((p) => [stamp(p.created_at), p.reference, p.outlet ?? NO_OUTLET, p.channel, p.amount, TXN_STATUS[p.status], p.failure_reason ?? '']),
        empty: 'No failed or reversed payments in this period.',
      },
    ],
  };
}

function reconReport(w: ReportWindow): ReportData {
  const batchColumns = [
    col('Batch'), col('Payout day'), col('Trading days'), col('Payments', 'count'), col('Gross', 'money'), col('Fees', 'money'), col('Refunds', 'money'),
    col('Net paid', 'money'), col('Status'), col('Paid at'), col('Bank reference'), col('Paid to'), col('Reconciliation'),
  ];
  if (w.mode === 'test') {
    return { payments: 0, sections: [{ name: 'Batches', columns: batchColumns, rows: [], empty: 'Test payments are never paid out, so there is nothing to reconcile.' }] };
  }
  const byDue = 's.merchant_id = ? AND s.due_at >= ? AND s.due_at < ?';
  const params = [w.merchantId, w.from, w.to];
  const batches = all<SettlementRow & { provider: string | null; account_number: string | null }>(
    `SELECT s.*, a.provider, a.account_number FROM settlements s LEFT JOIN settlement_accounts a ON a.id = s.settlement_account_id WHERE ${byDue} ORDER BY s.due_at`,
    params,
  );
  const payments = all<{ batch: string; reference: string; created_at: string; channel: string; outlet: string | null; amount: number; fee: number; net: number }>(
    `SELECT s.reference AS batch, t.reference, t.created_at, c.label AS channel, o.name AS outlet, t.amount, t.fee, t.net
     FROM transactions t JOIN settlements s ON s.id = t.settlement_id JOIN channels c ON c.code = t.channel LEFT JOIN outlets o ON o.id = t.outlet_id
     WHERE ${byDue} ORDER BY s.due_at, t.created_at`,
    params,
  );
  const refunds = all<{ batch: string; reference: string; payment: string; amount: number; processed_at: string | null }>(
    `SELECT s.reference AS batch, r.reference, t.reference AS payment, r.amount, r.processed_at
     FROM refunds r JOIN settlements s ON s.id = r.settlement_id JOIN transactions t ON t.id = r.transaction_id WHERE ${byDue} ORDER BY s.due_at, r.id`,
    params,
  );
  const differences = all<{ batch: string; kind: keyof typeof DIFFERENCE_TITLE; transaction_reference: string | null; description: string; amount: number; status: string; case_ref: string | null }>(
    `SELECT s.reference AS batch, d.kind, d.transaction_reference, d.description, d.amount, d.status, c.reference AS case_ref
     FROM settlement_differences d JOIN settlements s ON s.id = d.settlement_id LEFT JOIN cases c ON c.id = d.case_id WHERE ${byDue} ORDER BY s.due_at, d.id`,
    params,
  );
  const sum = (key: 'txn_count' | 'gross' | 'fees' | 'refunds' | 'net'): number => batches.reduce((n, b) => n + b[key], 0);
  return {
    payments: sum('txn_count'),
    sections: [
      {
        name: 'Batches',
        columns: batchColumns,
        rows: batches.map((b) => [
          b.reference, day(b.due_at), periodLabel(b.period_start, b.period_end), b.txn_count, b.gross, b.fees, b.refunds, b.net, BATCH_STATUS[b.status],
          stamp(b.paid_at), b.bank_reference ?? '', b.provider ? `${b.provider} ••••${(b.account_number ?? '').slice(-4)}` : '', RECONCILIATION[b.reconciliation],
        ]),
        total: ['Total', '', '', sum('txn_count'), sum('gross'), sum('fees'), sum('refunds'), sum('net'), '', '', '', '', ''],
        empty: 'No payout batches were due in this period.',
      },
      {
        name: 'Payments in each batch',
        columns: [col('Batch'), col('Reference'), col('Paid at'), col('Channel'), col('Outlet'), col('Amount', 'money'), col('Fee', 'money'), col('Net', 'money')],
        rows: payments.map((p) => [p.batch, p.reference, stamp(p.created_at), p.channel, p.outlet ?? NO_OUTLET, p.amount, p.fee, p.net]),
        detail: true,
        empty: 'No payments were paid out in this period.',
      },
      {
        name: 'Refunds deducted',
        columns: [col('Batch'), col('Refund'), col('Payment'), col('Amount', 'money'), col('Processed')],
        rows: refunds.map((r) => [r.batch, r.reference, r.payment, r.amount, stamp(r.processed_at)]),
        empty: 'No refunds were deducted from these batches.',
      },
      {
        name: 'Differences',
        columns: [col('Batch'), col('Difference'), col('Payment'), col('Details'), col('Amount', 'money'), col('Status'), col('Case')],
        rows: differences.map((d) => [d.batch, DIFFERENCE_TITLE[d.kind], d.transaction_reference ?? '', d.description, d.amount, d.status === 'resolved' ? 'Resolved' : 'Being checked', d.case_ref ?? '']),
        empty: 'Every batch matched the bank partner file.',
      },
    ],
  };
}

function channelReport(w: ReportWindow): ReportData {
  const s = txnScope(w);
  const channels = grouped<'label' | 'kind' | 'seconds'>(
    w, 'c.label AS label', 'JOIN channels c ON c.code = t.channel',
    ", c.kind AS kind, AVG(CASE WHEN t.status = 'successful' THEN (julianday(t.completed_at) - julianday(t.created_at)) * 86400 END) AS seconds",
  ).sort((a, b) => b.payments - a.payments);
  const reasons = all<{ label: string; reason: string; n: number }>(
    `SELECT c.label, COALESCE(NULLIF(t.failure_reason, ''), 'No reason given') AS reason, COUNT(*) AS n
     FROM transactions t JOIN channels c ON c.code = t.channel WHERE ${s.sql} AND t.status = 'failed' GROUP BY c.label, reason ORDER BY c.label, n DESC`,
    s.params,
  );
  const failedBy = new Map(channels.map((c) => [String(c.label), c.failed]));
  const total = sumTotals(channels);
  return {
    payments: total.payments,
    sections: [
      {
        name: 'By channel',
        columns: [col('Channel'), col('Type'), col('Payments', 'count'), col('Successful', 'count'), col('Failed', 'count'), col('Success rate', 'percent'), col('Collected', 'money'), col('Fees', 'money'), col('Average seconds to confirm', 'count')],
        rows: channels.map((c) => [String(c.label), KIND_LABEL[c.kind as ChannelKind], c.payments, c.ok, c.failed, successRate(c), c.collected, c.fees, c.seconds === null ? null : Math.round(Number(c.seconds))]),
        total: ['Total', '', total.payments, total.ok, total.failed, successRate(total), total.collected, total.fees, null],
        empty: 'No payments in this period.',
      },
      {
        name: 'Failure reasons',
        columns: [col('Channel'), col('Reason'), col('Failed payments', 'count'), col('Share of channel failures', 'percent')],
        rows: reasons.map((r) => [r.label, r.reason, r.n, ratio(r.n, failedBy.get(r.label) ?? 0)]),
        empty: 'No failed payments in this period.',
      },
    ],
  };
}

function outletReport(w: ReportWindow): ReportData {
  const s = txnScope(w);
  const outlets = grouped<'outlet_id' | 'outlet'>(w, 't.outlet_id AS outlet_id', 'LEFT JOIN outlets o ON o.id = t.outlet_id', ', o.name AS outlet').sort((a, b) => b.collected - a.collected);
  const cells = all<{ outlet_id: number | null; hour: number; day: string; payments: number; collected: number }>(
    `SELECT t.outlet_id, CAST(substr(t.created_at, 12, 2) AS INTEGER) AS hour, substr(t.created_at, 1, 10) AS day, COUNT(*) AS payments,
       SUM(CASE WHEN t.status = 'successful' THEN t.amount ELSE 0 END) AS collected
     FROM transactions t WHERE ${s.sql} GROUP BY t.outlet_id, hour, day`,
    s.params,
  );
  const key = (id: number | string | null): string => (id === null ? 'none' : String(id));
  const names = outlets.map((o) => (o.outlet === null ? NO_OUTLET : String(o.outlet)));
  const index = new Map(outlets.map((o, i) => [key(o.outlet_id), i]));
  const pivot = (by: 'hour' | 'day'): ReportCell[][] => {
    const rows = new Map<string, number[]>();
    for (const c of cells) {
      const label = by === 'hour' ? hourLabel(c.hour) : c.day;
      const row = rows.get(label) ?? outlets.map(() => 0);
      row[index.get(key(c.outlet_id)) ?? 0] += c.collected;
      rows.set(label, row);
    }
    return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, values]) => [label, ...values]);
  };
  const busiest = outlets.map((o) => {
    const perHour = new Map<number, number>();
    cells.filter((c) => key(c.outlet_id) === key(o.outlet_id)).forEach((c) => perHour.set(c.hour, (perHour.get(c.hour) ?? 0) + c.payments));
    const top = [...perHour.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    return top ? hourLabel(top[0]) : '';
  });
  const total = sumTotals(outlets);
  const outletColumns = names.map((n) => col(n, 'money'));
  return {
    payments: total.payments,
    sections: [
      {
        name: 'Outlets',
        columns: [col('Outlet'), col('Payments', 'count'), col('Successful', 'count'), col('Success rate', 'percent'), col('Collected', 'money'), col('Average ticket', 'money'), col('Share of collections', 'percent'), col('Busiest hour')],
        rows: outlets.map((o, i) => [names[i], o.payments, o.ok, successRate(o), o.collected, o.ok ? Math.round(o.collected / o.ok) : null, ratio(o.collected, total.collected), busiest[i]]),
        total: ['Total', total.payments, total.ok, successRate(total), total.collected, total.ok ? Math.round(total.collected / total.ok) : null, total.collected ? 1 : null, ''],
        empty: 'No payments in this period.',
      },
      { name: 'Collected by hour', columns: [col('Hour'), ...outletColumns], rows: pivot('hour'), empty: 'No payments in this period.' },
      { name: 'Collected by day', columns: [col('Day'), ...outletColumns], rows: pivot('day'), empty: 'No payments in this period.' },
    ],
  };
}

function feesReport(w: ReportWindow): ReportData {
  const s = txnScope(w);
  const charged = "t.status IN ('successful', 'reversed')";
  const months = all<{ month: string; payments: number; gross: number; fees: number }>(
    `SELECT substr(t.created_at, 1, 7) AS month, COUNT(*) AS payments, SUM(t.amount) AS gross, SUM(t.fee) AS fees
     FROM transactions t WHERE ${s.sql} AND ${charged} GROUP BY month ORDER BY month`,
    s.params,
  );
  const channels = all<{ month: string; label: string; partner: string; fee_bps: number; fee_cap: number | null; payments: number; gross: number; fees: number }>(
    `SELECT substr(t.created_at, 1, 7) AS month, c.label, p.name AS partner, c.fee_bps, c.fee_cap, COUNT(*) AS payments, SUM(t.amount) AS gross, SUM(t.fee) AS fees
     FROM transactions t JOIN channels c ON c.code = t.channel JOIN partners p ON p.id = c.processor_partner_id
     WHERE ${s.sql} AND ${charged} GROUP BY month, t.channel ORDER BY month, fees DESC`,
    s.params,
  );
  const monthName = (m: string): string => monthLong(`${m}-01T00:00:00.000Z`);
  const rate = (bps: number, cap: number | null): string => `${(bps / 100).toFixed(2)}%${cap ? `, up to ${cedis(cap)} a payment` : ''}`;
  const sum = (key: 'payments' | 'gross' | 'fees'): number => months.reduce((n, m) => n + m[key], 0);
  return {
    payments: sum('payments'),
    sections: [
      {
        name: 'By month',
        columns: [col('Month'), col('Payments charged', 'count'), col('Gross', 'money'), col('Processing fees', 'money'), col('Effective rate', 'percent'), col('NkabomPay plan'), col('Total fees', 'money')],
        rows: months.map((m) => [monthName(m.month), m.payments, m.gross, m.fees, ratio(m.fees, m.gross), 'Included in plan', m.fees]),
        total: ['Total', sum('payments'), sum('gross'), sum('fees'), ratio(sum('fees'), sum('gross')), 'Included in plan', sum('fees')],
        empty: 'No fees were charged in this period.',
      },
      {
        name: 'By channel',
        columns: [col('Month'), col('Channel'), col('Processed by'), col('Rate'), col('Payments', 'count'), col('Gross', 'money'), col('Fees', 'money')],
        rows: channels.map((c) => [monthName(c.month), c.label, c.partner, rate(c.fee_bps, c.fee_cap), c.payments, c.gross, c.fees]),
        empty: 'No fees were charged in this period.',
      },
    ],
  };
}

function refundsReport(w: ReportWindow): ReportData {
  const outlet = w.outletId === null ? '' : ' AND t.outlet_id = ?';
  const params: (string | number)[] = [w.merchantId, w.mode, w.from, w.to, ...(w.outletId === null ? [] : [w.outletId])];
  const refunds = all<{ reference: string; payment: string; created_at: string; amount: number; reason: string; requested_by: string; approved_by: string | null; status: string; processed_at: string | null }>(
    `SELECT r.reference, t.reference AS payment, r.created_at, r.amount, r.reason, r.requested_by, r.approved_by, r.status, r.processed_at
     FROM refunds r JOIN transactions t ON t.id = r.transaction_id
     WHERE r.merchant_id = ? AND t.mode = ? AND r.created_at >= ? AND r.created_at < ?${outlet} ORDER BY r.created_at`,
    params,
  );
  const disputes = all<{ case_ref: string; payment: string; created_at: string; amount: number; reason: string; status: string; respond_by: string; decided_at: string | null }>(
    `SELECT c.reference AS case_ref, t.reference AS payment, d.created_at, d.amount, d.reason, d.status, d.respond_by, d.decided_at
     FROM disputes d JOIN transactions t ON t.id = d.transaction_id JOIN cases c ON c.id = d.case_id
     WHERE d.merchant_id = ? AND t.mode = ? AND d.created_at >= ? AND d.created_at < ?${outlet} ORDER BY d.created_at`,
    params,
  );
  const refunded = refunds.filter((r) => r.status === 'processed').reduce((n, r) => n + r.amount, 0);
  return {
    payments: refunds.length + disputes.length,
    sections: [
      {
        name: 'Refunds',
        columns: [col('Refund'), col('Payment'), col('Requested'), col('Amount', 'money'), col('Reason'), col('Requested by'), col('Approved by'), col('Status'), col('Processed')],
        rows: refunds.map((r) => [r.reference, r.payment, day(r.created_at), r.amount, r.reason, r.requested_by, r.approved_by ?? '', REFUND_STATUS[r.status], day(r.processed_at)]),
        total: ['Processed refunds', '', '', refunded, '', '', '', '', ''],
        empty: 'No refunds were requested in this period.',
      },
      {
        name: 'Disputes',
        columns: [col('Case'), col('Payment'), col('Opened'), col('Amount', 'money'), col('Reason'), col('Status'), col('Respond by'), col('Decided')],
        rows: disputes.map((d) => [d.case_ref, d.payment, day(d.created_at), d.amount, d.reason, DISPUTE_STATUS[d.status], day(d.respond_by), day(d.decided_at)]),
        empty: 'No customer disputes were opened in this period.',
      },
    ],
  };
}

const BUILDERS: Record<TemplateId, (w: ReportWindow) => ReportData> = {
  daily: dailyReport,
  recon: reconReport,
  channel: channelReport,
  outlet: outletReport,
  fees: feesReport,
  refunds: refundsReport,
};

/** The tables for one report. Reads only; nothing is saved. */
export function reportSections(template: TemplateId, w: ReportWindow): ReportData {
  return BUILDERS[template](w);
}
