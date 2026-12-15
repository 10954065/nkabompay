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
