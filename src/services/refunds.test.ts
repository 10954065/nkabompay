import { beforeAll, describe, expect, it } from 'vitest';
import { get, run, scalar } from '../db/core';
import type { RefundRow, TransactionRow } from '../db/types';
import { MINUTE, addDays } from '../lib/dates';
import { ACCOUNTANT, ASANTEWAA, FINANCE, OWNER, SECOND_OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { PARTNER_REFUND_MINUTES, RefundError, approveRefund, declineRefund, processPartnerRefunds, refundableAmount, requestRefund } from './refunds';
import { runSettlementCycle } from './settlements';

beforeAll(() => openDemoDatabase(), 120_000);

/** A recent successful payment from a mobile money customer, without refunds or disputes. */
function freshPayment(mode: 'live' | 'test' = 'live', skip = 0): TransactionRow {
  return get<TransactionRow>(
    `SELECT t.* FROM transactions t JOIN customers c ON c.id = t.customer_id
     WHERE t.merchant_id = ? AND t.mode = ? AND t.status = 'successful' AND t.channel LIKE 'momo%' AND c.contact_key LIKE 'tel:%'
       AND t.amount >= 5000 AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.transaction_id = t.id)
       AND NOT EXISTS (SELECT 1 FROM disputes d WHERE d.transaction_id = t.id)
     ORDER BY t.created_at DESC LIMIT 1 OFFSET ?`,
    [ASANTEWAA, mode, skip],
  ) as TransactionRow;
}

describe('refunds', () => {
  it('sends an Owner refund straight to the PSP partner', () => {
    const txn = freshPayment();
    const refund = requestRefund({ merchantId: ASANTEWAA, reference: txn.reference, amount: txn.amount, reason: 'Order cancelled', actor: OWNER }, SEEDED_AT);
    expect(refund).toMatchObject({ status: 'with_partner', approved_by: 'Akosua Mensah', amount: txn.amount });
    expect(refund.reference).toMatch(/^RFD-\d{5}$/);
    expect(refundableAmount(txn)).toBe(0);
  });

  it('holds a Finance refund until a different Owner approves it', () => {
    const txn = freshPayment('live', 1);
    const refund = requestRefund({ merchantId: ASANTEWAA, reference: txn.reference, amount: 2000, reason: 'Wrong item served', actor: FINANCE }, SEEDED_AT);
    expect(refund.status).toBe('awaiting_approval');
    const notice = get<{ link: string }>("SELECT link FROM notifications WHERE title = 'Refund waiting for approval' ORDER BY id DESC LIMIT 1");
    expect(notice?.link).toBe(`/transactions/${txn.reference}`);

    expect(() => approveRefund(refund.id, ASANTEWAA, FINANCE, SEEDED_AT)).toThrow(RefundError);
    expect(() => approveRefund(refund.id, 99999, SECOND_OWNER, SEEDED_AT)).toThrow('not found');
    const approved = approveRefund(refund.id, ASANTEWAA, SECOND_OWNER, SEEDED_AT);
    expect(approved).toMatchObject({ status: 'with_partner', approved_by: 'Kwabena Mensah' });
    expect(() => approveRefund(refund.id, ASANTEWAA, SECOND_OWNER, SEEDED_AT)).toThrow('already been decided');
  });

  it('knows the requester by user, not by name', () => {
    const txn = freshPayment('live', 4);
    const refund = requestRefund({ merchantId: ASANTEWAA, reference: txn.reference, amount: 1500, reason: 'Short delivery', actor: FINANCE }, SEEDED_AT);
    expect(refund.requested_by_user).toBe(FINANCE.userId);
    const sameUserAsOwner = { ...FINANCE, membership: { role: 'owner' as const, outlet_id: null } };
    expect(() => approveRefund(refund.id, ASANTEWAA, sameUserAsOwner, SEEDED_AT)).toThrow(/Someone other than the requester/);
    const ownerWithSameName = { ...SECOND_OWNER, name: FINANCE.name };
    expect(approveRefund(refund.id, ASANTEWAA, ownerWithSameName, SEEDED_AT)).toMatchObject({ status: 'with_partner', approved_by_user: SECOND_OWNER.userId });
  });

  it('checks the refund window again when an Owner approves late', () => {
    const txn = freshPayment('live', 5);
    const refund = requestRefund({ merchantId: ASANTEWAA, reference: txn.reference, amount: 1200, reason: 'Cold food', actor: FINANCE }, SEEDED_AT);
    const muchLater = addDays(new Date(txn.created_at), 91);
    expect(() => approveRefund(refund.id, ASANTEWAA, OWNER, muchLater)).toThrow(/more than 90 days old/);
    expect(declineRefund(refund.id, ASANTEWAA, OWNER, 'Too late', muchLater).status).toBe('declined');
  });

  it('never refunds more than was paid, and frees the amount when declined', () => {
    const txn = freshPayment('live', 2);
    const half = Math.floor(txn.amount / 2);
    const first = requestRefund({ merchantId: ASANTEWAA, reference: txn.reference, amount: half, reason: 'Half portion', actor: FINANCE }, SEEDED_AT);
    expect(() => requestRefund({ merchantId: ASANTEWAA, reference: txn.reference, amount: txn.amount, reason: 'Again', actor: OWNER }, SEEDED_AT)).toThrow(/at most/);
    declineRefund(first.id, ASANTEWAA, OWNER, 'Customer took the food', SEEDED_AT);
    expect(refundableAmount(txn)).toBe(txn.amount);
  });

  it('refuses roles without refund rights, failed payments and bad amounts', () => {
    const txn = freshPayment('live', 3);
    const base = { merchantId: ASANTEWAA, reference: txn.reference, amount: 1000, reason: 'Order cancelled' };
    expect(() => requestRefund({ ...base, actor: ACCOUNTANT }, SEEDED_AT)).toThrow(/cannot request refunds/);
    expect(() => requestRefund({ ...base, amount: 50, actor: OWNER }, SEEDED_AT)).toThrow(/at least/);
    expect(() => requestRefund({ ...base, reason: '', actor: OWNER }, SEEDED_AT)).toThrow(/why/);
    const failed = get<{ reference: string }>("SELECT reference FROM transactions WHERE merchant_id = ? AND status = 'failed' LIMIT 1", [ASANTEWAA]);
    expect(() => requestRefund({ ...base, reference: failed?.reference ?? '', actor: OWNER }, SEEDED_AT)).toThrow(/Only successful/);
    expect(() => requestRefund({ ...base, reference: 'NKP-0000-XXXXX', actor: OWNER }, SEEDED_AT)).toThrow(/not found/);
  });

  it('lets the partner finish refunds after its processing time, telling the payer', () => {
    const txn = freshPayment('live', 4);
    const refund = requestRefund({ merchantId: ASANTEWAA, reference: txn.reference, amount: 1500, reason: 'Missing drink', actor: OWNER }, SEEDED_AT);
    expect(processPartnerRefunds(new Date(SEEDED_AT.getTime() + MINUTE))).toBe(0);
    expect(processPartnerRefunds(new Date(SEEDED_AT.getTime() + (PARTNER_REFUND_MINUTES + 1) * MINUTE))).toBeGreaterThan(0);
    const done = get<RefundRow>('SELECT * FROM refunds WHERE id = ?', [refund.id]);
    expect(done?.status).toBe('processed');
    const phone = get<{ contact_key: string }>('SELECT contact_key FROM customers WHERE id = ?', [txn.customer_id])?.contact_key.slice(4);
    const sms = get<{ body: string }>("SELECT body FROM messages WHERE channel = 'sms' AND recipient = ? ORDER BY id DESC LIMIT 1", [phone]);
    expect(sms?.body).toContain(refund.reference);
  });

  it('takes live refunds off the next payout but never test ones', () => {
    const test = get<TransactionRow>("SELECT * FROM transactions WHERE merchant_id = ? AND mode = 'test' AND status = 'successful' AND amount >= 1000 LIMIT 1", [ASANTEWAA]) as TransactionRow;
    run("UPDATE transactions SET created_at = ?, completed_at = ? WHERE id = ?", [SEEDED_AT.toISOString(), SEEDED_AT.toISOString(), test.id]);
    const testRefund = requestRefund({ merchantId: ASANTEWAA, reference: test.reference, amount: 500, reason: 'Testing refunds', actor: OWNER }, SEEDED_AT);
    processPartnerRefunds(new Date(SEEDED_AT.getTime() + 10 * MINUTE));
    runSettlementCycle(addDays(SEEDED_AT, 1), { sendNotices: false });
    expect(get<{ settlement_id: number | null }>('SELECT settlement_id FROM refunds WHERE id = ?', [testRefund.id])?.settlement_id).toBeNull();
    const live = scalar<number>(
      "SELECT COUNT(*) FROM refunds r JOIN transactions t ON t.id = r.transaction_id WHERE t.mode = 'live' AND r.status = 'processed' AND r.settlement_id IS NOT NULL AND r.processed_at >= ?",
      [SEEDED_AT.toISOString()],
      0,
    );
    expect(live).toBeGreaterThan(0);
    const mismatched = scalar<number>(
      'SELECT COUNT(*) FROM settlements s WHERE s.refunds <> (SELECT COALESCE(SUM(amount), 0) FROM refunds r WHERE r.settlement_id = s.id) OR s.net <> s.gross - s.fees - s.refunds',
      [],
      0,
    );
    expect(mismatched).toBe(0);
  });
});
