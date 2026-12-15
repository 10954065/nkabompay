import { all, get, scalar } from '../db/core';
import type { IncidentRow, Mode, TransactionRow } from '../db/types';
import { DAY, addDays, dayKey, iso, startOfDay } from '../lib/dates';
import { nextPayout } from './settlements';

/** Figures for the merchant Overview, all scoped to one business and data mode. */

export type Period = 'today' | '7d' | '14d' | 'month';
export const PERIOD_LABEL: Record<Period, string> = { today: 'Today', '7d': 'Last 7 days', '14d': 'Last 14 days', month: 'This month' };

interface Totals {
  amount: number;
  successful: number;
  failed: number;
}

function totals(merchantId: number, mode: Mode, from: Date, to: Date): Totals {
  const row = get<Totals>(
    `SELECT COALESCE(SUM(CASE WHEN status = 'successful' THEN amount END), 0) AS amount,
            COUNT(CASE WHEN status = 'successful' THEN 1 END) AS successful,
            COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed
     FROM transactions WHERE merchant_id = ? AND mode = ? AND created_at >= ? AND created_at < ?`,
    [merchantId, mode, iso(from), iso(to)],
  );
  return row ?? { amount: 0, successful: 0, failed: 0 };
}

export interface TodaySummary {
  collected: number;
  /** Change against the same weekday last week, up to the same time. Null until last week has enough payments to compare. */
  change: number | null;
  /** Successful payments on the same weekday last week, up to the same time. */
  baselinePayments: number;
  count: number;
  successful: number;
  failed: number;
  successRate: number | null;
  /** Today's success rate minus the average of the previous 7 days, in percentage points. */
  rateDelta: number | null;
}

/** Below this many payments last week, a percentage change says more about noise than about the business. */
export const MIN_COMPARABLE_PAYMENTS = 20;

export function todaySummary(merchantId: number, mode: Mode, at: Date): TodaySummary {
  const today = startOfDay(at);
  const now = totals(merchantId, mode, today, new Date(at.getTime() + 1));
  const lastWeek = totals(merchantId, mode, addDays(today, -7), addDays(at, -7));
  const week = totals(merchantId, mode, addDays(today, -7), today);
  const attempts = now.successful + now.failed;
  const weekAttempts = week.successful + week.failed;
  const rate = attempts ? now.successful / attempts : null;
  const weekRate = weekAttempts ? week.successful / weekAttempts : null;
  return {
    collected: now.amount,
    change: lastWeek.successful >= MIN_COMPARABLE_PAYMENTS && lastWeek.amount > 0 ? (now.amount - lastWeek.amount) / lastWeek.amount : null,
    baselinePayments: lastWeek.successful,
    count: attempts + scalar<number>("SELECT COUNT(*) FROM transactions WHERE merchant_id = ? AND mode = ? AND created_at >= ? AND status IN ('pending', 'reversed')", [merchantId, mode, iso(today)], 0),
    successful: now.successful,
    failed: now.failed,
    successRate: rate,
    rateDelta: rate !== null && weekRate !== null ? (rate - weekRate) * 100 : null,
  };
}

export interface VolumeBucket {
  key: string;
  label: string;
  momo: number;
  card: number;
  bank: number;
}

/** Successful volume per day (or per hour for today), split by channel kind. */
export function volumeSeries(merchantId: number, mode: Mode, period: Period, at: Date): { buckets: VolumeBucket[]; total: number; from: Date } {
  const today = startOfDay(at);
  const hourly = period === 'today';
  const from = hourly ? today : period === 'month' ? new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)) : addDays(today, period === '7d' ? -6 : -13);
  const rows = all<{ bucket: string; kind: string; amount: number }>(
    `SELECT ${hourly ? "substr(t.created_at, 12, 2)" : 'substr(t.created_at, 1, 10)'} AS bucket, c.kind AS kind, SUM(t.amount) AS amount
     FROM transactions t JOIN channels c ON c.code = t.channel
     WHERE t.merchant_id = ? AND t.mode = ? AND t.status = 'successful' AND t.created_at >= ?
     GROUP BY bucket, c.kind`,
    [merchantId, mode, iso(from)],
  );
  const buckets: VolumeBucket[] = [];
  if (hourly) {
    for (let h = 6; h <= Math.max(21, at.getUTCHours()); h++) {
      const key = String(h).padStart(2, '0');
      buckets.push({ key, label: key, momo: 0, card: 0, bank: 0 });
    }
  } else {
    for (let d = from; d <= today; d = addDays(d, 1)) {
      const key = dayKey(d);
      buckets.push({ key, label: String(d.getUTCDate()), momo: 0, card: 0, bank: 0 });
    }
  }
  const byKey = new Map(buckets.map((b) => [b.key, b]));
  let total = 0;
  for (const r of rows) {
    const bucket = byKey.get(r.bucket);
    if (!bucket) continue;
    if (r.kind === 'momo' || r.kind === 'card' || r.kind === 'bank') bucket[r.kind] += r.amount;
    total += r.amount;
  }
  return { buckets, total, from };
}

export interface ChannelShare {
  kind: 'momo' | 'card' | 'bank';
  amount: number;
  count: number;
  share: number;
}

