import { DATABASE_MAX_AGE_MS, all, get, getMeta, run, scalar, setMeta, transaction } from '../db/core';
import type { ChannelCode, ChannelRow, TxnSource } from '../db/types';
import { FIRST_NAMES, MOMO_PREFIXES, SURNAMES } from '../db/seed/names';
import { HOUR, MINUTE, iso } from '../lib/dates';
import { completePayment, decideOutcome, getChannel, transactionReference, upsertCustomer } from './payments';

/**
 * Keeps the demo alive: while someone has the app open, live merchants keep
 * receiving customer payments at a realistic pace for the time of day.
 */

interface TrafficProfile {
  perDay: number;
  hours: 'food' | 'retail';
  tickets: Record<'momo' | 'card' | 'bank', [number, number]>;
}

const FOOD: [number, number][] = [
  [7, 1], [8, 2], [9, 3], [10, 4], [11, 6], [12, 10], [13, 10], [14, 6], [15, 4], [16, 4], [17, 5], [18, 8], [19, 9], [20, 7], [21, 3],
];
const RETAIL: [number, number][] = [
  [8, 2], [9, 4], [10, 6], [11, 7], [12, 7], [13, 7], [14, 7], [15, 7], [16, 7], [17, 6], [18, 4], [19, 2],
];

const PROFILES: Record<number, TrafficProfile> = {
  10482: { perDay: 160, hours: 'food', tickets: { momo: [20, 450], card: [60, 1200], bank: [250, 2500] } },
  10311: { perDay: 45, hours: 'food', tickets: { momo: [30, 400], card: [80, 900], bank: [300, 2000] } },
  10377: { perDay: 25, hours: 'retail', tickets: { momo: [50, 3000], card: [200, 6000], bank: [800, 9000] } },
  10425: { perDay: 35, hours: 'food', tickets: { momo: [10, 150], card: [30, 300], bank: [100, 800] } },
};
const NEW_MERCHANT: TrafficProfile = { perDay: 14, hours: 'retail', tickets: { momo: [20, 600], card: [50, 1500], bank: [300, 3000] } };
/** Covers every hour the browser was closed, so today's totals never show a gap. */
const MAX_BACKFILL_MS = DATABASE_MAX_AGE_MS;
/** A merchant approved in the demo sees its first customers within a minute or so, whatever the hour. */
const LAUNCH_WINDOW_MS = 20 * MINUTE;
const LAUNCH_PER_HOUR = 90;
const STEP_MS = 5 * MINUTE;
const NEW_CUSTOMER_CHANCE = 0.18;
/** A merchant needs about this many customers before most payments come from returning ones. */
const FULL_CUSTOMER_BASE = 60;

function hourShare(hours: 'food' | 'retail', hour: number): number {
  const curve = hours === 'food' ? FOOD : RETAIL;
  const total = curve.reduce((sum, [, w]) => sum + w, 0);
  return (curve.find(([h]) => h === hour)?.[1] ?? 0) / total;
}

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

function amountFor(range: [number, number]): number {
  const value = range[0] + (range[1] - range[0]) * Math.pow(Math.random(), 2.4);
  return Math.max(100, Math.round(value * 2) * 50);
}

function kindOf(channel: ChannelCode): 'momo' | 'card' | 'bank' {
  if (channel.startsWith('momo')) return 'momo';
  return channel.startsWith('card') ? 'card' : 'bank';
}

function randomContact(channel: ChannelCode): string {
  const digits = (n: number): string => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
  if (channel === 'momo_mtn' || channel === 'momo_telecel' || channel === 'momo_at') return pick(MOMO_PREFIXES[channel]) + digits(7);
  if (channel === 'card_visa') return `4${digits(15)}`;
  if (channel === 'card_mastercard') return `54${digits(14)}`;
  return digits(10);
}

interface Payer {
  customerId: number;
  name: string;
  channel: ChannelCode;
  masked: string;
  outletId: number | null;
}

function choosePayer(merchantId: number, channels: ChannelCode[], at: Date): Payer {
  const known = scalar<number>('SELECT COUNT(*) FROM customers WHERE merchant_id = ?', [merchantId], 0);
  const returning = Math.random() < (1 - NEW_CUSTOMER_CHANCE) * Math.min(1, known / FULL_CUSTOMER_BASE);
  const existing = returning
    ? get<{ id: number; name: string; preferred_channel: ChannelCode; contact_masked: string; home_outlet_id: number | null }>(
        'SELECT id, name, preferred_channel, contact_masked, home_outlet_id FROM customers WHERE merchant_id = ? ORDER BY random() LIMIT 1',
        [merchantId],
      )
    : undefined;
  if (existing && channels.includes(existing.preferred_channel)) {
    return { customerId: existing.id, name: existing.name, channel: existing.preferred_channel, masked: existing.contact_masked, outletId: existing.home_outlet_id };
  }
  const momo = channels.filter((c) => c.startsWith('momo'));
  const channel = momo.length && Math.random() < 0.72 ? pick(momo) : pick(channels);
  const name = `${pick(FIRST_NAMES)} ${pick(SURNAMES)}`;
  const outlet = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND status = 'active' ORDER BY random() LIMIT 1", [merchantId]);
  const customerId = upsertCustomer({ merchantId, name, channel, contact: randomContact(channel), outletId: outlet?.id ?? null, at: iso(at) });
  const row = get<{ contact_masked: string }>('SELECT contact_masked FROM customers WHERE id = ?', [customerId]);
  return { customerId, name, channel, masked: row?.contact_masked ?? '', outletId: outlet?.id ?? null };
}

