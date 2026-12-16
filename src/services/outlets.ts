import { all, get, run, scalar, transaction } from '../db/core';
import type { CounterRow, MembershipRow, Mode, OutletRow } from '../db/types';
import { now } from '../lib/clock';
import { randomString } from '../lib/crypto';
import { DAY, iso, startOfDay } from '../lib/dates';
import { CASE_ROUTES, openCase } from './cases';
import { audit } from './notify';
import { access, outletScope } from './permissions';

/** Outlets and their counters: how each location is doing and how it takes payments. */

/** The busiest-hours chart runs from 07:00 to 21:00, one bar per hour. */
export const FIRST_HOUR = 7;
export const LAST_HOUR = 21;
const WINDOW_DAYS = 30;
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export const METHOD_LABEL: Record<CounterRow['method'], string> = {
  static_qr: 'Static QR',
  qr_prompt: 'Static QR + MoMo prompt',
  card_terminal: 'Card terminal (partner)',
  payment_link: 'Payment link',
  tap_to_pay: 'Tap to Pay',
};

/** Counters a business can add itself. Card terminals come from the PSP partner. */
export const NEW_COUNTER_METHODS: readonly CounterRow['method'][] = ['qr_prompt', 'static_qr', 'payment_link'];

export const OUTLET_STATUS_LABEL: Record<OutletRow['status'], string> = { active: 'Active', setup_review: 'Setup review', closed: 'Closed' };

export class OutletError extends Error {}

/** "Lagos Avenue, East Legon, Accra": adds the city unless the address already ends with it. */
export function fullAddress(address: string, city: string): string {
  return address.trim().toLowerCase().endsWith(city.trim().toLowerCase()) ? address.trim() : `${address.trim()}, ${city.trim()}`;
}

export interface OutletActor {
  userId: number;
  name: string;
  membership: Pick<MembershipRow, 'role' | 'outlet_id' | 'merchant_id'> | null;
}

export interface OutletAccess {
  /** Outlet figures are payment data, so they follow "View transactions". */
  canView: boolean;
  /** Outlet managers see only their own outlet. */
  outletId: number | null;
  canAddOutlet: boolean;
  canAddCounter: boolean;
}

export function outletAccess(membership: Pick<MembershipRow, 'role' | 'outlet_id'> | null, mode: Mode): OutletAccess {
  return {
    canView: access(membership, 'view_transactions', mode) !== 'no',
    outletId: outletScope(membership, 'view_transactions', mode),
    canAddOutlet: membership?.role === 'owner',
    canAddCounter: access(membership, 'create_links', mode) !== 'no',
  };
}

export interface OutletCard {
  id: number;
  name: string;
  address: string;
  city: string;
  status: OutletRow['status'];
  manager_name: string | null;
  counters: number;
  today: number;
  last30: number;
  /** Average successful payment over the last 30 days, or null without payments. */
  average: number | null;
  /** Successful share of decided payments over the last 30 days. */
  successRate: number | null;
  /** Amount collected in each hour from FIRST_HOUR to LAST_HOUR over the last 30 days. */
  hours: number[];
}

function outletFilter(outletId: number | null): string {
  return outletId !== null ? 'AND o.id = ?' : '';
}

function withOutlet(params: (string | number)[], outletId: number | null): (string | number)[] {
  return outletId !== null ? [...params, outletId] : params;
}

