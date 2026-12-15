import { all, get } from '../db/core';
import type { SettlementAccountRow, SettlementDifferenceRow, SettlementRow } from '../db/types';
import { monthName } from '../lib/dates';
import { csvAmount, toCsv } from '../lib/files';
import { openBatches, payoutsOnHold } from './settlements';

/** What the merchant Settlements page shows: payouts, batches and differences under review. */

export const DIFFERENCE_TITLE: Record<SettlementDifferenceRow['kind'], string> = {
  missing_from_bank_file: 'Payment missing from the bank file',
  fee_charged_twice: 'Fee charged twice',
  payout_bounced: 'Payout returned by the bank',
  refund_deducted_twice: 'Refund deducted twice',
  not_in_our_records: 'Payment not in our records',
};

export interface PayoutSummary {
  /** The scheduled batch, or an estimate from payments not yet batched. */
  next: { reference: string; payoutDay: string; net: number; count: number; scheduled: boolean } | null;
  unbatched: { net: number; count: number; payoutDays: string[] };
  settled: { month: string; net: number; fees: number; batches: number };
  review: { amount: number; items: number; batches: string[]; answerBy: string | null };
  onHold: boolean;
}

/**
 * The month "Settled in" covers. In the first week of a month it is the month
 * just closed, so the card is never nearly empty; after that, this month so far.
 */
export function settledWindow(at: Date): { from: string; to: string; month: string } {
  const useLast = at.getUTCDate() <= 7;
  const from = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - (useLast ? 1 : 0), 1));
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  return { from: from.toISOString(), to: to.toISOString(), month: monthName(from) };
}

export function payoutSummary(merchantId: number, at: Date): PayoutSummary {
  const scheduled = get<SettlementRow>("SELECT * FROM settlements WHERE merchant_id = ? AND status = 'scheduled' ORDER BY due_at LIMIT 1", [merchantId]);
  const open = openBatches(merchantId);
  const next = scheduled
    ? { reference: scheduled.reference, payoutDay: scheduled.due_at.slice(0, 10), net: scheduled.net, count: scheduled.txn_count, scheduled: true }
    : open[0]
      ? { reference: open[0].reference, payoutDay: open[0].payoutDay, net: open[0].net, count: open[0].count, scheduled: false }
      : null;
  const window = settledWindow(at);
  const settled = get<{ batches: number; net: number; fees: number }>(
    `SELECT COUNT(*) AS batches, COALESCE(SUM(net), 0) AS net, COALESCE(SUM(fees), 0) AS fees FROM settlements
     WHERE merchant_id = ? AND status IN ('paid', 'under_review') AND paid_at >= ? AND paid_at < ?`,
    [merchantId, window.from, window.to],
  ) ?? { batches: 0, net: 0, fees: 0 };
  const differences = all<{ amount: number; reference: string; due_at: string | null }>(
    `SELECT d.amount, s.reference, c.due_at FROM settlement_differences d JOIN settlements s ON s.id = d.settlement_id
     LEFT JOIN cases c ON c.id = d.case_id WHERE s.merchant_id = ? AND d.status = 'checking' ORDER BY s.paid_at`,
    [merchantId],
  );
  const dues = differences.map((d) => d.due_at).filter((d): d is string => Boolean(d)).sort();
  return {
    next,
    unbatched: { net: open.reduce((sum, b) => sum + b.net, 0), count: open.reduce((sum, b) => sum + b.count, 0), payoutDays: open.map((b) => b.payoutDay) },
    settled: { month: window.month, ...settled },
    review: {
      amount: differences.reduce((sum, d) => sum + d.amount, 0),
      items: differences.length,
      batches: [...new Set(differences.map((d) => d.reference))],
      answerBy: dues[0] ?? null,
    },
    onHold: payoutsOnHold(merchantId),
  };
}

export interface ReviewBatch {
  batch: SettlementRow;
  differences: SettlementDifferenceRow[];
  amount: number;
  caseReference: string | null;
  caseDue: string | null;
  foundAt: string;
  raisedAt: string | null;
  /** Who at NkabomPay follows it up. */
  owner: string | null;
}

