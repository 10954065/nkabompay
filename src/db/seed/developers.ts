import { all, get, run } from '../core';
import type { ChannelCode, TxnStatus } from '../types';
import { randomString } from '../../lib/crypto';
import { DAY, HOUR, MINUTE, addDays, dayMonth, iso, monthLong, startOfDay } from '../../lib/dates';
import type { Random } from '../../lib/random';
import { FAILURE_REASONS, TEST_INSTRUMENTS, maskContact, upsertCustomer } from '../../services/payments';
import { WEBHOOK_EVENTS } from '../../services/webhooks';
import type { TxnWriter } from './activity';
import type { SeededMerchant } from './merchants';

const SECRET_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const ALL_EVENTS = WEBHOOK_EVENTS.map((e) => e.type).join(',');

function signingSecret(mode: 'live' | 'test'): string {
  return `whsec_${mode}_${randomString(16, SECRET_ALPHABET)}`;
}

/** Test-mode payments made by the developer with the published test numbers. */
function seedTestPayments(rnd: Random, writer: TxnWriter, merchant: SeededMerchant, at: Date): string[] {
  const link = get<{ id: number }>("SELECT id FROM payment_links WHERE slug = 'asantewaa-test-checkout'");
  const eastLegon = merchant.outlets[0];
  const refs: string[] = [];
  const firstDay = addDays(startOfDay(at), -9);
  const payers = new Map(
    TEST_INSTRUMENTS.map((t) => {
      const name = `Test payer ${t.number.slice(-4)}`;
      const id = upsertCustomer({ merchantId: merchant.id, name, channel: t.channel as ChannelCode, contact: t.number, outletId: eastLegon.id, at: iso(firstDay) });
      return [t.number, { id, name }] as const;
    }),
  );
  for (let day = 9; day >= 0; day--) {
    const count = day === 0 ? 24 : rnd.int(0, 7);
    const date = addDays(startOfDay(at), -day);
    for (let i = 0; i < count; i++) {
      const createdAt = new Date(date.getTime() + 9 * HOUR + rnd.int(0, 8 * 60) * MINUTE + rnd.int(0, 59) * 1000);
      if (createdAt.getTime() > at.getTime() - 4 * MINUTE) continue;
      const instrument = rnd.weighted(TEST_INSTRUMENTS.map((t) => [t, t.outcome === 'approve' ? 5 : 2] as const));
      const status: TxnStatus = instrument.outcome === 'approve' ? 'successful' : 'failed';
      const failure = instrument.outcome === 'timeout' ? FAILURE_REASONS.timeout : instrument.kind === 'card' ? FAILURE_REASONS.card : FAILURE_REASONS.pin;
      const viaLink = link && rnd.chance(0.3);
      const payer = payers.get(instrument.number);
      refs.push(
        writer.insert({
          merchantId: merchant.id,
          mode: 'test',
          outletId: eastLegon.id,
          counterId: null,
          linkId: viaLink ? link.id : null,
          customerId: payer?.id ?? null,
          channel: instrument.channel as ChannelCode,
          source: viaLink ? 'link' : 'api',
          payerName: payer?.name ?? 'Test payer',
          payerContact: maskContact(instrument.channel as ChannelCode, instrument.number),
          amount: rnd.pick([1000, 2500, 4500, 12000, 50000]),
          status,
          failureReason: status === 'failed' ? failure : null,
          description: viaLink ? 'Test checkout' : 'Sandbox payment',
          createdAt,
        }),
      );
    }
  }
  return refs;
}

interface EndpointSeed {
  mode: 'live' | 'test';
  label: string;
  url: string;
  events: string;
  status: 'healthy' | 'failing' | 'retrying';
  createdDaysAgo: number;
}

const ENDPOINTS: EndpointSeed[] = [
  { mode: 'test', label: 'Staging server', url: 'https://staging.asantewaakitchen.com.gh/hooks/nkabompay', events: 'payment.succeeded,payment.failed,refund.processed', status: 'healthy', createdDaysAgo: 96 },
  { mode: 'test', label: "Kwesi's laptop", url: 'https://dev.kwesiowusu.com.gh/nkabompay/hooks', events: ALL_EVENTS, status: 'failing', createdDaysAgo: 3 },
  { mode: 'live', label: 'Point of sale', url: 'https://pos.asantewaakitchen.com.gh/hooks/nkabom', events: 'payment.succeeded,payment.failed,payment.reversed', status: 'healthy', createdDaysAgo: 63 },
  { mode: 'live', label: 'Accountant ledger', url: 'https://ledger.kofori.com.gh/webhooks/asantewaa', events: 'settlement.paid,settlement.difference', status: 'retrying', createdDaysAgo: 41 },
];

