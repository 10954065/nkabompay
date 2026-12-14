import { all, get, run } from '../db/core';
import type { ChannelCode, MembershipRow, Mode, Role, TxnSource, TxnStatus } from '../db/types';
import { now } from '../lib/clock';
import { DAY, addDays, iso, startOfDay } from '../lib/dates';
import { csvAmount, toCsv } from '../lib/files';
import { isValidEmail } from './auth';
import { audit } from './notify';
import { contactKey, isValidGhanaMobile, maskContact, networkForPhone, normalisePhone } from './payments';
import { NO_OUTLET, access, outletScope } from './permissions';

/**
 * Customers are built from payments: a payer becomes a customer the first time
 * they pay, recognised again by their phone number or card.
 */

export const NEW_DAYS = 30;
export const LAPSED_DAYS = 40;
export const REGULAR_MIN_PAYMENTS = 3;
export const CUSTOMER_PAGE_SIZE = 20;

export type Segment = 'regular' | 'new' | 'lapsed' | 'occasional' | 'not_paid';
export type SegmentFilter = 'all' | 'regular' | 'new' | 'lapsed';

export const SEGMENT_LABEL: Record<Segment, string> = {
  regular: 'Regular',
  new: 'New',
  lapsed: 'Lapsed',
  occasional: 'Occasional',
  not_paid: 'Not paid yet',
};
export const SEGMENT_TABS: { value: SegmentFilter; label: string; hint: string }[] = [
  { value: 'all', label: 'All', hint: 'Everyone who has paid' },
  { value: 'regular', label: 'Regular', hint: `${REGULAR_MIN_PAYMENTS} or more payments and paid in the last ${LAPSED_DAYS} days` },
  { value: 'new', label: 'New', hint: `First paid in the last ${NEW_DAYS} days` },
  { value: 'lapsed', label: 'Lapsed', hint: `No payment in the last ${LAPSED_DAYS} days` },
];

export interface CustomerSummary {
  id: number;
  name: string;
  contact_masked: string;
  contact_key: string;
  email: string | null;
  preferred_channel: ChannelCode | null;
  channel_label: string | null;
  outlet: string | null;
  note: string | null;
  payments: number;
  total: number;
  last_paid: string | null;
  first_paid: string;
  segment: Segment;
}

interface CustomerAgg extends Omit<CustomerSummary, 'segment'> {
  any_txn: number;
  home_outlet_id: number | null;
}

/** Who is changing customer records: they need the right to create payment links. */
export interface CustomerActor {
  name: string;
  membership: Pick<MembershipRow, 'role' | 'outlet_id'> | null;
}

function segmentOf(c: Pick<CustomerSummary, 'payments' | 'first_paid' | 'last_paid'>, at: Date): Segment {
  if (c.payments === 0 || !c.last_paid) return 'not_paid';
  if (c.first_paid >= iso(addDays(startOfDay(at), -NEW_DAYS))) return 'new';
  if (c.last_paid < iso(addDays(at, -LAPSED_DAYS))) return 'lapsed';
  return c.payments >= REGULAR_MIN_PAYMENTS ? 'regular' : 'occasional';
}

/**
 * Every customer of the business with their payment figures for one data mode.
 * Live mode also lists people added by hand who have not paid yet.
 * With an outlet, only payments at that outlet count, as outlet managers see it.
 */
export function allCustomers(merchantId: number, mode: Mode, at: Date = now(), outletId: number | null = null): CustomerSummary[] {
  const rows = all<CustomerAgg>(
    `SELECT c.id, c.name, c.contact_masked, c.contact_key, c.email, c.preferred_channel, ch.label AS channel_label, o.name AS outlet, c.note, c.home_outlet_id,
       COUNT(t.id) AS payments, COALESCE(SUM(t.amount), 0) AS total, MAX(t.created_at) AS last_paid,
       CASE WHEN ? = 'live' THEN c.first_seen_at ELSE COALESCE(MIN(t.created_at), c.first_seen_at) END AS first_paid,
       EXISTS (SELECT 1 FROM transactions x WHERE x.customer_id = c.id) AS any_txn
     FROM customers c
     LEFT JOIN transactions t ON t.customer_id = c.id AND t.mode = ? AND t.status = 'successful' AND (? IS NULL OR t.outlet_id = ?)
     LEFT JOIN channels ch ON ch.code = c.preferred_channel
     LEFT JOIN outlets o ON o.id = c.home_outlet_id
     WHERE c.merchant_id = ?
     GROUP BY c.id`,
    [mode, mode, outletId, outletId, merchantId],
  );
  const addedByHand = (r: CustomerAgg): boolean => mode === 'live' && !r.any_txn && (outletId === null || r.home_outlet_id === outletId);
  return rows
    .filter((r) => r.payments > 0 || addedByHand(r))
    .map(({ any_txn: _ignored, home_outlet_id: _home, ...r }) => ({ ...r, segment: segmentOf(r, at) }))
    .sort((a, b) => (b.last_paid ?? b.first_paid).localeCompare(a.last_paid ?? a.first_paid) || b.id - a.id);
}

