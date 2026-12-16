import { beforeAll, describe, expect, it } from 'vitest';
import { get, scalar } from '../db/core';
import type { Role } from '../db/types';
import { addMinutes } from '../lib/dates';
import { ACCOUNTANT, ASANTEWAA, OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { appCounters } from './mobileApp';
import type { AppActor } from './mobileApp';
import { UNFINISHED_TAP, expireStalePayments, getTransactionByReference, luhnValid } from './payments';
import {
  CANCELLED_AT_COUNTER,
  CONTACTLESS_LIMIT,
  MAX_PIN_TRIES,
  cancelTap,
  deviceFor,
  demoCard,
  finishTap,
  needsUnlock,
  pinProblem,
  setUpDevice,
  startTap,
  tapChecks,
  turnOffDevice,
  unlockDevice,
} from './tapToPay';

beforeAll(() => openDemoDatabase(), 120_000);

type TeamActor = { userId: number; name: string; membership: { role: Role; outlet_id: number | null } };
const inBusiness = (actor: TeamActor): AppActor => ({ ...actor, membership: { ...actor.membership, merchant_id: ASANTEWAA } });
const AKOSUA = inBusiness(OWNER);
const OFORI = inBusiness(ACCOUNTANT);
const outletId = (name: string): number => get<{ id: number }>('SELECT id FROM outlets WHERE merchant_id = ? AND name = ?', [ASANTEWAA, name])!.id;

function esi(): AppActor {
  const m = get<{ user_id: number; outlet_id: number }>("SELECT user_id, outlet_id FROM memberships WHERE email = 'esi@asantewaakitchen.com.gh'")!;
  return { userId: m.user_id, name: 'Esi Mensah', membership: { role: 'outlet_manager', outlet_id: m.outlet_id, merchant_id: ASANTEWAA } };
}

const ESI_PHONE = 'esiphone0000000000000001';
/** Every demo login uses this password, and the seed gives Esi and Akosua demo logins. */
const PASSWORD = 'Kente&Jollof26';
const AKOSUA_PHONE = 'akosuaphone00000000000001';
const PIN = '2580';

describe('turning Tap to Pay on', () => {
  it('lists the checks from the design, with card acceptance read from the business', () => {
    const checks = tapChecks(esi(), 'live', false);
    expect(checks.map((c) => c.key)).toEqual(['nfc', 'lock', 'security', 'cards', 'pin']);
    expect(checks.find((c) => c.key === 'cards')).toMatchObject({ ok: true, title: 'Card acceptance approved' });
    expect(checks.find((c) => c.key === 'cards')?.note).toMatch(/^By the licensed PSP partner on \d{1,2} [A-Z][a-z]{2}$/);
    expect(checks.find((c) => c.key === 'pin')).toMatchObject({ ok: false, title: 'Staff PIN set for Esi Mensah' });
  });

  it('refuses easy PINs', () => {
    expect(pinProblem('25')).toBe('Choose 4 digits.');
    expect(pinProblem('1111')).toMatch('harder to guess');
    expect(pinProblem('1234')).toMatch('harder to guess');
    expect(pinProblem('4321')).toMatch('harder to guess');
    expect(pinProblem(PIN)).toBeNull();
  });

  it('needs the person’s own NkabomPay password', async () => {
    await expect(setUpDevice(esi(), 'live', { deviceKey: ESI_PHONE, outletId: outletId('East Legon'), pin: PIN, password: 'guess' })).rejects.toThrow('password is not right');
    expect(deviceFor(esi(), ESI_PHONE)).toBeNull();
  });

  it('refuses another outlet, roles without the right and a missing phone id', async () => {
    await expect(setUpDevice(esi(), 'live', { deviceKey: ESI_PHONE, outletId: outletId('Osu'), pin: PIN, password: PASSWORD })).rejects.toThrow('your own outlet');
    await expect(setUpDevice(OFORI, 'live', { deviceKey: ESI_PHONE, outletId: outletId('Osu'), pin: PIN, password: PASSWORD })).rejects.toThrow('cannot take payments');
    await expect(setUpDevice(esi(), 'live', { deviceKey: 'short', outletId: outletId('East Legon'), pin: PIN, password: PASSWORD })).rejects.toThrow('could not be identified');
  });

  it('gives a manager a counter named after them, and lets an owner pick up the owner phone counter', async () => {
    const device = await setUpDevice(esi(), 'live', { deviceKey: ESI_PHONE, outletId: outletId('East Legon'), pin: PIN, password: PASSWORD }, SEEDED_AT);
    expect(device).toMatchObject({ status: 'active', label: "Esi's phone", counter_name: "Esi's phone · Tap to Pay", outlet_name: 'East Legon' });
    const owner = await setUpDevice(AKOSUA, 'live', { deviceKey: AKOSUA_PHONE, outletId: outletId('East Legon'), pin: '7395', password: PASSWORD }, SEEDED_AT);
    expect(owner.counter_name).toBe('Owner phone · Tap to Pay');
    expect(scalar<number>("SELECT COUNT(*) FROM audit_log WHERE action = 'Tap to Pay turned on'", [], 0)).toBe(2);
    expect(deviceFor(AKOSUA, ESI_PHONE)).toBeNull();
  });
});

describe('the staff PIN', () => {
  it('asks again after the phone has been left alone, and accepts only the right PIN', async () => {
    const device = deviceFor(esi(), ESI_PHONE)!;
    expect(needsUnlock(device, SEEDED_AT)).toBe(false);
    const later = addMinutes(SEEDED_AT, 20);
    expect(needsUnlock(device, later)).toBe(true);
    expect(() => startTap(esi(), 'test', ESI_PHONE, { amount: 1_000, note: '', card: demoCard(esi(), 'test') }, later)).toThrow('staff PIN');
    expect(await unlockDevice(esi(), ESI_PHONE, '9999', later)).toEqual({ ok: false, triesLeft: MAX_PIN_TRIES - 1 });
    expect(await unlockDevice(esi(), ESI_PHONE, PIN, later)).toEqual({ ok: true });
    expect(deviceFor(esi(), ESI_PHONE)?.failed_pins).toBe(0);
  });
});

describe('taking a card', () => {
  it('records a contactless sale against the phone, tagged with who took it', () => {
    const card = demoCard(esi(), 'test');
    const { txn, needsPin } = startTap(esi(), 'test', ESI_PHONE, { amount: 12_000, note: '2 × jollof, 1 × sobolo', card }, addMinutes(SEEDED_AT, 21));
    expect(needsPin).toBe(false);
    expect(txn).toMatchObject({ status: 'pending', source: 'tap_to_pay', channel: 'card_visa', taken_by: esi().userId, outlet_id: outletId('East Legon'), description: '2 × jollof, 1 × sobolo' });
    expect(txn.counter_id).toBe(deviceFor(esi(), ESI_PHONE)!.counter_id);
    const done = finishTap(esi(), txn.reference, card.number, null);
    expect(done.status).toBe('successful');
    expect(done.fee).toBeGreaterThan(0);
    expect(finishTap(esi(), txn.reference, card.number, null).status).toBe('successful');
  });

  it('asks for the card PIN above the contactless limit, and never keeps it', () => {
    const card = demoCard(esi(), 'test');
    const { txn, needsPin } = startTap(esi(), 'test', ESI_PHONE, { amount: 145_000, note: '', card }, addMinutes(SEEDED_AT, 22));
    expect(145_000 > CONTACTLESS_LIMIT && needsPin).toBe(true);
    expect(() => finishTap(esi(), txn.reference, card.number, null)).toThrow('4-digit card PIN');
    expect(finishTap(esi(), txn.reference, card.number, '4096').status).toBe('successful');
    expect(scalar<number>("SELECT COUNT(*) FROM transactions WHERE reference = ? AND (description LIKE '%4096%' OR failure_reason LIKE '%4096%')", [txn.reference], 0)).toBe(0);
  });

  it('charges nothing when the customer walks away before the PIN', () => {
    const card = demoCard(esi(), 'test');
    const { txn } = startTap(esi(), 'test', ESI_PHONE, { amount: 150_000, note: '', card }, addMinutes(SEEDED_AT, 23));
    expect(cancelTap(esi(), txn.reference, card.number)).toMatchObject({ status: 'failed', fee: 0, failure_reason: CANCELLED_AT_COUNTER });
  });

  it('keeps each person to their own sales and their own phone', () => {
    const card = demoCard(esi(), 'test');
    const { txn } = startTap(esi(), 'test', ESI_PHONE, { amount: 2_000, note: '', card }, addMinutes(SEEDED_AT, 24));
    expect(() => finishTap(AKOSUA, txn.reference, card.number, null)).toThrow('That sale was not found.');
    expect(() => finishTap(esi(), txn.reference, '4111111111111111', null)).toThrow('That sale was not found.');
    expect(() => startTap(AKOSUA, 'test', ESI_PHONE, { amount: 2_000, note: '', card }, addMinutes(SEEDED_AT, 24))).toThrow('Set up Tap to Pay');
  });

  it('uses valid cards the business accepts in live mode', () => {
    for (const roll of [0, 0.3, 0.6, 0.99]) {
      const card = demoCard(AKOSUA, 'live', roll);
      expect(luhnValid(card.number)).toBe(true);
      expect(card.holder).not.toBe('Test card');
    }
  });
});

describe('locking and turning off', () => {
  it('locks the phone after too many wrong PINs, until it is set up again', async () => {
    const at = addMinutes(SEEDED_AT, 60);
    for (let i = 1; i < MAX_PIN_TRIES; i++) expect(await unlockDevice(esi(), ESI_PHONE, '0000', at)).toEqual({ ok: false, triesLeft: MAX_PIN_TRIES - i });
    expect(await unlockDevice(esi(), ESI_PHONE, '0000', at)).toEqual({ ok: false, triesLeft: 0 });
    expect(deviceFor(esi(), ESI_PHONE)?.status).toBe('locked');
    await expect(setUpDevice(esi(), 'live', { deviceKey: ESI_PHONE, outletId: outletId('East Legon'), pin: '9157', password: 'not-it' }, at)).rejects.toThrow('password');
    expect(deviceFor(esi(), ESI_PHONE)?.status).toBe('locked');
    await expect(unlockDevice(esi(), ESI_PHONE, PIN, at)).rejects.toThrow('Set it up again');
    expect(scalar<number>("SELECT COUNT(*) FROM audit_log WHERE action = 'Tap to Pay locked after wrong PINs'", [], 0)).toBe(1);

    const again = await setUpDevice(esi(), 'live', { deviceKey: ESI_PHONE, outletId: outletId('East Legon'), pin: PIN, password: PASSWORD }, at);
    expect(again).toMatchObject({ status: 'active', counter_name: "Esi's phone · Tap to Pay" });
    expect(scalar<number>('SELECT COUNT(*) FROM counters WHERE name = ?', ["Esi's phone · Tap to Pay"], 0)).toBe(1);
  });

  it('turns off for this person only', () => {
    turnOffDevice(AKOSUA, AKOSUA_PHONE);
    expect(deviceFor(AKOSUA, AKOSUA_PHONE)).toBeNull();
    expect(deviceFor(esi(), ESI_PHONE)?.status).toBe('active');
  });
});

describe('counters and loose ends', () => {
  it('gives two people with the same first name their own counters, and hides other people’s phones from Receive', async () => {
    // Ama Kyei's login, under another name, stands in for a second "Esi" at East Legon.
    const otherEsi: AppActor = { userId: 11, name: 'Esi Boateng', membership: { role: 'finance', outlet_id: null, merchant_id: ASANTEWAA } };
    const device = await setUpDevice(otherEsi, 'live', { deviceKey: 'otheresiphone000000000001', outletId: outletId('East Legon'), pin: '6047', password: PASSWORD });
    expect(device.counter_name).toBe("Esi Boateng's phone · Tap to Pay");
    const names = appCounters(AKOSUA, 'live').map((c) => c.name);
    expect(names).not.toContain("Esi's phone · Tap to Pay");
    expect(names).not.toContain("Esi Boateng's phone · Tap to Pay");
    expect(appCounters(esi(), 'live').map((c) => c.name)).toContain("Esi's phone · Tap to Pay");
  });

  it('closes a sale left half way, without charging', () => {
    const card = demoCard(esi(), 'test');
    const at = addMinutes(SEEDED_AT, 61);
    const { txn } = startTap(esi(), 'test', ESI_PHONE, { amount: 160_000, note: '', card }, at);
    expireStalePayments(addMinutes(at, 4));
    expect(getTransactionByReference(txn.reference)).toMatchObject({ status: 'failed', fee: 0, failure_reason: UNFINISHED_TAP });
  });
});
