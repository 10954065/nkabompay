import { all, get } from '../db/core';
import type { Param } from '../db/core';
import type { ChannelKind, Mode, RefundRow, SettlementStatus, TransactionRow, TxnSource, TxnStatus } from '../db/types';
import { addDays, dayKey, fromDayKey, iso, payoutDayFor, startOfDay, weekdayDayMonth } from '../lib/dates';
import { csvAmount, toCsv } from '../lib/files';
import { parseCedis } from '../lib/money';
import { normalisePhone } from './payments';
import { settlementReference } from './settlements';

/** Search, filters and detail for the merchant Transactions pages. */

export const PAGE_SIZE = 25;

export type StatusFilter = TxnStatus | 'all';
export type RangeFilter = 'today' | '7d' | '30d' | 'month' | 'all' | 'custom';
export type KindFilter = ChannelKind | 'all';

export const STATUS_TABS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'successful', label: 'Successful' },
  { value: 'pending', label: 'Pending' },
  { value: 'failed', label: 'Failed' },
  { value: 'reversed', label: 'Reversed' },
];
export const RANGE_LABEL: Record<RangeFilter, string> = {
  today: 'Today',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  month: 'This month',
  all: 'All time',
  custom: 'Custom dates',
};
export const KIND_LABEL: Record<ChannelKind, string> = { momo: 'Mobile money', card: 'Card', bank: 'Bank transfer' };

export interface TxnFilters {
  status: StatusFilter;
  range: RangeFilter;
  /** 'YYYY-MM-DD', used when range is custom. */
  from: string | null;
  to: string | null;
  channel: KindFilter;
  /** 'all', 'online' (no outlet) or an outlet id. */
  outlet: string;
  /** Pesewas. */
  min: number | null;
  max: number | null;
  q: string;
  /** A settlement batch reference such as STL-1204: only the payments paid out in it. */
  batch: string | null;
}

const STATUSES: StatusFilter[] = ['all', 'successful', 'pending', 'failed', 'reversed'];
const RANGES = Object.keys(RANGE_LABEL) as RangeFilter[];
const KINDS: KindFilter[] = ['all', 'momo', 'card', 'bank'];
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

const BATCH_REF = /^STL-[0-9A-Z-]{3,12}$/;

/** A search or a batch covers all dates; browsing starts with the last week. */
function defaultRange(f: Pick<TxnFilters, 'q' | 'batch'>): RangeFilter {
  return f.q || f.batch ? 'all' : '7d';
}

function pick<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

function pesewasParam(value: string | null): number | null {
  return value && /^\d+$/.test(value) ? Number(value) : null;
}

/** Reads filters from the page address, ignoring anything malformed. */
export function filtersFromParams(params: URLSearchParams): TxnFilters {
  const q = (params.get('q') ?? '').trim().slice(0, 80);
  const outlet = params.get('outlet') ?? 'all';
  const from = params.get('from');
  const to = params.get('to');
  const batchParam = (params.get('batch') ?? '').toUpperCase();
  const batch = BATCH_REF.test(batchParam) ? batchParam : null;
  return {
    status: pick(params.get('status'), STATUSES, 'all'),
    range: pick(params.get('range'), RANGES, defaultRange({ q, batch })),
    from: from && DAY_KEY.test(from) ? from : null,
    to: to && DAY_KEY.test(to) ? to : null,
    channel: pick(params.get('channel'), KINDS, 'all'),
    outlet: outlet === 'online' || /^\d+$/.test(outlet) ? outlet : 'all',
    min: pesewasParam(params.get('min')),
    max: pesewasParam(params.get('max')),
    q,
    batch,
  };
}

/** Writes filters back to the address, leaving out defaults so links stay short. */
export function filtersToParams(f: TxnFilters, page = 1): URLSearchParams {
  const params = new URLSearchParams();
  if (f.q) params.set('q', f.q);
  if (f.batch) params.set('batch', f.batch);
  if (f.status !== 'all') params.set('status', f.status);
  if (f.range !== defaultRange(f)) params.set('range', f.range);
  if (f.range === 'custom' && f.from) params.set('from', f.from);
  if (f.range === 'custom' && f.to) params.set('to', f.to);
  if (f.channel !== 'all') params.set('channel', f.channel);
  if (f.outlet !== 'all') params.set('outlet', f.outlet);
  if (f.min !== null) params.set('min', String(f.min));
  if (f.max !== null) params.set('max', String(f.max));
  if (page > 1) params.set('page', String(page));
  return params;
}

