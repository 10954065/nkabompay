import { beforeAll, describe, expect, it } from 'vitest';
import { all, get, scalar } from '../db/core';
import type { MerchantRow } from '../db/types';
import { SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { openDecisions, recordDecision } from './decisions';
import { replaceReturnedDocument } from './onboarding';
import {
  applicationView, completeTraining, finishDocumentCheck, onboardingQueue, reassignApplication, recordBankResult, recordKybResult, recordMerchantId, reviewDocument,
  setRiskLevel, setUpDashboard, trackFirstMoney,
} from './opsOnboarding';
import { allProcessHealth, incidentFigures, onboardingFigures, onboardingSteps, settlementFigures, supportFigures } from './opsHealth';
import { StaffError, recentOpsActions } from './staff';
import { loadSession, restoreSession } from './auth';
import {
  caseThread, deskCounts, differenceDesk, incidentBoard, markFixed, openIncident, raiseDifference, resolveCase, resolveDifference, resolveIncident, setCaseStatus, staffReply,
  writeReview,
} from './opsDesk';
import type { StaffActor } from './staff';

beforeAll(() => openDemoDatabase(), 120_000);

const later = (minutes: number): Date => new Date(SEEDED_AT.getTime() + minutes * 60_000);
const staffActor = (email: string): StaffActor => {
  const u = get<{ id: number; first_name: string; last_name: string; staff_team: string }>('SELECT * FROM users WHERE email = ?', [email])!;
  return { userId: u.id, name: `${u.first_name} ${u.last_name}`, team: u.staff_team };
};
const KWAME = (): StaffActor => staffActor('kwame.asare@nkabompay.com.gh');
const merchant = (id: number): MerchantRow => get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [id])!;
const lastEmailTo = (email: string): string => get<{ body: string }>("SELECT body FROM messages WHERE channel = 'email' AND recipient = ? ORDER BY id DESC LIMIT 1", [email])?.body ?? '';
const SPINTEX = 10507;

describe('the operations console', () => {
  it('is for NkabomPay staff only', () => {
    expect(() => onboardingQueue({ userId: 9 })).toThrow(StaffError);
    expect(onboardingQueue(KWAME(), SEEDED_AT)).toHaveLength(7);
  });

  it('lists applications longest waiting first, flagging the late ones', () => {
    const queue = onboardingQueue(KWAME(), SEEDED_AT);
    expect(queue[0]).toMatchObject({ name: 'Volta Fresh Juices', step: 6, late: true, handler: 'Abena Darko' });
    expect(queue.at(-1)).toMatchObject({ name: 'Spintex Auto Parts', step: 3, late: false });
  });

  it('measures each step from its timings', () => {
    const steps = onboardingSteps(SEEDED_AT);
    expect(steps.find((s) => s.n === 6)).toMatchObject({ measured: true, state: 'stuck', waiting: 2 });
    expect(steps.find((s) => s.n === 3)?.measured).toBe(true);
    const f = onboardingFigures(SEEDED_AT);
    expect(f).toMatchObject({ inProgress: 7, waitingOnMerchant: 2, liveThisWeek: 7, liveLastWeek: 2, onTimeCount: [8, 12] });
  });
});

