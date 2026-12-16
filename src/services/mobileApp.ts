import { all, get, scalar } from '../db/core';
import type { ChannelCode, ChannelKind, CounterRow, MembershipRow, Mode, NotificationRow, SettlementRow, TransactionRow, TxnSource, TxnStatus } from '../db/types';
import { now } from '../lib/clock';
import { addDays, dayMonthTime, iso, startOfDay } from '../lib/dates';
import { randomString } from '../lib/crypto';
import { cedis } from '../lib/money';
import { MAX_PAYMENT, NETWORK_NAME, checkoutForCounter, finishCheckout, sendApprovalPrompt } from './checkout';
import { absoluteUrl, counterPath } from './links';
import { MIN_COMPARABLE_PAYMENTS } from './metrics';
import { audit, sendMessage } from './notify';
import { access, allowed, outletScope } from './permissions';
import { TEST_INSTRUMENTS, WALK_IN, completePayment, contactKey, getTransactionByReference, isValidGhanaMobile, maskContact, networkForPhone, normalisePhone, startPayment } from './payments';

export { WALK_IN };

/**
 * The merchant mobile app: today's figures for the person's outlet, and the
 * counter tools staff use to take a payment (a QR code for an amount, or a
 * mobile money prompt sent to the customer's phone).
 */

export interface AppActor {
  userId: number;
  name: string;
  membership: Pick<MembershipRow, 'merchant_id' | 'role' | 'outlet_id'> | null;
}

export class AppError extends Error {}

/** Counter methods a phone can stand in for. Card machines and link-only counters are not used at the till. */
const PHONE_METHODS: readonly CounterRow['method'][] = ['static_qr', 'qr_prompt', 'tap_to_pay'];
/** The network gives a customer this long to approve a prompt. */
export const PROMPT_SECONDS = 60;

/** The outlet this person's figures are limited to, or null for the whole business. */
export function appOutlet(actor: AppActor, mode: Mode): number | null {
  return outletScope(actor.membership, 'view_transactions', mode);
}

function scopeSql(merchantId: number, mode: Mode, outletId: number | null, alias = ''): { where: string; params: (string | number)[] } {
  const p = alias ? `${alias}.` : '';
  return outletId === null
    ? { where: `${p}merchant_id = ? AND ${p}mode = ?`, params: [merchantId, mode] }
    : { where: `${p}merchant_id = ? AND ${p}mode = ? AND ${p}outlet_id = ?`, params: [merchantId, mode, outletId] };
}

function collectedBetween(merchantId: number, mode: Mode, outletId: number | null, from: Date, to: Date): { amount: number; count: number } {
  const s = scopeSql(merchantId, mode, outletId);
  return (
    get<{ amount: number; count: number }>(
      `SELECT COALESCE(SUM(amount), 0) AS amount, COUNT(*) AS count FROM transactions WHERE ${s.where} AND status = 'successful' AND created_at >= ? AND created_at < ?`,
      [...s.params, iso(from), iso(to)],
    ) ?? { amount: 0, count: 0 }
  );
}

export interface AppPaymentRow {
  reference: string;
  payer_name: string;
  channel: ChannelCode;
  kind: ChannelKind;
  amount: number;
  status: TxnStatus;
  source: TxnSource;
  created_at: string;
  outlet: string | null;
}

export interface AppToday {
  collected: number;
  payments: number;
  /** Change against the same weekday last week, up to the same time; null when last week is too thin to compare. */
  change: number | null;
}

export function appToday(merchantId: number, mode: Mode, outletId: number | null, at: Date = now()): AppToday {
  const today = collectedBetween(merchantId, mode, outletId, startOfDay(at), new Date(at.getTime() + 1));
  const lastWeek = collectedBetween(merchantId, mode, outletId, addDays(startOfDay(at), -7), addDays(at, -7));
  const comparable = lastWeek.count >= MIN_COMPARABLE_PAYMENTS && lastWeek.amount > 0;
  return { collected: today.amount, payments: today.count, change: comparable ? (today.amount - lastWeek.amount) / lastWeek.amount : null };
}

