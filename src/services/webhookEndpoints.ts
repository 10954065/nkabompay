import { all, get, run, scalar, transaction } from '../db/core';
import type { Mode, WebhookDeliveryRow, WebhookEndpointRow } from '../db/types';
import { now } from '../lib/clock';
import { webhookSecret } from '../lib/crypto';
import { DAY, time24 } from '../lib/dates';
import { maskSecret } from './apiKeys';
import { DeveloperError, requireDeveloperAccess } from './developers';
import type { DevActor } from './developers';
import { audit } from './notify';
import { MAX_ATTEMPTS, RECOVERY_CHANCE, WEBHOOK_EVENTS, isDelivered, isWebhookEvent, nextAttemptAfter, responseFor } from './webhooks';

/** Webhook endpoints on the Developers page: adding, changing, pausing, testing and resending. */

export const MAX_ENDPOINTS_PER_MODE = 10;
const URL_MAX = 300;
/** Deliveries that count towards an endpoint's delivered rate. */
const RATE_DAYS = 7;
/** The reference recorded for a test event sent from the dashboard. */
export const TEST_EVENT_REFERENCE = 'Test event';

export const HTTP_TEXT: Record<number, string> = { 200: 'OK', 201: 'Created', 400: 'Bad request', 401: 'Unauthorised', 404: 'Not found', 429: 'Too many requests', 503: 'Busy' };

export function httpLabel(code: number): string {
  return HTTP_TEXT[code] ? `${code} ${HTTP_TEXT[code]}` : String(code);
}

export type EndpointState = 'healthy' | 'failing' | 'retrying' | 'paused' | 'new';
export const STATE_LABEL: Record<EndpointState, string> = { healthy: 'Healthy', failing: 'Failing', retrying: 'Retrying', paused: 'Paused', new: 'New' };

export interface EndpointProblem {
  tone: 'failed' | 'pending' | 'neutral';
  text: string;
}

export interface EndpointView {
  id: number;
  mode: Mode;
  url: string;
  label: string;
  events: string[];
  allEvents: boolean;
  state: EndpointState;
  /** Delivered share of the last 7 days, or null when nothing was sent. */
  rate: number | null;
  problem: EndpointProblem | null;
  maskedSecret: string;
  createdBy: string;
  createdAt: string;
}

function endpointFor(merchantId: number, endpointId: number): WebhookEndpointRow {
  const endpoint = get<WebhookEndpointRow>('SELECT * FROM webhook_endpoints WHERE id = ? AND merchant_id = ?', [endpointId, merchantId]);
  if (!endpoint) throw new DeveloperError('That endpoint was not found.');
  return endpoint;
}

/** How many of the latest deliveries failed in a row, and the most recent answer. */
function failureStreak(endpointId: number): { count: number; code: number | null } {
  // Test events are left out: a passing test does not mean real events are getting through.
  const lastGood =
    get<{ at: string | null }>('SELECT MAX(created_at) AS at FROM webhook_deliveries WHERE endpoint_id = ? AND is_test = 0 AND http_status BETWEEN 200 AND 299', [endpointId])?.at ?? '';
  const count = scalar<number>('SELECT COUNT(*) FROM webhook_deliveries WHERE endpoint_id = ? AND is_test = 0 AND created_at > ?', [endpointId, lastGood], 0);
  const code =
    get<{ http_status: number }>('SELECT http_status FROM webhook_deliveries WHERE endpoint_id = ? AND is_test = 0 ORDER BY created_at DESC, id DESC LIMIT 1', [endpointId])?.http_status ?? null;
  return { count, code };
}

