/// <reference types="node" />
import { createHmac } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { all, get, run, scalar } from '../db/core';
import type { ApprovalRow, Role, WebhookDeliveryRow, WebhookEndpointRow } from '../db/types';
import { ASANTEWAA, DEVELOPER, FINANCE, OWNER, SECOND_OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { keySet, requestLiveRoll, revealSecret, rollTestKeys } from './apiKeys';
import { recentRequests, requestLog, simulateIntegrationPolling, simulateTestPayment } from './apiRequests';
import { decideApproval } from './approvalDecisions';
import { DeveloperError, integrationProjects } from './developers';
import type { DevActor } from './developers';
import { retryWebhooks } from './jobs';
import { FAILURE_REASONS } from './payments';
import { requestRoleChange } from './team';
import {
  addEndpoint, deleteEndpoint, endpointDeliveries, endpointErrors, endpointList, resendDelivery, revealSigningSecret, sendTestEvent, setEndpointPaused, updateEndpoint,
} from './webhookEndpoints';
import { deliveryDetail, signedHeaders } from './webhookPayload';
import { WEBHOOK_EVENTS, dispatchWebhook } from './webhooks';

beforeAll(() => openDemoDatabase(), 120_000);

type Seeded = { userId: number; name: string; membership: { role: Role } };
const actor = (a: Seeded, merchantId = ASANTEWAA): DevActor => ({ userId: a.userId, name: a.name, membership: { role: a.membership.role, merchant_id: merchantId } });
const AKOSUA = actor(OWNER);
const KWABENA = actor(SECOND_OWNER);
const KWESI = actor(DEVELOPER);
const AMA = actor(FINANCE);
const ALL_EVENTS = WEBHOOK_EVENTS.map((e) => e.type);

const later = (minutes: number): Date => new Date(SEEDED_AT.getTime() + minutes * 60_000);
const lastEmailTo = (email: string): string => get<{ body: string }>("SELECT body FROM messages WHERE channel = 'email' AND recipient = ? ORDER BY id DESC LIMIT 1", [email])?.body ?? '';
const emailOf = (userId: number): string => get<{ email: string }>('SELECT email FROM memberships WHERE merchant_id = ? AND user_id = ?', [ASANTEWAA, userId])!.email;
const endpointId = (label: string): number => get<{ id: number }>('SELECT id FROM webhook_endpoints WHERE merchant_id = ? AND label = ?', [ASANTEWAA, label])!.id;
const endpoint = (id: number): WebhookEndpointRow => get<WebhookEndpointRow>('SELECT * FROM webhook_endpoints WHERE id = ?', [id])!;
const deliveryCount = (id: number): number => scalar<number>('SELECT COUNT(*) FROM webhook_deliveries WHERE endpoint_id = ?', [id], 0);
const auditCount = (action: string): number => scalar<number>('SELECT COUNT(*) FROM audit_log WHERE merchant_id = ? AND action = ?', [ASANTEWAA, action], 0);

describe('who can use the Developers page', () => {
  it('is for owners and developers of the business', () => {
    expect(() => keySet(ASANTEWAA, 'test', AMA)).toThrow(DeveloperError);
    expect(() => endpointList(ASANTEWAA, 'test', actor(DEVELOPER, 10311))).toThrow('Only owners and developers');
    expect(keySet(ASANTEWAA, 'test', KWESI)?.publicKey).toMatch(/^pk_test_10482_\w{20}$/);
    expect(keySet(ASANTEWAA, 'live', AKOSUA)?.publicKey).toMatch(/^pk_live_10482_\w{20}$/);
  });

  it('shows no live keys before the business is approved', () => {
    const owner = get<{ user_id: number; display_name: string }>("SELECT user_id, display_name FROM memberships WHERE merchant_id = 10501 AND role = 'owner'")!;
    const volta: DevActor = { userId: owner.user_id, name: owner.display_name, membership: { role: 'owner', merchant_id: 10501 } };
    expect(keySet(10501, 'live', volta)).toBeNull();
    expect(keySet(10501, 'test', volta)).not.toBeNull();
  });
});

describe('API keys', () => {
  it('masks the secret until it is revealed, and logs live reveals only', () => {
    const live = keySet(ASANTEWAA, 'live', KWESI)!;
    expect(live.maskedSecret).toMatch(/^sk_live_•{20}\w{4}$/);
    expect(live.createdBy).toBe('Kwesi Owusu');
    const before = auditCount('Revealed the live secret key');
    const secret = revealSecret(ASANTEWAA, 'live', KWESI, 'reveal');
    expect(secret).toMatch(/^sk_live_10482_/);
    expect(secret.slice(-4)).toBe(live.maskedSecret.slice(-4));
    expect(auditCount('Revealed the live secret key')).toBe(before + 1);
    revealSecret(ASANTEWAA, 'test', KWESI, 'copy');
    expect(scalar<number>("SELECT COUNT(*) FROM audit_log WHERE action LIKE '%test secret%'", [], 0)).toBe(0);
  });

  it('rolls test keys at once', () => {
    const old = keySet(ASANTEWAA, 'test', KWESI)!;
    rollTestKeys(ASANTEWAA, KWESI, later(1));
    const fresh = keySet(ASANTEWAA, 'test', KWESI)!;
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.publicKey).not.toBe(old.publicKey);
    expect(fresh.createdBy).toBe('Kwesi Owusu');
    expect(get('SELECT status, rolled_at FROM api_keys WHERE id = ?', [old.id])).toEqual({ status: 'rolled', rolled_at: later(1).toISOString() });
  });

  it('needs an owner to approve rolling live keys', () => {
    const old = keySet(ASANTEWAA, 'live', KWESI)!;
    expect(requestLiveRoll(ASANTEWAA, KWESI, later(2))).toEqual({ needsApproval: true });
    expect(() => requestLiveRoll(ASANTEWAA, AKOSUA, later(3))).toThrow('already waiting');
    const waiting = keySet(ASANTEWAA, 'live', AKOSUA)!;
    expect(waiting.id).toBe(old.id);
    expect(waiting.pendingRoll?.requested_by_name).toBe('Kwesi Owusu');
    expect(lastEmailTo(emailOf(OWNER.userId))).toContain('Kwesi Owusu asked to roll your live API keys');

    const request = waiting.pendingRoll as ApprovalRow;
    expect(() => decideApproval(request.id, ASANTEWAA, 'approve', KWESI)).toThrow('Only an owner');
    decideApproval(request.id, ASANTEWAA, 'approve', AKOSUA, '', later(4));
    const fresh = keySet(ASANTEWAA, 'live', KWESI)!;
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.createdBy).toBe('Kwesi Owusu');
    expect(fresh.pendingRoll).toBeNull();
    const toKwesi = all<{ body: string }>("SELECT body FROM messages WHERE recipient = 'dev@asantewaakitchen.com.gh' AND created_at = ?", [later(4).toISOString()]).map((m) => m.body);
    expect(toKwesi).toEqual(['Your live API keys were rolled. Requests with the old secret key are refused from now on. Copy the new keys from the Developers page to your server.', 'Akosua Mensah approved your request: Roll the live API keys.']);
  });

  it('rolls live keys straight away for a business with one owner', () => {
    const owner = get<{ user_id: number; display_name: string }>("SELECT user_id, display_name FROM memberships WHERE merchant_id = 10311 AND role = 'owner'")!;
    const nii: DevActor = { userId: owner.user_id, name: owner.display_name, membership: { role: 'owner', merchant_id: 10311 } };
    expect(requestLiveRoll(10311, nii, later(5))).toEqual({ needsApproval: false });
    expect(scalar<number>("SELECT COUNT(*) FROM api_keys WHERE merchant_id = 10311 AND mode = 'live' AND status = 'rolled'", [], 0)).toBe(1);
  });
});

