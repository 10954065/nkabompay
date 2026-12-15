import { beforeAll, describe, expect, it } from 'vitest';
import { all, get, scalar } from '../db/core';
import type { CaseRow, DisputeRow, Role } from '../db/types';
import { ACCOUNTANT, ASANTEWAA, DEVELOPER, OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { CaseError } from './cases';
import {
  DISPUTE_DECISION_MINUTES, caseDetail, decideDisputes, filesError, listCases, markCaseSolved, openCaseCount, raiseCase, rateCase, replyToCase,
  sendDisputeEvidence, subjectFrom, supportAccess, supportFigures,
} from './support';
import type { SupportActor } from './support';

beforeAll(() => openDemoDatabase(), 120_000);

type TeamActor = { userId: number; name: string; membership: { role: Role; outlet_id: number | null } };
const withMerchant = (actor: TeamActor): SupportActor => ({ ...actor, membership: { ...actor.membership, merchant_id: ASANTEWAA } });
const AKOSUA = withMerchant(OWNER);
const OFORI = withMerchant(ACCOUNTANT);
const KWESI = withMerchant(DEVELOPER);

function member(email: string): SupportActor {
  const m = get<{ user_id: number; display_name: string; role: Role; outlet_id: number | null }>(
    'SELECT user_id, display_name, role, outlet_id FROM memberships WHERE merchant_id = ? AND email = ?',
    [ASANTEWAA, email],
  )!;
  return { userId: m.user_id, name: m.display_name, membership: { role: m.role, outlet_id: m.outlet_id, merchant_id: ASANTEWAA } };
}

const references = (actor: SupportActor): string[] => listCases(ASANTEWAA, actor).map((c) => c.reference);
const caseRow = (reference: string): CaseRow => get<CaseRow>('SELECT * FROM cases WHERE reference = ?', [reference])!;
const minutesLater = (minutes: number): Date => new Date(SEEDED_AT.getTime() + minutes * 60_000);
const pdf = (name = 'delivery-note.pdf', size = 120_000) => ({ name, size });

describe('who sees which cases', () => {
  it('shows owners and accountants every case, but only accountants are read-only', () => {
    expect(supportAccess(AKOSUA.membership)).toEqual({ canView: true, seesAll: true, canAct: true });
    expect(supportAccess(OFORI.membership)).toEqual({ canView: true, seesAll: true, canAct: false });
    const owner = references(AKOSUA);
    expect(owner).toEqual(expect.arrayContaining(['SUP-3342', 'SUP-3318', 'SUP-3307', 'SUP-3299', 'SUP-3251', 'SUP-3328']));
    expect(references(OFORI)).toEqual(owner);
  });

  it('shows outlet managers and developers only the cases they opened', () => {
    const kojo = member('kojo@asantewaakitchen.com.gh');
    expect(supportAccess(kojo.membership).seesAll).toBe(false);
    expect(references(kojo)).toEqual(['SUP-3328']);
    expect(references(KWESI)).toEqual([]);
    expect(caseDetail('SUP-3342', ASANTEWAA, kojo)).toBeNull();
  });

  it('never shows another business its cases', () => {
    const elsewhere = { ...AKOSUA, membership: { ...AKOSUA.membership!, merchant_id: 10311 } };
    expect(listCases(ASANTEWAA, elsewhere)).toEqual([]);
    expect(references(AKOSUA)).not.toContain('SUP-3345');
  });
});

describe('figures and the case list', () => {
  it("counts open cases, cases waiting on the business and this month's resolutions", () => {
    const f = supportFigures(ASANTEWAA, AKOSUA, SEEDED_AT);
    expect(f.open).toBe(4);
    expect(f.waiting).toBe(2);
    expect(f.month).toBe('December');
    expect(f.resolvedThisMonth).toBeGreaterThanOrEqual(1);
    expect(openCaseCount(ASANTEWAA, AKOSUA)).toBe(4);
    expect(openCaseCount(ASANTEWAA, member('kojo@asantewaakitchen.com.gh'))).toBe(0);
  });

  it('measures the first reply only on cases the business raised', () => {
    const f = supportFigures(ASANTEWAA, AKOSUA, SEEDED_AT);
    expect(f.medianFirstReplyMs).not.toBeNull();
    expect(f.medianFirstReplyMs!).toBeGreaterThan(60 * 60_000);
    expect(f.medianFirstReplyMs!).toBeLessThan(4 * 60 * 60_000);
  });

  it('lists the newest activity first and names the kind of case', () => {
    const list = listCases(ASANTEWAA, AKOSUA);
    const updated = list.map((c) => c.updated_at);
    expect(updated).toEqual([...updated].sort().reverse());
    expect(list.find((c) => c.reference === 'SUP-3342')?.kind).toBe('Chargeback request on card payment');
    expect(list.find((c) => c.reference === 'SUP-3318')?.kind).toBe('Settlement difference');
  });

  it('opens a case with its thread, payment and dispute', () => {
    const detail = caseDetail('sup-3342', ASANTEWAA, AKOSUA)!;
    expect(detail.case.status).toBe('waiting_on_merchant');
    expect(detail.dispute?.status).toBe('evidence_needed');
    expect(detail.payment?.amount).toBe(64_000);
    expect(detail.messages.length).toBeGreaterThanOrEqual(2);
    expect(caseDetail('SUP-3318', ASANTEWAA, AKOSUA)?.batch?.reference).toMatch(/^STL-/);
  });
});

describe('opening a case', () => {
  it('takes the title from the first sentence of the description', () => {
    expect(subjectFrom('Customer says GH₵ 312 left her wallet but the payment shows as failed. She paid at 9am.')).toBe(
      'Customer says GH₵ 312 left her wallet but the payment shows as failed',
    );
    const long = subjectFrom('The monthly statement for the East Legon outlet shows the wrong totals for every day in the second half of the month');
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith('...')).toBe(true);
  });

  it('links a payment the person can see and routes the case', () => {
    const txn = get<{ reference: string; id: number }>("SELECT reference, id FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'failed' LIMIT 1", [ASANTEWAA])!;
    const reference = raiseCase(
      { merchantId: ASANTEWAA, topic: 'payment', description: 'Customer says the money left her wallet but the payment shows as failed.', reference: ` ${txn.reference.toLowerCase()} ` },
      AKOSUA,
      SEEDED_AT,
    );
    const opened = caseRow(reference);
    expect(opened.transaction_id).toBe(txn.id);
    expect(opened.raised_by_user).toBe(AKOSUA.userId);
    expect(opened.status).toBe('new');
    expect(opened.owner_party).toBe('NkabomPay, then the licensed PSP partner');
  });

  it('links a settlement batch for people who can see settlements', () => {
    const batch = get<{ id: number; reference: string }>('SELECT id, reference FROM settlements WHERE merchant_id = ? LIMIT 1', [ASANTEWAA])!;
    const description = 'This batch arrived a day later than usual.';
    const reference = raiseCase({ merchantId: ASANTEWAA, topic: 'settlement', description, reference: batch.reference }, AKOSUA, SEEDED_AT);
    expect(caseRow(reference).settlement_id).toBe(batch.id);
    const kojo = member('kojo@asantewaakitchen.com.gh');
    expect(() => raiseCase({ merchantId: ASANTEWAA, topic: 'settlement', description, reference: batch.reference }, kojo)).toThrow('No payment or settlement batch');
  });

  it('keeps outlet managers to payments from their own outlet', () => {
    const kojo = member('kojo@asantewaakitchen.com.gh');
    const outlet = kojo.membership!.outlet_id;
    const other = get<{ reference: string }>("SELECT reference FROM transactions WHERE merchant_id = ? AND mode = 'live' AND outlet_id <> ? LIMIT 1", [ASANTEWAA, outlet])!;
    const own = get<{ reference: string }>("SELECT reference FROM transactions WHERE merchant_id = ? AND mode = 'live' AND outlet_id = ? LIMIT 1", [ASANTEWAA, outlet])!;
    const description = 'The receipt printer shows a different amount from the payment.';
    expect(() => raiseCase({ merchantId: ASANTEWAA, topic: 'payment', description, reference: other.reference }, kojo)).toThrow(CaseError);
    const reference = raiseCase({ merchantId: ASANTEWAA, topic: 'payment', description, reference: own.reference }, kojo, SEEDED_AT);
    expect(references(kojo)).toContain(reference);
  });

  it('refuses accountants, unknown references and empty descriptions', () => {
    expect(() => raiseCase({ merchantId: ASANTEWAA, topic: 'tools', description: 'The report download does not start.', reference: '' }, OFORI)).toThrow('Accountants');
    expect(() => raiseCase({ merchantId: ASANTEWAA, topic: 'payment', description: 'Where is this payment from yesterday?', reference: 'NKP-0000-ZZZZZ' }, AKOSUA)).toThrow('No payment');
    expect(() => raiseCase({ merchantId: ASANTEWAA, topic: 'tools', description: 'Broken', reference: '' }, AKOSUA)).toThrow('Tell us what happened');
  });
});

