import { get } from '../db/core';
import type { ChannelCode, ChannelKind, MerchantRow, Mode, PaymentLinkRow, TransactionRow } from '../db/types';
import { now } from '../lib/clock';
import { cedis, parseCedis } from '../lib/money';
import { isValidEmail } from './auth';
import { LINK_KINDS, MAX_LINK_AMOUNT, acceptedCodes, kindOf, parseKinds } from './links';
import { sendMessage } from './notify';
import { FAILURE_REASONS, cardScheme, completePayment, decideOutcome, getChannel, getTransactionByReference, luhnValid, networkForPhone, normalisePhone, startPayment } from './payments';

/**
 * The public checkout a customer sees after opening a payment link or scanning
 * a counter QR code. The PSP partner processes the payment; NkabomPay records it.
 */

export const MAX_PAYMENT = MAX_LINK_AMOUNT;

type MerchantBrief = Pick<MerchantRow, 'id' | 'trading_name' | 'city' | 'status' | 'approved_channels' | 'requested_channels'>;

export interface CheckoutTarget {
  kind: 'link' | 'counter';
  mode: Mode;
  merchant: MerchantBrief;
  title: string;
  description: string | null;
  /** Fixed amount in pesewas, or null when the customer enters it. */
  amount: number | null;
  kinds: ChannelKind[];
  codes: ChannelCode[];
  linkId: number | null;
  counterId: number | null;
  outletId: number | null;
  outletName: string | null;
  /** Why the customer cannot pay here, or null when they can. */
  closed: string | null;
  /** Set when staff showed this QR code for one sale in the mobile app. */
  saleToken: string | null;
}

function merchantBrief(id: number): MerchantBrief | undefined {
  return get<MerchantBrief>('SELECT id, trading_name, city, status, approved_channels, requested_channels FROM merchants WHERE id = ?', [id]);
}

function availability(merchant: MerchantBrief, mode: Mode, kinds: ChannelKind[]): string | null {
  if (merchant.status === 'suspended' || merchant.status === 'closed') return `${merchant.trading_name} is not taking payments at the moment.`;
  if (mode === 'live' && merchant.status !== 'live') return `${merchant.trading_name} cannot take payments yet. Their account is still being checked.`;
  if (kinds.length === 0) return `${merchant.trading_name} cannot take payments here right now.`;
  return null;
}

export function checkoutForLink(slug: string, at: Date = now()): CheckoutTarget | null {
  const link = get<PaymentLinkRow & { outlet_name: string | null }>(
    'SELECT l.*, o.name AS outlet_name FROM payment_links l LEFT JOIN outlets o ON o.id = l.outlet_id WHERE l.slug = ?',
    [slug.toLowerCase()],
  );
  if (!link) return null;
  const merchant = merchantBrief(link.merchant_id);
  if (!merchant) return null;
  const codes = acceptedCodes(merchant, link.mode);
  const allowedKinds = new Set(codes.map(kindOf));
  const kinds = parseKinds(link.channels).filter((k) => allowedKinds.has(k));
  const expired = link.status === 'expired' || (link.expires_at !== null && link.expires_at < at.toISOString());
  let closed = availability(merchant, link.mode, kinds);
  if (link.status === 'paused') closed = `This payment link is paused. Ask ${merchant.trading_name} for a new one.`;
  if (expired) closed = `This payment link has expired. Ask ${merchant.trading_name} for a new one.`;
  return {
    kind: 'link', mode: link.mode, merchant, title: link.name, description: link.description, amount: link.amount, kinds, codes,
    linkId: link.id, counterId: null, outletId: link.outlet_id, outletName: link.outlet_name, closed, saleToken: null,
  };
}

/** A counter amount set by staff in the mobile app, in pesewas; anything out of range is ignored. */
export function presetAmount(raw: string | null): number | null {
  if (!raw || !/^\d{1,9}$/.test(raw)) return null;
  const amount = Number(raw);
  return amount >= 100 && amount <= MAX_PAYMENT ? amount : null;
}

/** The one-off code of a QR shown for a single sale; anything malformed is ignored. */
export function saleTokenParam(raw: string | null): string | null {
  return raw && /^[a-z0-9]{10}$/.test(raw) ? raw : null;
}