describe('webhook endpoints', () => {
  it('shows each endpoint with its health, delivered rate and problem', () => {
    const test = endpointList(ASANTEWAA, 'test', KWESI, SEEDED_AT);
    const staging = test.find((e) => e.label === 'Staging server')!;
    expect(staging).toMatchObject({ state: 'healthy', rate: 1, problem: null });
    const laptop = test.find((e) => e.label === "Kwesi's laptop")!;
    expect(laptop).toMatchObject({ state: 'failing', rate: 0, allEvents: true });
    expect(laptop.problem?.text).toMatch(/^The last \d+ deliveries got 404 Not found\. The address or path is probably wrong: edit the endpoint/);
    const ledger = endpointList(ASANTEWAA, 'live', KWESI, SEEDED_AT).find((e) => e.label === 'Accountant ledger')!;
    expect(ledger.state).toBe('retrying');
    expect(ledger.problem?.text).toMatch(/answered 503\. The next try is at \d{2}:\d{2}\./);
    expect(ledger.rate).toBeGreaterThan(0);
    expect(ledger.rate).toBeLessThan(1);
  });

  it('checks a new endpoint before saving it', () => {
    const input = { url: 'https://shop.example.com.gh/hooks', mode: 'test' as const, events: ['payment.succeeded'] };
    const check = (patch: Partial<typeof input>) => endpointErrors(ASANTEWAA, KWESI, { ...input, ...patch });
    expect(check({})).toEqual({});
    expect(check({ url: 'http://shop.example.com.gh/hooks' }).url).toMatch(/starts with https/);
    for (const url of ['https://localhost/hooks', 'https://till.local/hooks', 'https://erp.internal/hooks', 'https://127.0.0.1/hooks', 'https://[::1]/hooks', 'https://user:pass@shop.example.com.gh/hooks']) {
      expect(check({ url }).url, url).toBeDefined();
    }
    expect(check({ url: endpoint(endpointId('Staging server')).url }).url).toBe('This address already gets test events.');
    expect(check({ url: endpoint(endpointId('Staging server')).url.replace('staging', 'STAGING') }).url).toBe('This address already gets test events.');
    expect(check({ events: [] }).events).toBe('Choose at least one event to send.');
    expect(check({ events: ['payment.made'] }).events).toBe('Choose events from the list.');
    expect(() => endpointErrors(ASANTEWAA, AMA, input)).toThrow(DeveloperError);
    const volta = get<{ user_id: number; display_name: string }>("SELECT user_id, display_name FROM memberships WHERE merchant_id = 10501 AND role = 'owner'")!;
    const voltaOwner: DevActor = { userId: volta.user_id, name: volta.display_name, membership: { role: 'owner', merchant_id: 10501 } };
    expect(endpointErrors(10501, voltaOwner, { ...input, mode: 'live' }).mode).toMatch(/approves your business/);
  });

  it('adds an endpoint that starts as new and turns healthy after a test event', () => {
    const id = addEndpoint(ASANTEWAA, KWESI, { url: ' https://hooks.asantewaakitchen.com.gh/nkabompay ', mode: 'test', events: ['payment.failed', 'payment.succeeded'] }, later(10));
    const added = () => endpointList(ASANTEWAA, 'test', KWESI, later(11)).find((e) => e.id === id)!;
    expect(added()).toMatchObject({ state: 'new', rate: null, label: 'hooks.asantewaakitchen.com.gh', events: ['payment.succeeded', 'payment.failed'], createdBy: 'Kwesi Owusu' });
    expect(added().maskedSecret).toMatch(/^whsec_test_•{20}\w{4}$/);
    expect(sendTestEvent(ASANTEWAA, id, KWESI, later(11))).toBe(200);
    expect(added().state).toBe('healthy');
    expect(endpointDeliveries(ASANTEWAA, id, KWESI, 10).rows[0]).toMatchObject({ reference: 'Test event', is_test: 1, tryLabel: 'Test', delivered: true, next_attempt_at: null });
  });

  it('fixes a failing endpoint when its address changes', () => {
    const laptop = endpointId("Kwesi's laptop");
    expect(sendTestEvent(ASANTEWAA, laptop, KWESI, later(12))).toBe(404);
    updateEndpoint(ASANTEWAA, laptop, KWESI, { url: 'https://dev.kwesiowusu.com.gh/nkabompay/webhooks', events: ALL_EVENTS }, later(13));
    expect(endpoint(laptop).status).toBe('healthy');
    expect(endpoint(laptop).label).toBe('dev.kwesiowusu.com.gh');
    expect(sendTestEvent(ASANTEWAA, laptop, KWESI, later(14))).toBe(200);
  });

  it('sends nothing to a paused endpoint until it is resumed', () => {
    const staging = endpointId('Staging server');
    setEndpointPaused(ASANTEWAA, staging, KWESI, true, later(15));
    const before = deliveryCount(staging);
    dispatchWebhook(ASANTEWAA, 'test', 'payment.succeeded', 'NKP-PAUSE-TEST', later(16).toISOString());
    expect(deliveryCount(staging)).toBe(before);
    const paused = endpointList(ASANTEWAA, 'test', KWESI, later(16)).find((e) => e.id === staging)!;
    expect(paused.state).toBe('paused');
    expect(paused.problem?.text).toMatch(/^Paused by Kwesi Owusu\./);
    setEndpointPaused(ASANTEWAA, staging, KWESI, false, later(17));
    dispatchWebhook(ASANTEWAA, 'test', 'payment.succeeded', 'NKP-PAUSE-TEST', later(18).toISOString());
    expect(deliveryCount(staging)).toBe(before + 1);
  });

  it('resends a failed delivery, and a busy server can recover', () => {
    const ledger = endpointId('Accountant ledger');
    const failed = get<WebhookDeliveryRow>('SELECT * FROM webhook_deliveries WHERE endpoint_id = ? AND http_status = 503', [ledger])!;
    const again = resendDelivery(ASANTEWAA, failed.id, KWESI, () => 0.9, later(23));
    expect(again.code).toBe(503);
    expect(get('SELECT attempt, next_attempt_at FROM webhook_deliveries WHERE id = ?', [failed.id])).toEqual({ attempt: failed.attempt + 1, next_attempt_at: again.nextAttemptAt });
    expect(again.nextAttemptAt).not.toBeNull();
    expect(resendDelivery(ASANTEWAA, failed.id, KWESI, () => 0, later(24))).toEqual({ code: 200, nextAttemptAt: null });
    expect(endpoint(ledger).status).toBe('healthy');
    expect(() => resendDelivery(ASANTEWAA, failed.id, KWESI)).toThrow('already delivered');
  });

  it('pauses an endpoint and emails the developer when the last try fails', () => {
    const id = addEndpoint(ASANTEWAA, KWESI, { url: 'https://broken.example.com.gh/hooks', mode: 'test', events: ['payment.succeeded'] }, later(19));
    run("UPDATE webhook_endpoints SET status = 'failing' WHERE id = ?", [id]);
    run(
      "INSERT INTO webhook_deliveries (endpoint_id, event_type, reference, http_status, attempt, created_at, next_attempt_at) VALUES (?, 'payment.succeeded', 'NKP-LAST-TRY', 404, 5, ?, ?)",
      [id, later(19).toISOString(), later(20).toISOString()],
    );
    retryWebhooks(later(21), () => 0.9);
    expect(endpoint(id).paused_at).toBe(later(21).toISOString());
    expect(get('SELECT attempt, next_attempt_at FROM webhook_deliveries WHERE endpoint_id = ?', [id])).toEqual({ attempt: 6, next_attempt_at: null });
    expect(lastEmailTo('dev@asantewaakitchen.com.gh')).toContain('We stopped sending events to https://broken.example.com.gh/hooks after 6 failed tries');
    expect(() => resendDelivery(ASANTEWAA, get<{ id: number }>('SELECT id FROM webhook_deliveries WHERE endpoint_id = ?', [id])!.id, KWESI)).toThrow('Resume the endpoint');

    deleteEndpoint(ASANTEWAA, id, KWESI, later(22));
    expect(endpointList(ASANTEWAA, 'test', KWESI).some((e) => e.id === id)).toBe(false);
    expect(deliveryCount(id)).toBe(0);
  });

  it('stores addresses in one form, and a passing test event does not hide failures', () => {
    const id = addEndpoint(ASANTEWAA, KWESI, { url: 'https://Hooks.Example.com.GH/Path', mode: 'test', events: ['payment.succeeded'] }, later(25));
    expect(endpoint(id)).toMatchObject({ url: 'https://hooks.example.com.gh/Path', label: 'hooks.example.com.gh' });
    run("UPDATE webhook_endpoints SET status = 'failing' WHERE id = ?", [id]);
    dispatchWebhook(ASANTEWAA, 'test', 'payment.succeeded', 'NKP-STREAK-1', later(26).toISOString());
    dispatchWebhook(ASANTEWAA, 'test', 'payment.succeeded', 'NKP-STREAK-2', later(27).toISOString());
    run("UPDATE webhook_endpoints SET status = 'healthy' WHERE id = ?", [id]);
    expect(sendTestEvent(ASANTEWAA, id, KWESI, later(28))).toBe(200);
    run("UPDATE webhook_endpoints SET status = 'failing' WHERE id = ?", [id]);
    const view = endpointList(ASANTEWAA, 'test', KWESI, later(28)).find((e) => e.id === id)!;
    expect(view.problem?.text).toMatch(/^The last 2 deliveries got 404 Not found\./);
    deleteEndpoint(ASANTEWAA, id, KWESI, later(29));
  });

  it('lets a busy server recover on a test event, and stops automatic tries once they are used up', () => {
    const id = addEndpoint(ASANTEWAA, KWESI, { url: 'https://busy.example.com.gh/hooks', mode: 'test', events: ['payment.succeeded'] }, later(30));
    run("UPDATE webhook_endpoints SET status = 'retrying' WHERE id = ?", [id]);
    expect(sendTestEvent(ASANTEWAA, id, KWESI, later(30), () => 0.9)).toBe(503);
    expect(sendTestEvent(ASANTEWAA, id, KWESI, later(31), () => 0)).toBe(200);
    expect(endpoint(id).status).toBe('healthy');

    run("UPDATE webhook_endpoints SET status = 'failing' WHERE id = ?", [id]);
    const deliveryId = run(
      "INSERT INTO webhook_deliveries (endpoint_id, event_type, reference, http_status, attempt, created_at, next_attempt_at) VALUES (?, 'payment.succeeded', 'NKP-FIFTH', 404, 5, ?, ?)",
      [id, later(32).toISOString(), later(800).toISOString()],
    ).lastId;
    expect(resendDelivery(ASANTEWAA, deliveryId, KWESI, () => 0.9, later(33))).toEqual({ code: 404, nextAttemptAt: null });
    expect(get('SELECT attempt, next_attempt_at FROM webhook_deliveries WHERE id = ?', [deliveryId])).toEqual({ attempt: 6, next_attempt_at: null });
    deleteEndpoint(ASANTEWAA, id, KWESI, later(34));
  });

  it('logs reveals of live signing secrets only', () => {
    const before = auditCount('Revealed a live webhook signing secret');
    expect(revealSigningSecret(ASANTEWAA, endpointId('Point of sale'), KWESI, 'reveal')).toMatch(/^whsec_live_\w{16}$/);
    revealSigningSecret(ASANTEWAA, endpointId('Staging server'), KWESI, 'reveal');
    expect(auditCount('Revealed a live webhook signing secret')).toBe(before + 1);
  });
});

