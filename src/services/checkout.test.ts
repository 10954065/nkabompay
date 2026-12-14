import { beforeAll, describe, expect, it } from 'vitest';
import { get, run, scalar } from '../db/core';
import type { CustomerRow, MerchantRow, TransactionRow } from '../db/types';
import { ACCOUNTANT, ASANTEWAA, OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { EMPTY_CHECKOUT, beginCheckout, checkoutForCounter, checkoutForLink, finishCheckout, payerFailureMessage, validateCheckout } from './checkout';
import type { CheckoutInput } from './checkout';
import { LinkError, counterQrs, createLink, expireLinks, listLinks, sendLinkToCustomer, setLinkStatus, uniqueSlug, validateLink } from './links';
import type { LinkInput } from './links';
import { FAILURE_REASONS } from './payments';

const ACTOR = OWNER;
const LINK: LinkInput = { name: 'Christmas hamper', description: 'Hamper for six', amountMode: 'fixed', amount: '450', kinds: ['momo', 'card'], outletId: null, expires: '' };
let merchant: MerchantRow;

beforeAll(async () => {
  await openDemoDatabase();
  merchant = get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [ASANTEWAA]) as MerchantRow;
}, 120_000);

function pay(overrides: Partial<CheckoutInput>): CheckoutInput {
  return { ...EMPTY_CHECKOUT, name: 'Esi Quaye', ...overrides };
}

describe('payment links', () => {
  it('creates a link with a readable, unique address', () => {
    const first = createLink(merchant, 'live', LINK, ACTOR, SEEDED_AT);
    const second = createLink(merchant, 'live', LINK, ACTOR, SEEDED_AT);
    expect(first).toMatchObject({ slug: 'asantewaa-christmas-hamper', amount: 45_000, channels: 'momo,card', status: 'active' });
    expect(second.slug).toBe('asantewaa-christmas-hamper-2');
    expect(uniqueSlug('Asantewaa Kitchen', '!!!')).toBe('asantewaa-payment');
  });

  it('explains every invalid field', () => {
    const errors = validateLink({ ...LINK, name: 'x', amount: '0.50', kinds: [], expires: '2026-12-01' }, SEEDED_AT);
    expect(Object.keys(errors).sort()).toEqual(['amount', 'expires', 'kinds', 'name']);
    expect(validateLink({ ...LINK, amountMode: 'open', amount: '' }, SEEDED_AT)).toEqual({});
  });

  it('keeps accountants out and outlet managers on their own outlet', () => {
    expect(() => createLink(merchant, 'live', LINK, { userId: 2, name: 'Auditor', membership: { role: 'accountant', outlet_id: null } }, SEEDED_AT)).toThrow(LinkError);
    const osu = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND name = 'Osu'", [ASANTEWAA]) as { id: number };
    const link = createLink(merchant, 'live', { ...LINK, outletId: null }, { userId: 3, name: 'Kojo Badu', membership: { role: 'outlet_manager', outlet_id: osu.id } }, SEEDED_AT);
    expect(link.outlet_id).toBe(osu.id);
    expect(listLinks(ASANTEWAA, 'live', osu.id).every((l) => l.outlet_id === osu.id)).toBe(true);
  });

  it('checks the outlet on every link change', () => {
    const osu = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND name = 'Osu'", [ASANTEWAA])!.id;
    const eastLegon = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND name = 'East Legon'", [ASANTEWAA])!.id;
    const osuLink = createLink(merchant, 'live', { ...LINK, name: 'Osu only', outletId: osu }, ACTOR, SEEDED_AT);
    const esi = { userId: 12, name: 'Esi Mensah', membership: { role: 'outlet_manager' as const, outlet_id: eastLegon } };
    expect(() => setLinkStatus(osuLink.id, ASANTEWAA, 'paused', esi)).toThrow(/not found/);
    const kwame = get<{ id: number }>("SELECT id FROM customers WHERE contact_key = 'tel:0244824417'")!;
    expect(() => sendLinkToCustomer(osuLink.id, kwame.id, ASANTEWAA, esi)).toThrow(/not found/);
    expect(() => sendLinkToCustomer(osuLink.id, kwame.id, ASANTEWAA, ACCOUNTANT)).toThrow(LinkError);
    const elsewhere = get<{ id: number }>('SELECT id FROM outlets WHERE merchant_id <> ? LIMIT 1', [ASANTEWAA])!.id;
    expect(() => createLink(merchant, 'live', { ...LINK, outletId: elsewhere }, ACTOR, SEEDED_AT)).toThrow(/open outlets/);
    const noOutlet = { userId: 12, name: 'Esi Mensah', membership: { role: 'outlet_manager' as const, outlet_id: null } };
    expect(() => createLink(merchant, 'live', LINK, noOutlet, SEEDED_AT)).toThrow(/not linked to an outlet/);
  });

  it('stops a payment when the link was paused after the page opened', () => {
    const link = createLink(merchant, 'live', { ...LINK, name: 'Paused mid checkout' }, ACTOR, SEEDED_AT);
    const opened = checkoutForLink(link.slug, SEEDED_AT)!;
    expect(opened.closed).toBeNull();
    setLinkStatus(link.id, ASANTEWAA, 'paused', ACTOR);
    expect(() => beginCheckout(opened, pay({ phone: '0244824417' }), SEEDED_AT)).toThrow(/paused/);
  });

  it('closes paused and expired links at checkout', () => {
    const link = createLink(merchant, 'live', { ...LINK, name: 'Pause me' }, ACTOR, SEEDED_AT);
    expect(checkoutForLink(link.slug, SEEDED_AT)?.closed).toBeNull();
    setLinkStatus(link.id, ASANTEWAA, 'paused', ACTOR);
    expect(checkoutForLink(link.slug, SEEDED_AT)?.closed).toMatch(/paused/);
    expect(checkoutForLink('asantewaa-march6', SEEDED_AT)?.closed).toMatch(/expired/);
    expect(checkoutForLink('no-such-link', SEEDED_AT)).toBeNull();
    expect(() => setLinkStatus(get<{ id: number }>("SELECT id FROM payment_links WHERE slug = 'asantewaa-march6'")!.id, ASANTEWAA, 'active', ACTOR)).toThrow(/expired/);
  });

  it('expires links after their last day', () => {
    const link = createLink(merchant, 'live', { ...LINK, name: 'Short lived', expires: '2026-12-15' }, ACTOR, SEEDED_AT);
    expect(expireLinks(new Date('2026-12-15T12:00:00Z'))).toBe(0);
    expect(expireLinks(new Date('2026-12-16T00:00:00Z'))).toBeGreaterThan(0);
    expect(get<{ status: string }>('SELECT status FROM payment_links WHERE id = ?', [link.id])?.status).toBe('expired');
  });

  it('sends a link to a saved customer by SMS', () => {
    const link = listLinks(ASANTEWAA, 'live').find((l) => l.slug === 'asantewaa-lunch-weekly');
    const kwame = get<CustomerRow>("SELECT * FROM customers WHERE merchant_id = ? AND name = 'Kwame Boateng'", [ASANTEWAA]) as CustomerRow;
    expect(sendLinkToCustomer(link!.id, kwame.id, ASANTEWAA, OWNER)).toEqual({ channel: 'sms', to: '0244824417' });
    const sms = get<{ body: string }>("SELECT body FROM messages WHERE recipient = '0244824417' ORDER BY id DESC LIMIT 1");
    expect(sms?.body).toContain('/pay/asantewaa-lunch-weekly');
  });

  it('lists counter QR codes with what each took today', () => {
    const qrs = counterQrs(ASANTEWAA, 'live', SEEDED_AT);
    expect(qrs.length).toBeGreaterThanOrEqual(3);
    expect(qrs.every((q) => q.method === 'static_qr' || q.method === 'qr_prompt')).toBe(true);
    expect(qrs.some((q) => q.today > 0)).toBe(true);
  });
});