export function isFiltered(f: TxnFilters): boolean {
  return f.range !== defaultRange(f) || f.channel !== 'all' || f.outlet !== 'all' || f.min !== null || f.max !== null || f.batch !== null;
}

/** The [from, to) window a range covers, as ISO timestamps. */
export function rangeWindow(f: Pick<TxnFilters, 'range' | 'from' | 'to'>, at: Date): { from: string | null; to: string | null } {
  const today = startOfDay(at);
  switch (f.range) {
    case 'today':
      return { from: iso(today), to: null };
    case '7d':
      return { from: iso(addDays(today, -6)), to: null };
    case '30d':
      return { from: iso(addDays(today, -29)), to: null };
    case 'month':
      return { from: iso(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1))), to: null };
    case 'custom':
      return { from: f.from ? iso(fromDayKey(f.from)) : null, to: f.to ? iso(addDays(fromDayKey(f.to), 1)) : null };
    default:
      return { from: null, to: null };
  }
}

const KIND_SQL: Record<ChannelKind, string> = {
  momo: "t.channel LIKE 'momo\\_%' ESCAPE '\\'",
  card: "t.channel LIKE 'card\\_%' ESCAPE '\\'",
  bank: "t.channel = 'bank_transfer'",
};

export interface Scope {
  merchantId: number;
  mode: Mode;
  /** Outlet managers only see their own outlet. */
  outletId: number | null;
  at: Date;
}

/** The business's outlets that are not closed, for filters and forms. */
export function merchantOutlets(merchantId: number): { id: number; name: string }[] {
  return all<{ id: number; name: string }>("SELECT id, name FROM outlets WHERE merchant_id = ? AND status <> 'closed' ORDER BY id", [merchantId]);
}

function searchClause(q: string, merchantId: number): { sql: string; params: Param[] } {
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const parts = ["t.reference LIKE ? ESCAPE '\\'", "t.payer_name LIKE ? ESCAPE '\\'", "COALESCE(t.psp_reference, '') LIKE ? ESCAPE '\\'"];
  const params: Param[] = [like.toUpperCase(), like, like.toUpperCase()];
  const digits = q.replace(/\D/g, '');
  // Phone numbers, card digits and account numbers: matched on the customer's stored contact key.
  if (digits.length >= 4 && /^[\d\s+()-]+$/.test(q)) {
    const contact = digits.length >= 9 ? normalisePhone(digits) : digits;
    parts.push('t.customer_id IN (SELECT id FROM customers WHERE merchant_id = ? AND contact_key LIKE ?)');
    params.push(merchantId, `%${contact}%`);
  }
  // Amounts: anything with decimals or a currency sign, or a short whole number.
  const amount = parseCedis(q);
  if (amount !== null && (/[.₵]|gh/i.test(q) || digits.length <= 4)) {
    parts.push('t.amount = ?');
    params.push(amount);
  }
  return { sql: `(${parts.join(' OR ')})`, params };
}

function whereFor(scope: Scope, f: TxnFilters, withStatus: boolean): { sql: string; params: Param[] } {
  const clauses = ['t.merchant_id = ?', 't.mode = ?'];
  const params: Param[] = [scope.merchantId, scope.mode];
  const window = rangeWindow(f, scope.at);
  if (window.from) {
    clauses.push('t.created_at >= ?');
    params.push(window.from);
  }
  if (window.to) {
    clauses.push('t.created_at < ?');
    params.push(window.to);
  }
  if (f.channel !== 'all') clauses.push(KIND_SQL[f.channel]);
  if (f.batch) {
    clauses.push('t.settlement_id = (SELECT id FROM settlements WHERE merchant_id = ? AND reference = ?)');
    params.push(scope.merchantId, f.batch);
  }
  if (scope.outletId !== null) {
    clauses.push('t.outlet_id = ?');
    params.push(scope.outletId);
  } else if (f.outlet === 'online') {
    clauses.push('t.outlet_id IS NULL');
  } else if (f.outlet !== 'all') {
    clauses.push('t.outlet_id = ?');
    params.push(Number(f.outlet));
  }
  if (f.min !== null) {
    clauses.push('t.amount >= ?');
    params.push(f.min);
  }
  if (f.max !== null) {
    clauses.push('t.amount <= ?');
    params.push(f.max);
  }
  if (f.q) {
    const search = searchClause(f.q, scope.merchantId);
    clauses.push(search.sql);
    params.push(...search.params);
  }
  if (withStatus && f.status !== 'all') {
    clauses.push('t.status = ?');
    params.push(f.status);
  }
  return { sql: clauses.join(' AND '), params };
}