export type AppStatusFilter = TxnStatus | 'all';

/** Newest payments first, for the Home list and the Payments tab. Searches the payer's name or the reference. */
export function appPayments(merchantId: number, mode: Mode, outletId: number | null, filter: { status: AppStatusFilter; q: string }, limit: number): { rows: AppPaymentRow[]; total: number } {
  const s = scopeSql(merchantId, mode, outletId, 't');
  const where = [s.where];
  const params = [...s.params];
  if (filter.status !== 'all') {
    where.push('t.status = ?');
    params.push(filter.status);
  }
  const q = filter.q.trim().slice(0, 60).replace(/[\\%_]/g, (c) => `\\${c}`);
  if (q) {
    where.push("(t.payer_name LIKE ? ESCAPE '\\' OR t.reference LIKE ? ESCAPE '\\')");
    params.push(`%${q}%`, `%${q.toUpperCase()}%`);
  }
  const sql = where.join(' AND ');
  const rows = all<AppPaymentRow>(
    `SELECT t.reference, t.payer_name, t.channel, c.kind, t.amount, t.status, t.source, t.created_at, o.name AS outlet
     FROM transactions t JOIN channels c ON c.code = t.channel LEFT JOIN outlets o ON o.id = t.outlet_id
     WHERE ${sql} ORDER BY t.created_at DESC, t.id DESC LIMIT ?`,
    [...params, Math.max(1, Math.min(limit, 200))],
  );
  return { rows, total: scalar<number>(`SELECT COUNT(*) FROM transactions t WHERE ${sql}`, params, 0) };
}

/** True when this person may open the payment: it belongs to the business and, for managers, to their outlet. */
export function canSeePayment(actor: AppActor, txn: Pick<TransactionRow, 'merchant_id' | 'mode' | 'outlet_id'>): boolean {
  if (actor.membership?.merchant_id !== txn.merchant_id) return false;
  if (access(actor.membership, 'view_transactions', txn.mode) === 'no') return false;
  const outlet = outletScope(actor.membership, 'view_transactions', txn.mode);
  return outlet === null || outlet === txn.outlet_id;
}

export function takenByName(userId: number | null): string | null {
  if (userId === null) return null;
  const user = get<{ first_name: string; last_name: string }>('SELECT first_name, last_name FROM users WHERE id = ?', [userId]);
  return user ? `${user.first_name} ${user.last_name}` : null;
}

export interface AppCounter {
  id: number;
  name: string;
  method: CounterRow['method'];
  qr_code: string;
  outlet_id: number;
  outlet_name: string;
}

/** Counters this person can take payments at, in the order the outlets opened. Another person's Tap to Pay phone is left out. */
export function appCounters(actor: AppActor, mode: Mode): AppCounter[] {
  const merchantId = actor.membership?.merchant_id;
  if (!merchantId || access(actor.membership, 'take_payments', mode) === 'no') return [];
  const outlet = outletScope(actor.membership, 'take_payments', mode);
  const methods = PHONE_METHODS.map(() => '?').join(', ');
  return all<AppCounter>(
    `SELECT k.id, k.name, k.method, k.qr_code, o.id AS outlet_id, o.name AS outlet_name
     FROM counters k JOIN outlets o ON o.id = k.outlet_id
     WHERE o.merchant_id = ? AND o.status <> 'closed' AND k.status = 'active' AND k.method IN (${methods}) ${outlet !== null ? 'AND o.id = ?' : ''}
       AND NOT EXISTS (SELECT 1 FROM tap_devices d WHERE d.counter_id = k.id AND d.status <> 'removed' AND d.user_id <> ?)
     ORDER BY o.id, k.id`,
    outlet !== null ? [merchantId, ...PHONE_METHODS, outlet, actor.userId] : [merchantId, ...PHONE_METHODS, actor.userId],
  );
}

function counterFor(actor: AppActor, mode: Mode, counterId: number): AppCounter {
  const counter = appCounters(actor, mode).find((c) => c.id === counterId);
  if (!counter) throw new AppError(access(actor.membership, 'take_payments', mode) === 'no' ? 'Your role cannot take payments. Ask an Owner.' : 'That counter is not available to you.');
  return counter;
}