describe('answering a case', () => {
  it('moves a case back to NkabomPay once the business answers', () => {
    replyToCase('SUP-3299', ASANTEWAA, AKOSUA, 'Both owners have signed. The agreement is attached.', [pdf('partner-agreement-signed.pdf')], minutesLater(1));
    const detail = caseDetail('SUP-3299', ASANTEWAA, AKOSUA)!;
    expect(detail.case.status).toBe('in_progress');
    const last = detail.messages[detail.messages.length - 1];
    expect(last.author_kind).toBe('merchant');
    expect(last.attachments.map((a) => a.file_name)).toEqual(['partner-agreement-signed.pdf']);
    expect(last.attachments[0].content_type).toBe('application/pdf');
  });

  it('keeps a dispute waiting until the evidence arrives', () => {
    replyToCase('SUP-3342', ASANTEWAA, AKOSUA, 'We are finding the rider log now.', [], minutesLater(2));
    expect(caseRow('SUP-3342').status).toBe('waiting_on_merchant');
  });

  it('checks the files and who is answering', () => {
    expect(filesError([pdf('setup.exe')])).toContain('not a PDF');
    expect(filesError([pdf('huge.png', 11 * 1024 * 1024)])).toContain('larger than 10 MB');
    expect(filesError(Array.from({ length: 6 }, (_, i) => pdf(`page-${i}.jpg`)))).toContain('up to 5 files');
    expect(() => replyToCase('SUP-3307', ASANTEWAA, OFORI, 'Any news?')).toThrow('Accountants');
    expect(() => replyToCase('SUP-3307', ASANTEWAA, AKOSUA, ' ')).toThrow('Write a reply');
    expect(() => replyToCase('SUP-3251', ASANTEWAA, AKOSUA, 'One more thing.')).toThrow('closed');
  });
});

