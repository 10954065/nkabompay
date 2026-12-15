import { all, get, run, transaction } from '../db/core';
import type { SettlementRow } from '../db/types';
import { now } from '../lib/clock';
import { MINUTE, dayKey, fromDayKey, payoutDayFor } from '../lib/dates';
import { cedis } from '../lib/money';
import { REF_ALPHABET, randomString } from '../lib/crypto';
import { alertTeam } from './alerts';
import { notify } from './notify';
import { dispatchWebhook } from './webhooks';

/** Bank partner pays from 09:00; each merchant lands a few minutes apart. */
const PAYOUT_HOUR = 9;
const DUE_HOUR = 10;
/** Batches worth less than this roll over and are paid with the next one (GH₵ 50.00). */
export const MIN_PAYOUT = 5_000;

/** STL-1204 is the batch paid out on 4 December. */
export function settlementReference(payoutDay: string): string {
  return `STL-${payoutDay.slice(5, 7)}${payoutDay.slice(8, 10)}`;
}

function payoutMoment(payoutDay: string, merchantId: number): Date {
  const offsetMinutes = 5 + ((merchantId * 37) % 40);
  return new Date(fromDayKey(payoutDay).getTime() + PAYOUT_HOUR * 60 * MINUTE + offsetMinutes * MINUTE);
}

interface Settleable {
  id: number;
  amount: number;
  fee: number;
  day: string;
}

export interface OpenBatch {
  reference: string;
  payoutDay: string;
  periodStart: string;
  periodEnd: string;
  count: number;
  gross: number;
  fees: number;
  net: number;
}

function activeAccountId(merchantId: number): number | null {
  return get<{ id: number }>('SELECT id FROM settlement_accounts WHERE merchant_id = ? AND is_active = 1', [merchantId])?.id ?? null;
}

function uniqueReference(merchantId: number, base: string): string {
  if (!get('SELECT 1 FROM settlements WHERE merchant_id = ? AND reference = ?', [merchantId, base])) return base;
  for (const suffix of 'BCDEFGH') {
    const candidate = `${base}${suffix}`;
    if (!get('SELECT 1 FROM settlements WHERE merchant_id = ? AND reference = ?', [merchantId, candidate])) return candidate;
  }
  return `${base}-${randomString(3, REF_ALPHABET)}`;
}

function groupByPayoutDay(rows: Settleable[]): Map<string, Settleable[]> {
  const groups = new Map<string, Settleable[]>();
  for (const row of rows) {
    const payoutDay = payoutDayFor(row.day);
    const list = groups.get(payoutDay) ?? [];
    list.push(row);
    groups.set(payoutDay, list);
  }
  return groups;
}

/**
 * Closes every trading period whose payout day has arrived into a settlement batch
 * (Process 3, steps 1 and 2). Refunds processed since the last batch are deducted.
 * A period worth less than the minimum payout rolls into the next one.
 */
function createDueBatches(merchantId: number, today: string, createdAt: string): void {
  const rows = all<Settleable>(
    `SELECT id, amount, fee, substr(completed_at, 1, 10) AS day FROM transactions
     WHERE merchant_id = ? AND mode = 'live' AND status = 'successful' AND settlement_id IS NULL
       AND substr(completed_at, 1, 10) < ?`,
    [merchantId, today],
  );
  const groups = [...groupByPayoutDay(rows).entries()].filter(([payoutDay]) => payoutDay <= today).sort(([a], [b]) => a.localeCompare(b));
  let carried: Settleable[] = [];
  for (const [payoutDay, group] of groups) {
    const items = [...carried, ...group];
    const days = items.map((i) => i.day).sort();
    const gross = items.reduce((sum, i) => sum + i.amount, 0);
    const fees = items.reduce((sum, i) => sum + i.fee, 0);
    const refundRows = all<{ id: number; amount: number }>(
      `SELECT r.id, r.amount FROM refunds r JOIN transactions t ON t.id = r.transaction_id
       WHERE r.merchant_id = ? AND t.mode = 'live' AND r.status = 'processed' AND r.settlement_id IS NULL AND r.processed_at < ?`,
      [merchantId, `${payoutDay}T00:00:00.000Z`],
    );
    const refunds = refundRows.reduce((sum, r) => sum + r.amount, 0);
    if (gross - fees - refunds < MIN_PAYOUT) {
      carried = items;
      continue;
    }
    carried = [];
    const reference = uniqueReference(merchantId, settlementReference(payoutDay));
    const settlementId = run(
      `INSERT INTO settlements (reference, merchant_id, period_start, period_end, txn_count, gross, fees, refunds, net, status,
         reconciliation, settlement_account_id, due_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'pending', ?, ?, ?)`,
      [
        reference, merchantId, days[0], days[days.length - 1], items.length, gross, fees, refunds, gross - fees - refunds,
        activeAccountId(merchantId), `${payoutDay}T${String(DUE_HOUR).padStart(2, '0')}:00:00.000Z`, createdAt,
      ],
    ).lastId;
    for (let i = 0; i < items.length; i += 400) {
      const chunk = items.slice(i, i + 400).map((item) => item.id);
      run(`UPDATE transactions SET settlement_id = ? WHERE id IN (${chunk.map(() => '?').join(',')})`, [settlementId, ...chunk]);
    }
    refundRows.forEach((r) => run('UPDATE refunds SET settlement_id = ? WHERE id = ?', [settlementId, r.id]));
  }
}