describe('moving an application through Process 1', () => {
  it('returns a document, takes the replacement and finishes the check', () => {
    const kwame = KWAME();
    expect(() => finishDocumentCheck(SPINTEX, kwame, later(1))).toThrow('Accept or return every uploaded document first');
    for (const d of applicationView(SPINTEX, kwame).documents) {
      if (d.kind === 'proof_of_address') expect(() => reviewDocument(SPINTEX, d.kind, 'return', 'no', kwame, later(1))).toThrow('Say what is wrong');
      reviewDocument(SPINTEX, d.kind, d.kind === 'proof_of_address' ? 'return' : 'accept', 'The utility bill is older than 3 months', kwame, later(1));
    }
    expect(finishDocumentCheck(SPINTEX, kwame, later(2))).toBe('returned');
    expect(merchant(SPINTEX)).toMatchObject({ onboarding_step: 2, waiting_on: 'Merchant to send 1 document again' });
    expect(lastEmailTo(merchant(SPINTEX).email)).toContain('Proof of business address (The utility bill is older than 3 months)');

    const owner = get<{ user_id: number }>("SELECT user_id FROM memberships WHERE merchant_id = ? AND role = 'owner'", [SPINTEX])!;
    const file = { name: 'ecg-bill-november.pdf', size: 90_000 };
    expect(() => replaceReturnedDocument(SPINTEX, 'proof_of_address', file, { userId: 9, name: 'Akosua Mensah' })).toThrow('Only an owner of this business');
    expect(() => replaceReturnedDocument(SPINTEX, 'owner_id', file, { userId: owner.user_id, name: 'Kwabena Ofosu' })).toThrow('We already have this document');
    expect(replaceReturnedDocument(SPINTEX, 'proof_of_address', file, { userId: owner.user_id, name: 'Kwabena Ofosu' })).toEqual({ backWithUs: true });
    expect(merchant(SPINTEX).onboarding_step).toBe(3);
    reviewDocument(SPINTEX, 'proof_of_address', 'accept', '', kwame, later(3));
    expect(finishDocumentCheck(SPINTEX, kwame, later(4))).toBe('risk_review');
    expect(merchant(SPINTEX).onboarding_step).toBe(4);
  });

  it('refuses an action for a step the application is not at', () => {
    expect(() => recordBankResult(SPINTEX, 'confirmed', '', KWAME(), later(5))).toThrow('no longer at step 5');
  });

  it('takes the application through the partner steps and live', () => {
    const kwame = KWAME();
    expect(() => setRiskLevel(SPINTEX, 'low', 'ok', kwame, later(5))).toThrow('reason');
    setRiskLevel(SPINTEX, 'medium', 'Auto parts dealer; expected sales checked against bank statements.', kwame, later(5));
    recordBankResult(SPINTEX, 'confirmed', '', kwame, later(6));
    expect(get('SELECT status, is_active FROM settlement_accounts WHERE merchant_id = ? ORDER BY id DESC LIMIT 1', [SPINTEX])).toEqual({ status: 'verified', is_active: 1 });
    recordKybResult(SPINTEX, 'approved', ['momo_mtn', 'card_visa', 'bank_transfer'], '', kwame, later(7));
    expect(merchant(SPINTEX).approved_channels).toBe('momo_mtn,card_visa');
    expect(() => recordMerchantId(SPINTEX, 'PSP-M-10507', 50_000, kwame, later(8))).toThrow('daily limit');
    recordMerchantId(SPINTEX, 'psp-m-10507', 2_000_000, kwame, later(8));
    setUpDashboard(SPINTEX, kwame, later(9));
    expect(scalar<number>("SELECT COUNT(*) FROM outlets WHERE merchant_id = ? AND status = 'active'", [SPINTEX], 0)).toBe(1);
    expect(scalar<number>('SELECT COUNT(*) FROM counters c JOIN outlets o ON o.id = c.outlet_id WHERE o.merchant_id = ?', [SPINTEX], 0)).toBe(1);
    expect(() => completeTraining(SPINTEX, false, kwame, later(10))).toThrow('test payment');
    completeTraining(SPINTEX, true, kwame, later(10));
    expect(merchant(SPINTEX)).toMatchObject({ status: 'live', onboarding_step: 10, psp_merchant_ref: 'PSP-M-10507', live_at: later(10).toISOString() });
    expect(lastEmailTo(merchant(SPINTEX).email)).toContain('is approved and live');
    const timings = all<{ step: number; finished_at: string | null }>('SELECT step, finished_at FROM onboarding_timings WHERE merchant_id = ? ORDER BY id', [SPINTEX]);
    expect(timings.filter((t) => t.finished_at === null).map((t) => t.step)).toEqual([10]);
    expect(onboardingQueue(kwame, later(11)).some((q) => q.id === SPINTEX)).toBe(false);
  });

  it('waits for the first real payment before finishing step 10', () => {
    trackFirstMoney(later(12));
    expect(merchant(SPINTEX).onboarding_step).toBe(10);
  });

  it('hands an application to someone else', () => {
    const efua = staffActor('efua.boateng@nkabompay.com.gh');
    reassignApplication(10504, efua.userId, KWAME(), later(13));
    expect(applicationView(10504, KWAME()).handler?.name).toBe('Efua Boateng');
    expect(() => reassignApplication(10504, 9, KWAME(), later(13))).toThrow('NkabomPay team');
  });
});

