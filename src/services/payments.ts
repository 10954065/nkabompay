import { all, get, run, transaction } from '../db/core';
import type { ChannelCode, ChannelRow, Mode, TransactionRow, TxnSource, TxnStatus } from '../db/types';
import { now } from '../lib/clock';
import { REF_ALPHABET, randomString } from '../lib/crypto';
import { addMinutes } from '../lib/dates';
import { cedis, feeFor } from '../lib/money';
import { sendMessage } from './notify';
import { dispatchWebhook } from './webhooks';

/** Numbers and cards that always give the same result in test mode. */
export const TEST_INSTRUMENTS = [
  { kind: 'momo', channel: 'momo_mtn', label: 'MoMo · MTN', number: '0550000001', display: '055 000 0001', outcome: 'approve', result: 'Approved' },
  { kind: 'momo', channel: 'momo_telecel', label: 'MoMo · Telecel', number: '0500000002', display: '050 000 0002', outcome: 'decline', result: 'Declined' },
  { kind: 'momo', channel: 'momo_at', label: 'MoMo · AT', number: '0270000003', display: '027 000 0003', outcome: 'timeout', result: 'Times out' },
  { kind: 'card', channel: 'card_visa', label: 'Card · Visa', number: '4123450000000019', display: '4123 4500 0000 0019', outcome: 'approve', result: 'Approved' },
  { kind: 'card', channel: 'card_mastercard', label: 'Card · Mastercard', number: '5412750000000027', display: '5412 7500 0000 0027', outcome: 'decline', result: 'Declined' },
] as const;

export type Outcome = 'approve' | 'decline' | 'timeout';

/** Name used for a payer whose name is not known yet, such as a prompt to a new number. */
export const WALK_IN = 'Walk-in customer';

export const FAILURE_REASONS = {
  timeout: 'Customer did not approve within 60 seconds',
  pin: 'Wrong PIN entered',
  funds: 'Not enough money in the wallet or account',
  network: 'Network or partner error',
  card: 'Card declined by the issuing bank',
  other: 'Declined by the partner, reason not given',
} as const;

const MOBILE_PREFIX: Record<string, ChannelCode> = {
  '024': 'momo_mtn', '025': 'momo_mtn', '053': 'momo_mtn', '054': 'momo_mtn', '055': 'momo_mtn', '059': 'momo_mtn',
  '020': 'momo_telecel', '050': 'momo_telecel',
  '026': 'momo_at', '027': 'momo_at', '056': 'momo_at', '057': 'momo_at',
};

export function listChannels(): ChannelRow[] {
  return all<ChannelRow>('SELECT * FROM channels ORDER BY rowid');
}

export function getChannel(code: ChannelCode): ChannelRow {
  const channel = get<ChannelRow>('SELECT * FROM channels WHERE code = ?', [code]);
  if (!channel) throw new Error(`Unknown payment channel ${code}.`);
  return channel;
}

/** Keeps digits only and turns +233 / 233 into a leading 0. */
export function normalisePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('233') && digits.length === 12) return `0${digits.slice(3)}`;
  if (digits.length === 9) return `0${digits}`;
  return digits;
}

export function isValidGhanaMobile(raw: string): boolean {
  const phone = normalisePhone(raw);
  return /^0\d{9}$/.test(phone) && phone.slice(0, 3) in MOBILE_PREFIX;
}

/** Which mobile money network a Ghana number belongs to, from its prefix. */
export function networkForPhone(raw: string): ChannelCode | null {
  return MOBILE_PREFIX[normalisePhone(raw).slice(0, 3)] ?? null;
}

export function cardScheme(number: string): ChannelCode | null {
  const digits = number.replace(/\D/g, '');
  if (/^4\d{15}$/.test(digits)) return 'card_visa';
  if (/^5[1-5]\d{14}$/.test(digits) || /^2[2-7]\d{14}$/.test(digits)) return 'card_mastercard';
  return null;
}

/** Luhn check for card numbers. */
export function luhnValid(number: string): boolean {
  const digits = number.replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return digits.length >= 12 && sum % 10 === 0;
}

/** How a payer is shown on screen: "024 ••• 4417", "Visa •••• 0921", "Acct •••• 3310". */
export function maskContact(channel: ChannelCode, raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (channel.startsWith('momo')) {
    const phone = normalisePhone(raw);
    return `${phone.slice(0, 3)} ••• ${phone.slice(-4)}`;
  }
  if (channel === 'card_visa') return `Visa •••• ${digits.slice(-4)}`;
  if (channel === 'card_mastercard') return `Mastercard •••• ${digits.slice(-4)}`;
  return `Acct •••• ${digits.slice(-4)}`;
}

/** Stable key used to recognise a returning customer without storing full card numbers. */
export function contactKey(channel: ChannelCode, raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (channel.startsWith('momo')) return `tel:${normalisePhone(raw)}`;
  if (channel.startsWith('card')) return `card:${channel}:${digits.slice(0, 6)}${digits.slice(-4)}`;
  return `acct:${digits}`;
}