export interface TxnListRow {
  id: number;
  reference: string;
  payer_name: string;
  payer_contact: string;
  channel: TransactionRow['channel'];
  channel_label: string;
  outlet: string | null;
  amount: number;
  fee: number;
  status: TxnStatus;
  created_at: string;
  refunded: number;
}

export interface TxnPage {
  rows: TxnListRow[];
  total: number;
  page: number;
  pages: number;
  counts: Record<StatusFilter, number>;
  /** Successful money in the filtered set. */
  gross: number;
  fees: number;
  net: number;
}

const LIST_COLUMNS = `t.id, t.reference, t.payer_name, t.payer_contact, t.channel, c.label AS channel_label, o.name AS outlet,
  t.amount, t.fee, t.status, t.created_at,
  (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r WHERE r.transaction_id = t.id AND r.status = 'processed') AS refunded`;

export function listTransactions(scope: Scope, f: TxnFilters, page = 1): TxnPage {
  const counted = whereFor(scope, f, false);
  const countRows = all<{ status: TxnStatus; n: number }>(`SELECT t.status, COUNT(*) AS n FROM transactions t WHERE ${counted.sql} GROUP BY t.status`, counted.params);
  const counts: Record<StatusFilter, number> = { all: 0, successful: 0, pending: 0, failed: 0, reversed: 0 };
  for (const r of countRows) {
    counts[r.status] = r.n;
    counts.all += r.n;
  }
  const total = counts[f.status];
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(Math.max(1, Math.floor(page)), pages);
  const where = whereFor(scope, f, true);
  const sums = get<{ gross: number; fees: number }>(
    `SELECT COALESCE(SUM(t.amount), 0) AS gross, COALESCE(SUM(t.fee), 0) AS fees FROM transactions t WHERE ${where.sql} AND t.status = 'successful'`,
    where.params,
  ) ?? { gross: 0, fees: 0 };
  const rows = all<TxnListRow>(
    `SELECT ${LIST_COLUMNS} FROM transactions t JOIN channels c ON c.code = t.channel LEFT JOIN outlets o ON o.id = t.outlet_id
     WHERE ${where.sql} ORDER BY t.created_at DESC, t.id DESC LIMIT ? OFFSET ?`,
    [...where.params, PAGE_SIZE, (current - 1) * PAGE_SIZE],
  );
  return { rows, total, page: current, pages, counts, gross: sums.gross, fees: sums.fees, net: sums.gross - sums.fees };
}

const SOURCE_LABEL: Record<TxnSource, string> = {
  qr: 'Counter QR code',
  prompt: 'Payment request from the till',
  link: 'Payment link',
  tap_to_pay: 'Tap to Pay',
  card_terminal: 'Card machine',
  api: 'Website or app (API)',
};

/** Every row matching the filters (all pages) as a CSV file. */
export function transactionsCsv(scope: Scope, f: TxnFilters): { csv: string; count: number } {
  const where = whereFor(scope, f, true);
  const rows = all<TxnListRow & { source: TxnSource; net: number; failure_reason: string | null; psp_reference: string | null; batch: string | null; description: string | null }>(
    `SELECT ${LIST_COLUMNS}, t.source, t.net, t.failure_reason, t.psp_reference, t.description, s.reference AS batch
     FROM transactions t JOIN channels c ON c.code = t.channel LEFT JOIN outlets o ON o.id = t.outlet_id LEFT JOIN settlements s ON s.id = t.settlement_id
     WHERE ${where.sql} ORDER BY t.created_at DESC, t.id DESC`,
    where.params,
  );
  const header = [
    'Reference', 'Date (Accra)', 'Payer', 'Contact', 'Channel', 'Collected through', 'Outlet', 'Amount (GHS)', 'Fee (GHS)', 'Net (GHS)',
    'Refunded (GHS)', 'Status', 'Failure reason', 'Partner reference', 'Settlement batch', 'Note',
  ];
  const body = rows.map((r) => [
    r.reference, r.created_at.slice(0, 19).replace('T', ' '), r.payer_name, r.payer_contact, r.channel_label, SOURCE_LABEL[r.source], r.outlet ?? 'Online',
    csvAmount(r.amount), csvAmount(r.fee), csvAmount(r.net), csvAmount(r.refunded), r.status, r.failure_reason, r.psp_reference, r.batch, r.description,
  ]);
  return { csv: toCsv(header, body), count: rows.length };
}

