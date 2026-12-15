import { all, get, run, scalar, transaction } from '../db/core';
import type { ApiRequestRow, ChannelCode, Mode, TransactionRow } from '../db/types';
import { now } from '../lib/clock';
import { DAY, MINUTE, iso, startOfDay } from '../lib/dates';
import { activeKey } from './apiKeys';
import { DeveloperError, requireDeveloperAccess, slugOf } from './developers';
import type { DevActor } from './developers';
import { TEST_INSTRUMENTS, completePayment, startPayment } from './payments';

/**
 * The API request log, and the two things that add to it in the demo: test
 * payments made from the Developers page, and the point-of-sale integration
 * that polls for new payments.
 */

/** The amount of a test payment made with "Try it". */
export const TEST_PAYMENT_AMOUNT = 5000;
/** How often the live point-of-sale integration asks for new payments. */
const POLL_MINUTES = 15;
const LOG_SEARCH_MAX = 80;
const LOG_PAGE_MAX = 200;
/** How long the request log keeps entries. */
const LOG_KEEP_DAYS = 30;

function randomMs(min: number, max: number): number {
  return Math.round(min + Math.random() * (max - min));
}

/** Records one API call. A call that got past authentication marks the key as used. */
export function recordApiCall(
  merchantId: number,
  mode: Mode,
  call: { method: string; path: string; status: number; ms: number; summary: string },
  at: string,
): void {
  run('INSERT INTO api_requests (merchant_id, mode, method, path, status_code, duration_ms, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    merchantId,
    mode,
    call.method,
    call.path,
    call.status,
    call.ms,
    call.summary,
    at,
  ]);
  if (call.status !== 401) {
    run("UPDATE api_keys SET last_used_at = ? WHERE merchant_id = ? AND mode = ? AND status = 'active'", [at, merchantId, mode]);
  }
}

export function requestsToday(merchantId: number, mode: Mode, actor: DevActor, at: Date = now()): number {
  requireDeveloperAccess(actor, merchantId);
  return scalar<number>('SELECT COUNT(*) FROM api_requests WHERE merchant_id = ? AND mode = ? AND created_at >= ?', [merchantId, mode, iso(startOfDay(at))], 0);
}

export function recentRequests(merchantId: number, mode: Mode, actor: DevActor, limit: number): ApiRequestRow[] {
  requireDeveloperAccess(actor, merchantId);
  return all<ApiRequestRow>('SELECT * FROM api_requests WHERE merchant_id = ? AND mode = ? ORDER BY created_at DESC, id DESC LIMIT ?', [merchantId, mode, limit]);
}

export type RequestResult = 'all' | 'ok' | 'errors';

const RESULT_SQL: Record<RequestResult, string> = {
  all: '',
  ok: 'AND status_code BETWEEN 200 AND 299',
  errors: 'AND status_code >= 400',
};

