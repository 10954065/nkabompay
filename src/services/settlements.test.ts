import { beforeAll, describe, expect, it } from 'vitest';
import { all, get, run, scalar } from '../db/core';
import type { SettlementAccountRow, SettlementRow } from '../db/types';
import { MINUTE } from '../lib/dates';
import { ASANTEWAA, FINANCE, OWNER, SECOND_OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { BANK_CONFIRM_MINUTES, accountInReview, activeAccount, confirmAccountChanges, requestAccountChange, validateAccountChange } from './accountChange';
import type { AccountChangeInput } from './accountChange';
import { cancelApproval, decideApproval } from './approvalDecisions';
import { ApprovalError, pendingFor } from './approvals';
import { batchDetail, batchMonths, batchesCsv, batchesForMonth, batchesInReview, payoutSummary, settledWindow } from './payouts';
import { MIN_PAYOUT, payoutsOnHold, runSettlementCycle } from './settlements';

beforeAll(() => openDemoDatabase(), 120_000);

const withMerchant = <T extends { membership: object }>(actor: T) => ({ ...actor, membership: { ...actor.membership, merchant_id: ASANTEWAA } });
const AKOSUA = withMerchant(OWNER);
const KWABENA = withMerchant(SECOND_OWNER);
const AMA = withMerchant(FINANCE);

const NEW_ACCOUNT: AccountChangeInput = {
  kind: 'bank',
  provider: 'Stanbic Bank',
  branch: 'Airport City',
  accountNumber: '9040 1122 3344',
  proof: { name: 'stanbic-letter.pdf', size: 220_000 },
};

const at = (iso: string): Date => new Date(iso);

describe('settlement page figures', () => {
  it('shows the next payout, money under review and the month settled so far', () => {
    const s = payoutSummary(ASANTEWAA, SEEDED_AT);
    expect(s.next).not.toBeNull();
    expect(s.next!.net).toBeGreaterThan(0);
    expect(s.unbatched.count).toBeGreaterThan(0);
    expect(s.settled.month).toBe('December');
    expect(s.settled.batches).toBeGreaterThan(5);
    expect(s.review.items).toBe(2);
    expect(s.review.amount).toBeGreaterThan(0);
    expect(s.review.batches).toHaveLength(1);
    expect(s.onHold).toBe(false);
  });

  it('looks back at the month just closed during the first week', () => {
    expect(settledWindow(at('2026-12-03T10:00:00.000Z')).month).toBe('November');
    expect(settledWindow(at('2026-12-08T10:00:00.000Z')).month).toBe('December');
  });

  it('explains the batch under review with its case and both differences', () => {
    const [review] = batchesInReview(ASANTEWAA);
    expect(review.caseReference).toBe('SUP-3318');
    expect(review.differences.map((d) => d.kind).sort()).toEqual(['fee_charged_twice', 'missing_from_bank_file']);
    expect(review.differences.find((d) => d.kind === 'missing_from_bank_file')?.description).toMatch(/paid on \d+ \w{3}/);
    expect(review.amount).toBe(review.differences.reduce((sum, d) => sum + d.amount, 0));
    expect(review.raisedAt).not.toBeNull();
  });

  it('lists batches by payout month and exports them', () => {
    const [month] = batchMonths(ASANTEWAA);
    expect(month).toBe('2026-12');
    const rows = batchesForMonth(ASANTEWAA, month);
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.every((r) => r.due_at.startsWith('2026-12'))).toBe(true);
    const flagged = rows.find((r) => r.open_differences > 0);
    const csv = batchesCsv(rows);
    expect(csv.split('\r\n')[0]).toContain('Net paid (GHS)');
    if (flagged) expect(csv).toContain(`${flagged.open_differences} differences`);
  });

  it('opens one batch with its account, differences and case, and only for its own business', () => {
    const [review] = batchesInReview(ASANTEWAA);
    const detail = batchDetail(ASANTEWAA, review.batch.reference);
    expect(detail?.account?.account_number.slice(-4)).toBe('4821');
    expect(detail?.differences).toHaveLength(2);
    expect(detail?.caseReference).toBe('SUP-3318');
    const other = batchDetail(10311, review.batch.reference);
    if (other) expect(other.batch.merchant_id).toBe(10311);
    expect(batchDetail(ASANTEWAA, 'STL-0000')).toBeNull();
  });
});

