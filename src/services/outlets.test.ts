import { beforeAll, describe, expect, it } from 'vitest';
import { get, scalar } from '../db/core';
import type { CaseRow, CounterRow, OutletRow, Role } from '../db/types';
import { ACCOUNTANT, ASANTEWAA, DEVELOPER, FINANCE, OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { FIRST_HOUR, LAST_HOUR, OutletError, addCounter, addOutlet, counterList, outletAccess, outletCards, outletHeadline } from './outlets';
import type { OutletActor } from './outlets';

beforeAll(() => openDemoDatabase(), 120_000);

type TeamActor = { userId: number; name: string; membership: { role: Role; outlet_id: number | null } };
const withMerchant = (actor: TeamActor): OutletActor => ({ ...actor, membership: { ...actor.membership, merchant_id: ASANTEWAA } });
const AKOSUA = withMerchant(OWNER);
const AMA = withMerchant(FINANCE);
const OFORI = withMerchant(ACCOUNTANT);
const KWESI = withMerchant(DEVELOPER);
const outletId = (name: string): number => get<{ id: number }>('SELECT id FROM outlets WHERE merchant_id = ? AND name = ?', [ASANTEWAA, name])!.id;

function kojo(): OutletActor {
  const m = get<{ user_id: number; role: Role; outlet_id: number }>("SELECT user_id, role, outlet_id FROM memberships WHERE email = 'kojo@asantewaakitchen.com.gh'")!;
  return { userId: m.user_id, name: 'Kojo Badu', membership: { role: m.role, outlet_id: m.outlet_id, merchant_id: ASANTEWAA } };
}

describe('who sees outlets', () => {
  it('follows the transaction rights, limiting managers to their outlet', () => {
    expect(outletAccess(AKOSUA.membership, 'live')).toEqual({ canView: true, outletId: null, canAddOutlet: true, canAddCounter: true });
    expect(outletAccess(AMA.membership, 'live')).toMatchObject({ canAddOutlet: false, canAddCounter: true });
    expect(outletAccess(OFORI.membership, 'live')).toMatchObject({ canView: true, canAddCounter: false });
    expect(outletAccess(kojo().membership, 'live')).toMatchObject({ canView: true, outletId: outletId('Osu'), canAddOutlet: false, canAddCounter: true });
    expect(outletAccess(KWESI.membership, 'live').canView).toBe(false);
    expect(outletAccess(KWESI.membership, 'test').canView).toBe(true);
  });
});

describe('outlet figures', () => {
  it('shows each outlet in the order it opened, with its review status', () => {
    const cards = outletCards(ASANTEWAA, 'live', null, SEEDED_AT);
    expect(cards.map((c) => c.name)).toEqual(['East Legon', 'Osu', 'Kumasi · Adum']);
    expect(cards.map((c) => c.status)).toEqual(['active', 'active', 'setup_review']);
    expect(cards[1].manager_name).toBe('Kojo Badu');
  });

  it('adds up the last 30 days from the payments themselves', () => {
    const since = new Date(SEEDED_AT.getTime() - 30 * 86_400_000).toISOString();
    const east = outletCards(ASANTEWAA, 'live', null, SEEDED_AT)[0];
    const expected = scalar<number>(
      "SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE outlet_id = ? AND mode = 'live' AND status = 'successful' AND created_at >= ?",
      [east.id, since],
      0,
    );
    expect(east.last30).toBe(expected);
    expect(east.today).toBeGreaterThan(0);
    expect(east.today).toBeLessThan(east.last30);
    expect(east.average).toBeGreaterThan(0);
    expect(east.successRate).toBeGreaterThan(0.8);
    expect(east.successRate).toBeLessThanOrEqual(1);
  });

  it('spreads the takings over the opening hours', () => {
    const east = outletCards(ASANTEWAA, 'live', null, SEEDED_AT)[0];
    expect(east.hours).toHaveLength(LAST_HOUR - FIRST_HOUR + 1);
    const total = east.hours.reduce((sum, v) => sum + v, 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(east.last30);
  });

  it('limits a manager to their own outlet and its counters', () => {
    const osu = outletId('Osu');
    expect(outletCards(ASANTEWAA, 'live', osu, SEEDED_AT).map((c) => c.name)).toEqual(['Osu']);
    expect(counterList(ASANTEWAA, 'live', osu, SEEDED_AT).every((c) => c.outlet === 'Osu')).toBe(true);
    expect(outletHeadline(ASANTEWAA, osu)).toEqual({ outlets: 1, counters: 2, staff: 1 });
  });

  it('counts outlets, counters and staff for the whole business', () => {
    const staff = scalar<number>("SELECT COUNT(*) FROM memberships WHERE merchant_id = ? AND status = 'active'", [ASANTEWAA], 0);
    expect(outletHeadline(ASANTEWAA, null)).toEqual({ outlets: 3, counters: 7, staff });
  });

  it("lists every counter with today's takings and its last payment", () => {
    const counters = counterList(ASANTEWAA, 'live', null, SEEDED_AT);
    expect(counters).toHaveLength(7);
    const takeaway = counters.find((c) => c.name === 'Counter 1 · Takeaway')!;
    expect(takeaway.method).toBe('qr_prompt');
    expect(takeaway.last_payment_at).not.toBeNull();
    expect(counters.reduce((sum, c) => sum + c.today, 0)).toBeLessThanOrEqual(outletCards(ASANTEWAA, 'live', null, SEEDED_AT).reduce((sum, o) => sum + o.today, 0));
  });
});

describe('adding an outlet', () => {
  const tema = { merchantId: ASANTEWAA, name: 'Tema', address: 'Community 1 Market Road', city: 'Tema', manager: 'Efua Sam' };

  it('is for owners only and checks the details', () => {
    expect(() => addOutlet(tema, AMA)).toThrow('Only an owner');
    expect(() => addOutlet({ ...tema, name: 'osu' }, AKOSUA)).toThrow('already have an outlet');
    expect(() => addOutlet({ ...tema, address: 'Tem' }, AKOSUA)).toThrow(OutletError);
  });

  it('puts the outlet into review and opens a case for NkabomPay onboarding', () => {
    const { outletId: id, caseReference } = addOutlet(tema, AKOSUA, SEEDED_AT);
    const outlet = get<OutletRow>('SELECT * FROM outlets WHERE id = ?', [id])!;
    expect(outlet.status).toBe('setup_review');
    expect(outlet.manager_name).toBe('Efua Sam');
    const opened = get<CaseRow>('SELECT * FROM cases WHERE reference = ?', [caseReference])!;
    expect(opened.topic).toBe('account');
    expect(opened.subject).toBe('Review new outlet: Tema');
    expect(opened.raised_by_user).toBe(AKOSUA.userId);
    expect(outletHeadline(ASANTEWAA, null).outlets).toBe(4);
  });
});

describe('adding a counter', () => {
  it('keeps managers to their own outlet', () => {
    const counter = { merchantId: ASANTEWAA, outletId: outletId('East Legon'), name: 'Counter 3', method: 'static_qr' as const };
    expect(() => addCounter(counter, kojo(), 'live')).toThrow('Choose one of your outlets');
    expect(() => addCounter(counter, OFORI, 'live')).toThrow('cannot add counters');
  });

  it('gives a new counter its own QR code', () => {
    const osu = outletId('Osu');
    const id = addCounter({ merchantId: ASANTEWAA, outletId: osu, name: 'Counter 3', method: 'qr_prompt' }, kojo(), 'live', SEEDED_AT);
    const counter = get<CounterRow>('SELECT * FROM counters WHERE id = ?', [id])!;
    expect(counter.outlet_id).toBe(osu);
    expect(counter.qr_code).toMatch(/^q[a-z2-9]{9}$/);
    expect(counterList(ASANTEWAA, 'live', osu, SEEDED_AT).map((c) => c.name)).toContain('Counter 3');
  });

  it('refuses duplicate names and partner-supplied methods', () => {
    const osu = outletId('Osu');
    expect(() => addCounter({ merchantId: ASANTEWAA, outletId: osu, name: 'counter 3', method: 'static_qr' }, AKOSUA, 'live')).toThrow('already has a counter');
    expect(() => addCounter({ merchantId: ASANTEWAA, outletId: osu, name: 'Counter 4', method: 'card_terminal' }, AKOSUA, 'live')).toThrow('Choose how customers pay');
  });
});