const SALE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** A one-off code for the QR shown for one sale, so the till recognises that customer's payment. */
export function newSaleToken(): string {
  return randomString(10, SALE_ALPHABET);
}

/** Where the customer's phone goes after scanning: the counter's checkout with the amount already set. */
export function amountQrUrl(counter: Pick<AppCounter, 'qr_code'>, mode: Mode, amount: number, saleToken: string): string {
  const path = counterPath(counter.qr_code, mode);
  return absoluteUrl(`${path}${path.includes('?') ? '&' : '?'}amount=${amount}&sale=${saleToken}`);
}

/** Why a counter payment cannot be taken right now, or null when it can. */
export function counterProblem(actor: AppActor, mode: Mode, counterId: number, amount: number): string | null {
  try {
    const counter = counterFor(actor, mode, counterId);
    const target = checkoutForCounter(counter.qr_code, mode === 'test', amount);
    if (!target) return 'That counter is not available to you.';
    if (target.closed) return target.closed;
  } catch (error) {
    return error instanceof AppError ? error.message : 'That counter is not available to you.';
  }
  if (!Number.isInteger(amount) || amount < 100) return 'Enter an amount of at least GH₵ 1.00.';
  if (amount > MAX_PAYMENT) return `The most one payment can be is ${cedis(MAX_PAYMENT)}.`;
  return null;
}

export interface PromptInput {
  counterId: number;
  amount: number;
  phone: string;
  note: string;
}

/** Field errors for the prompt form. */
export function promptErrors(actor: AppActor, mode: Mode, input: PromptInput): Record<string, string> {
  const errors: Record<string, string> = {};
  const problem = counterProblem(actor, mode, input.counterId, input.amount);
  if (problem) errors.amount = problem;
  const phone = normalisePhone(input.phone);
  const channel = networkForPhone(phone);
  if (!isValidGhanaMobile(phone) || !channel) errors.phone = 'Enter an MTN, Telecel or AT mobile money number, like 024 551 9087.';
  else if (!problem) {
    const counter = counterFor(actor, mode, input.counterId);
    const target = checkoutForCounter(counter.qr_code, mode === 'test', input.amount);
    if (target && !target.codes.includes(channel)) errors.phone = `${target.merchant.trading_name} does not accept ${NETWORK_NAME[channel] ?? 'this network'} yet.`;
  }
  if (input.note.trim().length > 80) errors.note = 'Keep the note under 80 characters.';
  return errors;
}

/** Sends the approval prompt to the customer's phone and records the pending payment against the counter. */
export function sendPrompt(actor: AppActor, mode: Mode, input: PromptInput, at: Date = now()): TransactionRow {
  const first = Object.values(promptErrors(actor, mode, input))[0];
  if (first) throw new AppError(first);
  const counter = counterFor(actor, mode, input.counterId);
  const merchantId = actor.membership?.merchant_id as number;
  const phone = normalisePhone(input.phone);
  const channel = networkForPhone(phone) as ChannelCode;
  const known = get<{ name: string }>('SELECT name FROM customers WHERE merchant_id = ? AND contact_key = ?', [merchantId, contactKey(channel, phone)]);
  const txn = startPayment(
    {
      merchantId,
      mode,
      channel,
      amount: input.amount,
      payerName: known?.name ?? WALK_IN,
      payerContact: phone,
      source: 'prompt',
      outletId: counter.outlet_id,
      counterId: counter.id,
      description: input.note.trim() || null,
      takenBy: actor.userId,
    },
    at,
  );
  const trading = get<{ trading_name: string }>('SELECT trading_name FROM merchants WHERE id = ?', [merchantId])?.trading_name ?? '';
  sendApprovalPrompt(txn, phone, trading, at);
  return txn;
}

function ownPayment(actor: AppActor, reference: string): TransactionRow {
  const txn = getTransactionByReference(reference);
  if (!txn || !canSeePayment(actor, txn)) throw new AppError('That payment was not found.');
  return txn;
}