/** A counter's checkout. When staff showed a QR code for a set amount, the customer pays exactly that. */
export function checkoutForCounter(code: string, test: boolean, amount: number | null = null, saleToken: string | null = null): CheckoutTarget | null {
  const counter = get<{ id: number; name: string; status: string; outlet_id: number; outlet_name: string; outlet_status: string; merchant_id: number }>(
    `SELECT k.id, k.name, k.status, o.id AS outlet_id, o.name AS outlet_name, o.status AS outlet_status, o.merchant_id
     FROM counters k JOIN outlets o ON o.id = k.outlet_id WHERE k.qr_code = ?`,
    [code],
  );
  if (!counter) return null;
  const merchant = merchantBrief(counter.merchant_id);
  if (!merchant) return null;
  const mode: Mode = test ? 'test' : 'live';
  const codes = acceptedCodes(merchant, mode).filter((c) => kindOf(c) !== 'bank');
  const kinds = LINK_KINDS.filter((k) => codes.some((c) => kindOf(c) === k));
  let closed = availability(merchant, mode, kinds);
  if (counter.status !== 'active' || counter.outlet_status === 'closed') closed = 'This QR code is no longer in use. Ask at the counter how to pay.';
  return {
    kind: 'counter', mode, merchant, title: counter.name,
    description: amount === null ? 'Enter the amount shown at the counter.' : 'The amount was set at the counter.', amount,
    kinds, codes, linkId: null, counterId: counter.id, outletId: counter.outlet_id, outletName: counter.outlet_name, closed,
    saleToken: amount === null ? null : saleToken,
  };
}

export interface CheckoutInput {
  amount: string;
  kind: ChannelKind;
  name: string;
  email: string;
  phone: string;
  cardNumber: string;
  expiry: string;
  cvv: string;
  account: string;
}

export const EMPTY_CHECKOUT: CheckoutInput = { amount: '', kind: 'momo', name: '', email: '', phone: '', cardNumber: '', expiry: '', cvv: '', account: '' };

export const NETWORK_NAME: Partial<Record<ChannelCode, string>> = { momo_mtn: 'MTN MoMo', momo_telecel: 'Telecel Cash', momo_at: 'AT Money' };

/** The exact channel the payer's details point to: the MoMo network, card scheme or bank. */
export function channelFor(input: Pick<CheckoutInput, 'kind' | 'phone' | 'cardNumber'>): ChannelCode | null {
  if (input.kind === 'momo') return networkForPhone(input.phone);
  if (input.kind === 'card') return cardScheme(input.cardNumber);
  return 'bank_transfer';
}

export function rawContact(input: CheckoutInput): string {
  if (input.kind === 'momo') return normalisePhone(input.phone);
  if (input.kind === 'card') return input.cardNumber.replace(/\D/g, '');
  return input.account.replace(/\D/g, '');
}

function expiryProblem(expiry: string, at: Date): string | null {
  const match = /^(\d{2})\s*\/\s*(\d{2})$/.exec(expiry.trim());
  if (!match) return 'Enter the expiry date as MM/YY.';
  const month = Number(match[1]);
  const year = 2000 + Number(match[2]);
  if (month < 1 || month > 12) return 'Enter the expiry date as MM/YY.';
  const endOfMonth = Date.UTC(year, month, 1);
  return endOfMonth <= at.getTime() ? 'This card has expired.' : null;
}

export function checkoutAmount(target: Pick<CheckoutTarget, 'amount'>, input: Pick<CheckoutInput, 'amount'>): number | null {
  return target.amount ?? parseCedis(input.amount);
}

/** Field errors for the checkout form, keyed by field name. */
export function validateCheckout(target: CheckoutTarget, input: CheckoutInput, at: Date = now()): Record<string, string> {
  const errors: Record<string, string> = {};
  const amount = checkoutAmount(target, input);
  if (amount === null || amount < 100) errors.amount = 'Enter an amount of at least GH₵ 1.00.';
  else if (amount > MAX_PAYMENT) errors.amount = `The most one payment can be is ${cedis(MAX_PAYMENT)}.`;
  if (input.name.trim().length < 2) errors.name = 'Enter your name.';
  if (input.email.trim() && !isValidEmail(input.email.trim())) errors.email = 'Enter a valid email address, or leave it empty.';
  if (!target.kinds.includes(input.kind)) errors.kind = 'Choose how you want to pay.';
  const code = channelFor(input);
  if (input.kind === 'momo') {
    if (!code) errors.phone = 'Enter an MTN, Telecel or AT mobile money number, like 024 412 7781.';
    else if (!target.codes.includes(code)) errors.phone = `${target.merchant.trading_name} does not accept ${NETWORK_NAME[code] ?? 'this network'} yet. Try another number or pay by card.`;
  }
  if (input.kind === 'card') {
    const digits = input.cardNumber.replace(/\D/g, '');
    if (!code) errors.cardNumber = 'Enter a Visa or Mastercard number.';
    else if (!target.codes.includes(code)) errors.cardNumber = `${target.merchant.trading_name} does not accept this card yet.`;
    else if (digits.length !== 16) errors.cardNumber = 'Card numbers have 16 digits.';
    else if (!luhnValid(digits)) errors.cardNumber = 'That card number is not valid. Check the 16 digits.';
    const expiry = expiryProblem(input.expiry, at);
    if (expiry) errors.expiry = expiry;
    if (!/^\d{3}$/.test(input.cvv.trim())) errors.cvv = 'Enter the 3 digits on the back of the card.';
  }
  if (input.kind === 'bank' && !/^\d{10,16}$/.test(input.account.replace(/\D/g, ''))) errors.account = 'Enter your bank account number, 10 to 16 digits.';
  return errors;
}

