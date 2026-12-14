import initSqlJs from 'sql.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { getMeta, scalar, setDatabase } from '../db/core';
import { createDemoDatabase } from '../db/seed/index';
import { HOUR } from '../lib/dates';
import { simulateTraffic } from './simulator';

const SEEDED = new Date('2026-12-14T10:42:00.000Z');
const RETURNED = new Date(SEEDED.getTime() + 10 * HOUR);

function livePaymentsBetween(from: Date, to: Date): number {
  return scalar<number>(
    "SELECT COUNT(*) FROM transactions WHERE merchant_id = 10482 AND mode = 'live' AND created_at > ? AND created_at <= ?",
    [from.toISOString(), to.toISOString()],
    0,
  );
}

beforeAll(async () => {
  const SQL = await initSqlJs();
  setDatabase(new SQL.Database());
  await createDemoDatabase(SEEDED);
}, 120_000);

describe('traffic simulator', () => {
  it('fills the whole gap when a visitor comes back hours later', () => {
    const created = simulateTraffic(RETURNED);

    expect(created).toBeGreaterThan(0);
    expect(livePaymentsBetween(SEEDED, new Date(SEEDED.getTime() + 4 * HOUR))).toBeGreaterThan(10);
    expect(livePaymentsBetween(new Date(RETURNED.getTime() - 4 * HOUR), RETURNED)).toBeGreaterThan(10);
    expect(new Date(getMeta('simulated_until') ?? '').getTime()).toBe(RETURNED.getTime());
  });

  it('never creates payments after the moment it runs', () => {
    expect(livePaymentsBetween(RETURNED, new Date(RETURNED.getTime() + 24 * HOUR))).toBe(0);
  });

  it('adds nothing when it ran a moment ago', () => {
    expect(simulateTraffic(new Date(RETURNED.getTime() + 5_000))).toBe(0);
  });

  it('catches up nearly three closed days fast enough to run while the page loads', () => {
    const started = Date.now();
    const created = simulateTraffic(new Date(RETURNED.getTime() + 70 * HOUR));

    expect(created).toBeGreaterThan(500);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
