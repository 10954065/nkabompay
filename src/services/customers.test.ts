import { beforeAll, describe, expect, it } from 'vitest';
import { get } from '../db/core';
import { ACCOUNTANT, ASANTEWAA, OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { completePayment, startPayment } from './payments';
import {
  CustomerError, addCustomer, allCustomers, contactFor, customerProfile, customerStats, customersCsv, matchesSearch, matchesSegment, saveCustomerNote,
} from './customers';

beforeAll(() => openDemoDatabase(), 120_000);

/** The seeded regular. Generated customers can share his name, so find him by phone. */
const KWAME = 'tel:0244824417';
const isKwame = (c: { contact_key: string }): boolean => c.contact_key === KWAME;

describe('customers', () => {
  it('builds every paying customer with their totals', () => {
    const list = allCustomers(ASANTEWAA, 'live', SEEDED_AT);
    expect(list.length).toBeGreaterThan(500);
    const kwame = list.find(isKwame);
    expect(kwame).toMatchObject({ segment: 'regular', channel_label: 'MoMo · MTN' });
    expect(kwame?.payments).toBeGreaterThan(3);
    const sum = get<{ total: number }>(
      "SELECT SUM(amount) AS total FROM transactions WHERE customer_id = ? AND mode = 'live' AND status = 'successful'",
      [kwame?.id],
    );
    expect(kwame?.total).toBe(sum?.total);
  });

  it('puts the most recent payers first', () => {
    const list = allCustomers(ASANTEWAA, 'live', SEEDED_AT);
    const dates = list.slice(0, 20).map((c) => c.last_paid ?? c.first_paid);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it('has regular, new and lapsed customers, and new ones first paid this month', () => {
    const list = allCustomers(ASANTEWAA, 'live', SEEDED_AT);
    for (const seg of ['regular', 'new', 'lapsed'] as const) expect(list.filter((c) => matchesSegment(c, seg)).length).toBeGreaterThan(10);
    const fresh = list.filter((c) => c.segment === 'new');
    expect(fresh.every((c) => c.first_paid >= '2026-11-14')).toBe(true);
    const lapsed = list.filter((c) => c.segment === 'lapsed');
    expect(lapsed.every((c) => (c.last_paid ?? '') < '2026-11-05')).toBe(true);
  });

  it('works out the headline figures', () => {
    const list = allCustomers(ASANTEWAA, 'live', SEEDED_AT);
    const stats = customerStats(ASANTEWAA, 'live', list, SEEDED_AT);
    expect(stats.customers).toBe(list.filter((c) => c.payments > 0).length);
    expect(stats.returningShare).toBeGreaterThan(0.2);
    expect(stats.returningShare).toBeLessThan(1);
    expect(stats.averageSpend).toBeGreaterThan(1000);
  });

  it('lists the seeded test payers in test mode only', () => {
    const seeded = allCustomers(ASANTEWAA, 'test', SEEDED_AT);
    expect(seeded.map((c) => c.contact_key)).toEqual(expect.arrayContaining(['tel:0550000001']));
    expect(seeded.every((c) => c.name.startsWith('Test payer'))).toBe(true);
    const before = seeded.find((c) => c.contact_key === 'tel:0550000001')?.payments ?? 0;

    const txn = startPayment(
      { merchantId: ASANTEWAA, mode: 'test', channel: 'momo_mtn', amount: 2500, payerName: 'Test Payer', payerContact: '0550000001', source: 'link' },
      SEEDED_AT,
    );
    completePayment(txn.reference, 'approve', { at: SEEDED_AT });
    const test = allCustomers(ASANTEWAA, 'test', SEEDED_AT);
    expect(test.find((c) => c.contact_key === 'tel:0550000001')?.payments).toBe(before + 1);
    expect(test.every((c) => c.payments > 0)).toBe(true);
    const live = allCustomers(ASANTEWAA, 'live', SEEDED_AT);
    expect(live.some((c) => c.contact_key === 'tel:0550000001' || c.name.startsWith('Test payer'))).toBe(false);
  });

  it('finds people by name, full phone number and last digits', () => {
    const list = allCustomers(ASANTEWAA, 'live', SEEDED_AT);
    expect(list.filter((c) => matchesSearch(c, 'kwame boat')).map((c) => c.name)).toContain('Kwame Boateng');
    expect(list.filter((c) => matchesSearch(c, '+233 24 482 4417', 'owner')).map((c) => c.contact_key)).toEqual([KWAME]);
    expect(list.filter((c) => matchesSearch(c, '0921')).map((c) => c.name)).toContain('Ama Owusu');
  });

  it('shows full phone numbers to Owners only', () => {
    const kwame = allCustomers(ASANTEWAA, 'live', SEEDED_AT).find(isKwame);
    expect(contactFor(kwame!, 'owner')).toBe('024 482 4417');
    expect(contactFor(kwame!, 'accountant')).toBe('024 ••• 4417');
    expect(customersCsv([kwame!], 'accountant')).toContain('024 ••• 4417');
    expect(customersCsv([kwame!], 'accountant')).not.toContain('482 4417');
  });

  it('shows a profile with the favourite outlet and recent payments', () => {
    const kwame = allCustomers(ASANTEWAA, 'live', SEEDED_AT).find(isKwame);
    const profile = customerProfile(ASANTEWAA, kwame!.id, 'live');
    expect(profile.favouriteOutlet).toBe('East Legon');
    expect(profile.recent.length).toBeGreaterThan(0);
    expect(profile.recent.length).toBeLessThanOrEqual(4);
  });

  it('adds a customer who has not paid yet, once', () => {
    const id = addCustomer(ASANTEWAA, { name: 'Afia Pokuaa', phone: '0244 000 777', email: '' }, OWNER, SEEDED_AT);
    const listed = allCustomers(ASANTEWAA, 'live', SEEDED_AT).find((c) => c.id === id);
    expect(listed).toMatchObject({ segment: 'not_paid', payments: 0, contact_masked: '024 ••• 0777', channel_label: 'MoMo · MTN' });
    expect(() => addCustomer(ASANTEWAA, { name: 'Afia P.', phone: '+233244000777', email: '' }, OWNER, SEEDED_AT)).toThrow(CustomerError);
    expect(() => addCustomer(ASANTEWAA, { name: 'No contact', phone: '', email: '' }, OWNER, SEEDED_AT)).toThrow(/mobile money number or an email/);
    expect(() => addCustomer(ASANTEWAA, { name: 'Bad phone', phone: '0110000000', email: '' }, OWNER, SEEDED_AT)).toThrow(/Ghana mobile/);
  });

  it('saves and clears a note', () => {
    const kwame = allCustomers(ASANTEWAA, 'live', SEEDED_AT).find(isKwame);
    saveCustomerNote(ASANTEWAA, kwame!.id, '  Prefers jollof without pepper  ', OWNER);
    expect(get<{ note: string }>('SELECT note FROM customers WHERE id = ?', [kwame!.id])?.note).toBe('Prefers jollof without pepper');
    expect(() => saveCustomerNote(99999, kwame!.id, 'Not my customer', OWNER)).toThrow(CustomerError);
    expect(get<{ note: string }>('SELECT note FROM customers WHERE id = ?', [kwame!.id])?.note).toBe('Prefers jollof without pepper');
    saveCustomerNote(ASANTEWAA, kwame!.id, '   ', OWNER);
    expect(get<{ note: string | null }>('SELECT note FROM customers WHERE id = ?', [kwame!.id])?.note).toBeNull();
  });

  it('limits outlet managers to customers who paid at their outlet', () => {
    const eastLegon = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND name = 'East Legon'", [ASANTEWAA])!.id;
    const everyone = allCustomers(ASANTEWAA, 'live', SEEDED_AT);
    const scoped = allCustomers(ASANTEWAA, 'live', SEEDED_AT, eastLegon);
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.length).toBeLessThan(everyone.length);
    for (const c of scoped.slice(0, 25)) {
      const here = get<{ n: number; total: number }>(
        "SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM transactions WHERE customer_id = ? AND mode = 'live' AND status = 'successful' AND outlet_id = ?",
        [c.id, eastLegon],
      )!;
      expect({ payments: c.payments, total: c.total }).toEqual({ payments: here.n, total: here.total });
    }
    const someone = scoped[0];
    const recent = customerProfile(ASANTEWAA, someone.id, 'live', eastLegon).recent;
    for (const p of recent) {
      expect(get<{ outlet_id: number }>('SELECT outlet_id FROM transactions WHERE reference = ?', [p.reference])?.outlet_id).toBe(eastLegon);
    }
    expect(customerStats(ASANTEWAA, 'live', scoped, SEEDED_AT, eastLegon).customers).toBe(scoped.filter((c) => c.payments > 0).length);
  });

  it('lets only Owners find someone by the hidden middle of their number', () => {
    const kwame = allCustomers(ASANTEWAA, 'live', SEEDED_AT).find(isKwame)!;
    expect(matchesSearch(kwame, '482 44', 'owner')).toBe(true);
    expect(matchesSearch(kwame, '482 44', 'finance')).toBe(false);
    expect(matchesSearch(kwame, '4417', 'finance')).toBe(true);
  });

  it('keeps people who cannot create links from changing customers', () => {
    const kwame = allCustomers(ASANTEWAA, 'live', SEEDED_AT).find(isKwame)!;
    expect(() => addCustomer(ASANTEWAA, { name: 'Yaa Asantewaa', phone: '0244 000 888', email: '' }, ACCOUNTANT, SEEDED_AT)).toThrow(/cannot change customer/);
    expect(() => saveCustomerNote(ASANTEWAA, kwame.id, 'Audit note', ACCOUNTANT)).toThrow(/cannot change customer/);
  });

  it('files customers an outlet manager adds under their outlet', () => {
    const eastLegon = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND name = 'East Legon'", [ASANTEWAA])!.id;
    const esi = { name: 'Esi Mensah', membership: { role: 'outlet_manager' as const, outlet_id: eastLegon } };
    const id = addCustomer(ASANTEWAA, { name: 'Adjoa Boakye', phone: '0244 000 999', email: '' }, esi, SEEDED_AT);
    expect(allCustomers(ASANTEWAA, 'live', SEEDED_AT, eastLegon).some((c) => c.id === id)).toBe(true);
    const osu = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND name = 'Osu'", [ASANTEWAA])!.id;
    expect(allCustomers(ASANTEWAA, 'live', SEEDED_AT, osu).some((c) => c.id === id)).toBe(false);
    const lost = { name: 'No outlet', membership: { role: 'outlet_manager' as const, outlet_id: null } };
    expect(() => addCustomer(ASANTEWAA, { name: 'Kofi Nobody', phone: '0244 000 111', email: '' }, lost, SEEDED_AT)).toThrow(/not linked to an outlet/);
  });
});
