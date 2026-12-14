import type { Statement } from 'sql.js';
import { all, getDatabase, run } from '../core';
import type { ChannelCode, ChannelRow, Mode, TxnSource, TxnStatus } from '../types';
import { REF_ALPHABET } from '../../lib/crypto';
import { DAY, HOUR, MINUTE, addDays, iso, startOfDay } from '../../lib/dates';
import { feeFor } from '../../lib/money';
import { Random } from '../../lib/random';
import { FAILURE_REASONS, contactKey, maskContact } from '../../services/payments';
import { EMAIL_DOMAINS, FIRST_NAMES, MOMO_PREFIXES, SURNAMES } from './names';
import type { SeededMerchant, SeededOutlet } from './merchants';

export interface TxnSpec {
  merchantId: number;
  mode: Mode;
  outletId: number | null;
  counterId: number | null;
  linkId: number | null;
  customerId: number | null;
  channel: ChannelCode;
  source: TxnSource;
  payerName: string;
  payerContact: string;
  amount: number;
  status: TxnStatus;
  failureReason?: string | null;
  incidentId?: string | null;
  description?: string | null;
  createdAt: Date;
}

/** Fast bulk writer for seed transactions, using one prepared statement. */
export class TxnWriter {
  private stmt: Statement;
  private channels = new Map<ChannelCode, ChannelRow>();
  private refs = new Set<string>();