describe('checkout', () => {
  it('only offers the ways to pay the link and the partner allow', () => {
    const xmas = checkoutForLink('asantewaa-xmas-deposit', SEEDED_AT);
    expect(xmas).toMatchObject({ amount: 50_000, mode: 'live', closed: null });
    const lunch = checkoutForLink('asantewaa-lunch-weekly', SEEDED_AT);
    expect(lunch?.kinds).not.toContain('bank');
  });

  it('checks the payer details before charging', () => {
    const target = checkoutForLink('asantewaa-invoice', SEEDED_AT)!;
    const errors = validateCheckout(target, pay({ amount: '0', name: '', email: 'not-an-email', kind: 'card', cardNumber: '4123450000000018', expiry: '01/20', cvv: '1' }), SEEDED_AT);
    expect(Object.keys(errors).sort()).toEqual(['amount', 'cardNumber', 'cvv', 'email', 'expiry', 'name']);
    expect(validateCheckout(target, pay({ amount: '12.50', phone: '0110000000' }), SEEDED_AT).phone).toMatch(/MTN, Telecel or AT/);
  });

  it('takes a test payment end to end: prompt, approval, receipt and customer', () => {
    const target = checkoutForLink('asantewaa-test-checkout', SEEDED_AT)!;
    expect(target.mode).toBe('test');
    const before = scalar<number>("SELECT COUNT(*) FROM transactions WHERE link_id = ? AND status = 'successful'", [target.linkId], 0);
    const txn = beginCheckout(target, pay({ phone: '055 000 0001', email: 'esi.q@gmail.com' }), SEEDED_AT);
    expect(txn).toMatchObject({ status: 'pending', mode: 'test', source: 'link', amount: 2500, payer_contact: '055 ••• 0001' });
    const prompt = get<{ body: string }>("SELECT body FROM messages WHERE recipient = '0550000001' ORDER BY id LIMIT 1");
    expect(prompt?.body).toContain('approve payment of GH₵ 25.00');

    const done = finishCheckout(txn.reference, '0550000001', new Date(SEEDED_AT.getTime() + 8000));
    expect(done.status).toBe('successful');
    expect(done.fee).toBe(25);
    const receipt = get<{ body: string }>("SELECT body FROM messages WHERE recipient = '0550000001' ORDER BY id DESC LIMIT 1");
    expect(receipt?.body).toContain(`Ref ${txn.reference}`);
    expect(scalar<number>("SELECT COUNT(*) FROM transactions WHERE link_id = ? AND status = 'successful'", [target.linkId], 0)).toBe(before + 1);
    expect(finishCheckout(txn.reference, '0550000001').status).toBe('successful');
  });

  it('declines and times out on the test numbers that say so', () => {
    const target = checkoutForLink('asantewaa-test-checkout', SEEDED_AT)!;
    const declined = beginCheckout(target, pay({ phone: '0500000002' }), SEEDED_AT);
    expect(finishCheckout(declined.reference, '0500000002', SEEDED_AT)).toMatchObject({ status: 'failed', failure_reason: FAILURE_REASONS.pin, incident_id: null });
    const slow = beginCheckout(target, pay({ phone: '0270000003' }), SEEDED_AT);
    const timedOut = finishCheckout(slow.reference, '0270000003', SEEDED_AT) as TransactionRow;
    expect(timedOut.failure_reason).toBe(FAILURE_REASONS.timeout);
    const card = beginCheckout(target, pay({ kind: 'card', cardNumber: '5412 7500 0000 0027', expiry: '12/29', cvv: '123', email: 'nana@example.com' }), SEEDED_AT);
    expect(finishCheckout(card.reference, '5412750000000027', SEEDED_AT)).toMatchObject({ status: 'failed', failure_reason: FAILURE_REASONS.card });
  });

  it('keeps live incidents out of test payments', () => {
    const open = scalar<number>("SELECT COUNT(*) FROM incidents WHERE channel = 'momo_telecel' AND status <> 'resolved'", [], 0);
    expect(open).toBeGreaterThan(0);
    const target = checkoutForLink('asantewaa-test-checkout', SEEDED_AT)!;
    const declined = beginCheckout(target, pay({ phone: '0500000002' }), SEEDED_AT);
    const done = finishCheckout(declined.reference, '0500000002', SEEDED_AT);
    expect(done.failure_reason).not.toBe(FAILURE_REASONS.network);
    expect(done.incident_id).toBeNull();
  });

  it('tells the payer why in their own terms', () => {
    expect(payerFailureMessage(FAILURE_REASONS.timeout)).toMatch(/prompt expired/);
    expect(payerFailureMessage(FAILURE_REASONS.pin)).toMatch(/PIN entered was not correct/);
    expect(payerFailureMessage(null)).toBe('The payment partner declined the payment.');
    expect(payerFailureMessage('We could not confirm the payment.')).toBe('We could not confirm the payment.');
    for (const reason of Object.values(FAILURE_REASONS)) expect(payerFailureMessage(reason)).not.toMatch(/^Customer/);
  });

  it('takes live payments at a counter QR code, tagged to the outlet', () => {
    const qr = counterQrs(ASANTEWAA, 'live', SEEDED_AT)[0];
    const target = checkoutForCounter(qr.qr_code, false)!;
    expect(target).toMatchObject({ kind: 'counter', mode: 'live', amount: null, closed: null });
    expect(target.kinds).toEqual(['momo', 'card']);
    const txn = beginCheckout(target, pay({ amount: '86.50', phone: '024 555 1212' }), SEEDED_AT);
    expect(txn).toMatchObject({ source: 'qr', counter_id: qr.id, amount: 8650 });
    expect(checkoutForCounter('nope', false)).toBeNull();
  });

  it('will not take live payments for a business that is not approved yet', () => {
    run("UPDATE merchants SET status = 'onboarding' WHERE id = ?", [ASANTEWAA]);
    try {
      const target = checkoutForLink('asantewaa-lunch-weekly', SEEDED_AT)!;
      expect(target.closed).toMatch(/cannot take payments yet/);
      expect(() => beginCheckout(target, pay({ phone: '0244824417' }), SEEDED_AT)).toThrow(/cannot take payments yet/);
    } finally {
      run("UPDATE merchants SET status = 'live' WHERE id = ?", [ASANTEWAA]);
    }
  });
});
