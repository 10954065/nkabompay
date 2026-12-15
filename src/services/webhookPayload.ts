import { get } from '../db/core';
import type { Mode, WebhookDeliveryRow } from '../db/types';
import { DeveloperError, requireDeveloperAccess } from './developers';
import type { DevActor } from './developers';

/**
 * The exact request NkabomPay sends for a delivery: the JSON body and the
 * X-Nkabom-Signature header, an HMAC-SHA256 of "<timestamp>.<body>" made with
 * the endpoint's signing secret. Amounts are in pesewas (GH₵ 1.00 is 100).
 */

export const SIGNATURE_HEADER = 'X-Nkabom-Signature';

export interface DeliveryDetail {
  delivery: WebhookDeliveryRow;
  url: string;
  mode: Mode;
  eventId: string;
  body: string;
  timestamp: number;
}

type Data = Record<string, string | number | boolean | null>;

function paymentData(merchantId: number, reference: string): Data | undefined {
  return get<Data>(
    `SELECT t.reference, t.amount, 'GHS' AS currency, t.fee, t.net, t.channel, t.status, t.failure_reason, t.payer_contact AS customer,
       o.name AS outlet, t.created_at, t.completed_at
     FROM transactions t LEFT JOIN outlets o ON o.id = t.outlet_id WHERE t.merchant_id = ? AND t.reference = ?`,
    [merchantId, reference],
  );
}

function dataFor(merchantId: number, event: string, reference: string): Data {
  let data: Data | undefined;
  if (event.startsWith('payment.')) data = paymentData(merchantId, reference);
  if (event === 'refund.processed') {
    data = get<Data>(
      `SELECT r.reference, t.reference AS payment, r.amount, 'GHS' AS currency, r.status, r.reason, r.processed_at
       FROM refunds r JOIN transactions t ON t.id = r.transaction_id WHERE r.merchant_id = ? AND r.reference = ?`,
      [merchantId, reference],
    );
  }
  if (event.startsWith('settlement.')) {
    data = get<Data>(
      `SELECT reference, period_start, period_end, txn_count AS payments, gross, fees, refunds, net, 'GHS' AS currency, status, reconciliation, paid_at, bank_reference
       FROM settlements WHERE merchant_id = ? AND reference = ?`,
      [merchantId, reference],
    );
  }
  if (event.startsWith('dispute.')) {
    data = get<Data>(
      `SELECT c.reference AS "case", t.reference AS payment, d.amount, 'GHS' AS currency, d.reason, d.status, d.respond_by, d.decided_at
       FROM disputes d JOIN cases c ON c.id = d.case_id JOIN transactions t ON t.id = d.transaction_id WHERE d.merchant_id = ? AND c.reference = ?`,
      [merchantId, reference],
    );
  }
  return data ?? { reference };
}

const SAMPLE: Data = {
  reference: 'NKP-TEST-SAMPLE',
  amount: 5000,
  currency: 'GHS',
  fee: 50,
  net: 4950,
  channel: 'momo_mtn',
  status: 'successful',
  customer: '055 ••• 0001',
  test_event: true,
};

export function deliveryDetail(merchantId: number, deliveryId: number, actor: DevActor): DeliveryDetail {
  requireDeveloperAccess(actor, merchantId);
  const row = get<WebhookDeliveryRow & { url: string; mode: Mode }>(
    'SELECT d.*, e.url, e.mode FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE d.id = ? AND e.merchant_id = ?',
    [deliveryId, merchantId],
  );
  if (!row) throw new DeveloperError('That delivery was not found.');
  const { url, mode, ...delivery } = row;
  const eventId = `evt_${String(delivery.id).padStart(8, '0')}`;
  const body = JSON.stringify(
    {
      id: eventId,
      type: delivery.event_type,
      created_at: delivery.created_at,
      livemode: mode === 'live',
      data: delivery.is_test ? SAMPLE : dataFor(merchantId, delivery.event_type, delivery.reference),
    },
    null,
    2,
  );
  // Each try is signed with its own time, so a server that rejects old timestamps still accepts retries.
  const triedAt = delivery.attempted_at ?? delivery.created_at;
  return { delivery, url, mode, eventId, body, timestamp: Math.floor(new Date(triedAt).getTime() / 1000) };
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** "t=<timestamp>,v1=<hex HMAC-SHA256 of timestamp.body>". */
export async function signatureFor(secret: string, timestamp: number, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${body}`));
  return `t=${timestamp},v1=${toHex(mac)}`;
}

/** The headers sent with a delivery. The secret stays in the service; only the signature leaves it. */
export async function signedHeaders(merchantId: number, deliveryId: number, actor: DevActor): Promise<Record<string, string>> {
  const detail = deliveryDetail(merchantId, deliveryId, actor);
  const secret = get<{ signing_secret: string }>('SELECT signing_secret FROM webhook_endpoints WHERE id = ?', [detail.delivery.endpoint_id])?.signing_secret ?? '';
  return {
    'Content-Type': 'application/json',
    'User-Agent': 'NkabomPay-Webhooks/1.0',
    [SIGNATURE_HEADER]: await signatureFor(secret, detail.timestamp, detail.body),
  };
}
