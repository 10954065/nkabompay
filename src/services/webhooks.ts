import { all, run } from '../db/core';
import type { Mode } from '../db/types';
import { addMinutes } from '../lib/dates';
import { nowIso } from '../lib/clock';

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

/** Retry schedule in minutes after each failed attempt (6 attempts in total). */
export const RETRY_MINUTES = [5, 30, 120, 360, 720] as const;
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

interface EndpointLite {
  id: number;
  status: 'healthy' | 'failing' | 'retrying' | 'paused';
  events: string;
}

/** The HTTP answer a simulated endpoint gives, based on its recorded health. */
export function responseFor(status: EndpointLite['status']): number {
  if (status === 'failing') return 404;
  if (status === 'retrying') return 503;
  return 200;
}

/** Records one delivery per subscribed endpoint for a business event. */
export function dispatchWebhook(merchantId: number, mode: Mode, event: WebhookEvent, reference: string, at: string = nowIso()): void {
  const endpoints = all<EndpointLite>(
    "SELECT id, status, events FROM webhook_endpoints WHERE merchant_id = ? AND mode = ? AND status <> 'paused'",
    [merchantId, mode],
  );
  for (const endpoint of endpoints) {
    if (!endpoint.events.split(',').includes(event)) continue;
    const code = responseFor(endpoint.status);
    run(
      'INSERT INTO webhook_deliveries (endpoint_id, event_type, reference, http_status, attempt, created_at, next_attempt_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
      [endpoint.id, event, reference, code, at, code === 200 ? null : addMinutes(at, RETRY_MINUTES[0]).toISOString()],
    );
  }
}