const COMPATIBLE: Record<'momo' | 'card' | 'bank', string[]> = {
  momo: ['static_qr', 'qr_prompt'],
  card: ['card_terminal', 'tap_to_pay'],
  bank: [],
};

function sourceFor(method: string | null): TxnSource {
  if (method === 'static_qr') return 'qr';
  if (method === 'qr_prompt') return Math.random() < 0.5 ? 'qr' : 'prompt';
  if (method === 'card_terminal') return 'card_terminal';
  if (method === 'tap_to_pay') return 'tap_to_pay';
  return 'link';
}

function simulatePayment(merchantId: number, profile: TrafficProfile, at: Date, channels: ChannelCode[]): void {
  const payer = choosePayer(merchantId, channels, at);
  const kind = kindOf(payer.channel);
  const counter = payer.outletId
    ? get<{ id: number; method: string }>(
        `SELECT id, method FROM counters WHERE outlet_id = ? AND status = 'active' AND method IN (${COMPATIBLE[kind].map(() => '?').join(',') || "''"}) ORDER BY random() LIMIT 1`,
        [payer.outletId, ...COMPATIBLE[kind]],
      )
    : undefined;
  const source = sourceFor(counter?.method ?? null);
  const reference = transactionReference(at);
  run(
    `INSERT INTO transactions (reference, merchant_id, mode, outlet_id, counter_id, customer_id, channel, source, payer_name, payer_contact, amount, status, created_at)
     VALUES (?, ?, 'live', ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [reference, merchantId, payer.outletId, counter?.id ?? null, payer.customerId, payer.channel, source, payer.name, payer.masked, amountFor(profile.tickets[kind]), iso(at)],
  );
  const channel: ChannelRow = getChannel(payer.channel);
  const outcome = decideOutcome('live', channel, payer.masked);
  const settledAt = new Date(at.getTime() + Math.max(3, channel.avg_seconds + Math.round(Math.random() * 8 - 3)) * 1000);
  completePayment(reference, outcome, { at: settledAt });
}

function enabledChannels(merchantId: number): ChannelCode[] {
  const row = get<{ approved_channels: string | null }>('SELECT approved_channels FROM merchants WHERE id = ?', [merchantId]);
  const list = (row?.approved_channels ?? '').split(',').filter(Boolean) as ChannelCode[];
  return list.length ? list : ['momo_mtn'];
}

/**
 * Adds the payments that "happened" since the last run, however long the browser was closed.
 * Each 5-minute slice draws a count from the merchant's hourly pattern.
 */
export function simulateTraffic(at: Date): number {
  const last = getMeta('simulated_until') ?? getMeta('seeded_at');
  const from = Math.max(last ? new Date(last).getTime() : at.getTime(), at.getTime() - MAX_BACKFILL_MS);
  if (at.getTime() - from < 20_000) return 0;
  const merchants = all<{ id: number; live_at: string | null }>("SELECT id, live_at FROM merchants WHERE status = 'live'");
  let created = 0;
  transaction(() => {
    for (const { id, live_at } of merchants) {
      const profile = PROFILES[id] ?? NEW_MERCHANT;
      const channels = enabledChannels(id);
      const launchEnds = live_at ? new Date(live_at).getTime() + LAUNCH_WINDOW_MS : 0;
      for (let t = from; t < at.getTime(); t += STEP_MS) {
        const span = Math.min(STEP_MS, at.getTime() - t);
        const when = new Date(t);
        const regular = profile.perDay * hourShare(profile.hours, when.getUTCHours()) * (span / HOUR);
        const expected = t < launchEnds ? Math.max(regular, LAUNCH_PER_HOUR * (span / HOUR)) : regular;
        const count = Math.floor(expected) + (Math.random() < expected % 1 ? 1 : 0);
        for (let i = 0; i < count; i++) {
          const moment = new Date(t + Math.random() * span);
          if (moment.getTime() > at.getTime() - 15_000) continue;
          simulatePayment(id, profile, moment, channels);
          created += 1;
        }
      }
    }
    setMeta('simulated_until', iso(at));
  });
  return created;
}
