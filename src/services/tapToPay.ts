import { get, run, transaction } from '../db/core';
import type { ChannelCode, Mode, TransactionRow } from '../db/types';
import { now } from '../lib/clock';
import { hashPassword, newSalt, safeEqual, verifyPassword } from '../lib/crypto';
import { addMinutes, dayMonth } from '../lib/dates';
import { acceptedCodes } from './links';
import { AppError, canSeePayment, counterProblem } from './mobileApp';
import type { AppActor } from './mobileApp';
import { audit } from './notify';
import { newCounterCode } from './outlets';
import { access, outletScope } from './permissions';
import { TEST_INSTRUMENTS, cardScheme, completePayment, decideOutcome, getChannel, getTransactionByReference, startPayment } from './payments';

/**
 * Tap to Pay: the merchant's phone is the card machine. A phone is set up once
 * per person (checks, then a staff PIN), and every sale on it is tagged to that
 * person, their outlet and the phone's counter. The licensed PSP partner
 * processes the card; NkabomPay records the sale.
 */

/** Above this the customer enters their card PIN on the phone. Set by the PSP partner. */
export const CONTACTLESS_LIMIT = 100_000;
/** A phone left alone this long asks for the staff PIN again. */
export const LOCK_AFTER_MINUTES = 15;
export const MAX_PIN_TRIES = 5;
const CARD_CODES: readonly ChannelCode[] = ['card_visa', 'card_mastercard'];

export interface TapDevice {
  id: number;
  merchant_id: number;
  user_id: number;
  counter_id: number;
  device_key: string;
  label: string;
  status: 'active' | 'locked' | 'removed';
  failed_pins: number;
  enabled_at: string;
  unlocked_at: string | null;
  last_sale_at: string | null;
  counter_name: string;
  outlet_id: number;
  outlet_name: string;
}

type MerchantCards = { id: number; trading_name: string; live_at: string | null; approved_channels: string | null; requested_channels: string | null };

function merchantOf(actor: AppActor): MerchantCards {
  const merchant = actor.membership
    ? get<MerchantCards>('SELECT id, trading_name, live_at, approved_channels, requested_channels FROM merchants WHERE id = ?', [actor.membership.merchant_id])
    : undefined;
  if (!merchant) throw new AppError('That business was not found.');
  return merchant;
}

/** The card schemes this business may take in this mode. */
export function acceptedCards(actor: AppActor, mode: Mode): ChannelCode[] {
  return acceptedCodes(merchantOf(actor), mode).filter((c) => CARD_CODES.includes(c));
}

export interface TapCheck {
  key: 'nfc' | 'lock' | 'security' | 'cards' | 'pin';
  title: string;
  note: string;
  ok: boolean;
}

/** What the phone is checked for before it may take cards. The first three are simulated in the demo. */
export function tapChecks(actor: AppActor, mode: Mode, pinSet: boolean): TapCheck[] {
  const merchant = merchantOf(actor);
  const cards = acceptedCards(actor, mode).length > 0;
  const approvedOn = merchant.live_at ? `By the licensed PSP partner on ${dayMonth(merchant.live_at)}` : 'By the licensed PSP partner';
  return [
    { key: 'nfc', title: 'NFC (contactless) is on', note: 'Needed to read cards and phone wallets', ok: true },
    { key: 'lock', title: 'Screen lock is set', note: 'Protects payments if the phone is lost', ok: true },
    { key: 'security', title: 'Phone passed the security check', note: 'Not modified, and the app is up to date', ok: true },
    {
      key: 'cards',
      title: cards ? 'Card acceptance approved' : 'Card acceptance not approved yet',
      note: cards ? (mode === 'test' ? 'Test mode: every payment method is open' : approvedOn) : 'Ask NkabomPay Support to add card payments',
      ok: cards,
    },
    { key: 'pin', title: `Staff PIN set for ${actor.name}`, note: 'Each sale is tagged to the person who took it', ok: pinSet },
  ];
}

const SEQUENCES = '0123456789 9876543210';

/** Why a staff PIN would not do, or null when it is fine. */
export function pinProblem(pin: string): string | null {
  if (!/^\d{4}$/.test(pin)) return 'Choose 4 digits.';
  if (/^(\d)\1{3}$/.test(pin) || SEQUENCES.includes(pin)) return 'Choose a PIN that is harder to guess than 1111 or 1234.';
  return null;
}

