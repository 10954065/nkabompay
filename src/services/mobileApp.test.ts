import { beforeAll, describe, expect, it } from 'vitest';
import { get, scalar } from '../db/core';
import type { MessageRow, Role, TransactionRow } from '../db/types';
import { ACCOUNTANT, ASANTEWAA, OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { EMPTY_CHECKOUT, beginCheckout, checkoutForCounter, finishCheckout, presetAmount, saleTokenParam } from './checkout';
import { todaySummary } from './metrics';
import {
  AppError,
  WALK_IN,
  amountQrUrl,
  appCounters,
  appLinkFor,
  appOutlet,
  appPayments,
  appReport,
  appToday,
  canSendReceipt,
  customerAnswers,
  newSaleToken,
  promptErrors,
  promptExpired,
  promptNeverAnswered,
  scannedPayment,
  sendCustomerReceipt,
  sendPrompt,
} from './mobileApp';
import type { AppActor } from './mobileApp';
import { PERMISSION_ROWS, matrixAccess } from './permissions';

beforeAll(() => openDemoDatabase(), 120_000);

type TeamActor = { userId: number; name: string; membership: { role: Role; outlet_id: number | null } };
const inBusiness = (actor: TeamActor): AppActor => ({ ...actor, membership: { ...actor.membership, merchant_id: ASANTEWAA } });
const AKOSUA = inBusiness(OWNER);
const OFORI = inBusiness(ACCOUNTANT);
const outletId = (name: string): number => get<{ id: number }>('SELECT id FROM outlets WHERE merchant_id = ? AND name = ?', [ASANTEWAA, name])!.id;
const counterId = (outlet: string, name: string): number =>
  get<{ id: number }>('SELECT k.id FROM counters k JOIN outlets o ON o.id = k.outlet_id WHERE o.merchant_id = ? AND o.name = ? AND k.name = ?', [ASANTEWAA, outlet, name])!.id;

function esi(): AppActor {
  const m = get<{ user_id: number; outlet_id: number }>("SELECT user_id, outlet_id FROM memberships WHERE email = 'esi@asantewaakitchen.com.gh'")!;
  return { userId: m.user_id, name: 'Esi Mensah', membership: { role: 'outlet_manager', outlet_id: m.outlet_id, merchant_id: ASANTEWAA } };
}

const lastMessage = (): MessageRow => get<MessageRow>('SELECT * FROM messages ORDER BY id DESC LIMIT 1')!;

describe('home figures', () => {
  it('matches the dashboard for an owner and narrows to the outlet for a manager', () => {
    const whole = appToday(ASANTEWAA, 'live', appOutlet(AKOSUA, 'live'), SEEDED_AT);
    expect(whole.collected).toBe(todaySummary(ASANTEWAA, 'live', SEEDED_AT).collected);
    const eastLegon = appToday(ASANTEWAA, 'live', appOutlet(esi(), 'live'), SEEDED_AT);
    expect(appOutlet(esi(), 'live')).toBe(outletId('East Legon'));
    expect(eastLegon.collected).toBeGreaterThan(0);
    expect(eastLegon.collected).toBeLessThan(whole.collected);
  });

  it('lists only the manager’s outlet, newest first, and filters by status and search', () => {
    const list = appPayments(ASANTEWAA, 'live', appOutlet(esi(), 'live'), { status: 'all', q: '' }, 20);
    expect(list.rows.length).toBe(20);
    expect(new Set(list.rows.map((r) => r.outlet))).toEqual(new Set(['East Legon']));
    expect(list.rows[0].created_at >= list.rows[19].created_at).toBe(true);
    const failed = appPayments(ASANTEWAA, 'live', null, { status: 'failed', q: '' }, 10);
    expect(failed.rows.every((r) => r.status === 'failed')).toBe(true);
    const one = appPayments(ASANTEWAA, 'live', null, { status: 'all', q: list.rows[3].reference.toLowerCase() }, 10);
    expect(one.rows.map((r) => r.reference)).toEqual([list.rows[3].reference]);
  });

  it('adds up a report the same way for a day and a week', () => {
    const day = appReport(ASANTEWAA, 'live', null, 'today', SEEDED_AT);
    const week = appReport(ASANTEWAA, 'live', null, '7d', SEEDED_AT);
    expect(day.collected).toBe(appToday(ASANTEWAA, 'live', null, SEEDED_AT).collected);
    expect(week.collected).toBeGreaterThan(day.collected);
    expect(week.byKind.reduce((sum, k) => sum + k.amount, 0)).toBe(week.collected);
    expect(week.byOutlet.reduce((sum, o) => sum + o.amount, 0)).toBe(week.collected);
  });
});

describe('who can take payments', () => {
  it('adds a row to the role table: managers at their own outlet, never accountants or developers', () => {
    expect(PERMISSION_ROWS.map((r) => r.permission)).toContain('take_payments');
    expect(matrixAccess('take_payments', 'outlet_manager')).toBe('own_outlet');
    expect(matrixAccess('take_payments', 'accountant')).toBe('no');
    expect(matrixAccess('take_payments', 'developer')).toBe('no');
  });

  it('offers counters a phone can stand in for, within the person’s outlet', () => {
    const owner = appCounters(AKOSUA, 'live');
    expect(owner.every((c) => ['static_qr', 'qr_prompt', 'tap_to_pay'].includes(c.method))).toBe(true);
    expect(new Set(owner.map((c) => c.outlet_name))).toEqual(new Set(['East Legon', 'Osu', 'Kumasi · Adum']));
    expect(new Set(appCounters(esi(), 'live').map((c) => c.outlet_name))).toEqual(new Set(['East Legon']));
    expect(appCounters(OFORI, 'live')).toEqual([]);
  });
});

describe('mobile money prompt from the counter', () => {
  const counter = (): number => counterId('East Legon', 'Counter 1 · Takeaway');

  it('records a pending payment against the counter, tagged with who sent it, and texts the customer', () => {
    const txn = sendPrompt(esi(), 'live', { counterId: counter(), amount: 8_600, phone: '024 551 9087', note: '2 × jollof' }, SEEDED_AT);
    expect(txn).toMatchObject({ status: 'pending', source: 'prompt', amount: 8_600, counter_id: counter(), outlet_id: outletId('East Legon'), taken_by: esi().userId, channel: 'momo_mtn', description: '2 × jollof' });
    expect(txn.payer_name).toBe(WALK_IN);
    expect(lastMessage()).toMatchObject({ channel: 'sms', recipient: '0245519087' });
    expect(lastMessage().body).toContain(txn.reference);
  });

  it('uses the customer’s name when the number has paid before', () => {
    const known = get<{ name: string; contact_key: string }>("SELECT name, contact_key FROM customers WHERE merchant_id = ? AND contact_key LIKE 'tel:024%' AND name <> ? LIMIT 1", [ASANTEWAA, WALK_IN])!;
    const txn = sendPrompt(AKOSUA, 'live', { counterId: counter(), amount: 2_000, phone: known.contact_key.slice(4), note: '' }, SEEDED_AT);
    expect(txn.payer_name).toBe(known.name);
  });

  it('refuses another outlet, roles without the right, bad numbers and tiny amounts', () => {
    const osu = counterId('Osu', 'Counter 2');
    expect(() => sendPrompt(esi(), 'live', { counterId: osu, amount: 5_000, phone: '0245519087', note: '' })).toThrow(AppError);
    expect(() => sendPrompt(OFORI, 'live', { counterId: counter(), amount: 5_000, phone: '0245519087', note: '' })).toThrow('Your role cannot take payments');
    const errors = promptErrors(AKOSUA, 'live', { counterId: counter(), amount: 50, phone: '0123', note: '' });
    expect(Object.keys(errors).sort()).toEqual(['amount', 'phone']);
  });

  it('finishes when the customer answers, and runs out when nobody does', () => {
    const approved = sendPrompt(AKOSUA, 'test', { counterId: counter(), amount: 4_500, phone: '0550000001', note: '' });
    expect(customerAnswers(AKOSUA, approved.reference, '0550000001')).toMatchObject({ status: 'successful' });
    expect(promptExpired(AKOSUA, approved.reference, '0550000001').status).toBe('successful');

    expect(promptNeverAnswered('test', '027 000 0003')).toBe(true);
    expect(promptNeverAnswered('live', '0270000003')).toBe(false);
    const silent = sendPrompt(AKOSUA, 'test', { counterId: counter(), amount: 4_500, phone: '0270000003', note: '' });
    expect(promptExpired(AKOSUA, silent.reference, '0270000003')).toMatchObject({ status: 'failed', failure_reason: 'Customer did not approve within 60 seconds' });
  });

  it('lets only the person who sent a prompt answer it for the demo customer, for that number', () => {
    const mine = sendPrompt(esi(), 'test', { counterId: counter(), amount: 3_000, phone: '0550000001', note: '' });
    expect(() => customerAnswers(AKOSUA, mine.reference, '0550000001')).toThrow('That payment was not found.');
    expect(() => customerAnswers(esi(), mine.reference, '0500000002')).toThrow('That payment was not found.');
    expect(() => promptExpired(OFORI, mine.reference, '0550000001')).toThrow('That payment was not found.');
    expect(customerAnswers(esi(), mine.reference, '055 000 0001').status).toBe('successful');
  });

  it('gives a walk-in number its real name the first time the person pays with one', () => {
    const txn = sendPrompt(AKOSUA, 'test', { counterId: counter(), amount: 2_500, phone: '0247001122', note: '' });
    const customer = () => get<{ name: string }>('SELECT name FROM customers WHERE id = ?', [txn.customer_id])!.name;
    expect(customer()).toBe(WALK_IN);
    const target = checkoutForCounter(appCounters(AKOSUA, 'test').find((c) => c.id === counter())!.qr_code, true)!;
    beginCheckout(target, { ...EMPTY_CHECKOUT, amount: '10', name: 'Adwoa Badu', kind: 'momo', phone: '0247001122' });
    expect(customer()).toBe('Adwoa Badu');
  });

  it('does not let a manager answer for a payment at another outlet', () => {
    const osu = sendPrompt(AKOSUA, 'test', { counterId: counterId('Osu', 'Counter 2'), amount: 1_500, phone: '0550000001', note: '' });
    expect(() => customerAnswers(esi(), osu.reference, '0550000001')).toThrow('That payment was not found.');
  });
});

describe('customer receipts', () => {
  function successfulPrompt(): TransactionRow {
    const txn = sendPrompt(AKOSUA, 'test', { counterId: counterId('East Legon', 'Counter 1 · Takeaway'), amount: 12_000, phone: '0550000001', note: '' });
    return customerAnswers(AKOSUA, txn.reference, '0550000001');
  }

  it('sends to the number that paid without showing it, or to a typed number by WhatsApp', () => {
    const txn = successfulPrompt();
    expect(sendCustomerReceipt(AKOSUA, txn.reference, 'sms', { kind: 'payer' })).toBe('055 ••• 0001');
    expect(lastMessage()).toMatchObject({ channel: 'sms', recipient: '0550000001' });
    expect(lastMessage().body).toContain(txn.reference);
    sendCustomerReceipt(AKOSUA, txn.reference, 'whatsapp', { kind: 'number', phone: '+233 24 551 9087' });
    expect(lastMessage()).toMatchObject({ channel: 'whatsapp', recipient: '0245519087' });
    expect(scalar<number>("SELECT COUNT(*) FROM audit_log WHERE action = 'Receipt sent' AND detail LIKE ?", [`${txn.reference}%`], 0)).toBe(2);
  });

  it('follows the right to take payments: accountants can read a payment but not send its receipt', () => {
    const txn = successfulPrompt();
    expect(canSendReceipt(AKOSUA, txn)).toBe(true);
    expect(canSendReceipt(OFORI, txn)).toBe(false);
    expect(() => sendCustomerReceipt(OFORI, txn.reference, 'sms', { kind: 'number', phone: '0245519087' })).toThrow('cannot send receipts');
  });

  it('refuses failed payments and bad numbers', () => {
    const failed = get<{ reference: string }>("SELECT reference FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'failed' LIMIT 1", [ASANTEWAA])!;
    expect(() => sendCustomerReceipt(AKOSUA, failed.reference, 'sms', { kind: 'number', phone: '0245519087' })).toThrow('only sent for successful');
    expect(() => sendCustomerReceipt(AKOSUA, successfulPrompt().reference, 'sms', { kind: 'number', phone: '12345' })).toThrow('Ghana mobile number');
  });
});

describe('QR code for an amount', () => {
  const dineIn = () => appCounters(AKOSUA, 'test').find((c) => c.name === 'Counter 2 · Dine-in')!;

  it('fixes the amount on the customer’s checkout and the till sees that one sale arrive', () => {
    const counter = dineIn();
    const sale = newSaleToken();
    expect(saleTokenParam(sale)).toBe(sale);
    expect([saleTokenParam('short'), saleTokenParam('ABCDEFGHIJ'), saleTokenParam(null)]).toEqual([null, null, null]);
    expect(amountQrUrl(counter, 'test', 8_600, sale)).toContain(`/pay/c/${counter.qr_code}?test=1&amount=8600&sale=${sale}`);
    expect(presetAmount('8600')).toBe(8_600);
    expect([presetAmount('50'), presetAmount('99999999'), presetAmount('12.5'), presetAmount(null)]).toEqual([null, null, null, null]);

    const target = checkoutForCounter(counter.qr_code, true, 8_600, sale)!;
    expect(target).toMatchObject({ amount: 8_600, saleToken: sale });
    expect(scannedPayment(counter.id, 'test', 8_600, sale)).toBeNull();
    const txn = beginCheckout(target, { ...EMPTY_CHECKOUT, name: 'Ama Owusu', kind: 'momo', phone: '0550000001' }, SEEDED_AT);
    expect(txn).toMatchObject({ amount: 8_600, source: 'qr', counter_id: counter.id, sale_token: sale });
    expect(scannedPayment(counter.id, 'test', 8_600, sale)?.reference).toBe(txn.reference);
  });

  it('ignores another customer paying the same amount at the same counter, and follows a retry after a failed try', () => {
    const counter = dineIn();
    const mine = newSaleToken();
    const someoneElse = beginCheckout(checkoutForCounter(counter.qr_code, true, 4_000, newSaleToken())!, { ...EMPTY_CHECKOUT, name: 'Kojo', kind: 'momo', phone: '0550000001' });
    expect(scannedPayment(counter.id, 'test', 4_000, mine)).toBeNull();
    expect(someoneElse.sale_token).not.toBe(mine);

    const declined = beginCheckout(checkoutForCounter(counter.qr_code, true, 4_000, mine)!, { ...EMPTY_CHECKOUT, name: 'Efua', kind: 'momo', phone: '0500000002' });
    expect(finishCheckout(declined.reference, '0500000002').status).toBe('failed');
    expect(scannedPayment(counter.id, 'test', 4_000, mine)?.status).toBe('failed');
    const retry = beginCheckout(checkoutForCounter(counter.qr_code, true, 4_000, mine)!, { ...EMPTY_CHECKOUT, name: 'Efua', kind: 'momo', phone: '0550000001' });
    expect(scannedPayment(counter.id, 'test', 4_000, mine)?.reference).toBe(retry.reference);
  });

  it('does not keep a sale code on a counter QR without an amount', () => {
    expect(checkoutForCounter(dineIn().qr_code, true, null, newSaleToken())?.saleToken).toBeNull();
  });
});

describe('payment search', () => {
  it('treats % and _ as plain characters', () => {
    expect(appPayments(ASANTEWAA, 'live', null, { status: 'all', q: '%' }, 10).total).toBe(0);
    expect(appPayments(ASANTEWAA, 'live', null, { status: 'all', q: '_' }, 10).total).toBe(0);
  });
});

describe('notification links', () => {
  it('opens payments, cases and payouts inside the app', () => {
    expect(appLinkFor('/transactions/nkp-1412-8f3k2')).toBe('/app/payments/NKP-1412-8F3K2');
    expect(appLinkFor('/support?case=CS-1')).toBe('/app/support');
    expect(appLinkFor('/settlements')).toBe('/app/settlements');
    expect(appLinkFor('/settings')).toBeNull();
  });
});