export function outletCards(merchantId: number, mode: Mode, outletId: number | null, at: Date = now()): OutletCard[] {
  const since = iso(new Date(at.getTime() - WINDOW_DAYS * DAY));
  const rows = all<Omit<OutletCard, 'average' | 'successRate' | 'hours'> & { ok: number; decided: number }>(
    `SELECT o.id, o.name, o.address, o.city, o.status, o.manager_name,
       (SELECT COUNT(*) FROM counters k WHERE k.outlet_id = o.id AND k.status = 'active') AS counters,
       COALESCE(SUM(CASE WHEN t.status = 'successful' AND t.created_at >= ? THEN t.amount END), 0) AS today,
       COALESCE(SUM(CASE WHEN t.status = 'successful' THEN t.amount END), 0) AS last30,
       COALESCE(SUM(t.status = 'successful'), 0) AS ok,
       COALESCE(SUM(t.status <> 'pending'), 0) AS decided
     FROM outlets o
     LEFT JOIN transactions t ON t.outlet_id = o.id AND t.mode = ? AND t.created_at >= ?
     WHERE o.merchant_id = ? AND o.status <> 'closed' ${outletFilter(outletId)}
     GROUP BY o.id ORDER BY o.id`,
    withOutlet([iso(startOfDay(at)), mode, since, merchantId], outletId),
  );
  const hourly = all<{ outlet_id: number; hour: number; amount: number }>(
    `SELECT t.outlet_id, CAST(substr(t.created_at, 12, 2) AS INTEGER) AS hour, SUM(t.amount) AS amount
     FROM transactions t JOIN outlets o ON o.id = t.outlet_id
     WHERE o.merchant_id = ? AND t.mode = ? AND t.status = 'successful' AND t.created_at >= ? ${outletFilter(outletId)}
     GROUP BY t.outlet_id, hour`,
    withOutlet([merchantId, mode, since], outletId),
  );
  return rows.map(({ ok, decided, ...row }) => {
    const hours = Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, i) =>
      hourly.find((h) => h.outlet_id === row.id && h.hour === FIRST_HOUR + i)?.amount ?? 0,
    );
    return { ...row, average: ok ? Math.round(row.last30 / ok) : null, successRate: decided ? ok / decided : null, hours };
  });
}

export interface OutletHeadline {
  outlets: number;
  counters: number;
  staff: number;
}

/** "3 outlets · 7 counters · 7 staff with dashboard access". */
export function outletHeadline(merchantId: number, outletId: number | null): OutletHeadline {
  const filter = outletFilter(outletId);
  return {
    outlets: scalar<number>(`SELECT COUNT(*) FROM outlets o WHERE o.merchant_id = ? AND o.status <> 'closed' ${filter}`, withOutlet([merchantId], outletId), 0),
    counters: scalar<number>(
      `SELECT COUNT(*) FROM counters k JOIN outlets o ON o.id = k.outlet_id WHERE o.merchant_id = ? AND o.status <> 'closed' AND k.status = 'active' ${filter}`,
      withOutlet([merchantId], outletId),
      0,
    ),
    staff: scalar<number>(
      `SELECT COUNT(*) FROM memberships m WHERE m.merchant_id = ? AND m.status = 'active' ${outletId !== null ? 'AND m.outlet_id = ?' : ''}`,
      withOutlet([merchantId], outletId),
      0,
    ),
  };
}

export interface CounterListItem {
  id: number;
  name: string;
  method: CounterRow['method'];
  outlet_id: number;
  outlet: string;
  today: number;
  last_payment_at: string | null;
}

export function counterList(merchantId: number, mode: Mode, outletId: number | null, at: Date = now()): CounterListItem[] {
  return all<CounterListItem>(
    `SELECT k.id, k.name, k.method, o.id AS outlet_id, o.name AS outlet,
       (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t WHERE t.counter_id = k.id AND t.mode = ? AND t.status = 'successful' AND t.created_at >= ?) AS today,
       (SELECT MAX(t.created_at) FROM transactions t WHERE t.counter_id = k.id AND t.mode = ? AND t.status = 'successful') AS last_payment_at
     FROM counters k JOIN outlets o ON o.id = k.outlet_id
     WHERE o.merchant_id = ? AND o.status <> 'closed' AND k.status = 'active' ${outletFilter(outletId)}
     ORDER BY o.id, k.id`,
    withOutlet([mode, iso(startOfDay(at)), mode, merchantId], outletId),
  );
}

/* ------------------------------------------------------------------------ */
/* Adding outlets and counters                                              */
/* ------------------------------------------------------------------------ */

export interface NewOutlet {
  merchantId: number;
  name: string;
  address: string;
  city: string;
  manager: string;
}

export function outletErrors(input: NewOutlet): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = input.name.trim();
  if (name.length < 2) errors.name = 'Give the outlet a name, such as the area it is in.';
  else if (name.length > 60) errors.name = 'Keep the name under 60 characters.';
  else if (get("SELECT 1 FROM outlets WHERE merchant_id = ? AND status <> 'closed' AND name = ? COLLATE NOCASE", [input.merchantId, name])) {
    errors.name = 'You already have an outlet with this name.';
  }
  if (input.address.trim().length < 5) errors.address = 'Enter the street address customers would use.';
  else if (input.address.trim().length > 120) errors.address = 'Keep the address under 120 characters.';
  if (input.city.trim().length < 2) errors.city = 'Enter the town or city.';
  else if (input.city.trim().length > 40) errors.city = 'Keep the city under 40 characters.';
  if (input.manager.trim().length > 60) errors.manager = 'Keep the name under 60 characters.';
  return errors;
}