/** True while a new settlement account waits for the bank partner to confirm it. Payouts pause until then. */
export function payoutsOnHold(merchantId: number): boolean {
  return Boolean(get("SELECT 1 FROM settlement_accounts WHERE merchant_id = ? AND status = 'pending' AND approved_by IS NOT NULL", [merchantId]));
}

/** Marks scheduled batches as paid once the bank partner's payout time has passed (steps 3 to 7). */
function payDueBatches(at: Date, sendNotices: boolean): void {
  const scheduled = all<SettlementRow>("SELECT * FROM settlements WHERE status = 'scheduled'");
  for (const batch of scheduled) {
    const payoutDay = batch.due_at.slice(0, 10);
    const dueAt = payoutMoment(payoutDay, batch.merchant_id);
    if (at < dueAt || payoutsOnHold(batch.merchant_id)) continue;
    // A batch held for an account change is paid to the new account, once the bank partner confirmed it.
    const accountId = activeAccountId(batch.merchant_id) ?? batch.settlement_account_id;
    const verifiedAt = get<{ verified_at: string | null }>('SELECT verified_at FROM settlement_accounts WHERE id = ?', [accountId])?.verified_at;
    const paidAt = verifiedAt && new Date(verifiedAt) > dueAt ? new Date(verifiedAt) : dueAt;
    run("UPDATE settlements SET status = 'paid', paid_at = ?, reconciliation = 'matched', bank_reference = ?, settlement_account_id = ? WHERE id = ?", [
      paidAt.toISOString(),
      `BNK-${randomString(10, '0123456789')}`,
      accountId,
      batch.id,
    ]);
    if (!sendNotices) continue;
    const account = get<{ account_number: string }>('SELECT account_number FROM settlement_accounts WHERE id = ?', [accountId]);
    const last4 = account?.account_number.slice(-4) ?? '0000';
    notify(batch.merchant_id, 'success', `Settlement ${batch.reference} paid`, {
      body: `${cedis(batch.net)} was paid to account ••••${last4} by the bank partner.`,
      link: '/settlements',
      at: paidAt.toISOString(),
    });
    alertTeam(batch.merchant_id, 'settlements', {
      subject: `Settlement ${batch.reference} paid`,
      body: `The bank partner paid ${cedis(batch.net)} to your account ending ${last4} for settlement ${batch.reference}. Open Settlements in NkabomPay for the payments it covers.`,
      sms: `${cedis(batch.net)} paid to account ending ${last4} (${batch.reference}).`,
      at: paidAt.toISOString(),
    });
    dispatchWebhook(batch.merchant_id, 'live', 'settlement.paid', batch.reference, paidAt.toISOString());
  }
}

/** Runs the daily settlement cycle up to the given moment. Safe to call repeatedly. */
export function runSettlementCycle(at: Date = now(), options: { sendNotices?: boolean } = {}): void {
  const today = dayKey(at);
  const merchants = all<{ id: number }>("SELECT id FROM merchants WHERE status = 'live'");
  transaction(() => {
    merchants.forEach((m) => createDueBatches(m.id, today, at.toISOString()));
    payDueBatches(at, options.sendNotices ?? true);
  });
}

/** Payments collected but not yet in a batch, grouped by the day they will be paid out. */
export function openBatches(merchantId: number): OpenBatch[] {
  const rows = all<Settleable>(
    `SELECT id, amount, fee, substr(completed_at, 1, 10) AS day FROM transactions
     WHERE merchant_id = ? AND mode = 'live' AND status = 'successful' AND settlement_id IS NULL`,
    [merchantId],
  );
  return [...groupByPayoutDay(rows).entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([payoutDay, items]) => {
      const days = items.map((i) => i.day).sort();
      const gross = items.reduce((sum, i) => sum + i.amount, 0);
      const fees = items.reduce((sum, i) => sum + i.fee, 0);
      return {
        reference: settlementReference(payoutDay),
        payoutDay,
        periodStart: days[0],
        periodEnd: days[days.length - 1],
        count: items.length,
        gross,
        fees,
        net: gross - fees,
      };
    });
}

/** The next money the merchant should expect: a scheduled batch, otherwise the earliest open one. */
export function nextPayout(merchantId: number): { reference: string; payoutDay: string; net: number } | null {
  const scheduled = get<{ reference: string; due_at: string; net: number }>(
    "SELECT reference, due_at, net FROM settlements WHERE merchant_id = ? AND status = 'scheduled' ORDER BY due_at LIMIT 1",
    [merchantId],
  );
  if (scheduled) return { reference: scheduled.reference, payoutDay: scheduled.due_at.slice(0, 10), net: scheduled.net };
  const open = openBatches(merchantId)[0];
  return open ? { reference: open.reference, payoutDay: open.payoutDay, net: open.net } : null;
}