/* Detail */

export interface SettlementBrief {
  id: number;
  reference: string;
  status: SettlementStatus;
  due_at: string;
  paid_at: string | null;
}

export interface TxnDetail {
  txn: TransactionRow;
  channelLabel: string;
  channelKind: ChannelKind;
  feeBps: number;
  feeCap: number | null;
  outlet: { name: string; manager: string | null } | null;
  counter: { name: string; method: string } | null;
  link: { name: string; slug: string } | null;
  settlement: SettlementBrief | null;
  /** Last four digits of the account the money is paid into. */
  accountLast4: string | null;
  customer: { id: number; name: string; email: string | null } | null;
  refunds: RefundRow[];
  dispute: { status: string; respond_by: string; case_reference: string } | null;
  incident: { id: string; title: string } | null;
}

/** One payment with everything the detail page shows, or null when it does not belong to this business. */
export function transactionDetail(merchantId: number, reference: string): TxnDetail | null {
  const txn = get<TransactionRow>('SELECT * FROM transactions WHERE reference = ? AND merchant_id = ?', [reference.toUpperCase(), merchantId]);
  if (!txn) return null;
  const channel = get<{ label: string; kind: ChannelKind; fee_bps: number; fee_cap: number | null }>('SELECT label, kind, fee_bps, fee_cap FROM channels WHERE code = ?', [txn.channel]);
  const outlet = txn.outlet_id ? get<{ name: string; manager: string | null }>('SELECT name, manager_name AS manager FROM outlets WHERE id = ?', [txn.outlet_id]) ?? null : null;
  const counter = txn.counter_id ? get<{ name: string; method: string }>('SELECT name, method FROM counters WHERE id = ?', [txn.counter_id]) ?? null : null;
  const link = txn.link_id ? get<{ name: string; slug: string }>('SELECT name, slug FROM payment_links WHERE id = ?', [txn.link_id]) ?? null : null;
  const settlement = txn.settlement_id
    ? get<SettlementBrief>('SELECT id, reference, status, due_at, paid_at FROM settlements WHERE id = ?', [txn.settlement_id]) ?? null
    : null;
  const account = get<{ account_number: string }>(
    settlement
      ? 'SELECT a.account_number FROM settlements s JOIN settlement_accounts a ON a.id = s.settlement_account_id WHERE s.id = ?'
      : 'SELECT account_number FROM settlement_accounts WHERE merchant_id = ? AND is_active = 1',
    [settlement ? settlement.id : merchantId],
  );
  const customer = txn.customer_id ? get<{ id: number; name: string; email: string | null }>('SELECT id, name, email FROM customers WHERE id = ?', [txn.customer_id]) ?? null : null;
  const dispute = get<{ status: string; respond_by: string; case_reference: string }>(
    'SELECT d.status, d.respond_by, c.reference AS case_reference FROM disputes d JOIN cases c ON c.id = d.case_id WHERE d.transaction_id = ? ORDER BY d.created_at DESC LIMIT 1',
    [txn.id],
  ) ?? null;
  const incident = txn.incident_id ? get<{ id: string; title: string }>('SELECT id, title FROM incidents WHERE id = ?', [txn.incident_id]) ?? null : null;
  return {
    txn,
    channelLabel: channel?.label ?? txn.channel,
    channelKind: channel?.kind ?? 'momo',
    feeBps: channel?.fee_bps ?? 0,
    feeCap: channel?.fee_cap ?? null,
    outlet,
    counter,
    link,
    settlement,
    accountLast4: account ? account.account_number.slice(-4) : null,
    customer,
    refunds: all<RefundRow>('SELECT * FROM refunds WHERE transaction_id = ? ORDER BY created_at', [txn.id]),
    dispute,
    incident,
  };
}