describe('webhook payloads', () => {
  it('builds the body from the payment and signs it with the endpoint secret', async () => {
    const pos = endpointId('Point of sale');
    const delivery = get<WebhookDeliveryRow>("SELECT * FROM webhook_deliveries WHERE endpoint_id = ? AND event_type = 'payment.succeeded' ORDER BY id DESC LIMIT 1", [pos])!;
    const detail = deliveryDetail(ASANTEWAA, delivery.id, KWESI);
    const body = JSON.parse(detail.body);
    expect(body).toMatchObject({ type: 'payment.succeeded', livemode: true, data: { reference: delivery.reference, currency: 'GHS', status: 'successful' } });
    expect(typeof body.data.amount).toBe('number');
    const headers = await signedHeaders(ASANTEWAA, delivery.id, KWESI);
    const secret = endpoint(pos).signing_secret;
    const expected = createHmac('sha256', secret).update(`${detail.timestamp}.${detail.body}`).digest('hex');
    expect(headers['X-Nkabom-Signature']).toBe(`t=${detail.timestamp},v1=${expected}`);
  });

  it('signs each try with its own time, so retries pass a freshness check', () => {
    const failed = get<WebhookDeliveryRow>("SELECT * FROM webhook_deliveries WHERE endpoint_id = ? AND http_status = 404 ORDER BY id LIMIT 1", [endpointId('dev.kwesiowusu.com.gh')])!;
    expect(resendDelivery(ASANTEWAA, failed.id, KWESI, () => 0.9, later(40)).code).toBe(200);
    expect(deliveryDetail(ASANTEWAA, failed.id, KWESI).timestamp).toBe(Math.floor(later(40).getTime() / 1000));
  });

  it('builds settlement payloads and is closed to other businesses', () => {
    const delivery = get<WebhookDeliveryRow>("SELECT * FROM webhook_deliveries WHERE endpoint_id = ? AND event_type = 'settlement.paid' LIMIT 1", [endpointId('Accountant ledger')])!;
    const body = JSON.parse(deliveryDetail(ASANTEWAA, delivery.id, KWESI).body);
    expect(body.data).toMatchObject({ reference: delivery.reference, currency: 'GHS' });
    expect(typeof body.data.net).toBe('number');
    const owner = get<{ user_id: number; display_name: string }>("SELECT user_id, display_name FROM memberships WHERE merchant_id = 10311 AND role = 'owner'")!;
    const nii: DevActor = { userId: owner.user_id, name: owner.display_name, membership: { role: 'owner', merchant_id: 10311 } };
    expect(() => deliveryDetail(10311, delivery.id, nii)).toThrow('not found');
  });
});