function problemFor(endpoint: WebhookEndpointRow, state: EndpointState): EndpointProblem | null {
  if (state === 'paused') {
    const why = endpoint.paused_reason ?? 'Paused';
    return { tone: 'neutral', text: `${why}. Events that happen while it is paused are not sent. Resume it when your server is ready.` };
  }
  if (state === 'failing') {
    const { count, code } = failureStreak(endpoint.id);
    if (count === 0 || code === null) return null;
    const what = count === 1 ? 'The last delivery' : `The last ${count} deliveries`;
    return { tone: 'failed', text: `${what} got ${httpLabel(code)}. The address or path is probably wrong: edit the endpoint, then send a test event.` };
  }
  if (state === 'retrying') {
    const next = get<{ next: string | null }>('SELECT MIN(next_attempt_at) AS next FROM webhook_deliveries WHERE endpoint_id = ?', [endpoint.id])?.next;
    const when = next ? ` The next try is at ${time24(next)}.` : '';
    return { tone: 'pending', text: `The server is busy and answered 503.${when} We keep trying, so nothing is lost while it recovers.` };
  }
  return null;
}

/** Every endpoint in one mode, oldest first, with its health and delivered rate. */
export function endpointList(merchantId: number, mode: Mode, actor: DevActor, at: Date = now()): EndpointView[] {
  requireDeveloperAccess(actor, merchantId);
  const since = new Date(at.getTime() - RATE_DAYS * DAY).toISOString();
  return all<WebhookEndpointRow & { sent: number; delivered: number; ever: number }>(
    `SELECT e.*,
       (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.created_at >= ?) AS sent,
       (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.created_at >= ? AND d.http_status BETWEEN 200 AND 299) AS delivered,
       (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.endpoint_id = e.id) AS ever
     FROM webhook_endpoints e WHERE e.merchant_id = ? AND e.mode = ? ORDER BY e.created_at, e.id`,
    [since, since, merchantId, mode],
  ).map((e) => {
    const state: EndpointState = e.paused_at ? 'paused' : e.ever === 0 ? 'new' : e.status;
    const events = e.events.split(',').filter(Boolean);
    return {
      id: e.id,
      mode: e.mode,
      url: e.url,
      label: e.label,
      events,
      allEvents: events.length === WEBHOOK_EVENTS.length,
      state,
      rate: e.sent ? e.delivered / e.sent : null,
      problem: problemFor(e, state),
      maskedSecret: maskSecret(e.signing_secret),
      createdBy: e.created_by,
      createdAt: e.created_at,
    };
  });
}

export interface DeliveryView extends WebhookDeliveryRow {
  delivered: boolean;
  /** "Try 2 of 6". Manual resends after the last automatic try read "Try 7". */
  tryLabel: string;
}

export function endpointDeliveries(merchantId: number, endpointId: number, actor: DevActor, limit: number): { rows: DeliveryView[]; total: number } {
  requireDeveloperAccess(actor, merchantId);
  endpointFor(merchantId, endpointId);
  const rows = all<WebhookDeliveryRow>('SELECT * FROM webhook_deliveries WHERE endpoint_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', [endpointId, limit]);
  return {
    rows: rows.map((d) => ({
      ...d,
      delivered: isDelivered(d.http_status),
      tryLabel: d.is_test ? 'Test' : d.attempt <= MAX_ATTEMPTS ? `Try ${d.attempt} of ${MAX_ATTEMPTS}` : `Try ${d.attempt}`,
    })),
    total: scalar<number>('SELECT COUNT(*) FROM webhook_deliveries WHERE endpoint_id = ?', [endpointId], 0),
  };
}

export interface EndpointInput {
  url: string;
  mode: Mode;
  events: string[];
}

export type EndpointErrors = Partial<Record<'url' | 'events' | 'mode', string>>;

/** Host names that only mean something inside a private network. */
const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.home.arpa'];

