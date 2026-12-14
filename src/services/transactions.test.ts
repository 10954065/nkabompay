import { beforeAll, describe, expect, it } from 'vitest';
import { get, scalar } from '../db/core';
import { csvCell } from '../lib/files';
import { ASANTEWAA, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import {
  PAGE_SIZE, buildTimeline, filtersFromParams, filtersToParams, listTransactions, transactionDetail, transactionsCsv,
} from './transactions';
import type { TxnFilters } from './transactions';

const scope = { merchantId: ASANTEWAA, mode: 'live' as const, outletId: null, at: SEEDED_AT };
const ALL_TIME: TxnFilters = { ...filtersFromParams(new URLSearchParams()), range: 'all' };

beforeAll(() => openDemoDatabase(), 120_000);

describe('transaction filters in the address bar', () => {
  it('defaults to the last 7 days, or all dates when searching', () => {
    expect(filtersFromParams(new URLSearchParams()).range).toBe('7d');
    expect(filtersFromParams(new URLSearchParams('q=NKP')).range).toBe('all');
  });

  it('ignores malformed values instead of failing', () => {
    const f = filtersFromParams(new URLSearchParams('status=stolen&range=forever&channel=cash&outlet=;drop&min=-5&from=yesterday'));
    expect(f).toMatchObject({ status: 'all', range: '7d', channel: 'all', outlet: 'all', min: null, from: null });
  });

  it('round-trips through the address and leaves defaults out', () => {
    const f: TxnFilters = { ...filtersFromParams(new URLSearchParams()), status: 'failed', range: 'today', channel: 'momo', min: 10_000 };
    const params = filtersToParams(f, 3);
    expect(params.toString()).toBe('status=failed&range=today&channel=momo&min=10000&page=3');
    expect(filtersFromParams(params)).toEqual(f);
  });
});

describe('transaction list', () => {
  it('shows each payer contact in the format of its channel', () => {
    const wrong = get<{ reference: string; channel: string; payer_contact: string }>(
      `SELECT reference, channel, payer_contact FROM transactions WHERE
         (channel LIKE 'momo%' AND payer_contact NOT GLOB '0[0-9][0-9] ••• [0-9][0-9][0-9][0-9]')
         OR (channel = 'bank_transfer' AND payer_contact NOT LIKE 'Acct ••••%')
         OR (channel = 'card_visa' AND payer_contact NOT LIKE 'Visa ••••%')
         OR (channel = 'card_mastercard' AND payer_contact NOT LIKE 'Mastercard ••••%')
       LIMIT 1`,
    );
    expect(wrong).toBeUndefined();
  });

  it('counts every status and pages 25 at a time', () => {
    const page = listTransactions(scope, ALL_TIME);
    const total = scalar<number>("SELECT COUNT(*) FROM transactions WHERE merchant_id = ? AND mode = 'live'", [ASANTEWAA], 0);
    expect(page.counts.all).toBe(total);
    expect(page.counts.successful + page.counts.failed + page.counts.pending + page.counts.reversed).toBe(total);
    expect(page.rows).toHaveLength(PAGE_SIZE);
    expect(page.pages).toBe(Math.ceil(total / PAGE_SIZE));
  });

  it('keeps net equal to gross less partner fees', () => {
    const page = listTransactions(scope, { ...ALL_TIME, status: 'successful' });
    expect(page.net).toBe(page.gross - page.fees);
    expect(page.rows.every((r) => r.status === 'successful')).toBe(true);
  });

  it('clamps a page past the end to the last page', () => {
    const page = listTransactions(scope, { ...ALL_TIME, status: 'reversed' }, 999);
    expect(page.page).toBe(page.pages);
  });

  it('shows outlet managers only their outlet', () => {
    const osu = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND name = 'Osu'", [ASANTEWAA]) as { id: number };
    const page = listTransactions({ ...scope, outletId: osu.id }, ALL_TIME);
    expect(page.rows.every((r) => r.outlet === 'Osu')).toBe(true);
    expect(page.counts.all).toBeLessThan(listTransactions(scope, ALL_TIME).counts.all);
  });

  it('finds a payment by reference, by the full phone number and by amount', () => {
    const one = get<{ reference: string; amount: number }>("SELECT reference, amount FROM transactions WHERE merchant_id = ? AND mode = 'live' ORDER BY id DESC LIMIT 1", [ASANTEWAA]);
    const byRef = listTransactions(scope, { ...ALL_TIME, q: one?.reference.toLowerCase() ?? '' });
    expect(byRef.rows.map((r) => r.reference)).toEqual([one?.reference]);

    const kwame = listTransactions(scope, { ...ALL_TIME, q: '024 482 4417' });
    expect(kwame.counts.all).toBeGreaterThan(3);
    expect(kwame.rows.every((r) => r.payer_name === 'Kwame Boateng')).toBe(true);

    const amount = listTransactions(scope, { ...ALL_TIME, q: 'GH₵ 245.00' });
    expect(amount.rows.every((r) => r.amount === 24_500)).toBe(true);
  });

  it('treats search text as data, not SQL', () => {
    expect(() => listTransactions(scope, { ...ALL_TIME, q: "x' OR 1=1 --" })).not.toThrow();
    expect(listTransactions(scope, { ...ALL_TIME, q: "x' OR 1=1 --" }).counts.all).toBe(0);
    expect(listTransactions(scope, { ...ALL_TIME, q: '%' }).counts.all).toBe(0);
  });
});

describe('transaction export', () => {
  it('exports every matching row, not just one page', () => {
    const f: TxnFilters = { ...ALL_TIME, status: 'failed' };
    const { csv, count } = transactionsCsv(scope, f);
    expect(count).toBe(listTransactions(scope, f).counts.failed);
    expect(csv.split('\r\n')).toHaveLength(count + 1);
    expect(csv.startsWith('Reference,Date (Accra),Payer')).toBe(true);
  });

  it('stops spreadsheet formulas and quotes commas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('Kumasi, Adum')).toBe('"Kumasi, Adum"');
    expect(csvCell(-12)).toBe('-12');
  });
});