/** A prompt this person sent, to the number given. Only they can stand in for the customer's answer. */
function ownPrompt(actor: AppActor, reference: string, phone: string): TransactionRow {
  const txn = ownPayment(actor, reference);
  const sameNumber = txn.payer_contact === maskContact(txn.channel, normalisePhone(phone));
  if (txn.source !== 'prompt' || txn.taken_by !== actor.userId || !sameNumber || !allowed(actor.membership, 'take_payments', txn.mode)) {
    throw new AppError('That payment was not found.');
  }
  return txn;
}

/** True for the test number that never answers, so the demo leaves its prompt to run out. */
export function promptNeverAnswered(mode: Mode, phone: string): boolean {
  return mode === 'test' && TEST_INSTRUMENTS.some((t) => t.outcome === 'timeout' && t.number === normalisePhone(phone));
}

/** The customer answers the prompt on their phone. The demo stands in for them; the partner still decides. */
export function customerAnswers(actor: AppActor, reference: string, phone: string, at: Date = now()): TransactionRow {
  ownPrompt(actor, reference, phone);
  return finishCheckout(reference, normalisePhone(phone), at);
}

/** The prompt window closed with no answer. Leaves a finished payment as it is. */
export function promptExpired(actor: AppActor, reference: string, phone: string, at: Date = now()): TransactionRow {
  const txn = ownPrompt(actor, reference, phone);
  return txn.status === 'pending' ? completePayment(reference, 'timeout', { at }) : txn;
}

/** The customer's latest try at paying the QR code shown for this sale. A failed try can be followed by another. */
export function scannedPayment(counterId: number, mode: Mode, amount: number, saleToken: string): TransactionRow | null {
  return (
    get<TransactionRow>(
      "SELECT * FROM transactions WHERE sale_token = ? AND counter_id = ? AND mode = ? AND amount = ? AND source = 'qr' ORDER BY created_at DESC, id DESC LIMIT 1",
      [saleToken, counterId, mode, amount],
    ) ?? null
  );
}

export type ReceiptChannel = 'sms' | 'whatsapp';
/** "payer" sends to the number that paid, without showing it in full. */
export type ReceiptTo = { kind: 'payer' } | { kind: 'number'; phone: string };

function receiptText(txn: TransactionRow, tradingName: string): string {
  return `Receipt from ${tradingName}: ${cedis(txn.amount)} paid on ${dayMonthTime(txn.completed_at ?? txn.created_at)}. Ref ${txn.reference}. Thank you.`;
}

/** The full number a mobile money payment came from, kept on the customer record. */
function payerPhone(txn: TransactionRow): string | null {
  if (!txn.channel.startsWith('momo') || txn.customer_id === null) return null;
  const key = get<{ contact_key: string }>('SELECT contact_key FROM customers WHERE id = ?', [txn.customer_id])?.contact_key;
  return key?.startsWith('tel:') ? key.slice(4) : null;
}

export function canSendToPayer(txn: TransactionRow): boolean {
  return payerPhone(txn) !== null;
}

/** Receipts go out from the till, so they follow the right to take payments, within the person's outlet. */
export function canSendReceipt(actor: AppActor, txn: Pick<TransactionRow, 'merchant_id' | 'mode' | 'outlet_id' | 'status'>): boolean {
  if (txn.status !== 'successful' || !canSeePayment(actor, txn)) return false;
  const scope = access(actor.membership, 'take_payments', txn.mode);
  return scope === 'yes' || (scope === 'own_outlet' && actor.membership?.outlet_id === txn.outlet_id);
}