/** "Card · Mastercard •••• 7781" rather than repeating the scheme; "MoMo · Telecel 020 ••• 8862" stays as is. */
export function paidWith(channelLabel: string, contact: string): string {
  const parts = channelLabel.split(' · ');
  const last = parts[parts.length - 1];
  return contact.startsWith(last) ? [...parts.slice(0, -1), contact].join(' · ') : `${channelLabel} ${contact}`;
}

/** How the money came in, in the merchant's words: "QR code at Counter 2 · Dine-in". */
export function collectedThrough(d: Pick<TxnDetail, 'txn' | 'counter' | 'link'>): string {
  const counter = d.counter?.name;
  switch (d.txn.source) {
    case 'qr':
      return counter ? `QR code at ${counter}` : 'Counter QR code';
    case 'prompt':
      return counter ? `Payment request from ${counter}` : 'Payment request from the till';
    case 'link':
      return d.link ? `Payment link · ${d.link.name}` : 'Payment link';
    case 'tap_to_pay':
      // Tap to Pay counters are named after the phone, such as "Esi's phone · Tap to Pay".
      return counter ? `Tap to Pay on ${counter.replace(/ · Tap to Pay$/, '')}` : 'Tap to Pay';
    case 'card_terminal':
      return counter ? `Card machine at ${counter}` : 'Card machine';
    default:
      return 'Your website or app (API)';
  }
}

export interface RefundTotals {
  processed: number;
  inProgress: number;
}

export function refundTotals(refunds: readonly RefundRow[]): RefundTotals {
  return refunds.reduce(
    (sum, r) => ({
      processed: sum.processed + (r.status === 'processed' ? r.amount : 0),
      inProgress: sum.inProgress + (r.status === 'awaiting_approval' || r.status === 'with_partner' ? r.amount : 0),
    }),
    { processed: 0, inProgress: 0 },
  );
}

export interface TimelineEvent {
  key: string;
  title: string;
  meta: string;
  /** When it happened; null for a step that has not happened yet. */
  at: string | null;
  tone: 'done' | 'next' | 'bad';
}

const STARTED: Record<TxnSource, string> = {
  qr: 'Customer scanned the counter QR code',
  prompt: 'Payment request sent from the till',
  link: 'Customer opened the payment link',
  tap_to_pay: 'Card tapped on the phone',
  card_terminal: 'Card presented at the card machine',
  api: 'Created by your website or app',
};

function shiftSeconds(at: string, seconds: number): string {
  return new Date(new Date(at).getTime() + seconds * 1000).toISOString();
}

function paymentSteps(d: TxnDetail): TimelineEvent[] {
  const t = d.txn;
  const momo = d.channelKind === 'momo';
  const events: TimelineEvent[] = [{ key: 'start', title: 'Payment started', meta: STARTED[t.source], at: t.created_at, tone: 'done' }];
  if (momo) events.push({ key: 'prompt', title: 'Approval prompt sent to payer', meta: `Sent by PSP partner to ${t.payer_contact}`, at: shiftSeconds(t.created_at, 2), tone: 'done' });
  if (d.channelKind === 'card') events.push({ key: 'auth', title: 'Card details sent for approval', meta: `Checked by the card scheme for ${t.payer_contact}`, at: shiftSeconds(t.created_at, 2), tone: 'done' });
  if (d.channelKind === 'bank') events.push({ key: 'bank', title: 'Bank transfer started', meta: `From ${t.payer_contact} through the bank partner`, at: shiftSeconds(t.created_at, 2), tone: 'done' });
  if (t.status === 'pending') {
    events.push({ key: 'wait', title: momo ? 'Waiting for the payer to approve' : 'Waiting for the partner to confirm', meta: 'Prompts that are not answered fail after 60 seconds', at: null, tone: 'next' });
    return events;
  }
  const completed = t.completed_at ?? t.created_at;
  if (t.status === 'failed') {
    const incident = d.incident ? ` · During partner incident ${d.incident.id}` : '';
    events.push({ key: 'failed', title: 'Payment failed', meta: `${t.failure_reason ?? 'Declined by the partner'}${incident}`, at: completed, tone: 'bad' });
    return events;
  }
  const approved = d.channelKind === 'card' ? 'Approved by the issuing bank' : d.channelKind === 'bank' ? 'Received by the bank partner' : 'PIN confirmed on handset';
  events.push({ key: 'approved', title: 'Payer approved', meta: approved, at: shiftSeconds(completed, -3), tone: 'done' });
  events.push({ key: 'confirmed', title: 'Confirmed by PSP partner', meta: t.psp_reference ? `Partner ref ${t.psp_reference}` : 'Confirmed', at: completed, tone: 'done' });
  if (t.status === 'reversed') events.push({ key: 'reversed', title: 'Reversed by the PSP partner', meta: 'The money went back to the payer', at: completed, tone: 'bad' });
  return events;
}