/** True when the customer paid at the outlet, or was added there. Always true without an outlet. */
export function customerInScope(merchantId: number, customerId: number, outletId: number | null): boolean {
  return Boolean(
    get(
      `SELECT 1 FROM customers c WHERE c.id = ? AND c.merchant_id = ?
         AND (? IS NULL OR c.home_outlet_id = ? OR EXISTS (SELECT 1 FROM transactions t WHERE t.customer_id = c.id AND t.outlet_id = ?))`,
      [customerId, merchantId, outletId, outletId, outletId],
    ),
  );
}

export function matchesSegment(c: CustomerSummary, filter: SegmentFilter): boolean {
  if (filter === 'all') return true;
  return c.segment === filter;
}

/**
 * Matches a name, an email or the digits a person can see. Only Owners, who see
 * full phone numbers, can find someone by the whole number.
 */
export function matchesSearch(c: CustomerSummary, query: string, role: Role | null = null): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (c.name.toLowerCase().includes(q) || (c.email ?? '').toLowerCase().includes(q)) return true;
  const digits = q.replace(/\D/g, '');
  if (digits.length < 3) return false;
  if (role === 'owner' && c.contact_key.includes(digits.length >= 9 ? normalisePhone(digits) : digits)) return true;
  return c.contact_masked.replace(/\D/g, '').endsWith(digits.slice(-4));
}

export interface CustomerStats {
  /** Customers with at least one successful payment. */
  customers: number;
  newThisMonth: number;
  /** Change against the same days of last month, or null with nothing to compare. */
  newChange: number | null;
  /** Share of customers who paid in the last 30 days that paid 2 or more times. */
  returningShare: number | null;
  /** Average successful payment in the last 30 days. */
  averageSpend: number | null;
}

export function customerStats(merchantId: number, mode: Mode, list: readonly CustomerSummary[], at: Date = now(), outletId: number | null = null): CustomerStats {
  const monthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const lastMonthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, 1));
  const lastMonthSameDay = new Date(lastMonthStart.getTime() + (at.getTime() - monthStart.getTime()));
  const paid = list.filter((c) => c.payments > 0);
  const newThisMonth = paid.filter((c) => c.first_paid >= iso(monthStart)).length;
  const newLastMonth = paid.filter((c) => c.first_paid >= iso(lastMonthStart) && c.first_paid < iso(lastMonthSameDay)).length;
  const since = iso(new Date(at.getTime() - 30 * DAY));
  const recent = get<{ customers: number; repeat_customers: number; amount: number; payments: number }>(
    `SELECT COUNT(*) AS customers, COUNT(CASE WHEN n >= 2 THEN 1 END) AS repeat_customers, COALESCE(SUM(amount), 0) AS amount, COALESCE(SUM(n), 0) AS payments
     FROM (SELECT customer_id, COUNT(*) AS n, SUM(amount) AS amount FROM transactions
           WHERE merchant_id = ? AND mode = ? AND status = 'successful' AND created_at >= ? AND customer_id IS NOT NULL AND (? IS NULL OR outlet_id = ?)
           GROUP BY customer_id)`,
    [merchantId, mode, since, outletId, outletId],
  );
  return {
    customers: paid.length,
    newThisMonth,
    newChange: newLastMonth > 0 ? (newThisMonth - newLastMonth) / newLastMonth : null,
    returningShare: recent && recent.customers > 0 ? recent.repeat_customers / recent.customers : null,
    averageSpend: recent && recent.payments > 0 ? Math.round(recent.amount / recent.payments) : null,
  };
}

/** "024 412 7781" */
export function formatPhone(phone: string): string {
  const p = normalisePhone(phone);
  return p.length === 10 ? `${p.slice(0, 3)} ${p.slice(3, 6)} ${p.slice(6)}` : p;
}

/** Owners see full phone numbers; everyone else sees the masked version. */
export function contactFor(c: Pick<CustomerSummary, 'contact_key' | 'contact_masked'>, role: Role | null): string {
  if (role === 'owner' && c.contact_key.startsWith('tel:')) return formatPhone(c.contact_key.slice(4));
  return c.contact_masked;
}

export interface CustomerPayment {
  reference: string;
  amount: number;
  status: TxnStatus;
  source: TxnSource;
  channel_label: string;
  counter: string | null;
  link: string | null;
  created_at: string;
}

export interface CustomerProfile {
  favouriteOutlet: string | null;
  recent: CustomerPayment[];
}