describe('process health', () => {
  it('marks a process stuck while a management decision is open, and not after', () => {
    const before = allProcessHealth(later(20)).find((h) => h.key === 'onboarding')!;
    expect(before).toMatchObject({ state: 'stuck', bottleneck: 6 });
    const decision = openDecisions().find((d) => d.process_no === 1)!;
    expect(() => recordDecision(decision.id, { decision: 'Too short', decidedBy: '' }, KWAME(), later(21))).toThrow();
    recordDecision(decision.id, { decision: 'Ask the PSP partner for a 1-day service level from January.', decidedBy: 'Banking & Partner Relations' }, KWAME(), later(21));
    const after = allProcessHealth(later(22)).find((h) => h.key === 'onboarding')!;
    expect(after.state).not.toBe('stuck');
    expect(recentOpsActions(KWAME(), 3)[0].action).toBe('Recorded a management decision: Partner background checks are too slow');
    expect(() => recentOpsActions({ userId: 9 }, 3)).toThrow(StaffError);
  });

  it('measures settlement, support and incidents from their records', () => {
    expect(settlementFigures(SEEDED_AT)).toMatchObject({ openDifferences: 5, openBatches: 4, clearMeasuredOn: 'open' });
    const support = supportFigures(SEEDED_AT);
    expect(support.open).toBeGreaterThan(0);
    expect(support.withPartner).toBeGreaterThan(0);
    const incidents = incidentFigures(SEEDED_AT);
    expect(incidents.open.map((i) => i.id)).toEqual(['INC-0412']);
    expect(incidents.reviews).toEqual([6, 6]);
  });
});

