import initSqlJs from 'sql.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { all, get, getDatabase, scalar, setDatabase } from '../core';
import { dayKey, payoutDayFor } from '../../lib/dates';
import { verifyPassword } from '../../lib/crypto';
import { DEMO_PASSWORD } from '../../services/auth';
import { DEMO_ACCOUNTS, createDemoDatabase } from './index';

const AT = new Date('2026-12-14T10:42:00.000Z');
let seedMs = 0;

beforeAll(async () => {
  const SQL = await initSqlJs();
  setDatabase(new SQL.Database());
  const started = Date.now();
  await createDemoDatabase(AT);
  seedMs = Date.now() - started;
}, 120_000);

describe('demo seed', () => {
  it('finishes quickly enough to run on first visit', () => {
    expect(seedMs).toBeLessThan(20_000);
  });

  it('passes the foreign key check', () => {
    const rows = getDatabase().exec('PRAGMA foreign_key_check');
    expect(rows).toEqual([]);
  });

  it('creates two months of live payments for the demo merchant', () => {
    const count = scalar<number>("SELECT COUNT(*) FROM transactions WHERE merchant_id = 10482 AND mode = 'live'", [], 0);
    expect(count).toBeGreaterThan(7000);
    const test = scalar<number>("SELECT COUNT(*) FROM transactions WHERE merchant_id = 10482 AND mode = 'test'", [], 0);
    expect(test).toBeGreaterThan(20);
  });

  it('charges fees only on completed money and keeps net equal to amount minus fee', () => {
    const bad = scalar<number>(
      `SELECT COUNT(*) FROM transactions WHERE
         (status IN ('successful', 'reversed') AND net <> amount - fee) OR (status IN ('failed', 'pending') AND (fee <> 0 OR net <> 0))`,
      [],
      -1,
    );
    expect(bad).toBe(0);
  });

  it('never creates payments in the future', () => {
    const future = scalar<number>('SELECT COUNT(*) FROM transactions WHERE created_at > ?', [AT.toISOString()], -1);
    expect(future).toBe(0);
  });

  it('puts every due successful payment into exactly one settlement batch', () => {
    const today = dayKey(AT);
    const unsettled = all<{ day: string }>(
      "SELECT substr(completed_at, 1, 10) AS day FROM transactions WHERE mode = 'live' AND status = 'successful' AND settlement_id IS NULL",
    );
    const overdue = unsettled.filter((r) => r.day < today && payoutDayFor(r.day) <= today);
    expect(overdue).toEqual([]);
  });

  it('keeps settlement totals equal to their transactions and refunds', () => {
    const mismatched = all<{ reference: string }>(
      `SELECT s.reference FROM settlements s
       WHERE s.gross <> (SELECT COALESCE(SUM(amount), 0) FROM transactions t WHERE t.settlement_id = s.id)
          OR s.fees <> (SELECT COALESCE(SUM(fee), 0) FROM transactions t WHERE t.settlement_id = s.id)
          OR s.refunds <> (SELECT COALESCE(SUM(amount), 0) FROM refunds r WHERE r.settlement_id = s.id)
          OR s.net <> s.gross - s.fees - s.refunds`,
    );
    expect(mismatched).toEqual([]);
    const refs = all<{ reference: string }>('SELECT reference FROM settlements WHERE merchant_id = 10482');
    refs.forEach((r) => expect(r.reference).toMatch(/^STL-\d{4}[B-H]?$/));
  });

  it('includes the payments shown in the design', () => {
    const kwame = get<{ amount: number; status: string; channel: string }>(
      "SELECT amount, status, channel FROM transactions WHERE payer_name = 'Kwame Boateng' ORDER BY created_at DESC LIMIT 1",
    );
    expect(kwame).toEqual({ amount: 24_500, status: 'successful', channel: 'momo_mtn' });
    const yaw = get<{ status: string }>("SELECT status FROM transactions WHERE payer_name = 'Yaw Asante' ORDER BY created_at DESC LIMIT 1");
    expect(yaw?.status).toBe('pending');
  });

  it('opens the Telecel incident and the review cases', () => {
    expect(get<{ status: string }>("SELECT status FROM incidents WHERE id = 'INC-0412'")?.status).toBe('open');
    const cases = all<{ reference: string }>("SELECT reference FROM cases WHERE reference IN ('SUP-3318', 'SUP-3342', 'SUP-3307')");
    expect(cases).toHaveLength(3);
    expect(scalar<number>("SELECT COUNT(*) FROM settlements WHERE status = 'under_review'", [], 0)).toBeGreaterThan(0);
  });

  it('lets each demo account sign in with the demo password', async () => {
    for (const account of DEMO_ACCOUNTS) {
      const user = get<{ password_hash: string; password_salt: string }>('SELECT password_hash, password_salt FROM users WHERE email = ?', [account.email]);
      expect(user, account.email).toBeDefined();
      expect(await verifyPassword(DEMO_PASSWORD, user!.password_salt, user!.password_hash)).toBe(true);
    }
  });

  it('sets up webhooks, including the retrying ledger endpoint', () => {
    const endpoints = all<{ status: string }>('SELECT status FROM webhook_endpoints WHERE merchant_id = 10482');
    expect(endpoints.map((e) => e.status).sort()).toEqual(['failing', 'healthy', 'healthy', 'retrying']);
    const retry = scalar<number>('SELECT COUNT(*) FROM webhook_deliveries WHERE http_status = 503 AND next_attempt_at IS NOT NULL', [], 0);
    expect(retry).toBe(1);
  });

  it('keeps dashes and arrows out of the text people read', () => {
    const tables = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
    const offenders: string[] = [];
    for (const { name } of tables) {
      const columns = all<{ name: string; type: string }>(`PRAGMA table_info(${name})`).filter((c) => c.type === 'TEXT');
      for (const column of columns) {
        const hit = get<{ v: string }>(
          `SELECT ${column.name} AS v FROM ${name} WHERE ${column.name} LIKE '%' || char(8212) || '%' OR ${column.name} LIKE '%' || char(8211) || '%' OR ${column.name} LIKE '%' || char(8594) || '%' LIMIT 1`,
        );
        if (hit) offenders.push(`${name}.${column.name}: ${hit.v}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
