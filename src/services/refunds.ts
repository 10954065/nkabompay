import { all, get, run, scalar, transaction } from '../db/core';
import type { MembershipRow, RefundRow, TransactionRow } from '../db/types';
import { now } from '../lib/clock';
import { randomDigits } from '../lib/crypto';
import { DAY, MINUTE } from '../lib/dates';
import { cedis } from '../lib/money';
import { alertTeam } from './alerts';
import { audit, notify, sendMessage } from './notify';
import { access } from './permissions';
import { dispatchWebhook } from './webhooks';

/**
 * Refunds (Process 4). NkabomPay records the request and passes it to the
 * licensed PSP partner, who returns the money and decides the outcome.
 * Owners send refunds straight to the partner; Finance needs an Owner to approve.
 */

/** Payments older than this go through Support instead, because the partner needs a case. */
export const REFUND_WINDOW_DAYS = 90;
/** How long the partner takes in the demo. Real partners take up to 2 working days. */
export const PARTNER_REFUND_MINUTES = 2;

export class RefundError extends Error {}

export interface Actor {
  userId: number;
  name: string;
  membership: Pick<MembershipRow, 'role'> | null;
}

/** Money that can still be refunded: the amount less every refund that is not declined. */
export function refundableAmount(txn: Pick<TransactionRow, 'id' | 'amount'>): number {
  const taken = scalar<number>("SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE transaction_id = ? AND status <> 'declined'", [txn.id], 0);
  return Math.max(0, txn.amount - taken);
}

/** Too old for a direct refund, or disputed. Checked again when an Owner approves. */
function lateOrDisputed(txn: Pick<TransactionRow, 'id' | 'created_at'>, at: Date): string | null {
  if (at.getTime() - new Date(txn.created_at).getTime() > REFUND_WINDOW_DAYS * DAY) {
    return `This payment is more than ${REFUND_WINDOW_DAYS} days old. Raise a concern and NkabomPay will ask the partner.`;
  }
  if (get("SELECT 1 FROM disputes WHERE transaction_id = ? AND status IN ('evidence_needed', 'with_partner')", [txn.id])) {
    return 'The customer has disputed this payment. The partner settles it through the dispute.';
  }
  return null;
}

/** Why a payment cannot be refunded right now, or null when it can. */
export function refundBlocker(txn: TransactionRow, at: Date = now()): string | null {
  if (txn.status !== 'successful') return 'Only successful payments can be refunded.';
  const problem = lateOrDisputed(txn, at);
  if (problem) return problem;
  if (refundableAmount(txn) === 0) return 'This payment has already been refunded in full.';
  return null;
}

/** True when this person asked for the refund, so someone else must decide it. */
export function isRequester(refund: Pick<RefundRow, 'requested_by_user'>, actor: Pick<Actor, 'userId'>): boolean {
  return refund.requested_by_user === actor.userId;
}

function refundReference(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const reference = `RFD-${randomDigits(5)}`;
    if (!get('SELECT 1 FROM refunds WHERE reference = ?', [reference])) return reference;
  }
  throw new RefundError('Could not create a refund reference. Please try again.');
}

export interface RefundRequest {
  merchantId: number;
  reference: string;
  /** Pesewas. */
  amount: number;
  reason: string;
  actor: Actor;
}

export function validateRefund(txn: TransactionRow, amount: number, reason: string, at: Date = now()): string | null {
  const blocker = refundBlocker(txn, at);
  if (blocker) return blocker;
  if (!Number.isInteger(amount) || amount < 100) return 'Enter an amount of at least GH₵ 1.00.';
  const left = refundableAmount(txn);
  if (amount > left) return `You can refund at most ${cedis(left)} on this payment.`;
  if (reason.trim().length < 4) return 'Tell the partner why you are refunding, in a few words.';
  return null;
}

function getRefund(id: number): RefundRow {
  const refund = get<RefundRow>('SELECT * FROM refunds WHERE id = ?', [id]);
  if (!refund) throw new RefundError('That refund was not found.');
  return refund;
}