describe('test payments and the request log', () => {
  it('makes a test payment, sends its webhooks and logs the call', () => {
    const subscribed = scalar<number>(
      "SELECT COUNT(*) FROM webhook_endpoints WHERE merchant_id = ? AND mode = 'test' AND paused_at IS NULL AND events LIKE '%payment.succeeded%'",
      [ASANTEWAA],
      0,
    );
    const { txn, deliveries } = simulateTestPayment(ASANTEWAA, KWESI, '0550000001', later(30));
    expect(txn).toMatchObject({ status: 'successful', mode: 'test', source: 'api', amount: 5000 });
    expect(deliveries).toBe(subscribed);
    expect(recentRequests(ASANTEWAA, 'test', KWESI, 1)[0]).toMatchObject({ method: 'POST', path: '/v1/test/payments', status_code: 201, summary: 'Simulated MoMo payment' });
    expect(keySet(ASANTEWAA, 'test', KWESI)?.lastUsedAt).toBe(later(30).toISOString());
  });

  it('gives the published result for each test number', () => {
    expect(simulateTestPayment(ASANTEWAA, KWESI, '0500000002', later(31)).txn.status).toBe('failed');
    expect(simulateTestPayment(ASANTEWAA, KWESI, '0270000003', later(32)).txn.failure_reason).toBe(FAILURE_REASONS.timeout);
    expect(simulateTestPayment(ASANTEWAA, KWESI, '4123450000000019', later(33)).txn.status).toBe('successful');
    expect(() => simulateTestPayment(ASANTEWAA, KWESI, '0244127781', later(34))).toThrow('not one of the test numbers');
    expect(() => simulateTestPayment(ASANTEWAA, AMA, '0550000001', later(34))).toThrow(DeveloperError);
  });

  it('filters the request log by result and search', () => {
    const errors = requestLog(ASANTEWAA, 'live', KWESI, { result: 'errors', search: '' }, 50, 0);
    expect(errors.total).toBeGreaterThan(0);
    expect(errors.rows.every((r) => r.status_code >= 400)).toBe(true);
    expect(requestLog(ASANTEWAA, 'live', KWESI, { result: 'all', search: '429' }, 50, 0).rows.map((r) => r.status_code)).toEqual([429]);
    const eastLegon = requestLog(ASANTEWAA, 'live', KWESI, { result: 'ok', search: 'EAST-LEGON' }, 5, 0);
    expect(eastLegon.rows.length).toBe(5);
    expect(eastLegon.rows.every((r) => r.path.includes('east-legon'))).toBe(true);
    expect(requestLog(ASANTEWAA, 'live', KWESI, { result: 'all', search: '%' }, 5, 0).total).toBe(0);
    const odd = requestLog(ASANTEWAA, 'live', KWESI, { result: 'constructor' as never, search: '' }, -1, -5);
    expect(odd.rows.length).toBe(1);
    expect(odd.total).toBe(requestLog(ASANTEWAA, 'live', KWESI, { result: 'all', search: '' }, 1, 0).total);
  });

  it('polls for live payments every 15 minutes, and keeps 30 days of requests', () => {
    run("INSERT INTO api_requests (merchant_id, mode, method, path, status_code, duration_ms, summary, created_at) VALUES (?, 'live', 'GET', '/v1/old', 200, 40, 'Old', ?)", [
      ASANTEWAA,
      new Date(SEEDED_AT.getTime() - 40 * 86_400_000).toISOString(),
    ]);
    const outlets = scalar<number>("SELECT COUNT(*) FROM outlets WHERE merchant_id = ? AND status = 'active'", [ASANTEWAA], 0);
    expect(simulateIntegrationPolling(later(60))).toBe(outlets);
    expect(simulateIntegrationPolling(later(65))).toBe(0);
    expect(simulateIntegrationPolling(later(76))).toBe(outlets);
    expect(recentRequests(ASANTEWAA, 'live', KWESI, 1)[0].summary).toMatch(/^Returned \d+ payments? for /);
    expect(scalar<number>("SELECT COUNT(*) FROM api_requests WHERE path = '/v1/old'", [], 0)).toBe(0);
  });
});