  constructor(private rnd: Random) {
    all<ChannelRow>('SELECT * FROM channels').forEach((c) => this.channels.set(c.code, c));
    all<{ reference: string }>('SELECT reference FROM transactions').forEach((r) => this.refs.add(r.reference));
    this.stmt = getDatabase().prepare(
      `INSERT INTO transactions (reference, merchant_id, mode, outlet_id, counter_id, link_id, customer_id, channel, source, payer_name,
         payer_contact, amount, fee, net, status, failure_reason, psp_reference, description, incident_id, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
  }

  private reference(at: Date): string {
    const prefix = `NKP-${String(at.getUTCDate()).padStart(2, '0')}${String(at.getUTCMonth() + 1).padStart(2, '0')}-`;
    let ref = prefix + this.rnd.string(5, REF_ALPHABET);
    while (this.refs.has(ref)) ref = prefix + this.rnd.string(5, REF_ALPHABET);
    this.refs.add(ref);
    return ref;
  }

  insert(spec: TxnSpec): string {
    const channel = this.channels.get(spec.channel) as ChannelRow;
    const charged = spec.status === 'successful' || spec.status === 'reversed';
    const fee = charged ? feeFor(spec.amount, channel.fee_bps, channel.fee_cap) : 0;
    const seconds = spec.status === 'failed' && spec.failureReason === FAILURE_REASONS.timeout ? 60 : channel.avg_seconds + this.rnd.int(-3, 9);
    const completed = spec.status === 'pending' ? null : iso(new Date(spec.createdAt.getTime() + Math.max(2, seconds) * 1000));
    const reference = this.reference(spec.createdAt);
    this.stmt.run([
      reference, spec.merchantId, spec.mode, spec.outletId, spec.counterId, spec.linkId, spec.customerId, spec.channel, spec.source,
      spec.payerName, spec.payerContact, spec.amount, fee, charged ? spec.amount - fee : 0, spec.status, spec.failureReason ?? null,
      charged ? `PSP-${this.rnd.string(11, '0123456789')}` : null, spec.description ?? null, spec.incidentId ?? null, iso(spec.createdAt), completed,
    ]);
    return reference;
  }

  close(): void {
    this.stmt.free();
  }
}

export type Window = 'regular' | 'new' | 'lapsed' | 'explicit';

export interface FixedCustomer {
  name: string;
  channel: ChannelCode;
  contact: string;
  email: string | null;
  outlet: string;
  window: Window;
}

interface PoolCustomer {
  id: number;
  name: string;
  channel: ChannelCode;
  masked: string;
  outlet: SeededOutlet;
  from: number;
  to: number;
  window: Window;
}

export interface ActivityProfile {
  merchant: SeededMerchant;
  days: number;
  perDay: number;
  customers: number;
  mix: [ChannelCode, number][];
  tickets: Record<'momo' | 'card' | 'bank', [number, number]>;
  hours: [number, number][];
  fixed?: FixedCustomer[];
  /** Room for hand-placed payments today: the last `minutes` before `at` stay empty, and at least `amount` (pesewas) of successful volume is left out. */
  reserved?: { minutes: number; amount: number };
}

export const FOOD_HOURS: [number, number][] = [
  [7, 1], [8, 2], [9, 3], [10, 4], [11, 6], [12, 10], [13, 10], [14, 6], [15, 4], [16, 4], [17, 5], [18, 8], [19, 9], [20, 7], [21, 3],
];
export const RETAIL_HOURS: [number, number][] = [
  [8, 2], [9, 4], [10, 6], [11, 7], [12, 7], [13, 7], [14, 7], [15, 7], [16, 7], [17, 6], [18, 4], [19, 2],
];
const WEEKDAY_FACTOR = [0.7, 0.85, 0.9, 0.95, 1, 1.25, 1.35];

function randomContact(rnd: Random, channel: ChannelCode): string {
  if (channel === 'momo_mtn' || channel === 'momo_telecel' || channel === 'momo_at') {
    return rnd.pick(MOMO_PREFIXES[channel]) + rnd.string(7, '0123456789');
  }
  if (channel === 'card_visa') return `4${rnd.string(15, '0123456789')}`;
  if (channel === 'card_mastercard') return `5${rnd.pick(['1', '2', '3', '4', '5'])}${rnd.string(14, '0123456789')}`;
  return rnd.string(10, '0123456789');
}

function pickOutlet(rnd: Random, outlets: SeededOutlet[]): SeededOutlet {
  return rnd.weighted(outlets.map((o) => [o, o.weight] as const));
}

function buildPool(rnd: Random, profile: ActivityProfile, at: Date): PoolCustomer[] {
  const last = profile.days - 1;
  const outletByName = new Map(profile.merchant.outlets.map((o) => [o.name, o]));
  const specs: (FixedCustomer & { from: number; to: number })[] = (profile.fixed ?? []).map((f) => ({
    ...f,
    from: f.window === 'new' ? last - 9 : 0,
    to: f.window === 'lapsed' ? rnd.int(4, 12) : last,
  }));
  while (specs.length < profile.customers) {
    const channel = rnd.weighted(profile.mix);
    const first = rnd.pick(FIRST_NAMES);
    const surname = rnd.pick(SURNAMES);
    const kind = rnd.weighted([['regular', 70], ['lapsed', 15], ['new', 15]] as const);
    specs.push({
      name: `${first} ${surname}`,
      channel,
      contact: randomContact(rnd, channel),
      email: rnd.chance(0.4) ? `${first}.${surname}`.toLowerCase() + `@${rnd.pick(EMAIL_DOMAINS)}` : null,
      outlet: pickOutlet(rnd, profile.merchant.outlets).name,
      window: kind,
      from: kind === 'new' ? rnd.int(last - 24, last) : 0,
      to: kind === 'lapsed' ? rnd.int(2, 18) : last,
    });
  }
  return specs.map((s) => {
    const masked = maskContact(s.channel, s.contact);
    const outlet = outletByName.get(s.outlet) ?? profile.merchant.outlets[0];
    const id = run(
      `INSERT INTO customers (merchant_id, name, contact_key, contact_masked, email, preferred_channel, home_outlet_id, first_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [profile.merchant.id, s.name, contactKey(s.channel, s.contact), masked, s.email, s.channel, outlet.id, iso(at)],
    ).lastId;
    return { id, name: s.name, channel: s.channel, masked, outlet, from: s.from, to: s.to, window: s.window };
  });
}