describe('the work desks', () => {
  it('are for staff only', () => {
    expect(() => differenceDesk({ userId: 9 })).toThrow(StaffError);
    expect(() => staffReply('SUP-3344', 'Hello there', false, { userId: 9 })).toThrow(StaffError);
    expect(() => openIncident({ title: 'Something is wrong', channel: null, level: 3, notice: 'A notice for merchants.' }, { userId: 9 })).toThrow(StaffError);
  });

  it('will not clear a bounced payout before the money is paid again', () => {
    const bounced = differenceDesk(KWAME()).find((d) => d.description.startsWith('Payout bounced'))!;
    expect(() => resolveDifference(bounced.id, 'The merchant gave us a new account number.', KWAME(), later(29))).toThrow('payout bounced');
  });

  it('raises a settlement difference with the partner and clears it', () => {
    const kwame = KWAME();
    const unknown = differenceDesk(kwame).find((d) => d.description.startsWith('Payment in PSP file'))!;
    expect(unknown.partnerReference).toBeNull();
    expect(() => raiseDifference(unknown.id, 'psp', 'x', kwame, later(30))).toThrow('case number');
    raiseDifference(unknown.id, 'psp', 'psp-case-90011', kwame, later(30));
    expect(get('SELECT status, partner_reference FROM cases WHERE reference = ?', [unknown.caseReference])).toEqual({ status: 'with_partner', partner_reference: 'PSP-CASE-90011' });
    expect(() => resolveDifference(unknown.id, 'short', kwame, later(31))).toThrow('outcome');
    resolveDifference(unknown.id, 'The PSP partner sent the missing payment record; our books now match.', kwame, later(31));
    expect(get('SELECT reconciliation FROM settlements WHERE reference = ? AND merchant_id = ?', [unknown.batch, unknown.merchantId])).toEqual({ reconciliation: 'matched' });
    expect(get('SELECT status FROM cases WHERE reference = ?', [unknown.caseReference])).toEqual({ status: 'resolved' });
    expect(differenceDesk(kwame).some((d) => d.id === unknown.id)).toBe(false);
  });

  it('answers, routes and resolves a support case', () => {
    const kwame = KWAME();
    staffReply('SUP-3344', 'Thanks. Which payment reference is missing?', false, kwame, later(32));
    expect(get("SELECT status, assignee FROM cases WHERE reference = 'SUP-3344'")).toEqual({ status: 'in_progress', assignee: 'Kwame Asare' });
    staffReply('SUP-3344', 'Probably the Telecel incident.', true, kwame, later(33));
    expect(caseThread('SUP-3344', kwame)?.messages.at(-1)).toMatchObject({ internal: 1 });
    expect(() => setCaseStatus('SUP-3344', 'with_partner', '', kwame, later(34))).toThrow('partner’s case number');
    setCaseStatus('SUP-3344', 'with_partner', 'PSP-CASE-91234', kwame, later(34));
    expect(deskCounts(kwame).with_partner).toBeGreaterThan(0);
    expect(() => resolveCase('SUP-3344', 'Made up', 'The payment was found and is on your dashboard now.', kwame, later(35))).toThrow('root cause');
    resolveCase('SUP-3344', 'Partner delay', 'The payment was delayed by the partner and is on your dashboard now.', kwame, later(35));
    expect(get("SELECT status, root_cause FROM cases WHERE reference = 'SUP-3344'")).toEqual({ status: 'resolved', root_cause: 'Partner delay' });
    expect(() => staffReply('SUP-3344', 'One more thing', false, kwame, later(36))).toThrow('resolved');
  });

  it('runs an incident from fix to final notice and review, and opens a new one', () => {
    const kwame = KWAME();
    markFixed('INC-0412', kwame, later(40));
    expect(get("SELECT status FROM incidents WHERE id = 'INC-0412'")).toEqual({ status: 'monitoring' });
    const before = scalar<number>("SELECT COUNT(*) FROM notifications WHERE title = 'Resolved: Telecel mobile money payments slow'", [], 0);
    const told = resolveIncident('INC-0412', 'Telecel mobile money is working normally again. Thank you for your patience.', kwame, later(41));
    expect(told).toBeGreaterThan(0);
    expect(scalar<number>("SELECT COUNT(*) FROM notifications WHERE title = 'Resolved: Telecel mobile money payments slow'", [], 0)).toBe(before + told);
    expect(get("SELECT status FROM channels WHERE code = 'momo_telecel'")).toEqual({ status: 'normal' });
    writeReview('INC-0412', 'Partner now pages us within 10 minutes of a network approval fault.', kwame, later(42));
    expect(incidentBoard(kwame, later(42)).open).toHaveLength(0);
    const id = openIncident({ title: 'MTN mobile money prompts delayed', channel: 'momo_mtn', level: 2, notice: 'MTN prompts are slow. Offer QR or card for now.' }, kwame, later(43));
    expect(id).toBe('INC-0413');
    expect(get("SELECT status FROM channels WHERE code = 'momo_mtn'")).toEqual({ status: 'degraded' });
    expect(incidentBoard(kwame, later(44)).open[0].updates.map((u) => u.body)[0]).toBe('Incident opened at Level 2');
  });
});

describe('keeping people signed in when the demo data is rebuilt', () => {
  it('signs the same person back in under their token', () => {
    expect(restoreSession('carried-token', 'akosua@asantewaakitchen.com.gh', 'live', 10482, later(50))).toBe(true);
    expect(loadSession('carried-token')).toMatchObject({ user: { email: 'akosua@asantewaakitchen.com.gh' }, merchant: { id: 10482 } });
    expect(restoreSession('carried-token', 'akosua@asantewaakitchen.com.gh', 'live', 10482, later(50))).toBe(false);
    expect(restoreSession('other-token', 'someone.new@example.com.gh', 'live', null, later(50))).toBe(false);
    expect(restoreSession('staff-token', 'kwame.asare@nkabompay.com.gh', 'live', null, later(50))).toBe(true);
  });
});