function eventFor(status: TxnStatus): string {
  if (status === 'successful') return 'payment.succeeded';
  return status === 'reversed' ? 'payment.reversed' : 'payment.failed';
}

function insertDelivery(endpointId: number, event: string, reference: string, code: number, attempt: number, at: string, next: string | null = null): void {
  run(
    'INSERT INTO webhook_deliveries (endpoint_id, event_type, reference, http_status, attempt, created_at, next_attempt_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [endpointId, event, reference, code, attempt, at, next],
  );
}

function seedWebhooks(rnd: Random, merchantId: number, at: Date): void {
  const ids = ENDPOINTS.map((e) =>
    run(
      'INSERT INTO webhook_endpoints (merchant_id, mode, url, label, events, signing_secret, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [merchantId, e.mode, e.url, e.label, e.events, signingSecret(e.mode), e.status, iso(new Date(at.getTime() - e.createdDaysAgo * DAY))],
    ).lastId,
  );
  const [staging, laptop, pos, ledger] = ids;

  const testPayments = all<{ reference: string; status: TxnStatus; completed_at: string }>(
    "SELECT reference, status, completed_at FROM transactions WHERE merchant_id = ? AND mode = 'test' AND completed_at IS NOT NULL ORDER BY created_at",
    [merchantId],
  );
  const laptopSince = at.getTime() - 3 * DAY;
  for (const t of testPayments) {
    const event = eventFor(t.status);
    insertDelivery(staging, event, t.reference, 200, 1, t.completed_at);
    if (new Date(t.completed_at).getTime() >= laptopSince) {
      const attempt = rnd.int(3, 4);
      insertDelivery(laptop, event, t.reference, 404, attempt, t.completed_at, iso(new Date(at.getTime() + rnd.int(20, 110) * MINUTE)));
    }
  }

  const livePayments = all<{ reference: string; status: TxnStatus; completed_at: string }>(
    `SELECT reference, status, completed_at FROM transactions
     WHERE merchant_id = ? AND mode = 'live' AND status <> 'pending' AND created_at >= ? ORDER BY created_at`,
    [merchantId, iso(addDays(startOfDay(at), -2))],
  );
  for (const t of livePayments) {
    insertDelivery(pos, eventFor(t.status), t.reference, 200, rnd.chance(0.04) ? 2 : 1, t.completed_at);
  }

  const batches = all<{ reference: string; status: string; paid_at: string | null; reconciliation: string }>(
    `SELECT reference, status, paid_at, reconciliation FROM settlements
     WHERE merchant_id = ? AND paid_at IS NOT NULL AND paid_at >= ? ORDER BY paid_at`,
    [merchantId, iso(addDays(at, -35))],
  );
  batches.forEach((b, index) => {
    const paidAt = b.paid_at as string;
    const latest = index === batches.length - 1;
    if (latest) {
      insertDelivery(ledger, 'settlement.paid', b.reference, 503, 3, paidAt, iso(new Date(at.getTime() + 47 * MINUTE)));
    } else {
      insertDelivery(ledger, 'settlement.paid', b.reference, 200, 1, paidAt);
    }
    if (b.reconciliation === 'differences') {
      insertDelivery(ledger, 'settlement.difference', b.reference, 200, 1, iso(new Date(new Date(paidAt).getTime() + 2 * HOUR)));
    }
  });
}

type LogEntry = [method: string, path: string, code: number, ms: [number, number], summary: string];