function pickCustomer(rnd: Random, pool: PoolCustomer[], day: number): PoolCustomer {
  for (let attempt = 0; attempt < 8; attempt++) {
    const c = pool[rnd.skewedIndex(pool.length)];
    if (c.window !== 'explicit' && day >= c.from && day <= c.to) return c;
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    const c = pool[rnd.int(0, pool.length - 1)];
    if (c.window !== 'explicit' && day >= c.from && day <= c.to) return c;
  }
  return pool.find((c) => c.window === 'regular') ?? pool[0];
}

const COMPATIBLE: Record<'momo' | 'card' | 'bank', string[]> = {
  momo: ['static_qr', 'qr_prompt', 'payment_link'],
  card: ['card_terminal', 'tap_to_pay', 'payment_link'],
  bank: ['payment_link'],
};

export function kindOf(channel: ChannelCode): 'momo' | 'card' | 'bank' {
  if (channel.startsWith('momo')) return 'momo';
  return channel.startsWith('card') ? 'card' : 'bank';
}

function sourceFor(rnd: Random, method: string | null): TxnSource {
  switch (method) {
    case 'static_qr': return 'qr';
    case 'qr_prompt': return rnd.chance(0.5) ? 'qr' : 'prompt';
    case 'card_terminal': return 'card_terminal';
    case 'tap_to_pay': return 'tap_to_pay';
    default: return 'link';
  }
}

function amountFor(rnd: Random, range: [number, number]): number {
  const cedisValue = range[0] + (range[1] - range[0]) * Math.pow(rnd.next(), 2.4);
  return Math.max(100, Math.round(cedisValue * 2) * 50);
}

function failureFor(rnd: Random, kind: 'momo' | 'card' | 'bank', degraded: boolean): string {
  if (degraded && rnd.chance(0.55)) return FAILURE_REASONS.network;
  if (kind === 'card') return rnd.weighted([[FAILURE_REASONS.card, 60], [FAILURE_REASONS.network, 20], [FAILURE_REASONS.other, 20]] as const);
  return rnd.weighted([
    [FAILURE_REASONS.timeout, 48], [FAILURE_REASONS.pin, 21], [FAILURE_REASONS.funds, 17], [FAILURE_REASONS.network, 11], [FAILURE_REASONS.other, 3],
  ] as const);
}

export interface IncidentWindow {
  id: string;
  channel: ChannelCode;
  from: Date;
}