const DEVICE_SQL = `SELECT d.id, d.merchant_id, d.user_id, d.counter_id, d.device_key, d.label, d.status, d.failed_pins, d.enabled_at, d.unlocked_at,
    d.last_sale_at, k.name AS counter_name, o.id AS outlet_id, o.name AS outlet_name
  FROM tap_devices d JOIN counters k ON k.id = d.counter_id JOIN outlets o ON o.id = k.outlet_id`;

/** This phone's Tap to Pay set-up for the signed-in person, or null when it has none. */
export function deviceFor(actor: AppActor, deviceKey: string): TapDevice | null {
  if (!actor.membership) return null;
  return (
    get<TapDevice>(`${DEVICE_SQL} WHERE d.device_key = ? AND d.user_id = ? AND d.merchant_id = ? AND d.status <> 'removed'`, [
      deviceKey,
      actor.userId,
      actor.membership.merchant_id,
    ]) ?? null
  );
}

/** Who else this phone is set up for. Setting it up for this person turns it off for them. */
export function phoneInUseBy(actor: AppActor, deviceKey: string): string | null {
  const other = get<{ first_name: string; last_name: string }>(
    "SELECT u.first_name, u.last_name FROM tap_devices d JOIN users u ON u.id = d.user_id WHERE d.device_key = ? AND d.status <> 'removed' AND d.user_id <> ?",
    [deviceKey, actor.userId],
  );
  return other ? `${other.first_name} ${other.last_name}` : null;
}

export function needsUnlock(device: Pick<TapDevice, 'status' | 'unlocked_at'>, at: Date = now()): boolean {
  return device.status === 'active' && (!device.unlocked_at || device.unlocked_at < addMinutes(at, -LOCK_AFTER_MINUTES).toISOString());
}

/** A counter name at the outlet no other counter has: the first name, else the full name, else with the person's number. */
function freeCounterName(outletId: number, actor: AppActor): string {
  const names = [`${actor.name.split(' ')[0]}'s phone · Tap to Pay`, `${actor.name}'s phone · Tap to Pay`, `${actor.name}'s phone ${actor.userId} · Tap to Pay`];
  return names.find((n) => !get('SELECT 1 FROM counters WHERE outlet_id = ? AND name = ?', [outletId, n])) ?? names[2];
}

/**
 * The counter the phone's sales go to: the one this person's phone used at the outlet before, or a new
 * one named after them. Owners may instead pick up a Tap to Pay counter no one else's phone uses, such as "Owner phone".
 */
function tapCounterFor(outletId: number, actor: AppActor, at: Date): number {
  const own = get<{ id: number }>(
    `SELECT k.id FROM tap_devices d JOIN counters k ON k.id = d.counter_id
     WHERE d.user_id = ? AND k.outlet_id = ? AND k.method = 'tap_to_pay' AND k.status = 'active' ORDER BY d.id DESC LIMIT 1`,
    [actor.userId, outletId],
  );
  if (own) return own.id;
  if (actor.membership?.role === 'owner') {
    const free = get<{ id: number }>(
      `SELECT k.id FROM counters k WHERE k.outlet_id = ? AND k.method = 'tap_to_pay' AND k.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM tap_devices d WHERE d.counter_id = k.id AND d.status <> 'removed' AND d.user_id <> ?)
       ORDER BY k.id LIMIT 1`,
      [outletId, actor.userId],
    );
    if (free) return free.id;
  }
  return run('INSERT INTO counters (outlet_id, name, method, qr_code, created_at) VALUES (?, ?, ?, ?, ?)', [
    outletId,
    freeCounterName(outletId, actor),
    'tap_to_pay',
    newCounterCode(),
    at.toISOString(),
  ]).lastId;
}

export interface SetUpInput {
  deviceKey: string;
  outletId: number;
  pin: string;
  /** The person's NkabomPay password. Without it, a phone locked after wrong PINs could simply be set up again. */
  password: string;
}