/** Transaction reference such as NKP-0312-8F3K2 (day, month, then 5 random characters). */
export function transactionReference(at: Date): string {
  const dd = String(at.getUTCDate()).padStart(2, '0');
  const mm = String(at.getUTCMonth() + 1).padStart(2, '0');
  for (let attempt = 0; attempt < 20; attempt++) {
    const reference = `NKP-${dd}${mm}-${randomString(5, REF_ALPHABET)}`;
    if (!get('SELECT 1 FROM transactions WHERE reference = ?', [reference])) return reference;
  }
  throw new Error('Could not create a unique transaction reference.');
}

export interface CustomerInput {
  merchantId: number;
  name: string;
  channel: ChannelCode;
  contact: string;
  email?: string | null;
  outletId?: number | null;
  at: string;
}

/** Finds the customer by contact, or creates them. Returns the customer id. */
export function upsertCustomer(input: CustomerInput): number {
  const key = contactKey(input.channel, input.contact);
  const existing = get<{ id: number; name: string; email: string | null }>('SELECT id, name, email FROM customers WHERE merchant_id = ? AND contact_key = ?', [
    input.merchantId,
    key,
  ]);
  if (existing) {
    if (!existing.email && input.email) run('UPDATE customers SET email = ? WHERE id = ?', [input.email, existing.id]);
    // A number first seen through a counter prompt gets its real name the first time the person gives one.
    if (existing.name === WALK_IN && input.name !== WALK_IN) run('UPDATE customers SET name = ? WHERE id = ?', [input.name, existing.id]);
    return existing.id;
  }
  return run(
    `INSERT INTO customers (merchant_id, name, contact_key, contact_masked, email, preferred_channel, home_outlet_id, first_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.merchantId, input.name, key, maskContact(input.channel, input.contact), input.email ?? null, input.channel, input.outletId ?? null, input.at],
  ).lastId;
}

export interface PaymentRequest {
  merchantId: number;
  mode: Mode;
  channel: ChannelCode;
  amount: number;
  payerName: string;
  payerContact: string;
  payerEmail?: string | null;
  source: TxnSource;
  outletId?: number | null;
  counterId?: number | null;
  linkId?: number | null;
  description?: string | null;
  /** The team member taking the payment in the mobile app. */
  takenBy?: number | null;
  /** The one-off code of a QR shown for a single sale in the mobile app. */
  saleToken?: string | null;
}

/** Validates a payment request; returns a message for the person, or null when it is fine. */
export function validatePayment(req: PaymentRequest): string | null {
  if (!Number.isInteger(req.amount) || req.amount < 100) return 'Enter an amount of at least GH₵ 1.00.';
  if (req.amount > 5_000_000) return 'The most one payment can be is GH₵ 50,000.00.';
  if (!req.payerName.trim()) return "Enter the customer's name.";
  if (req.channel.startsWith('momo') && !isValidGhanaMobile(req.payerContact)) return 'Enter a valid Ghana mobile money number, like 024 412 7781.';
  if (req.channel.startsWith('card') && !luhnValid(req.payerContact)) return 'That card number is not valid. Check the 16 digits.';
  if (req.channel === 'bank_transfer' && !/^\d{10,16}$/.test(req.payerContact.replace(/\D/g, ''))) return 'Enter your bank account number, 10 to 16 digits.';
  return null;
}

/** Creates the payment in "pending" state, as when the approval prompt has been sent. */
export function startPayment(req: PaymentRequest, at: Date = now()): TransactionRow {
  const problem = validatePayment(req);
  if (problem) throw new Error(problem);
  return transaction(() => {
    const createdAt = at.toISOString();
    const customerId = upsertCustomer({
      merchantId: req.merchantId,
      name: req.payerName.trim(),
      channel: req.channel,
      contact: req.payerContact,
      email: req.payerEmail ?? null,
      outletId: req.outletId ?? null,
      at: createdAt,
    });
    const reference = transactionReference(at);
    run(
      `INSERT INTO transactions (reference, merchant_id, mode, outlet_id, counter_id, link_id, customer_id, channel, source,
         payer_name, payer_contact, amount, fee, net, status, description, created_at, taken_by, sale_token)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'pending', ?, ?, ?, ?)`,
      [
        reference, req.merchantId, req.mode, req.outletId ?? null, req.counterId ?? null, req.linkId ?? null, customerId,
        req.channel, req.source, req.payerName.trim(), maskContact(req.channel, req.payerContact), req.amount,
        req.description ?? null, createdAt, req.takenBy ?? null, req.saleToken ?? null,
      ],
    );
    return getTransactionByReference(reference) as TransactionRow;
  });
}

function openIncidentFor(channel: ChannelCode): string | null {
  return get<{ id: string }>("SELECT id FROM incidents WHERE channel = ? AND status <> 'resolved' ORDER BY opened_at DESC LIMIT 1", [channel])?.id ?? null;
}

/** Test numbers give fixed results; other test payments succeed; live payments follow channel health. */
export function decideOutcome(mode: Mode, channel: ChannelRow, rawContact: string, roll: number = Math.random()): Outcome {
  const digits = rawContact.replace(/\D/g, '');
  const rule = TEST_INSTRUMENTS.find((t) => t.number === (channel.kind === 'momo' ? normalisePhone(rawContact) : digits));
  if (mode === 'test') return rule ? rule.outcome : 'approve';
  const degraded = channel.status !== 'normal' || openIncidentFor(channel.code) !== null;
  const successRate = degraded ? Math.min(channel.base_success_rate, 0.86) : channel.base_success_rate;
  if (roll < successRate) return 'approve';
  return roll < successRate + (1 - successRate) * 0.48 ? 'timeout' : 'decline';
}

/** Test declines always give the same reason; live declines follow channel health. */
function failureReason(outcome: Outcome, channel: ChannelRow, mode: Mode, degraded: boolean): string {
  if (outcome === 'timeout') return FAILURE_REASONS.timeout;
  if (mode === 'test') return channel.kind === 'card' ? FAILURE_REASONS.card : FAILURE_REASONS.pin;
  if (degraded) return FAILURE_REASONS.network;
  if (channel.kind === 'card') return FAILURE_REASONS.card;
  return Math.random() < 0.55 ? FAILURE_REASONS.pin : FAILURE_REASONS.funds;
}

/**
 * Records the partner's answer for a pending payment: fees, partner reference,
 * receipt to the payer and webhook events. Returns the updated transaction.
 */
export function completePayment(
  reference: string,
  outcome: Outcome,
  options: { at?: Date; rawContact?: string; notifyPayer?: boolean; reason?: string } = {},
): TransactionRow {
  const at = options.at ?? now();
  return transaction(() => {
    const txn = getTransactionByReference(reference);
    if (!txn) throw new Error(`Payment ${reference} was not found.`);
    if (txn.status !== 'pending') return txn;
    const channel = getChannel(txn.channel);
    const incident = txn.mode === 'live' ? openIncidentFor(txn.channel) : null;
    const completedAt = (outcome === 'timeout' ? addMinutes(new Date(txn.created_at), 1) : at).toISOString();
    if (outcome === 'approve') {
      const fee = feeFor(txn.amount, channel.fee_bps, channel.fee_cap);
      run(
        "UPDATE transactions SET status = 'successful', fee = ?, net = ?, psp_reference = ?, completed_at = ? WHERE id = ?",
        [fee, txn.amount - fee, `PSP-${randomString(11, '0123456789')}`, at.toISOString(), txn.id],
      );
    } else {
      run("UPDATE transactions SET status = 'failed', failure_reason = ?, incident_id = ?, completed_at = ? WHERE id = ?", [
        options.reason ?? failureReason(outcome, channel, txn.mode, incident !== null),
        incident,
        completedAt,
        txn.id,
      ]);
    }
    const updated = getTransactionByReference(reference) as TransactionRow;
    if (options.notifyPayer && outcome === 'approve') sendReceipt(updated, options.rawContact);
    dispatchWebhook(txn.merchant_id, txn.mode, outcome === 'approve' ? 'payment.succeeded' : 'payment.failed', reference, at.toISOString());
    return updated;
  });
}

/** Mobile money payers get an SMS receipt; card and bank payers get an email when they gave one. */
function sendReceipt(txn: TransactionRow, rawContact: string | undefined): void {
  const merchant = get<{ trading_name: string }>('SELECT trading_name FROM merchants WHERE id = ?', [txn.merchant_id]);
  const name = merchant?.trading_name ?? 'a merchant';
  const body = `You paid ${cedis(txn.amount)} to ${name}. Ref ${txn.reference}. Keep this message as your receipt.`;
  if (txn.channel.startsWith('momo') && rawContact) {
    sendMessage('sms', normalisePhone(rawContact), body, { merchantId: txn.merchant_id });
    return;
  }
  const email = txn.customer_id ? get<{ email: string | null }>('SELECT email FROM customers WHERE id = ?', [txn.customer_id])?.email : null;
  if (email) sendMessage('email', email, body, { subject: `Your receipt from ${name}`, merchantId: txn.merchant_id });
}

/** Why a Tap to Pay sale closed on its own: the screen was left before the card's bank was asked. */
export const UNFINISHED_TAP = 'Left unfinished at the counter, so nothing was charged';

/**
 * Marks prompts nobody answered as failed, the way the PSP partner does after the 60-second window.
 * Tap to Pay sales left half way (the app closed on the PIN screen) close the same way.
 */
export function expireStalePayments(at: Date = now()): number {
  const cutoff = addMinutes(at, -3).toISOString();
  const stale = all<{ reference: string; source: TxnSource }>("SELECT reference, source FROM transactions WHERE status = 'pending' AND created_at < ?", [cutoff]);
  stale.forEach((row) => completePayment(row.reference, 'timeout', { at, reason: row.source === 'tap_to_pay' ? UNFINISHED_TAP : undefined }));
  return stale.length;
}

export function getTransactionByReference(reference: string): TransactionRow | undefined {
  return get<TransactionRow>('SELECT * FROM transactions WHERE reference = ?', [reference]);
}

export function statusLabel(status: TxnStatus): string {
  return { pending: 'Pending', successful: 'Successful', failed: 'Failed', reversed: 'Reversed' }[status];
}