/** Every request in one mode, newest first, by result and a search of the path or result text. */
export function requestLog(
  merchantId: number,
  mode: Mode,
  actor: DevActor,
  filter: { result: RequestResult; search: string },
  limit: number,
  offset: number,
): { rows: ApiRequestRow[]; total: number } {
  requireDeveloperAccess(actor, merchantId);
  const result: RequestResult = Object.hasOwn(RESULT_SQL, filter.result) ? filter.result : 'all';
  const pageSize = Math.min(Math.max(1, Math.floor(limit)), LOG_PAGE_MAX);
  const skip = Math.max(0, Math.floor(offset));
  const term = filter.search.trim().toLowerCase().slice(0, LOG_SEARCH_MAX);
  // Typed % and _ match themselves, not any text.
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const search = term ? "AND (LOWER(path) LIKE ? ESCAPE '\\' OR LOWER(summary) LIKE ? ESCAPE '\\' OR CAST(status_code AS TEXT) = ?)" : '';
  const where = `WHERE merchant_id = ? AND mode = ? ${RESULT_SQL[result]} ${search}`;
  const params = term ? [merchantId, mode, like, like, term] : [merchantId, mode];
  return {
    rows: all<ApiRequestRow>(`SELECT * FROM api_requests ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, [...params, pageSize, skip]),
    total: scalar<number>(`SELECT COUNT(*) FROM api_requests ${where}`, params, 0),
  };
}

function firstOutletId(merchantId: number): number | null {
  return get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND status <> 'closed' ORDER BY id LIMIT 1", [merchantId])?.id ?? null;
}

/**
 * Makes a payment with one of the published test numbers, as a developer's
 * server would with POST /v1/test/payments. The payment, its webhooks and the
 * request log all update, exactly as they would from real test traffic.
 */
export function simulateTestPayment(merchantId: number, actor: DevActor, number: string, at: Date = now()): { txn: TransactionRow; deliveries: number } {
  requireDeveloperAccess(actor, merchantId);
  const instrument = TEST_INSTRUMENTS.find((t) => t.number === number);
  if (!instrument) throw new DeveloperError('That is not one of the test numbers.');
  if (!activeKey(merchantId, 'test')) throw new DeveloperError('Your business has no test keys yet.');
  return transaction(() => {
    const started = startPayment(
      {
        merchantId,
        mode: 'test',
        channel: instrument.channel as ChannelCode,
        amount: TEST_PAYMENT_AMOUNT,
        payerName: `Test payer ${instrument.number.slice(-4)}`,
        payerContact: instrument.number,
        source: 'api',
        outletId: firstOutletId(merchantId),
        description: 'Sandbox payment',
      },
      at,
    );
    const txn = completePayment(started.reference, instrument.outcome, { at });
    recordApiCall(
      merchantId,
      'test',
      { method: 'POST', path: '/v1/test/payments', status: 201, ms: randomMs(90, 160), summary: `Simulated ${instrument.kind === 'momo' ? 'MoMo' : 'card'} payment` },
      at.toISOString(),
    );
    const deliveries = scalar<number>(
      'SELECT COUNT(*) FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE e.merchant_id = ? AND d.reference = ?',
      [merchantId, txn.reference],
      0,
    );
    return { txn, deliveries };
  });
}

/**
 * The live point-of-sale integration asks for each outlet's payments every
 * few minutes, which is what keeps "Last used" on the live keys current.
 */
export function simulateIntegrationPolling(at: Date): number {
  const merchants = all<{ merchant_id: number }>(
    `SELECT DISTINCT p.merchant_id FROM integration_projects p JOIN api_keys k ON k.merchant_id = p.merchant_id AND k.mode = 'live' AND k.status = 'active'
     WHERE p.status = 'live'`,
  );
  const today = iso(startOfDay(at));
  run('DELETE FROM api_requests WHERE created_at < ?', [iso(new Date(at.getTime() - LOG_KEEP_DAYS * DAY))]);
  let calls = 0;
  for (const { merchant_id: merchantId } of merchants) {
    const last = get<{ last: string | null }>("SELECT MAX(created_at) AS last FROM api_requests WHERE merchant_id = ? AND mode = 'live'", [merchantId])?.last;
    if (last && at.getTime() - new Date(last).getTime() < POLL_MINUTES * MINUTE) continue;
    const outlets = all<{ id: number; name: string }>("SELECT id, name FROM outlets WHERE merchant_id = ? AND status = 'active' ORDER BY id", [merchantId]);
    transaction(() => {
      for (const outlet of outlets) {
        const n = scalar<number>("SELECT COUNT(*) FROM transactions WHERE outlet_id = ? AND mode = 'live' AND created_at >= ?", [outlet.id, today], 0);
        const path = `/v1/transactions?outlet=${slugOf(outlet.name)}&from=${today.slice(0, 10)}`;
        recordApiCall(merchantId, 'live', { method: 'GET', path, status: 200, ms: randomMs(55, 110), summary: `Returned ${n} ${n === 1 ? 'payment' : 'payments'} for ${outlet.name}` }, iso(at));
        calls += 1;
      }
    });
  }
  return calls;
}
