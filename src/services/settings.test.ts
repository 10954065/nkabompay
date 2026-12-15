import { beforeAll, describe, expect, it } from 'vitest';
import { get, run, scalar } from '../db/core';
import type { Role } from '../db/types';
import { ACCOUNTANT, ASANTEWAA, FINANCE, OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { alertChoices, alertTeam, defaultChoice, setAlertChoice } from './alerts';
import { DEMO_PASSWORD, completeSignIn, startSignIn } from './auth';
import {
  auditLog, businessDocuments, changePassword, pricing, profileErrors, replaceDocument, requestHigherLimit, securitySettings, signOutOtherSessions, updateProfile,
  updateSecurity, userSessions,
} from './settings';
import type { SettingsActor } from './settings';

beforeAll(() => openDemoDatabase(), 120_000);

type Seeded = { userId: number; name: string; membership: { role: Role; outlet_id: number | null } };
const actor = (a: Seeded): SettingsActor => ({ userId: a.userId, name: a.name, membership: { role: a.membership.role, merchant_id: ASANTEWAA } });
const AKOSUA = actor(OWNER);
const AMA = actor(FINANCE);
const OFORI = actor(ACCOUNTANT);
const messagesTo = (recipient: string): number => scalar<number>('SELECT COUNT(*) FROM messages WHERE recipient = ?', [recipient], 0);
const later = (minutes: number): Date => new Date(SEEDED_AT.getTime() + minutes * 60_000);

async function signIn(email: string): Promise<string> {
  const step = await startSignIn(email, DEMO_PASSWORD);
  const code = get<{ code: string }>('SELECT code FROM verification_codes WHERE user_id = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1', [step.userId])!.code;
  return completeSignIn(step.userId, code, false).token;
}

describe('business profile', () => {
  it('lets owners change the contact details, and checks them', () => {
    expect(profileErrors({ tradingName: 'A', email: 'nope', phone: '12' })).toEqual({
      tradingName: expect.any(String),
      email: expect.any(String),
      phone: expect.any(String),
    });
    expect(() => updateProfile(ASANTEWAA, { tradingName: 'Asantewaa Kitchen', email: 'hello@asantewaakitchen.com.gh', phone: '0302 771 100' }, AMA)).toThrow('Only an owner');
    updateProfile(ASANTEWAA, { tradingName: 'Asantewaa Kitchen', email: 'Hello@AsantewaaKitchen.com.gh', phone: '030 277 1100' }, AKOSUA, later(1));
    expect(get('SELECT email, phone FROM merchants WHERE id = ?', [ASANTEWAA])).toEqual({ email: 'hello@asantewaakitchen.com.gh', phone: '0302771100' });
    expect(auditLog(ASANTEWAA, AKOSUA, 'business profile').rows[0]).toMatchObject({ actor: 'Akosua Mensah', detail: 'Changed contact email, contact phone' });
  });
});

describe('security', () => {
  it('starts from the defaults and only owners change them', () => {
    expect(securitySettings(ASANTEWAA)).toMatchObject({ session_timeout_minutes: 30, sign_in_alerts: 'email_sms' });
    expect(() => updateSecurity(ASANTEWAA, { session_timeout_minutes: 60, sign_in_alerts: 'email' }, AMA)).toThrow('Only an owner');
    expect(() => updateSecurity(ASANTEWAA, { session_timeout_minutes: 45 as 30, sign_in_alerts: 'email' }, AKOSUA)).toThrow('timeout');
  });

  it('sends sign-in alerts the way the business chose', async () => {
    const phone = get<{ phone: string }>("SELECT phone FROM users WHERE email = 'finance@asantewaakitchen.com.gh'")!.phone;
    const emails = messagesTo('finance@asantewaakitchen.com.gh');
    const texts = messagesTo(phone);
    await signIn('finance@asantewaakitchen.com.gh');
    expect(messagesTo('finance@asantewaakitchen.com.gh')).toBe(emails + 1);
    // The alert text. Sign-in codes go to the masked number the sign-in page shows.
    expect(messagesTo(phone)).toBe(texts + 1);

    updateSecurity(ASANTEWAA, { session_timeout_minutes: 15, sign_in_alerts: 'off' }, AKOSUA, later(2));
    const before = messagesTo('finance@asantewaakitchen.com.gh');
    await signIn('finance@asantewaakitchen.com.gh');
    expect(messagesTo('finance@asantewaakitchen.com.gh')).toBe(before);
    expect(securitySettings(ASANTEWAA)).toMatchObject({ session_timeout_minutes: 15, sign_in_alerts: 'off', updated_by: 'Akosua Mensah' });
  });

  it('lists sessions and signs out the others', async () => {
    const first = await signIn('akosua@asantewaakitchen.com.gh');
    const second = await signIn('akosua@asantewaakitchen.com.gh');
    const sessions = userSessions(OWNER.userId, second);
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(signOutOtherSessions(OWNER.userId, second, 'Akosua Mensah', ASANTEWAA)).toBeGreaterThanOrEqual(1);
    expect(get('SELECT 1 FROM sessions WHERE token = ?', [first])).toBeUndefined();
    expect(get('SELECT 1 FROM sessions WHERE token = ?', [second])).toBeDefined();
  });

  it('changes a password after checking the current one', async () => {
    const token = await signIn('kwabena@asantewaakitchen.com.gh');
    await expect(changePassword(10, 'Wrong&Password26', 'Brand&NewPass2026', token, ASANTEWAA)).rejects.toThrow('current password');
    await expect(changePassword(10, DEMO_PASSWORD, 'weak', token, ASANTEWAA)).rejects.toThrow('four rules');
    await changePassword(10, DEMO_PASSWORD, 'Brand&NewPass2026', token, ASANTEWAA);
    await expect(startSignIn('kwabena@asantewaakitchen.com.gh', DEMO_PASSWORD)).rejects.toThrow('do not match');
    await expect(startSignIn('kwabena@asantewaakitchen.com.gh', 'Brand&NewPass2026')).resolves.toMatchObject({ kind: 'code' });
  });

  it('searches the audit log, treating % and _ as plain text', () => {
    const all = auditLog(ASANTEWAA, AKOSUA, '', 5);
    expect(all.rows).toHaveLength(5);
    expect(all.total).toBeGreaterThan(5);
    expect(all.rows.map((r) => r.created_at)).toEqual([...all.rows.map((r) => r.created_at)].sort().reverse());
    expect(auditLog(ASANTEWAA, AKOSUA, 'SIGNED IN').rows.every((r) => r.action === 'Signed in')).toBe(true);
    expect(auditLog(ASANTEWAA, AKOSUA, '%').total).toBe(0);
    expect(() => auditLog(10311, AKOSUA, 'Changed password')).toThrow('Only owners, finance and accountants');
    expect(() => auditLog(ASANTEWAA, { ...AKOSUA, membership: { role: 'developer', merchant_id: ASANTEWAA } })).toThrow('Only owners');
    expect(auditLog(ASANTEWAA, OFORI).total).toBeGreaterThan(0);
  });
});

describe('documents and plan', () => {
  it('lists every document and lets owners send a newer copy', () => {
    const docs = businessDocuments(ASANTEWAA, AKOSUA);
    expect(docs).toHaveLength(6);
    expect(docs.every((d) => d.status === 'accepted')).toBe(true);
    expect(() => replaceDocument(ASANTEWAA, 'tin_certificate', { name: 'tin.pdf', size: 1000 }, AMA)).toThrow('Only an owner');
    expect(() => replaceDocument(ASANTEWAA, 'tin_certificate', { name: 'tin.exe', size: 1000 }, AKOSUA)).toThrow('PDF');
    replaceDocument(ASANTEWAA, 'tin_certificate', { name: 'tin-certificate-2026.pdf', size: 180_000 }, AKOSUA, later(3));
    expect(businessDocuments(ASANTEWAA, AKOSUA).find((d) => d.kind === 'tin_certificate')).toMatchObject({ status: 'uploaded', file_name: 'tin-certificate-2026.pdf' });
  });

  it("shows each channel's partner fee and this month's fees from live payments", () => {
    const plan = pricing(ASANTEWAA, AMA, SEEDED_AT);
    expect(plan.month).toBe('December');
    expect(plan.rows).toHaveLength(scalar<number>('SELECT COUNT(*) FROM channels', [], 0));
    expect(plan.rows.find((r) => r.code === 'momo_mtn')).toMatchObject({ enabled: true, rate: expect.stringMatching(/^\d+\.\d{2}%/) });
    const fees = scalar<number>(
      "SELECT COALESCE(SUM(fee), 0) FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'successful' AND created_at >= '2026-12-01T00:00:00.000Z'",
      [ASANTEWAA],
      0,
    );
    expect(plan.fees).toBe(fees);
    expect(plan.dailyLimit).toBe(20_000_000);
  });

  it('opens a case when owners or finance ask for a higher daily limit', () => {
    expect(() => requestHigherLimit(ASANTEWAA, { amount: '300000', reason: 'Christmas catering orders are coming in.' }, OFORI)).toThrow('Only owners and finance');
    expect(() => requestHigherLimit(ASANTEWAA, { amount: '100000', reason: 'Christmas catering orders are coming in.' }, AMA)).toThrow('more than your current limit');
    const reference = requestHigherLimit(ASANTEWAA, { amount: '300,000', reason: 'Christmas catering orders are coming in.' }, AMA, later(4));
    expect(get<{ subject: string; topic: string }>('SELECT subject, topic FROM cases WHERE reference = ?', [reference])).toEqual({
      subject: 'Raise the daily limit to GH₵ 300,000.00',
      topic: 'account',
    });
  });
});

describe('email and SMS alerts', () => {
  it('offers each role only the alerts it can see, with sensible defaults', () => {
    expect(alertChoices(ACCOUNTANT.userId, ASANTEWAA, 'accountant').map((c) => c.event)).toEqual(['settlements', 'disputes', 'cases']);
    expect(alertChoices(15, ASANTEWAA, 'developer').map((c) => c.event)).toEqual(['cases']);
    expect(defaultChoice('disputes', 'owner')).toEqual({ email: true, sms: true });
    expect(defaultChoice('refunds', 'finance')).toEqual({ email: true, sms: false });
    expect(() => setAlertChoice(15, ASANTEWAA, 'developer', 'settlements', 'email', true)).toThrow('not available');
  });

  it('sends only what each person chose', () => {
    setAlertChoice(FINANCE.userId, ASANTEWAA, 'finance', 'settlements', 'email', false);
    setAlertChoice(OWNER.userId, ASANTEWAA, 'owner', 'settlements', 'sms', true);
    expect(alertChoices(FINANCE.userId, ASANTEWAA, 'finance').find((c) => c.event === 'settlements')).toMatchObject({ email: false, sms: false });
    const ama = messagesTo('finance@asantewaakitchen.com.gh');
    const akosua = messagesTo('akosua@asantewaakitchen.com.gh');
    const akosuaPhone = get<{ phone: string }>('SELECT phone FROM users WHERE id = ?', [OWNER.userId])!.phone;
    const texts = messagesTo(akosuaPhone);
    const sent = alertTeam(ASANTEWAA, 'settlements', { subject: 'Settlement STL-TEST paid', body: 'Test body', at: later(5).toISOString() });
    expect(sent).toBeGreaterThanOrEqual(2);
    expect(messagesTo('finance@asantewaakitchen.com.gh')).toBe(ama);
    expect(messagesTo('akosua@asantewaakitchen.com.gh')).toBe(akosua + 1);
    expect(messagesTo(akosuaPhone)).toBe(texts + 1);
    expect(get<{ body: string }>('SELECT body FROM messages WHERE recipient = ? ORDER BY id DESC LIMIT 1', [akosuaPhone])?.body).toBe('NkabomPay: Settlement STL-TEST paid');
  });

  it('never alerts people outside the business or removed members', () => {
    run("UPDATE memberships SET status = 'removed' WHERE merchant_id = ? AND email = 'audit@kofori.com.gh'", [ASANTEWAA]);
    const before = messagesTo('audit@kofori.com.gh');
    alertTeam(ASANTEWAA, 'settlements', { subject: 'Settlement STL-TEST2 paid', body: 'Test body' });
    expect(messagesTo('audit@kofori.com.gh')).toBe(before);
  });
});