function owners(merchantId: number): number {
  return scalar<number>("SELECT COUNT(*) FROM memberships WHERE merchant_id = ? AND role = 'owner' AND status = 'active'", [merchantId], 0);
}

/** Records a refund request. Returns the new refund. */
export function requestRefund(req: RefundRequest, at: Date = now()): RefundRow {
  const level = access(req.actor.membership, 'request_refunds');
  if (level === 'no') throw new RefundError('Your role cannot request refunds. Ask an Owner or Finance.');
  return transaction(() => {
    const txn = get<TransactionRow>('SELECT * FROM transactions WHERE reference = ? AND merchant_id = ?', [req.reference, req.merchantId]);
    if (!txn) throw new RefundError('That payment was not found.');
    const problem = validateRefund(txn, req.amount, req.reason, at);
    if (problem) throw new RefundError(problem);
    const direct = level === 'yes';
    const reference = refundReference();
    const createdAt = at.toISOString();
    const id = run(
      `INSERT INTO refunds (reference, transaction_id, merchant_id, amount, reason, status, requested_by, requested_by_user, approved_by, approved_by_user, approved_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [reference, txn.id, req.merchantId, req.amount, req.reason.trim(), direct ? 'with_partner' : 'awaiting_approval', req.actor.name, req.actor.userId,
        direct ? req.actor.name : null, direct ? req.actor.userId : null, direct ? createdAt : null, createdAt],
    ).lastId;
    audit(req.actor.name, direct ? 'Refund sent to PSP partner' : 'Refund requested', { merchantId: req.merchantId, detail: `${reference} · ${cedis(req.amount)} on ${txn.reference}`, at: createdAt });
    if (!direct && owners(req.merchantId) > 0) {
      notify(req.merchantId, 'warning', 'Refund waiting for approval', {
        body: `${req.actor.name} asked to refund ${cedis(req.amount)} to ${txn.payer_name}.`,
        link: `/transactions/${txn.reference}`,
        at: createdAt,
      });
      alertTeam(req.merchantId, 'refunds', {
        subject: 'A refund needs your approval',
        body: `${req.actor.name} asked to refund ${cedis(req.amount)} to ${txn.payer_name} for payment ${txn.reference}. Open the payment in NkabomPay to approve or decline it.`,
        sms: `${req.actor.name} asked to refund ${cedis(req.amount)}. Approve or decline it in NkabomPay.`,
        at: createdAt,
        include: (p) => p.role === 'owner' && p.user_id !== req.actor.userId,
      });
    }
    return getRefund(id);
  });
}

function decide(refundId: number, merchantId: number, actor: Actor): RefundRow {
  if (access(actor.membership, 'approve_refunds') === 'no') throw new RefundError('Only an Owner can approve or decline refunds.');
  const refund = getRefund(refundId);
  if (refund.merchant_id !== merchantId) throw new RefundError('That refund was not found.');
  if (refund.status !== 'awaiting_approval') throw new RefundError('This refund has already been decided.');
  if (isRequester(refund, actor)) throw new RefundError('Someone other than the requester must approve this refund.');
  return refund;
}

export function approveRefund(refundId: number, merchantId: number, actor: Actor, at: Date = now()): RefundRow {
  return transaction(() => {
    const refund = decide(refundId, merchantId, actor);
    const txn = get<TransactionRow>('SELECT * FROM transactions WHERE id = ?', [refund.transaction_id]) as TransactionRow;
    const problem = lateOrDisputed(txn, at);
    if (problem) throw new RefundError(`${problem} Decline this request instead.`);
    if (refund.amount > txn.amount - scalar<number>("SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE transaction_id = ? AND status <> 'declined' AND id <> ?", [txn.id, refund.id], 0)) {
      throw new RefundError('Other refunds already cover this payment. Decline this one instead.');
    }
    run("UPDATE refunds SET status = 'with_partner', approved_by = ?, approved_by_user = ?, approved_at = ? WHERE id = ?", [actor.name, actor.userId, at.toISOString(), refund.id]);
    audit(actor.name, 'Refund approved', { merchantId, detail: `${refund.reference} · ${cedis(refund.amount)}`, at: at.toISOString() });
    return getRefund(refund.id);
  });
}

export function declineRefund(refundId: number, merchantId: number, actor: Actor, note: string, at: Date = now()): RefundRow {
  return transaction(() => {
    const refund = decide(refundId, merchantId, actor);
    run("UPDATE refunds SET status = 'declined', approved_by = ?, approved_by_user = ?, approved_at = ?, decline_note = ? WHERE id = ?", [
      actor.name, actor.userId, at.toISOString(), note.trim() || null, refund.id,
    ]);
    audit(actor.name, 'Refund declined', { merchantId, detail: `${refund.reference}${note.trim() ? ` · ${note.trim()}` : ''}`, at: at.toISOString() });
    return getRefund(refund.id);
  });
}

/** Refunds waiting for an Owner, newest first. */
export function pendingApprovals(merchantId: number): (RefundRow & { txn_reference: string; payer_name: string })[] {
  return all(
    `SELECT r.*, t.reference AS txn_reference, t.payer_name FROM refunds r JOIN transactions t ON t.id = r.transaction_id
     WHERE r.merchant_id = ? AND r.status = 'awaiting_approval' ORDER BY r.created_at DESC`,
    [merchantId],
  );
}

function tellPayer(refund: RefundRow, txn: TransactionRow, merchantName: string, at: string): void {
  const customer = txn.customer_id ? get<{ contact_key: string; email: string | null }>('SELECT contact_key, email FROM customers WHERE id = ?', [txn.customer_id]) : undefined;
  const body = `${merchantName} refunded ${cedis(refund.amount)} to you for payment ${txn.reference}. Ref ${refund.reference}.`;
  if (customer?.contact_key.startsWith('tel:')) sendMessage('sms', customer.contact_key.slice(4), body, { merchantId: refund.merchant_id, at });
  else if (customer?.email) sendMessage('email', customer.email, body, { subject: `Refund from ${merchantName}`, merchantId: refund.merchant_id, at });
}

/** The PSP partner finishes refunds it has held long enough. Returns how many finished. */
export function processPartnerRefunds(at: Date = now()): number {
  const cutoff = new Date(at.getTime() - PARTNER_REFUND_MINUTES * MINUTE).toISOString();
  const due = all<RefundRow>("SELECT * FROM refunds WHERE status = 'with_partner' AND COALESCE(approved_at, created_at) <= ?", [cutoff]);
  if (due.length === 0) return 0;
  transaction(() => {
    for (const refund of due) {
      const txn = get<TransactionRow>('SELECT * FROM transactions WHERE id = ?', [refund.transaction_id]);
      if (!txn) continue;
      const doneAt = at.toISOString();
      run("UPDATE refunds SET status = 'processed', processed_at = ? WHERE id = ?", [doneAt, refund.id]);
      const merchant = get<{ trading_name: string }>('SELECT trading_name FROM merchants WHERE id = ?', [refund.merchant_id]);
      tellPayer(refund, txn, merchant?.trading_name ?? 'The merchant', doneAt);
      notify(refund.merchant_id, 'success', `Refund ${refund.reference} processed`, {
        body: `${cedis(refund.amount)} went back to ${txn.payer_name}.${txn.mode === 'live' ? ' It comes off your next settlement.' : ''}`,
        link: `/transactions/${txn.reference}`,
        at: doneAt,
      });
      if (txn.mode === 'live') {
        alertTeam(refund.merchant_id, 'refunds', {
          subject: `Refund ${refund.reference} processed`,
          body: `The PSP partner sent ${cedis(refund.amount)} back to ${txn.payer_name}. It comes off your next settlement.`,
          at: doneAt,
        });
      }
      dispatchWebhook(refund.merchant_id, txn.mode, 'refund.processed', refund.reference, doneAt);
    }
  });
  return due.length;
}