/** Sends the customer a receipt by SMS or WhatsApp. Returns the masked number it went to. */
export function sendCustomerReceipt(actor: AppActor, reference: string, channel: ReceiptChannel, to: ReceiptTo, at: Date = now()): string {
  const txn = ownPayment(actor, reference);
  if (txn.status !== 'successful') throw new AppError('Receipts are only sent for successful payments.');
  if (!canSendReceipt(actor, txn)) throw new AppError('Your role cannot send receipts. Ask an Owner.');
  const phone = to.kind === 'payer' ? payerPhone(txn) : normalisePhone(to.phone);
  if (!phone) throw new AppError('Type the number to send the receipt to.');
  if (!isValidGhanaMobile(phone)) throw new AppError('Enter a Ghana mobile number, like 024 551 9087.');
  const trading = get<{ trading_name: string }>('SELECT trading_name FROM merchants WHERE id = ?', [txn.merchant_id])?.trading_name ?? '';
  sendMessage(channel, phone, receiptText(txn, trading), { merchantId: txn.merchant_id, at: at.toISOString() });
  const masked = `${phone.slice(0, 3)} ••• ${phone.slice(-4)}`;
  audit(actor.name, 'Receipt sent', { merchantId: txn.merchant_id, detail: `${txn.reference} by ${channel === 'sms' ? 'SMS' : 'WhatsApp'} to ${masked}`, at: at.toISOString() });
  return masked;
}

/** Recent payout batches, newest first. */
export function recentBatches(merchantId: number, limit = 12): SettlementRow[] {
  return all<SettlementRow>('SELECT * FROM settlements WHERE merchant_id = ? ORDER BY due_at DESC, id DESC LIMIT ?', [merchantId, limit]);
}

export type AppPeriod = 'today' | '7d';

export interface AppReport {
  collected: number;
  successful: number;
  failed: number;
  successRate: number | null;
  byKind: { kind: ChannelKind; amount: number; count: number }[];
  byOutlet: { name: string; amount: number }[];
}

export function appReport(merchantId: number, mode: Mode, outletId: number | null, period: AppPeriod, at: Date = now()): AppReport {
  const from = period === 'today' ? startOfDay(at) : addDays(startOfDay(at), -6);
  const s = scopeSql(merchantId, mode, outletId, 't');
  const window = `${s.where} AND t.created_at >= ? AND t.created_at <= ?`;
  const params = [...s.params, iso(from), iso(at)];
  const counts = get<{ successful: number; failed: number; collected: number }>(
    `SELECT COUNT(CASE WHEN status = 'successful' THEN 1 END) AS successful, COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed,
       COALESCE(SUM(CASE WHEN status = 'successful' THEN amount END), 0) AS collected
     FROM transactions t WHERE ${window}`,
    params,
  ) ?? { successful: 0, failed: 0, collected: 0 };
  const byKind = all<{ kind: ChannelKind; amount: number; count: number }>(
    `SELECT c.kind, SUM(t.amount) AS amount, COUNT(*) AS count FROM transactions t JOIN channels c ON c.code = t.channel
     WHERE ${window} AND t.status = 'successful' GROUP BY c.kind ORDER BY amount DESC`,
    params,
  );
  const byOutlet = all<{ name: string; amount: number }>(
    `SELECT COALESCE(o.name, 'Online') AS name, SUM(t.amount) AS amount FROM transactions t LEFT JOIN outlets o ON o.id = t.outlet_id
     WHERE ${window} AND t.status = 'successful' GROUP BY t.outlet_id ORDER BY amount DESC`,
    params,
  );
  const attempts = counts.successful + counts.failed;
  return { ...counts, successRate: attempts ? counts.successful / attempts : null, byKind, byOutlet };
}

export function appNotifications(merchantId: number, limit = 30): NotificationRow[] {
  return all<NotificationRow>("SELECT * FROM notifications WHERE merchant_id = ? AND audience = 'merchant' ORDER BY created_at DESC, id DESC LIMIT ?", [merchantId, limit]);
}

/** Where a dashboard notification link opens inside the app, or null when it only exists on the dashboard. */
export function appLinkFor(link: string | null): string | null {
  if (!link) return null;
  const payment = /^\/transactions\/(NKP-[A-Z0-9-]+)/i.exec(link);
  if (payment) return `/app/payments/${payment[1].toUpperCase()}`;
  if (link.startsWith('/support')) return '/app/support';
  if (link.startsWith('/settlements')) return '/app/settlements';
  return null;
}