describe('dispute evidence and the partner decision', () => {
  it('needs an explanation and at least one file', () => {
    expect(() => sendDisputeEvidence('SUP-3342', ASANTEWAA, AKOSUA, 'The rider delivered it.', [], minutesLater(3))).toThrow('Attach at least one file');
    expect(() => sendDisputeEvidence('SUP-3342', ASANTEWAA, AKOSUA, 'Too short', [pdf()], minutesLater(3))).toThrow('Explain');
  });

  it('sends the evidence to the PSP partner, who decides after a few minutes', () => {
    const sent = minutesLater(3);
    const explanation = 'Our rider delivered the order at 19:40 and the customer signed the delivery note.';
    sendDisputeEvidence('SUP-3342', ASANTEWAA, AKOSUA, explanation, [pdf(), pdf('rider-log.jpg', 80_000)], sent);
    const dispute = get<DisputeRow>("SELECT d.* FROM disputes d JOIN cases c ON c.id = d.case_id WHERE c.reference = 'SUP-3342'")!;
    expect(dispute.status).toBe('with_partner');
    expect(dispute.evidence_at).toBe(sent.toISOString());
    expect(caseRow('SUP-3342').status).toBe('with_partner');
    expect(() => sendDisputeEvidence('SUP-3342', ASANTEWAA, AKOSUA, 'Sending the same evidence again.', [pdf()], minutesLater(4))).toThrow('already been sent');
    expect(() => markCaseSolved('SUP-3342', ASANTEWAA, AKOSUA, minutesLater(4))).toThrow('PSP partner decides');

    expect(decideDisputes(minutesLater(3 + DISPUTE_DECISION_MINUTES - 1))).toBe(0);
    expect(decideDisputes(minutesLater(3 + DISPUTE_DECISION_MINUTES))).toBe(1);
    expect(get<{ status: string }>('SELECT status FROM disputes WHERE id = ?', [dispute.id])?.status).toBe('won');
    expect(caseRow('SUP-3342').status).toBe('resolved');
    expect(scalar<number>("SELECT COUNT(*) FROM notifications WHERE merchant_id = ? AND title LIKE 'Dispute SUP-3342%'", [ASANTEWAA], 0)).toBe(1);
  });
});

describe('closing and rating cases', () => {
  it('lets the business mark a case solved', () => {
    markCaseSolved('SUP-3307', ASANTEWAA, AKOSUA, minutesLater(10));
    const solved = caseRow('SUP-3307');
    expect(solved.status).toBe('resolved');
    expect(solved.resolved_at).toBe(minutesLater(10).toISOString());
    expect(() => markCaseSolved('SUP-3307', ASANTEWAA, AKOSUA)).toThrow('already closed');
  });

  it('takes one rating from 1 to 5 once a case is resolved', () => {
    const kojo = member('kojo@asantewaakitchen.com.gh');
    expect(() => rateCase('SUP-3328', ASANTEWAA, kojo, 6)).toThrow('between 1 and 5');
    rateCase('SUP-3328', ASANTEWAA, kojo, 4);
    expect(caseRow('SUP-3328').rating).toBe(4);
    expect(() => rateCase('SUP-3328', ASANTEWAA, kojo, 5)).toThrow('already been rated');
    expect(() => rateCase('SUP-3318', ASANTEWAA, AKOSUA, 5)).toThrow('once it is resolved');
    expect(() => rateCase('SUP-3307', ASANTEWAA, OFORI, 5)).toThrow('Accountants');
  });

  it('records each action in the audit log', () => {
    const actions = all<{ action: string }>('SELECT action FROM audit_log WHERE merchant_id = ?', [ASANTEWAA]).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['Support case opened', 'Replied to support case', 'Dispute evidence sent', 'Support case marked solved', 'Support case rated']));
  });
});