/** Recent API calls, so the request log reads like a real integration. */
function seedApiRequests(rnd: Random, merchantId: number, at: Date): void {
  const today = startOfDay(at);
  const dayKeyText = iso(addDays(today, -11)).slice(0, 10);
  const settlement = get<{ reference: string }>("SELECT reference FROM settlements WHERE merchant_id = ? AND status = 'paid' ORDER BY paid_at DESC LIMIT 1", [merchantId]);
  const payment = get<{ reference: string }>("SELECT reference FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'successful' ORDER BY created_at DESC LIMIT 1", [merchantId]);
  const testCount = all<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE merchant_id = ? AND mode = 'test' AND created_at >= ?", [merchantId, iso(today)])[0]?.n ?? 0;

  const live: LogEntry[] = [
    ['GET', `/v1/transactions?outlet=east-legon&from=${dayKeyText}`, 200, [60, 110], 'Returned payments for East Legon'],
    ['GET', `/v1/transactions?outlet=osu&from=${dayKeyText}`, 200, [55, 100], 'Returned payments for Osu'],
    ['GET', `/v1/transactions/${payment?.reference ?? 'NKP-0000-00000'}`, 200, [30, 55], 'Returned 1 payment'],
    ['GET', `/v1/settlements/${settlement?.reference ?? 'STL-0000'}`, 200, [45, 80], 'Returned 1 batch'],
  ];
  const test: LogEntry[] = [
    ['GET', `/v1/transactions?from=${dayKeyText}`, 200, [28, 50], `Returned ${testCount} test payments`],
    ['POST', '/v1/test/payments', 201, [90, 160], 'Simulated MoMo payment'],
    ['POST', '/v1/test/payments', 201, [90, 160], 'Simulated card payment'],
    ['GET', '/v1/settlements?mode=test', 200, [40, 70], 'Returned 1 test batch'],
  ];
  const insert = (mode: 'live' | 'test', entry: LogEntry, when: Date): void => {
    run(
      'INSERT INTO api_requests (merchant_id, mode, method, path, status_code, duration_ms, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [merchantId, mode, entry[0], entry[1], entry[2], rnd.int(entry[3][0], entry[3][1]), entry[4], iso(when)],
    );
  };
  for (let day = 6; day >= 0; day--) {
    const start = addDays(today, -day).getTime() + 7 * HOUR;
    for (let minute = 0; minute < 14 * 60; minute += rnd.int(12, 30)) {
      const when = new Date(start + minute * MINUTE + rnd.int(0, 59) * 1000);
      if (when.getTime() > at.getTime() - MINUTE) break;
      insert('live', rnd.pick(live), when);
      if (rnd.chance(day === 0 ? 0.5 : 0.2)) insert('test', rnd.pick(test), new Date(when.getTime() + rnd.int(1, 9) * MINUTE));
    }
  }
  const recent = (minutesAgo: number): Date => new Date(Math.max(at.getTime() - minutesAgo * MINUTE, today.getTime() + 60 * MINUTE));
  insert('test', ['POST', '/v1/test/payments', 400, [8, 14], 'Amount is missing'], recent(44));
  insert('test', ['GET', '/v1/transactions', 401, [7, 12], 'Live key used in test mode'], recent(52));
  insert('live', ['GET', '/v1/settlements?month=' + iso(addDays(today, -today.getUTCDate())).slice(0, 7), 401, [9, 14], 'Secret key was rolled'], recent(96));
  insert('live', ['GET', '/v1/transactions?page=212', 429, [7, 11], 'Too many requests, slow down'], recent(141));
  run("UPDATE api_keys SET last_used_at = ? WHERE merchant_id = ? AND status = 'active'", [iso(recent(3)), merchantId]);
}

function seedIntegrationProjects(merchantId: number, at: Date): void {
  const liveSince = addDays(at, -63);
  const target = addDays(startOfDay(at), 1);
  run('INSERT INTO integration_projects (merchant_id, name, partner, status, note, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
    merchantId, 'POS sync · Osu & East Legon', 'Integration partner', 'live',
    `Live since ${dayMonth(liveSince)}, after scoping, build, partner test and pilot`, iso(liveSince),
  ]);
  run('INSERT INTO integration_projects (merchant_id, name, partner, status, note, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
    merchantId, 'Accounting export to ledger', 'PSP partner', 'partner_test',
    `Awaiting PSP partner sign-off · target ${dayMonth(target)}`, iso(addDays(at, -2)),
  ]);
}

function nextMonday(at: Date): Date {
  const day = startOfDay(at);
  const offset = (8 - day.getUTCDay()) % 7 || 7;
  return addDays(day, offset);
}