function settlementStep(d: TxnDetail): TimelineEvent | null {
  const t = d.txn;
  if (t.status !== 'successful') return null;
  if (t.mode === 'test') return { key: 'settle', title: 'Test payment', meta: 'Test payments are never settled', at: null, tone: 'next' };
  const account = d.accountLast4 ? ` to account ••••${d.accountLast4}` : '';
  const s = d.settlement;
  if (s?.status === 'paid') return { key: 'settle', title: `Paid out in batch ${s.reference}`, meta: `By the bank partner${account}`, at: s.paid_at, tone: 'done' };
  if (s?.status === 'under_review') return { key: 'settle', title: `Batch ${s.reference} is under review`, meta: 'The bank partner is checking a difference before paying', at: null, tone: 'next' };
  if (s?.status === 'bounced') return { key: 'settle', title: `Payout of ${s.reference} bounced`, meta: 'NkabomPay Finance is resending it', at: null, tone: 'bad' };
  const payoutDay = s ? s.due_at.slice(0, 10) : payoutDayFor(dayKey(t.completed_at ?? t.created_at));
  const reference = s?.reference ?? settlementReference(payoutDay);
  return { key: 'settle', title: 'Scheduled for settlement', meta: `Expected ${weekdayDayMonth(fromDayKey(payoutDay))} by 10:00 · Batch ${reference}`, at: null, tone: 'next' };
}

function refundSteps(refunds: readonly RefundRow[]): TimelineEvent[] {
  return refunds.flatMap((r) => {
    const events: TimelineEvent[] = [{ key: `${r.reference}-req`, title: `Refund ${r.reference} requested`, meta: `By ${r.requested_by} · ${r.reason}`, at: r.created_at, tone: 'done' }];
    if (r.status === 'awaiting_approval') events.push({ key: `${r.reference}-wait`, title: 'Refund waiting for an Owner to approve', meta: 'Finance refunds need a second person', at: null, tone: 'next' });
    if (r.approved_by && r.status !== 'declined') {
      events.push({ key: `${r.reference}-ok`, title: 'Refund sent to the PSP partner', meta: `Approved by ${r.approved_by}`, at: r.approved_at ?? r.created_at, tone: 'done' });
    }
    if (r.status === 'with_partner') events.push({ key: `${r.reference}-partner`, title: 'PSP partner is returning the money', meta: 'The payer usually gets it within minutes', at: null, tone: 'next' });
    if (r.status === 'processed') events.push({ key: `${r.reference}-done`, title: 'Refund reached the payer', meta: 'Deducted from your next settlement', at: r.processed_at, tone: 'done' });
    if (r.status === 'declined') {
      events.push({ key: `${r.reference}-no`, title: 'Refund declined', meta: r.decline_note ? `By ${r.approved_by ?? 'an Owner'} · ${r.decline_note}` : `By ${r.approved_by ?? 'an Owner'}`, at: r.approved_at ?? r.created_at, tone: 'bad' });
    }
    return events;
  });
}

/** The story of one payment, oldest first, with any future step last. */
export function buildTimeline(d: TxnDetail): TimelineEvent[] {
  const happened = [...paymentSteps(d), ...refundSteps(d.refunds)];
  const settle = settlementStep(d);
  const dated = happened.filter((e) => e.at !== null).sort((a, b) => (a.at as string).localeCompare(b.at as string));
  const future = happened.filter((e) => e.at === null);
  if (settle) (settle.at === null ? future : dated).push(settle);
  dated.sort((a, b) => (a.at as string).localeCompare(b.at as string));
  return [...dated, ...future];
}