describe('transaction detail', () => {
  it('does not show another business its payments', () => {
    const other = get<{ reference: string }>('SELECT reference FROM transactions WHERE merchant_id <> ? LIMIT 1', [ASANTEWAA]);
    expect(transactionDetail(ASANTEWAA, other?.reference ?? '')).toBeNull();
  });

  it('tells the story of a paid-out payment', () => {
    const paid = get<{ reference: string }>(
      "SELECT t.reference FROM transactions t JOIN settlements s ON s.id = t.settlement_id WHERE t.merchant_id = ? AND s.status = 'paid' AND t.channel = 'momo_mtn' LIMIT 1",
      [ASANTEWAA],
    );
    const detail = transactionDetail(ASANTEWAA, paid?.reference ?? '');
    expect(detail).not.toBeNull();
    const steps = buildTimeline(detail!).map((e) => e.key);
    expect(steps).toEqual(['start', 'prompt', 'approved', 'confirmed', 'settle']);
    expect(buildTimeline(detail!).at(-1)?.title).toMatch(/^Paid out in batch STL-/);
  });

  it('ends a failed payment with the reason', () => {
    const failed = get<{ reference: string; failure_reason: string }>("SELECT reference, failure_reason FROM transactions WHERE merchant_id = ? AND status = 'failed' LIMIT 1", [ASANTEWAA]);
    const timeline = buildTimeline(transactionDetail(ASANTEWAA, failed?.reference ?? '')!);
    expect(timeline.at(-1)).toMatchObject({ key: 'failed', tone: 'bad' });
    expect(timeline.at(-1)?.meta).toContain(failed?.failure_reason);
  });

  it('puts the expected payout last for a payment not yet settled', () => {
    const open = get<{ reference: string }>(
      "SELECT reference FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'successful' AND settlement_id IS NULL ORDER BY created_at DESC LIMIT 1",
      [ASANTEWAA],
    );
    const last = buildTimeline(transactionDetail(ASANTEWAA, open?.reference ?? '')!).at(-1);
    expect(last).toMatchObject({ key: 'settle', tone: 'next', at: null });
    expect(last?.meta).toMatch(/^Expected (Mon|Tue|Wed|Thu|Fri) \d+ \w{3} by 10:00 · Batch STL-\d{4}$/);
  });
});
