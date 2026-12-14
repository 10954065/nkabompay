import { run } from '../db/core';
import type { NotificationRow } from '../db/types';
import { nowIso } from '../lib/clock';

/**
 * Outbound messages (email, SMS, WhatsApp). The platform records them in the
 * messages table; the demo shows them in the message inbox instead of sending them.
 */
export function sendMessage(
  channel: 'email' | 'sms' | 'whatsapp',
  recipient: string,
  body: string,
  options: { subject?: string; merchantId?: number | null; at?: string } = {},
): number {
  return run(
    'INSERT INTO messages (channel, recipient, subject, body, merchant_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [channel, recipient, options.subject ?? null, body, options.merchantId ?? null, options.at ?? nowIso()],
  ).lastId;
}

/** In-app notification shown under the bell in the top bar. */
export function notify(
  merchantId: number | null,
  kind: NotificationRow['kind'],
  title: string,
  options: { body?: string; link?: string; audience?: 'merchant' | 'staff'; at?: string } = {},
): void {
  run(
    'INSERT INTO notifications (merchant_id, audience, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [merchantId, options.audience ?? 'merchant', kind, title, options.body ?? null, options.link ?? null, options.at ?? nowIso()],
  );
}

/** Append-only audit trail of who did what. */
export function audit(actor: string, action: string, options: { detail?: string; merchantId?: number | null; at?: string } = {}): void {
  run('INSERT INTO audit_log (actor, merchant_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)', [
    actor,
    options.merchantId ?? null,
    action,
    options.detail ?? null,
    options.at ?? nowIso(),
  ]);
}

export function markNotificationsRead(merchantId: number, audience: 'merchant' | 'staff' = 'merchant'): void {
  run('UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND audience = ? AND (merchant_id = ? OR merchant_id IS NULL)', [
    nowIso(),
    audience,
    merchantId,
  ]);
}

export function markMessagesRead(ids: number[]): void {
  if (ids.length === 0) return;
  run(`UPDATE messages SET read_at = ? WHERE read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`, [nowIso(), ...ids]);
}