describe('changing the settlement account', () => {
  it('checks the new account and the proof before anything is saved', () => {
    const current = activeAccount(ASANTEWAA);
    expect(validateAccountChange({ ...NEW_ACCOUNT, proof: null }, current).proof).toMatch(/bank letter/);
    expect(validateAccountChange({ ...NEW_ACCOUNT, proof: { name: 'letter.docx', size: 10 } }, current).proof).toMatch(/PDF/);
    expect(validateAccountChange({ ...NEW_ACCOUNT, accountNumber: '123' }, current).accountNumber).toMatch(/10 to 16 digits/);
    expect(validateAccountChange({ ...NEW_ACCOUNT, provider: current!.provider, accountNumber: current!.account_number }, current).accountNumber).toMatch(/already/);
  });

  it('only lets an owner ask', () => {
    expect(() => requestAccountChange(ASANTEWAA, NEW_ACCOUNT, AMA, SEEDED_AT)).toThrow(ApprovalError);
    expect(() => requestAccountChange(ASANTEWAA, NEW_ACCOUNT, { ...AKOSUA, membership: { ...AKOSUA.membership, merchant_id: 10311 } }, SEEDED_AT)).toThrow('Only an owner');
    expect(accountInReview(ASANTEWAA)).toBeUndefined();
  });

  it('can be declined by the second owner, leaving payouts as they were', () => {
    const id = requestAccountChange(ASANTEWAA, NEW_ACCOUNT, AKOSUA, SEEDED_AT);
    decideApproval(id, ASANTEWAA, 'decline', KWABENA, 'Wrong branch', SEEDED_AT);
    expect(accountInReview(ASANTEWAA)).toBeUndefined();
    expect(payoutsOnHold(ASANTEWAA)).toBe(false);
    const told = get<{ body: string }>("SELECT body FROM messages WHERE recipient = 'akosua@asantewaakitchen.com.gh' ORDER BY id DESC LIMIT 1");
    expect(told?.body).toContain('declined');
    expect(told?.body).toContain('Wrong branch');
  });

  it('can be withdrawn by the owner who asked, and by nobody else', () => {
    const id = requestAccountChange(ASANTEWAA, NEW_ACCOUNT, AKOSUA, SEEDED_AT);
    expect(() => cancelApproval(id, ASANTEWAA, KWABENA, SEEDED_AT)).toThrow('Only the person who asked');
    cancelApproval(id, ASANTEWAA, AKOSUA, SEEDED_AT);
    expect(accountInReview(ASANTEWAA)).toBeUndefined();
  });

  it('needs a second owner, pauses payouts, then pays the held batch to the new account', () => {
    const asked = at('2026-12-15T08:00:00.000Z');
    const id = requestAccountChange(ASANTEWAA, NEW_ACCOUNT, AKOSUA, asked);
    expect(pendingFor(ASANTEWAA, 'settlement_account', accountInReview(ASANTEWAA)!.id)?.id).toBe(id);
    expect(scalar<number>("SELECT COUNT(*) FROM messages WHERE recipient = 'kwabena@asantewaakitchen.com.gh' AND subject = 'Approve a settlement account change'", [], 0)).toBeGreaterThan(0);
    expect(() => requestAccountChange(ASANTEWAA, NEW_ACCOUNT, AKOSUA, asked)).toThrow('already in progress');

    expect(() => decideApproval(id, ASANTEWAA, 'approve', AKOSUA, '', asked)).toThrow('second owner');
    expect(() => decideApproval(id, ASANTEWAA, 'approve', AMA, '', asked)).toThrow('Only an owner');

    // Tuesday's batch is created overnight; the bank pays Asantewaa at about 09:39.
    runSettlementCycle(at('2026-12-15T00:30:00.000Z'), { sendNotices: false });
    const held = get<SettlementRow>("SELECT * FROM settlements WHERE merchant_id = ? AND status = 'scheduled' ORDER BY due_at LIMIT 1", [ASANTEWAA]);
    expect(held).toBeDefined();

    const approved = at('2026-12-15T09:38:00.000Z');
    decideApproval(id, ASANTEWAA, 'approve', KWABENA, '', approved);
    expect(payoutsOnHold(ASANTEWAA)).toBe(true);
    runSettlementCycle(at('2026-12-15T09:40:00.000Z'), { sendNotices: false });
    expect(get<{ status: string }>('SELECT status FROM settlements WHERE id = ?', [held!.id])?.status).toBe('scheduled');

    expect(confirmAccountChanges(new Date(approved.getTime() + (BANK_CONFIRM_MINUTES - 1) * MINUTE))).toBe(0);
    expect(confirmAccountChanges(at('2026-12-15T09:45:00.000Z'))).toBe(1);
    const fresh = activeAccount(ASANTEWAA) as SettlementAccountRow;
    expect(fresh).toMatchObject({ provider: 'Stanbic Bank', account_number: '904011223344', status: 'verified', account_name: 'ASANTEWAA KITCHEN LTD' });
    expect(scalar<number>("SELECT COUNT(*) FROM settlement_accounts WHERE merchant_id = ? AND status = 'replaced'", [ASANTEWAA], 0)).toBe(1);
    expect(payoutsOnHold(ASANTEWAA)).toBe(false);

    runSettlementCycle(at('2026-12-15T09:46:00.000Z'), { sendNotices: false });
    const paid = get<SettlementRow>('SELECT * FROM settlements WHERE id = ?', [held!.id]);
    expect(paid).toMatchObject({ status: 'paid', settlement_account_id: fresh.id });
    expect(paid!.paid_at).toBe(fresh.verified_at);
  });
});