/** The address in its standard form (lower-case host, no stray whitespace), or null when it is not a public HTTPS address. */
function normalisedUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > URL_MAX) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    const host = parsed.hostname;
    if (!host.includes('.') || host.endsWith('.') || host === 'localhost' || host.startsWith('[') || /^[\d.]+$/.test(host)) return null;
    if (PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** What is wrong with a new or changed endpoint, by field. */
export function endpointErrors(merchantId: number, actor: DevActor, input: EndpointInput, exceptId: number | null = null): EndpointErrors {
  requireDeveloperAccess(actor, merchantId);
  const errors: EndpointErrors = {};
  const parsed = normalisedUrl(input.url);
  const url = parsed?.href ?? '';
  if (!parsed) {
    errors.url = 'Enter a full web address that starts with https://, such as https://your-server.com/webhooks.';
  } else if (get('SELECT 1 FROM webhook_endpoints WHERE merchant_id = ? AND mode = ? AND url = ? AND id IS NOT ?', [merchantId, input.mode, url, exceptId])) {
    errors.url = `This address already gets ${input.mode} events.`;
  }
  if (input.events.length === 0) errors.events = 'Choose at least one event to send.';
  else if (!input.events.every(isWebhookEvent)) errors.events = 'Choose events from the list.';
  if (input.mode === 'live' && get<{ status: string }>('SELECT status FROM merchants WHERE id = ?', [merchantId])?.status !== 'live') {
    errors.mode = 'Live endpoints open once NkabomPay approves your business.';
  } else if (exceptId === null && scalar<number>('SELECT COUNT(*) FROM webhook_endpoints WHERE merchant_id = ? AND mode = ?', [merchantId, input.mode], 0) >= MAX_ENDPOINTS_PER_MODE) {
    errors.mode = `You can have up to ${MAX_ENDPOINTS_PER_MODE} endpoints in ${input.mode} mode. Delete one you no longer use.`;
  }
  return errors;
}

function firstError(errors: EndpointErrors): string | null {
  return errors.url ?? errors.events ?? errors.mode ?? null;
}

/** Events in the order the list shows them, so the stored value is stable. */
function orderedEvents(events: string[]): string {
  return WEBHOOK_EVENTS.map((e) => e.type)
    .filter((type) => events.includes(type))
    .join(',');
}

export function addEndpoint(merchantId: number, actor: DevActor, input: EndpointInput, at: Date = now()): number {
  const problem = firstError(endpointErrors(merchantId, actor, input));
  if (problem) throw new DeveloperError(problem);
  const parsed = normalisedUrl(input.url) as URL;
  const url = parsed.href;
  return transaction(() => {
    const id = run(
      'INSERT INTO webhook_endpoints (merchant_id, mode, url, label, events, signing_secret, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [merchantId, input.mode, url, parsed.hostname, orderedEvents(input.events), webhookSecret(input.mode), actor.name, at.toISOString()],
    ).lastId;
    audit(actor.name, `Added a ${input.mode} webhook endpoint`, { merchantId, detail: url, at: at.toISOString() });
    return id;
  });
}

/** Changes the address or events. A new address is a new server, so its health starts fresh. */
export function updateEndpoint(merchantId: number, endpointId: number, actor: DevActor, input: Omit<EndpointInput, 'mode'>, at: Date = now()): void {
  requireDeveloperAccess(actor, merchantId);
  const endpoint = endpointFor(merchantId, endpointId);
  const problem = firstError(endpointErrors(merchantId, actor, { ...input, mode: endpoint.mode }, endpointId));
  if (problem) throw new DeveloperError(problem);
  const parsed = normalisedUrl(input.url) as URL;
  const url = parsed.href;
  const moved = url !== endpoint.url;
  transaction(() => {
    run('UPDATE webhook_endpoints SET url = ?, label = ?, events = ?, status = ? WHERE id = ?', [
      url,
      parsed.hostname,
      orderedEvents(input.events),
      moved ? 'healthy' : endpoint.status,
      endpointId,
    ]);
    audit(actor.name, 'Changed a webhook endpoint', { merchantId, detail: moved ? `${endpoint.url} to ${url}` : url, at: at.toISOString() });
  });
}

export function setEndpointPaused(merchantId: number, endpointId: number, actor: DevActor, paused: boolean, at: Date = now()): void {
  requireDeveloperAccess(actor, merchantId);
  const endpoint = endpointFor(merchantId, endpointId);
  if (Boolean(endpoint.paused_at) === paused) return;
  transaction(() => {
    run('UPDATE webhook_endpoints SET paused_at = ?, paused_reason = ? WHERE id = ?', [paused ? at.toISOString() : null, paused ? `Paused by ${actor.name}` : null, endpointId]);
    audit(actor.name, paused ? 'Paused a webhook endpoint' : 'Resumed a webhook endpoint', { merchantId, detail: endpoint.url, at: at.toISOString() });
  });
}

export function deleteEndpoint(merchantId: number, endpointId: number, actor: DevActor, at: Date = now()): void {
  requireDeveloperAccess(actor, merchantId);
  const endpoint = endpointFor(merchantId, endpointId);
  transaction(() => {
    run('DELETE FROM webhook_endpoints WHERE id = ?', [endpointId]);
    audit(actor.name, `Deleted a ${endpoint.mode} webhook endpoint`, { merchantId, detail: endpoint.url, at: at.toISOString() });
  });
}

/**
 * Sends a sample payment.succeeded event. Test events are not retried, and work
 * while the endpoint is paused. A busy server may have recovered, as with a resend.
 */
export function sendTestEvent(merchantId: number, endpointId: number, actor: DevActor, at: Date = now(), roll: () => number = Math.random): number {
  requireDeveloperAccess(actor, merchantId);
  const endpoint = endpointFor(merchantId, endpointId);
  const recovered = endpoint.status === 'retrying' && roll() < RECOVERY_CHANCE;
  const code = recovered ? 200 : responseFor(endpoint.status);
  if (recovered) run("UPDATE webhook_endpoints SET status = 'healthy' WHERE id = ?", [endpointId]);
  run(
    "INSERT INTO webhook_deliveries (endpoint_id, event_type, reference, http_status, attempt, is_test, created_at, attempted_at) VALUES (?, 'payment.succeeded', ?, ?, 1, 1, ?, ?)",
    [endpointId, TEST_EVENT_REFERENCE, code, at.toISOString(), at.toISOString()],
  );
  return code;
}

/**
 * Sends a failed delivery again now. If it fails again, the automatic tries
 * carry on from this one, and stop once all of them are used.
 */
export function resendDelivery(
  merchantId: number,
  deliveryId: number,
  actor: DevActor,
  roll: () => number = Math.random,
  at: Date = now(),
): { code: number; nextAttemptAt: string | null } {
  requireDeveloperAccess(actor, merchantId);
  const delivery = get<WebhookDeliveryRow>(
    'SELECT d.* FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE d.id = ? AND e.merchant_id = ?',
    [deliveryId, merchantId],
  );
  if (!delivery) throw new DeveloperError('That delivery was not found.');
  if (isDelivered(delivery.http_status)) throw new DeveloperError('That event was already delivered.');
  const endpoint = endpointFor(merchantId, delivery.endpoint_id);
  if (endpoint.paused_at) throw new DeveloperError('Resume the endpoint before resending events to it.');
  const recovered = endpoint.status === 'retrying' && roll() < RECOVERY_CHANCE;
  const code = recovered ? 200 : responseFor(endpoint.status);
  const when = at.toISOString();
  const nextAttemptAt = isDelivered(code) ? null : nextAttemptAfter(delivery.attempt + 1, when);
  transaction(() => {
    run('UPDATE webhook_deliveries SET http_status = ?, attempt = attempt + 1, attempted_at = ?, next_attempt_at = ? WHERE id = ?', [
      code,
      when,
      nextAttemptAt,
      deliveryId,
    ]);
    if (recovered) run("UPDATE webhook_endpoints SET status = 'healthy' WHERE id = ?", [endpoint.id]);
    if (endpoint.mode === 'live') {
      audit(actor.name, 'Resent a live webhook event', { merchantId, detail: `${delivery.event_type} ${delivery.reference} to ${endpoint.url}: ${code}`, at: when });
    }
  });
  return { code, nextAttemptAt };
}

/** Hands over the signing secret. Live secrets are logged each time. */
export function revealSigningSecret(merchantId: number, endpointId: number, actor: DevActor, purpose: 'reveal' | 'copy', at: Date = now()): string {
  requireDeveloperAccess(actor, merchantId);
  const endpoint = endpointFor(merchantId, endpointId);
  if (endpoint.mode === 'live') {
    audit(actor.name, purpose === 'reveal' ? 'Revealed a live webhook signing secret' : 'Copied a live webhook signing secret', {
      merchantId,
      detail: endpoint.url,
      at: at.toISOString(),
    });
  }
  return endpoint.signing_secret;
}