export function channelShares(merchantId: number, mode: Mode, at: Date): ChannelShare[] {
  const rows = all<{ kind: 'momo' | 'card' | 'bank'; amount: number; count: number }>(
    `SELECT c.kind AS kind, SUM(t.amount) AS amount, COUNT(*) AS count FROM transactions t JOIN channels c ON c.code = t.channel
     WHERE t.merchant_id = ? AND t.mode = ? AND t.status = 'successful' AND t.created_at >= ? GROUP BY c.kind`,
    [merchantId, mode, iso(startOfDay(at))],
  );
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return (['momo', 'card', 'bank'] as const).map((kind) => {
    const r = rows.find((x) => x.kind === kind);
    return { kind, amount: r?.amount ?? 0, count: r?.count ?? 0, share: total && r ? r.amount / total : 0 };
  });
}

export function outletTotals(merchantId: number, mode: Mode, at: Date): { id: number; name: string; amount: number }[] {
  return all(
    `SELECT o.id, o.name, COALESCE(SUM(CASE WHEN t.status = 'successful' THEN t.amount END), 0) AS amount
     FROM outlets o LEFT JOIN transactions t ON t.outlet_id = o.id AND t.mode = ? AND t.created_at >= ?
     WHERE o.merchant_id = ? AND o.status <> 'closed' GROUP BY o.id ORDER BY amount DESC, o.id`,
    [mode, iso(startOfDay(at)), merchantId],
  );
}

export type RecentTxn = Pick<TransactionRow, 'id' | 'reference' | 'payer_name' | 'channel' | 'amount' | 'status' | 'created_at'> & { outlet: string | null; channel_label: string };

export function recentTransactions(merchantId: number, mode: Mode, limit = 6): RecentTxn[] {
  return all<RecentTxn>(
    `SELECT t.id, t.reference, t.payer_name, t.channel, t.amount, t.status, t.created_at, o.name AS outlet, c.label AS channel_label
     FROM transactions t LEFT JOIN outlets o ON o.id = t.outlet_id JOIN channels c ON c.code = t.channel
     WHERE t.merchant_id = ? AND t.mode = ? ORDER BY t.created_at DESC, t.id DESC LIMIT ?`,
    [merchantId, mode, limit],
  );
}

export interface Attention {
  failedToday: number;
  topFailure: string | null;
  /** Open disputes, the nearest deadline and the case to open first. */
  disputes: { count: number; respondBy: string | null; caseReference: string | null };
  differences: { reference: string; count: number; amount: number } | null;
  statement: { name: string; created_at: string } | null;
  openCases: number;
}

export function attention(merchantId: number, mode: Mode, at: Date): Attention {
  const since = iso(startOfDay(at));
  const failure = get<{ reason: string; n: number; total: number }>(
    `SELECT failure_reason AS reason, COUNT(*) AS n, (SELECT COUNT(*) FROM transactions WHERE merchant_id = ? AND mode = ? AND status = 'failed' AND created_at >= ?) AS total
     FROM transactions WHERE merchant_id = ? AND mode = ? AND status = 'failed' AND created_at >= ? GROUP BY failure_reason ORDER BY n DESC LIMIT 1`,
    [merchantId, mode, since, merchantId, mode, since],
  );
  const dispute = get<{ n: number; respond_by: string | null; case_reference: string | null }>(
    `SELECT COUNT(*) AS n, MIN(d.respond_by) AS respond_by,
       (SELECT c.reference FROM disputes d2 JOIN cases c ON c.id = d2.case_id
        WHERE d2.merchant_id = ? AND d2.status IN ('evidence_needed', 'with_partner') ORDER BY d2.respond_by LIMIT 1) AS case_reference
     FROM disputes d WHERE d.merchant_id = ? AND d.status IN ('evidence_needed', 'with_partner')`,
    [merchantId, merchantId],
  );
  const diff = get<{ reference: string; n: number; amount: number }>(
    `SELECT s.reference, COUNT(d.id) AS n, SUM(d.amount) AS amount FROM settlements s JOIN settlement_differences d ON d.settlement_id = s.id
     WHERE s.merchant_id = ? AND d.status = 'checking' GROUP BY s.id ORDER BY s.due_at DESC LIMIT 1`,
    [merchantId],
  );
  const statement = get<{ name: string; created_at: string }>(
    "SELECT name, created_at FROM report_exports WHERE merchant_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
    [merchantId, iso(new Date(at.getTime() - 20 * DAY))],
  );
  return {
    failedToday: failure?.total ?? 0,
    topFailure: failure?.reason ?? null,
    disputes: { count: dispute?.n ?? 0, respondBy: dispute?.respond_by ?? null, caseReference: dispute?.case_reference ?? null },
    differences: diff ? { reference: diff.reference, count: diff.n, amount: diff.amount } : null,
    statement: statement ?? null,
    openCases: scalar<number>("SELECT COUNT(*) FROM cases WHERE merchant_id = ? AND status NOT IN ('resolved', 'closed')", [merchantId], 0),
  };
}

/** Open partner incidents that affect a channel this merchant accepts. */
export function activeNotices(channels: string | null): IncidentRow[] {
  const accepted = (channels ?? '').split(',').filter(Boolean);
  return all<IncidentRow>("SELECT * FROM incidents WHERE status <> 'resolved' AND merchant_notice IS NOT NULL ORDER BY opened_at DESC").filter(
    (i) => !i.channel || accepted.includes(i.channel),
  );
}

export function upcomingPayout(merchantId: number): { reference: string; payoutDay: string; net: number; account: string | null } | null {
  const next = nextPayout(merchantId);
  if (!next) return null;
  const account = get<{ account_number: string }>('SELECT account_number FROM settlement_accounts WHERE merchant_id = ? AND is_active = 1', [merchantId]);
  return { ...next, account: account ? account.account_number.slice(-4) : null };
}
