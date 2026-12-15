import { all, get, run } from '../db/core';
import type { EndpointHealth, Mode, WebhookEndpointRow } from '../db/types';
import { addMinutes } from '../lib/dates';
import { nowIso } from '../lib/clock';
import { audit, notify, sendMessage } from './notify';

export const WEBHOOK_EVENTS = [
  { group: 'Payments', type: 'payment.succeeded', description: 'A customer payment was approved.' },
  { group: 'Payments', type: 'payment.failed', description: 'A payment was declined or timed out.' },
  { group: 'Payments', type: 'payment.reversed', description: 'A payment was reversed by the partner.' },
  { group: 'Payments', type: 'refund.processed', description: 'A refund reached the customer.' },
  { group: 'Settlements', type: 'settlement.paid', description: 'A batch was paid to your bank.' },
  { group: 'Settlements', type: 'settlement.difference', description: 'A batch has a difference under review.' },
  { group: 'Disputes', type: 'dispute.opened', description: 'A customer disputed a payment.' },
  { group: 'Disputes', type: 'dispute.resolved', description: 'The partner decided a dispute.' },
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number]['type'];

export function isWebhookEvent(value: string): value is WebhookEvent {
  return WEBHOOK_EVENTS.some((e) => e.type === value);
}

/** Retry schedule in minutes after each failed attempt (6 attempts in total, over about 21 hours). */
export const RETRY_MINUTES = [5, 30, 120, 360, 720] as const;
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
/** How long a server has to answer before the attempt counts as failed. */
export const REPLY_SECONDS = 10;
/** Chance that a busy (503) server answers on its next try, after which it is healthy again. */
export const RECOVERY_CHANCE = 0.6;

/** The HTTP answer a simulated endpoint gives, based on how its server has been answering. */
export function responseFor(status: EndpointHealth): number {
  if (status === 'failing') return 404;
  if (status === 'retrying') return 503;
  return 200;
}

export function isDelivered(httpStatus: number): boolean {
  return httpStatus >= 200 && httpStatus < 300;
}

/** When the next automatic try is due after a failed attempt, or null when there are no tries left. */
export function nextAttemptAfter(attempt: number, at: string): string | null {
  if (attempt >= MAX_ATTEMPTS) return null;
  return addMinutes(at, RETRY_MINUTES[attempt - 1]).toISOString();
}

/** Records one delivery per subscribed, running endpoint for a business event. */
export function dispatchWebhook(merchantId: number, mode: Mode, event: WebhookEvent, reference: string, at: string = nowIso()): void {
  const endpoints = all<Pick<WebhookEndpointRow, 'id' | 'status' | 'events'>>(
    'SELECT id, status, events FROM webhook_endpoints WHERE merchant_id = ? AND mode = ? AND paused_at IS NULL',
    [merchantId, mode],
  );
  for (const endpoint of endpoints) {
    if (!endpoint.events.split(',').includes(event)) continue;
    const code = responseFor(endpoint.status);
    run(
      'INSERT INTO webhook_deliveries (endpoint_id, event_type, reference, http_status, attempt, created_at, attempted_at, next_attempt_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
      [endpoint.id, event, reference, code, at, at, isDelivered(code) ? null : nextAttemptAfter(1, at)],
    );
  }
}

/** The people told about webhook problems: the business's developers, or its owners when it has none. */
export function webhookContacts(merchantId: number): string[] {
  const people = (role: string): string[] =>
    all<{ email: string }>("SELECT email FROM memberships WHERE merchant_id = ? AND role = ? AND status = 'active' ORDER BY id", [merchantId, role]).map((m) => m.email);
  const developers = people('developer');
  return developers.length ? developers : people('owner');
}

/** After the last automatic try fails, the endpoint is paused and the developers are emailed. */
export function pauseAfterFailures(endpointId: number, at: string): void {
  const endpoint = get<WebhookEndpointRow>('SELECT * FROM webhook_endpoints WHERE id = ?', [endpointId]);
  if (!endpoint || endpoint.paused_at) return;
  const reason = `Paused by NkabomPay after ${MAX_ATTEMPTS} failed tries`;
  run('UPDATE webhook_endpoints SET paused_at = ?, paused_reason = ? WHERE id = ?', [at, reason, endpointId]);
  const merchantId = endpoint.merchant_id;
  webhookContacts(merchantId).forEach((email) =>
    sendMessage(
      'email',
      email,
      `We stopped sending events to ${endpoint.url} after ${MAX_ATTEMPTS} failed tries. On the Developers page, check the address (edit the endpoint if it is wrong), send a test event, then resume it. Events that happen while it is paused are not sent.`,
      { subject: 'A webhook endpoint was paused', merchantId, at },
    ),
  );
  notify(merchantId, 'warning', 'A webhook endpoint was paused', { body: `${endpoint.label} did not answer ${MAX_ATTEMPTS} tries in a row.`, link: '/developers', at });
  audit('NkabomPay', 'Paused a webhook endpoint after failed tries', { merchantId, detail: endpoint.url, at });
}