describe('integration projects', () => {
  it('shows how far each project has got', () => {
    expect(integrationProjects(ASANTEWAA, KWESI).map((p) => [p.name, p.stage, p.stageLabel])).toEqual([
      ['POS sync · Osu & East Legon', 5, 'Live'],
      ['Accounting export to ledger', 3, 'Partner test'],
    ]);
  });
});

describe('when the developer changes role', () => {
  it('withdraws their waiting request to roll live keys', () => {
    requestLiveRoll(ASANTEWAA, KWESI, later(90));
    const kwesi = get<{ id: number }>('SELECT id FROM memberships WHERE merchant_id = ? AND user_id = ?', [ASANTEWAA, DEVELOPER.userId])!;
    requestRoleChange(ASANTEWAA, kwesi.id, { role: 'finance', outletId: null }, AKOSUA, later(91));
    const change = get<ApprovalRow>("SELECT * FROM approval_requests WHERE kind = 'change_role' AND status = 'pending' AND summary LIKE '%Kwesi%'")!;
    decideApproval(change.id, ASANTEWAA, 'approve', KWABENA, '', later(92));
    const roll = all<ApprovalRow>("SELECT * FROM approval_requests WHERE kind = 'roll_live_keys' AND merchant_id = ? ORDER BY id DESC", [ASANTEWAA])[0];
    expect(roll.status).toBe('cancelled');
    expect(roll.decision_note).toBe('Withdrawn: the person who asked has a new role.');
  });
});