export class CheckoutError extends Error {}

/** Creates the pending payment and, for mobile money, sends the approval prompt to the payer's phone. */
/** The same link or counter read again, so a change since the page opened (paused, expired) applies. */
function currentTarget(target: CheckoutTarget, at: Date): CheckoutTarget | null {
  if (target.linkId !== null) {
    const slug = get<{ slug: string }>('SELECT slug FROM payment_links WHERE id = ?', [target.linkId])?.slug;
    return slug ? checkoutForLink(slug, at) : null;
  }
  const code = get<{ qr_code: string }>('SELECT qr_code FROM counters WHERE id = ?', [target.counterId])?.qr_code;
  return code ? checkoutForCounter(code, target.mode === 'test', target.amount, target.saleToken) : null;
}

export function beginCheckout(opened: CheckoutTarget, input: CheckoutInput, at: Date = now()): TransactionRow {
  const target = currentTarget(opened, at);
  if (!target) throw new CheckoutError('This payment page is no longer available.');
  if (target.closed) throw new CheckoutError(target.closed);
  const errors = validateCheckout(target, input, at);
  const first = Object.values(errors)[0];
  if (first) throw new CheckoutError(first);
  const channel = channelFor(input) as ChannelCode;
  const amount = checkoutAmount(target, input) as number;
  const txn = startPayment(
    {
      merchantId: target.merchant.id,
      mode: target.mode,
      channel,
      amount,
      payerName: input.name.trim(),
      payerContact: rawContact(input),
      payerEmail: input.email.trim().toLowerCase() || null,
      source: target.kind === 'link' ? 'link' : 'qr',
      outletId: target.outletId,
      counterId: target.counterId,
      linkId: target.linkId,
      description: target.kind === 'link' ? target.title : null,
      saleToken: target.saleToken,
    },
    at,
  );
  if (input.kind === 'momo') sendApprovalPrompt(txn, normalisePhone(input.phone), target.merchant.trading_name, at);
  return txn;
}

/** The network's approval prompt on the payer's phone. In the demo it lands in the Demo inbox as an SMS. */
export function sendApprovalPrompt(txn: Pick<TransactionRow, 'channel' | 'amount' | 'reference' | 'merchant_id'>, phone: string, tradingName: string, at: Date): void {
  sendMessage(
    'sms',
    phone,
    `${NETWORK_NAME[txn.channel] ?? 'Mobile money'}: approve payment of ${cedis(txn.amount)} to ${tradingName}? Ref ${txn.reference}. Enter your PIN on the prompt to approve. Never share your PIN.`,
    { merchantId: txn.merchant_id, at: at.toISOString() },
  );
}

/** The partner's answer arrives: decides the outcome and records it. Safe to call twice. */
export function finishCheckout(reference: string, contact: string, at: Date = now()): TransactionRow {
  const txn = getTransactionByReference(reference);
  if (!txn) throw new CheckoutError('That payment was not found.');
  if (txn.status !== 'pending') return txn;
  const outcome = decideOutcome(txn.mode, getChannel(txn.channel), contact);
  return completePayment(reference, outcome, { at, rawContact: contact, notifyPayer: true });
}

const PAYER_MESSAGES: Record<string, string> = {
  [FAILURE_REASONS.timeout]: 'The prompt expired before the payment was approved.',
  [FAILURE_REASONS.pin]: 'The PIN entered was not correct.',
  [FAILURE_REASONS.funds]: 'There was not enough money in the wallet or account.',
  [FAILURE_REASONS.network]: 'The network had a problem with this payment. Please try again in a few minutes.',
  [FAILURE_REASONS.card]: 'Your bank declined the card. Try another card or mobile money.',
  [FAILURE_REASONS.other]: 'The payment partner declined the payment.',
};

/** The failure reason in words for the person paying, not the merchant. */
export function payerFailureMessage(reason: string | null): string {
  if (!reason) return PAYER_MESSAGES[FAILURE_REASONS.other];
  return PAYER_MESSAGES[reason] ?? reason;
}