function seedReports(merchant: SeededMerchant, at: Date): void {
  const today = startOfDay(at);
  const firstOfMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const firstOfNext = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
  const created = iso(addDays(at, -120));
  const schedules: [string, string, string, string, Date][] = [
    ['daily', 'daily', 'Akosua Mensah, outlet managers', 'csv', new Date(addDays(today, 1).getTime() + 7 * HOUR)],
    ['recon', 'weekly', 'K. Ofori & Associates (accountant)', 'xlsx', new Date(nextMonday(at).getTime() + 8 * HOUR)],
    ['fees', 'monthly', 'Finance inbox', 'pdf', new Date(firstOfNext.getTime() + 8 * HOUR)],
  ];
  for (const [template, frequency, recipients, format, next] of schedules) {
    run('INSERT INTO report_schedules (merchant_id, template, frequency, recipients, format, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      merchant.id, template, frequency, recipients, format, iso(next), created,
    ]);
  }

  const lastMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  const lastMonthEnd = addDays(firstOfMonth, -1);
  const count = (sql: string, params: (string | number)[]): number => all<{ n: number }>(sql, params)[0]?.n ?? 0;
  const monthRows = count("SELECT COUNT(*) AS n FROM transactions WHERE merchant_id = ? AND mode = 'live' AND created_at >= ? AND created_at < ?", [
    merchant.id, iso(lastMonthStart), iso(firstOfMonth),
  ]);
  const osu = merchant.outlets[1];
  const osuRows = count("SELECT COUNT(*) AS n FROM transactions WHERE merchant_id = ? AND mode = 'live' AND outlet_id = ? AND created_at >= ? AND created_at < ?", [
    merchant.id, osu.id, iso(lastMonthStart), iso(firstOfMonth),
  ]);
  const weekStart = addDays(nextMonday(at), -21);
  const weekRows = count("SELECT COUNT(*) AS n FROM transactions WHERE merchant_id = ? AND mode = 'live' AND created_at >= ? AND created_at < ?", [
    merchant.id, iso(weekStart), iso(addDays(weekStart, 7)),
  ]);
  const quarter = Math.floor(today.getUTCMonth() / 3);
  const quarterStart = new Date(Date.UTC(today.getUTCFullYear(), (quarter - 1) * 3, 1));
  const quarterEnd = new Date(Date.UTC(today.getUTCFullYear(), quarter * 3, 1));
  const quarterLabel = `Q${((quarter + 3) % 4) + 1}`;

  const exports: [string, string, string, Date | null, Date | null, number | null, number, string, Date][] = [
    ['fees', `${monthLong(lastMonthStart)} statement`, 'pdf', lastMonthStart, lastMonthEnd, null, monthRows, 'Scheduled report', new Date(firstOfMonth.getTime() + 8 * HOUR)],
    ['recon', `Settlement reconciliation · w/c ${dayMonth(weekStart)}`, 'xlsx', weekStart, addDays(weekStart, 6), null, weekRows, 'Scheduled report', new Date(addDays(weekStart, 7).getTime() + 8 * HOUR)],
    ['daily', `Transactions · ${osu.name} · ${lastMonthStart.getUTCDate()} to ${dayMonth(lastMonthEnd)}`, 'csv', lastMonthStart, lastMonthEnd, osu.id, osuRows, 'Kojo Badu', new Date(addDays(firstOfMonth, 1).getTime() + 10 * HOUR + 14 * MINUTE)],
    ['channel', `Channel performance · ${quarterLabel}`, 'pdf', quarterStart, addDays(quarterEnd, -1), null, 0, 'Akosua Mensah', new Date(addDays(quarterEnd, 1).getTime() + 9 * HOUR)],
  ];
  for (const [template, name, format, start, end, outletId, rows, by, when] of exports) {
    if (when.getTime() > at.getTime()) continue;
    run(
      `INSERT INTO report_exports (merchant_id, template, name, format, period_start, period_end, outlet_id, row_count, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [merchant.id, template, name, format, start ? iso(start).slice(0, 10) : null, end ? iso(end).slice(0, 10) : null, outletId, rows, by, iso(when)],
    );
  }
}

/** Test payments, webhooks, API logs, integration projects and reports for the demo merchant. */
export function seedDeveloperData(rnd: Random, writer: TxnWriter, merchant: SeededMerchant, at: Date): void {
  seedTestPayments(rnd, writer, merchant, at);
  seedWebhooks(rnd, merchant.id, at);
  seedApiRequests(rnd, merchant.id, at);
  seedIntegrationProjects(merchant.id, at);
  seedReports(merchant, at);
}