export function customerProfile(merchantId: number, customerId: number, mode: Mode, outletId: number | null = null): CustomerProfile {
  const favourite = get<{ name: string }>(
    `SELECT o.name FROM transactions t JOIN outlets o ON o.id = t.outlet_id
     WHERE t.merchant_id = ? AND t.customer_id = ? AND t.mode = ? AND t.status = 'successful' AND (? IS NULL OR t.outlet_id = ?)
     GROUP BY o.id ORDER BY COUNT(*) DESC, MAX(t.created_at) DESC LIMIT 1`,
    [merchantId, customerId, mode, outletId, outletId],
  );
  const recent = all<CustomerPayment>(
    `SELECT t.reference, t.amount, t.status, t.source, c.label AS channel_label, k.name AS counter, l.name AS link, t.created_at
     FROM transactions t JOIN channels c ON c.code = t.channel LEFT JOIN counters k ON k.id = t.counter_id LEFT JOIN payment_links l ON l.id = t.link_id
     WHERE t.merchant_id = ? AND t.customer_id = ? AND t.mode = ? AND (? IS NULL OR t.outlet_id = ?) ORDER BY t.created_at DESC LIMIT 4`,
    [merchantId, customerId, mode, outletId, outletId],
  );
  return { favouriteOutlet: favourite?.name ?? null, recent };
}

/** "MoMo · Counter 2" or "Payment link · Office lunch". */
export function paymentPlace(p: Pick<CustomerPayment, 'channel_label' | 'counter' | 'link' | 'source'>): string {
  const kind = p.channel_label.split(' · ')[0];
  if (p.link) return `${kind} · ${p.link}`;
  if (p.counter) return `${kind} · ${p.counter.split(' · ')[0]}`;
  return p.source === 'api' ? `${kind} · Website` : kind;
}

export class CustomerError extends Error {}

export interface NewCustomer {
  name: string;
  phone: string;
  email: string;
}

export function validateCustomer(input: NewCustomer): Record<string, string> {
  const errors: Record<string, string> = {};
  if (input.name.trim().length < 2) errors.name = "Enter the customer's name.";
  if (!input.phone.trim() && !input.email.trim()) errors.phone = 'Enter a mobile money number or an email address.';
  if (input.phone.trim() && !isValidGhanaMobile(input.phone)) errors.phone = 'Enter a Ghana mobile number, like 024 412 7781.';
  if (input.email.trim() && !isValidEmail(input.email.trim())) errors.email = 'Enter a valid email address.';
  return errors;
}

/** The outlet this person works within, or null for every outlet. Throws when they may not change customers. */
function manageScope(actor: CustomerActor): number | null {
  if (access(actor.membership, 'create_links') === 'no') throw new CustomerError('Your role cannot change customer details.');
  const scope = outletScope(actor.membership, 'create_links');
  if (scope === NO_OUTLET) throw new CustomerError('Your account is not linked to an outlet yet. Ask an Owner.');
  return scope;
}

/** Saves someone who has not paid yet, so a payment link can be sent to them. Returns the customer id. */
export function addCustomer(merchantId: number, input: NewCustomer, actor: CustomerActor, at: Date = now()): number {
  const outletId = manageScope(actor);
  const errors = validateCustomer(input);
  const first = Object.values(errors)[0];
  if (first) throw new CustomerError(first);
  const email = input.email.trim().toLowerCase() || null;
  const phone = input.phone.trim() ? normalisePhone(input.phone) : null;
  const channel = phone ? networkForPhone(phone) : null;
  const key = phone && channel ? contactKey(channel, phone) : `email:${email}`;
  if (get('SELECT 1 FROM customers WHERE merchant_id = ? AND contact_key = ?', [merchantId, key])) {
    throw new CustomerError('A customer with these details is already saved.');
  }
  const id = run(
    `INSERT INTO customers (merchant_id, name, contact_key, contact_masked, email, preferred_channel, home_outlet_id, first_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [merchantId, input.name.trim(), key, phone && channel ? maskContact(channel, phone) : (email as string), email, channel, outletId, at.toISOString()],
  ).lastId;
  audit(actor.name, 'Customer added', { merchantId, detail: input.name.trim(), at: at.toISOString() });
  return id;
}

export const NOTE_MAX = 500;

export function saveCustomerNote(merchantId: number, customerId: number, note: string, actor: CustomerActor): void {
  if (!customerInScope(merchantId, customerId, manageScope(actor))) throw new CustomerError('That customer was not found.');
  const text = note.trim().slice(0, NOTE_MAX);
  run('UPDATE customers SET note = ? WHERE id = ? AND merchant_id = ?', [text || null, customerId, merchantId]);
}

export function customersCsv(list: readonly CustomerSummary[], role: Role | null): string {
  const header = ['Name', 'Contact', 'Email', 'Usually pays by', 'Outlet', 'Payments', 'Total spent (GHS)', 'First paid', 'Last paid', 'Segment', 'Note'];
  return toCsv(
    header,
    list.map((c) => [
      c.name, contactFor(c, role), c.email, c.channel_label, c.outlet, c.payments, csvAmount(c.total), c.first_paid.slice(0, 10),
      c.last_paid ? c.last_paid.slice(0, 10) : '', SEGMENT_LABEL[c.segment], c.note,
    ]),
  );
}