// Runs last: its cycles move the clock past Asantewaa's next payout.
describe('minimum payout', () => {
  const LABONE = 10425;
  const insertPayment = (reference: string, amount: number, completedAt: string): void => {
    run(
      `INSERT INTO transactions (reference, merchant_id, mode, channel, source, payer_name, payer_contact, amount, fee, net, status, created_at, completed_at)
       VALUES (?, ?, 'live', 'momo_mtn', 'qr', 'Test payer', '024•••0000', ?, ?, ?, 'successful', ?, ?)`,
      [reference, LABONE, amount, Math.round(amount / 100), amount - Math.round(amount / 100), completedAt, completedAt],
    );
  };

  it('rolls a small day into the next batch instead of paying it alone', () => {
    run("UPDATE transactions SET status = 'failed' WHERE merchant_id = ? AND settlement_id IS NULL AND status = 'successful'", [LABONE]);
    insertPayment('NKP-MIN-0001', 3_000, '2026-12-15T12:00:00.000Z');
    runSettlementCycle(at('2026-12-16T00:30:00.000Z'), { sendNotices: false });
    const small = get<{ settlement_id: number | null }>("SELECT settlement_id FROM transactions WHERE reference = 'NKP-MIN-0001'");
    expect(small?.settlement_id).toBeNull();

    insertPayment('NKP-MIN-0002', 4_000, '2026-12-16T12:00:00.000Z');
    runSettlementCycle(at('2026-12-17T00:30:00.000Z'), { sendNotices: false });
    const ids = all<{ settlement_id: number | null }>("SELECT settlement_id FROM transactions WHERE reference IN ('NKP-MIN-0001', 'NKP-MIN-0002')");
    expect(ids[0].settlement_id).not.toBeNull();
    expect(ids[1].settlement_id).toBe(ids[0].settlement_id);
    const batch = get<SettlementRow>('SELECT * FROM settlements WHERE id = ?', [ids[0].settlement_id]);
    expect(batch).toMatchObject({ period_start: '2026-12-15', period_end: '2026-12-16', txn_count: 2 });
    expect(batch!.net).toBeGreaterThanOrEqual(MIN_PAYOUT);
  });
});