/** Turns Tap to Pay on for this person on this phone, after the checks pass, they confirm their password and choose a staff PIN. */
export async function setUpDevice(actor: AppActor, mode: Mode, input: SetUpInput, at: Date = now()): Promise<TapDevice> {
  const merchant = merchantOf(actor);
  if (access(actor.membership, 'take_payments', mode) === 'no') throw new AppError('Your role cannot take payments. Ask an Owner.');
  const scope = outletScope(actor.membership, 'take_payments', mode);
  if (scope !== null && scope !== input.outletId) throw new AppError('You can only take payments at your own outlet.');
  const outlet = get<{ id: number; name: string; status: string }>('SELECT id, name, status FROM outlets WHERE id = ? AND merchant_id = ?', [input.outletId, merchant.id]);
  if (!outlet || outlet.status === 'closed') throw new AppError('That outlet is not open.');
  if (acceptedCards(actor, mode).length === 0) throw new AppError('Card payments are not approved for this business yet.');
  const problem = pinProblem(input.pin);
  if (problem) throw new AppError(problem);
  if (!/^[a-z0-9]{16,64}$/i.test(input.deviceKey)) throw new AppError('This phone could not be identified. Reload the app and try again.');
  const account = get<{ password_hash: string; password_salt: string }>('SELECT password_hash, password_salt FROM users WHERE id = ?', [actor.userId]);
  if (!account || !(await verifyPassword(input.password, account.password_salt, account.password_hash))) {
    throw new AppError('That password is not right. Use the password you sign in to NkabomPay with.');
  }
  const salt = newSalt();
  const hash = await hashPassword(input.pin, salt);
  const label = `${actor.name.split(' ')[0]}'s phone`;
  return transaction(() => {
    run("UPDATE tap_devices SET status = 'removed' WHERE device_key = ? AND status <> 'removed'", [input.deviceKey]);
    const counterId = tapCounterFor(outlet.id, actor, at);
    run(
      `INSERT INTO tap_devices (merchant_id, user_id, counter_id, device_key, label, pin_hash, pin_salt, enabled_at, unlocked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [merchant.id, actor.userId, counterId, input.deviceKey, label, hash, salt, at.toISOString(), at.toISOString()],
    );
    audit(actor.name, 'Tap to Pay turned on', { merchantId: merchant.id, detail: `${label} at ${outlet.name}`, at: at.toISOString() });
    return deviceFor(actor, input.deviceKey) as TapDevice;
  });
}

export type UnlockResult = { ok: true } | { ok: false; triesLeft: number };

/** Checks the staff PIN. Five wrong PINs lock Tap to Pay on the phone until it is set up again. */
export async function unlockDevice(actor: AppActor, deviceKey: string, pin: string, at: Date = now()): Promise<UnlockResult> {
  const device = deviceFor(actor, deviceKey);
  if (!device || device.status !== 'active') throw new AppError('Tap to Pay is locked on this phone. Set it up again.');
  const secret = get<{ pin_hash: string; pin_salt: string }>('SELECT pin_hash, pin_salt FROM tap_devices WHERE id = ?', [device.id]);
  const ok = secret ? safeEqual(await hashPassword(pin, secret.pin_salt), secret.pin_hash) : false;
  if (ok) {
    run('UPDATE tap_devices SET failed_pins = 0, unlocked_at = ? WHERE id = ?', [at.toISOString(), device.id]);
    return { ok: true };
  }
  // Counted in one statement, so guesses sent at the same time cannot slip past the limit.
  run(`UPDATE tap_devices SET failed_pins = failed_pins + 1, status = CASE WHEN failed_pins + 1 >= ? THEN 'locked' ELSE status END WHERE id = ?`, [
    MAX_PIN_TRIES,
    device.id,
  ]);
  const failed = get<{ failed_pins: number }>('SELECT failed_pins FROM tap_devices WHERE id = ?', [device.id])?.failed_pins ?? MAX_PIN_TRIES;
  const locked = failed >= MAX_PIN_TRIES;
  if (locked) audit(actor.name, 'Tap to Pay locked after wrong PINs', { merchantId: device.merchant_id, detail: device.label, at: at.toISOString() });
  return { ok: false, triesLeft: Math.max(0, MAX_PIN_TRIES - failed) };
}

export function turnOffDevice(actor: AppActor, deviceKey: string, at: Date = now()): void {
  const device = deviceFor(actor, deviceKey);
  if (!device) return;
  run("UPDATE tap_devices SET status = 'removed' WHERE id = ?", [device.id]);
  audit(actor.name, 'Tap to Pay turned off', { merchantId: device.merchant_id, detail: `${device.label} at ${device.outlet_name}`, at: at.toISOString() });
}

/** The card the demo "taps": the approving test card in test mode, otherwise one of a few regular customers' cards. */
export interface TapCard {
  holder: string;
  number: string;
}

function withCheckDigit(partial: string): string {
  let sum = 0;
  for (let i = 0; i < partial.length; i++) {
    let d = Number(partial[partial.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return `${partial}${(10 - (sum % 10)) % 10}`;
}

const REGULARS: readonly TapCard[] = [
  { holder: 'Ama Owusu', number: withCheckDigit('412345678900921') },
  { holder: 'Nana Agyei', number: withCheckDigit('541275123444410') },
  { holder: 'Kofi Danso', number: withCheckDigit('400012345671187') },
  { holder: 'Akua Sarpong', number: withCheckDigit('522233344455503') },
  { holder: 'Yaw Boateng', number: withCheckDigit('476173000009042') },
];

export function demoCard(actor: AppActor, mode: Mode, roll: number = Math.random()): TapCard {
  if (mode === 'test') {
    const card = TEST_INSTRUMENTS.find((t) => t.kind === 'card' && t.outcome === 'approve');
    return { holder: 'Test card', number: card?.number ?? '4123450000000019' };
  }
  const accepted = acceptedCards(actor, mode);
  const usable = REGULARS.filter((c) => accepted.includes(cardScheme(c.number) as ChannelCode));
  const pool = usable.length ? usable : REGULARS;
  return pool[Math.min(pool.length - 1, Math.floor(roll * pool.length))];
}

function readyDevice(actor: AppActor, deviceKey: string, at: Date): TapDevice {
  const device = deviceFor(actor, deviceKey);
  if (!device) throw new AppError('Set up Tap to Pay on this phone first.');
  if (device.status !== 'active') throw new AppError('Tap to Pay is locked on this phone. Set it up again.');
  if (needsUnlock(device, at)) throw new AppError('Enter your staff PIN to keep taking payments.');
  return device;
}

export interface TapInput {
  amount: number;
  note: string;
  card: TapCard;
}

/** The card was read: records the pending sale. Above the contactless limit the customer's PIN comes next. */
export function startTap(actor: AppActor, mode: Mode, deviceKey: string, input: TapInput, at: Date = now()): { txn: TransactionRow; needsPin: boolean } {
  const device = readyDevice(actor, deviceKey, at);
  const problem = counterProblem(actor, mode, device.counter_id, input.amount);
  if (problem) throw new AppError(problem);
  const scheme = cardScheme(input.card.number);
  if (!scheme || !acceptedCards(actor, mode).includes(scheme)) {
    throw new AppError(`${merchantOf(actor).trading_name} does not accept this card yet. Try a QR code or a mobile money prompt.`);
  }
  if (input.note.trim().length > 80) throw new AppError('Keep the note under 80 characters.');
  const txn = startPayment(
    {
      merchantId: device.merchant_id,
      mode,
      channel: scheme,
      amount: input.amount,
      payerName: input.card.holder,
      payerContact: input.card.number,
      source: 'tap_to_pay',
      outletId: device.outlet_id,
      counterId: device.counter_id,
      description: input.note.trim() || null,
      takenBy: actor.userId,
    },
    at,
  );
  run('UPDATE tap_devices SET unlocked_at = ?, last_sale_at = ? WHERE id = ?', [at.toISOString(), at.toISOString(), device.id]);
  return { txn, needsPin: input.amount > CONTACTLESS_LIMIT };
}

function ownTap(actor: AppActor, reference: string, cardNumber: string): TransactionRow {
  const txn = getTransactionByReference(reference);
  const last4 = cardNumber.replace(/\D/g, '').slice(-4);
  if (!txn || txn.source !== 'tap_to_pay' || txn.taken_by !== actor.userId || !canSeePayment(actor, txn) || !txn.payer_contact.endsWith(last4)) {
    throw new AppError('That sale was not found.');
  }
  return txn;
}

/**
 * The card's bank answers. The PIN, when one was needed, goes to the bank with
 * the request and is never stored. Safe to call twice.
 */
export function finishTap(actor: AppActor, reference: string, cardNumber: string, pin: string | null, at: Date = now()): TransactionRow {
  const txn = ownTap(actor, reference, cardNumber);
  if (txn.status !== 'pending') return txn;
  if (txn.amount > CONTACTLESS_LIMIT && !/^\d{4}$/.test(pin ?? '')) throw new AppError('The customer needs to enter their 4-digit card PIN.');
  const outcome = decideOutcome(txn.mode, getChannel(txn.channel), cardNumber);
  return completePayment(reference, outcome, { at, rawContact: cardNumber });
}

export const CANCELLED_AT_COUNTER = 'Cancelled at the counter before the customer entered their PIN';

/** The customer walked away before entering their PIN. Nothing is charged. */
export function cancelTap(actor: AppActor, reference: string, cardNumber: string, at: Date = now()): TransactionRow {
  const txn = ownTap(actor, reference, cardNumber);
  if (txn.status !== 'pending') return txn;
  return completePayment(reference, 'decline', { at, reason: CANCELLED_AT_COUNTER });
}