/** Generates a merchant's payment history up to (but not including) the last three minutes. */
export function generateActivity(rnd: Random, writer: TxnWriter, profile: ActivityProfile, at: Date, incident: IncidentWindow | null): Map<string, number> {
  const pool = buildPool(rnd, profile, at);
  const channels = new Map(all<ChannelRow>('SELECT * FROM channels').map((c) => [c.code, c]));
  const today = startOfDay(at);
  const cutoff = at.getTime() - 3 * MINUTE;
  for (let day = 0; day < profile.days; day++) {
    const date = addDays(today, day - (profile.days - 1));
    const growth = 0.85 + 0.15 * (day / profile.days);
    const count = Math.round(profile.perDay * WEEKDAY_FACTOR[date.getUTCDay()] * growth * (0.9 + rnd.next() * 0.2));
    const specs: TxnSpec[] = [];
    for (let i = 0; i < count; i++) {
      const hour = rnd.weighted(profile.hours);
      const createdAt = new Date(date.getTime() + hour * HOUR + rnd.int(0, 59) * MINUTE + rnd.int(0, 59) * 1000);
      if (createdAt.getTime() > cutoff) continue;
      const customer = pickCustomer(rnd, pool, day);
      const kind = kindOf(customer.channel);
      const outlet = rnd.chance(0.75) ? customer.outlet : pickOutlet(rnd, profile.merchant.outlets);
      const counters = outlet.counters.filter((c) => COMPATIBLE[kind].includes(c.method));
      const counter = counters.length ? rnd.pick(counters) : null;
      const source = kind === 'bank' ? 'link' : sourceFor(rnd, counter?.method ?? null);
      const activeLinks = profile.merchant.links.filter((l) => l.weight > 0);
      const link = source === 'link' && activeLinks.length ? rnd.weighted(activeLinks.map((l) => [l, l.weight] as const)) : null;
      const amount = link?.amount ?? amountFor(rnd, profile.tickets[kind]);
      const channel = channels.get(customer.channel) as ChannelRow;
      const degraded = incident !== null && incident.channel === customer.channel && createdAt >= incident.from;
      const successRate = degraded ? 0.862 : channel.base_success_rate - 0.012;
      let status: TxnStatus = rnd.chance(successRate) ? 'successful' : 'failed';
      if (status === 'successful' && rnd.chance(0.0025)) status = 'reversed';
      specs.push({
        merchantId: profile.merchant.id,
        mode: 'live',
        outletId: outlet.id,
        counterId: counter?.id ?? null,
        linkId: link?.id ?? null,
        customerId: customer.id,
        channel: customer.channel,
        source,
        payerName: customer.name,
        payerContact: customer.masked,
        amount,
        status,
        failureReason: status === 'failed' ? failureFor(rnd, kind, degraded) : null,
        incidentId: status === 'failed' && degraded ? incident?.id ?? null : null,
        createdAt,
      });
    }
    const isToday = day === profile.days - 1;
    const kept = isToday && profile.reserved ? leaveRoomFor(specs, profile.reserved.amount, new Date(at.getTime() - profile.reserved.minutes * MINUTE)) : specs;
    kept.forEach((spec) => writer.insert(spec));
  }
  // Generated customers can share a name with a fixed regular. The fixed ones
  // come first in the pool, so keep the first match for each name.
  const byName = new Map<string, number>();
  for (const c of pool) if (!byName.has(c.name)) byName.set(c.name, c.id);
  return byName;
}

/**
 * Drops today's most recent payments so hand-placed ones replace them instead of adding to them:
 * everything after `since`, then more until `amount` of successful volume is freed.
 */
function leaveRoomFor(specs: TxnSpec[], amount: number, since: Date): TxnSpec[] {
  const dropped = new Set<TxnSpec>();
  let freed = 0;
  for (const spec of [...specs].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())) {
    if (freed >= amount && spec.createdAt < since) break;
    dropped.add(spec);
    if (spec.status === 'successful') freed += spec.amount;
  }
  return specs.filter((spec) => !dropped.has(spec));
}

/** Sets each customer's first-seen date from their history and drops customers who never paid. */
export function finaliseCustomers(rnd: Random): void {
  run('DELETE FROM customers WHERE id NOT IN (SELECT DISTINCT customer_id FROM transactions WHERE customer_id IS NOT NULL)');
  run('UPDATE customers SET first_seen_at = (SELECT MIN(created_at) FROM transactions t WHERE t.customer_id = customers.id)');
  const regulars = all<{ id: number; first_seen_at: string; merchant_live: string }>(
    `SELECT c.id, c.first_seen_at, m.live_at AS merchant_live FROM customers c JOIN merchants m ON m.id = c.merchant_id
     WHERE c.first_seen_at < (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MIN(created_at), '+10 days') FROM transactions t WHERE t.merchant_id = c.merchant_id)`,
  );
  const stmt = getDatabase().prepare('UPDATE customers SET first_seen_at = ? WHERE id = ?');
  for (const r of regulars) {
    const earliest = new Date(r.merchant_live).getTime();
    const shifted = new Date(r.first_seen_at).getTime() - rnd.int(5, 420) * DAY;
    stmt.run([iso(new Date(Math.max(earliest, shifted))), r.id]);
  }
  stmt.free();
}