/** Batches with differences still being checked, newest first. */
export function batchesInReview(merchantId: number): ReviewBatch[] {
  const batches = all<SettlementRow>(
    `SELECT * FROM settlements s WHERE merchant_id = ?
       AND EXISTS (SELECT 1 FROM settlement_differences d WHERE d.settlement_id = s.id AND d.status = 'checking')
     ORDER BY COALESCE(paid_at, due_at) DESC`,
    [merchantId],
  );
  return batches.map((batch) => {
    const differences = all<SettlementDifferenceRow>("SELECT * FROM settlement_differences WHERE settlement_id = ? AND status = 'checking' ORDER BY id", [batch.id]);
    const caseId = differences.find((d) => d.case_id)?.case_id ?? null;
    const linked = caseId ? get<{ reference: string; due_at: string | null }>('SELECT reference, due_at FROM cases WHERE id = ?', [caseId]) : undefined;
    const raised = differences.map((d) => d.raised_at).filter((d): d is string => Boolean(d)).sort();
    return {
      batch,
      differences,
      amount: differences.reduce((sum, d) => sum + d.amount, 0),
      caseReference: linked?.reference ?? null,
      caseDue: linked?.due_at ?? null,
      foundAt: differences.map((d) => d.found_at).sort()[0],
      raisedAt: raised[0] ?? null,
      owner: differences.find((d) => d.owner)?.owner ?? null,
    };
  });
}

export interface BatchListRow extends SettlementRow {
  open_differences: number;
}

/** Months that have batches, newest first, as 'YYYY-MM' of the payout day. */
export function batchMonths(merchantId: number): string[] {
  return all<{ month: string }>('SELECT DISTINCT substr(due_at, 1, 7) AS month FROM settlements WHERE merchant_id = ? ORDER BY month DESC', [merchantId]).map((r) => r.month);
}

export function batchesForMonth(merchantId: number, month: string): BatchListRow[] {
  return all<BatchListRow>(
    `SELECT s.*, (SELECT COUNT(*) FROM settlement_differences d WHERE d.settlement_id = s.id AND d.status = 'checking') AS open_differences
     FROM settlements s WHERE s.merchant_id = ? AND substr(s.due_at, 1, 7) = ? ORDER BY s.due_at DESC, s.id DESC`,
    [merchantId, month],
  );
}

const STATUS_WORD: Record<SettlementRow['status'], string> = { scheduled: 'Scheduled', paid: 'Paid', under_review: 'Under review', bounced: 'Returned' };

export function batchesCsv(rows: readonly BatchListRow[]): string {
  return toCsv(
    ['Batch', 'Payments from', 'Payments to', 'Count', 'Gross (GHS)', 'Fees (GHS)', 'Refunds (GHS)', 'Net paid (GHS)', 'Status', 'Due', 'Paid at', 'Bank reference', 'Reconciled'],
    rows.map((r) => [
      r.reference, r.period_start, r.period_end, r.txn_count, csvAmount(r.gross), csvAmount(r.fees), csvAmount(r.refunds), csvAmount(r.net), STATUS_WORD[r.status],
      r.due_at.slice(0, 10), r.paid_at ? r.paid_at.slice(0, 16).replace('T', ' ') : '', r.bank_reference ?? '',
      r.reconciliation === 'matched' ? 'Matched' : r.reconciliation === 'differences' ? `${r.open_differences} differences` : 'Not yet',
    ]),
  );
}

export interface BatchDetail {
  batch: SettlementRow;
  account: SettlementAccountRow | null;
  differences: SettlementDifferenceRow[];
  caseReference: string | null;
  refundCount: number;
}

export function batchDetail(merchantId: number, reference: string): BatchDetail | null {
  const batch = get<SettlementRow>('SELECT * FROM settlements WHERE merchant_id = ? AND reference = ?', [merchantId, reference]);
  if (!batch) return null;
  const account = batch.settlement_account_id ? get<SettlementAccountRow>('SELECT * FROM settlement_accounts WHERE id = ?', [batch.settlement_account_id]) ?? null : null;
  const differences = all<SettlementDifferenceRow>('SELECT * FROM settlement_differences WHERE settlement_id = ? ORDER BY id', [batch.id]);
  const caseId = differences.find((d) => d.case_id)?.case_id ?? null;
  const caseReference = caseId ? get<{ reference: string }>('SELECT reference FROM cases WHERE id = ?', [caseId])?.reference ?? null : null;
  const refundCount = get<{ n: number }>('SELECT COUNT(*) AS n FROM refunds WHERE settlement_id = ?', [batch.id])?.n ?? 0;
  return { batch, account, differences, caseReference, refundCount };
}