/**
 * Adds an outlet for NkabomPay onboarding to review, with a case so the review
 * is tracked like any other request. Only owners add outlets.
 */
export function addOutlet(input: NewOutlet, actor: OutletActor, at: Date = now()): { outletId: number; caseReference: string } {
  if (actor.membership?.merchant_id !== input.merchantId || actor.membership.role !== 'owner') throw new OutletError('Only an owner can add an outlet.');
  const first = Object.values(outletErrors(input))[0];
  if (first) throw new OutletError(first);
  const name = input.name.trim();
  const address = fullAddress(input.address, input.city);
  return transaction(() => {
    const outletId = run(
      "INSERT INTO outlets (merchant_id, name, address, city, manager_name, status, created_at) VALUES (?, ?, ?, ?, ?, 'setup_review', ?)",
      [input.merchantId, name, input.address.trim(), input.city.trim(), input.manager.trim() || null, at.toISOString()],
    ).lastId;
    const caseReference = openCase(
      {
        merchantId: input.merchantId,
        topic: 'account',
        subject: `Review new outlet: ${name}`,
        description: `Please review our new outlet ${name} at ${address}.${input.manager.trim() ? ` The manager is ${input.manager.trim()}.` : ''}`,
        raisedBy: actor.name,
        raisedByUser: actor.userId,
      },
      at,
    );
    audit(actor.name, 'Outlet added for review', { merchantId: input.merchantId, detail: `${name} · ${caseReference}`, at: at.toISOString() });
    return { outletId, caseReference };
  });
}

/** How long the outlet review usually takes, for the confirmation message. */
export const OUTLET_REVIEW_SLA = CASE_ROUTES.account.sla;

export interface NewCounter {
  merchantId: number;
  outletId: number;
  name: string;
  method: CounterRow['method'];
}

export function counterErrors(input: NewCounter, scopeOutlet: number | null): Record<string, string> {
  const errors: Record<string, string> = {};
  const outlet = get<{ id: number }>("SELECT id FROM outlets WHERE id = ? AND merchant_id = ? AND status <> 'closed'", [input.outletId, input.merchantId]);
  if (!outlet || (scopeOutlet !== null && scopeOutlet !== input.outletId)) errors.outlet = 'Choose one of your outlets.';
  const name = input.name.trim();
  if (name.length < 2) errors.name = 'Name the counter, such as "Counter 3" or "Drive-through".';
  else if (name.length > 40) errors.name = 'Keep the name under 40 characters.';
  else if (outlet && get("SELECT 1 FROM counters WHERE outlet_id = ? AND status = 'active' AND name = ? COLLATE NOCASE", [input.outletId, name])) {
    errors.name = 'This outlet already has a counter with that name.';
  }
  if (!NEW_COUNTER_METHODS.includes(input.method)) errors.method = 'Choose how customers pay at this counter.';
  return errors;
}

export function newCounterCode(): string {
  for (;;) {
    const code = `q${randomString(9, CODE_ALPHABET)}`;
    if (!get('SELECT 1 FROM counters WHERE qr_code = ?', [code])) return code;
  }
}

/** Adds a counter with its own QR code. Outlet managers add counters to their own outlet. */
export function addCounter(input: NewCounter, actor: OutletActor, mode: Mode, at: Date = now()): number {
  if (actor.membership?.merchant_id !== input.merchantId || access(actor.membership, 'create_links', mode) === 'no') {
    throw new OutletError('You cannot add counters.');
  }
  const first = Object.values(counterErrors(input, outletScope(actor.membership, 'create_links', mode)))[0];
  if (first) throw new OutletError(first);
  const name = input.name.trim();
  return transaction(() => {
    const id = run('INSERT INTO counters (outlet_id, name, method, qr_code, created_at) VALUES (?, ?, ?, ?, ?)', [
      input.outletId, name, input.method, newCounterCode(), at.toISOString(),
    ]).lastId;
    audit(actor.name, 'Counter added', { merchantId: input.merchantId, detail: `${name} · ${METHOD_LABEL[input.method]}`, at: at.toISOString() });
    return id;
  });
}
