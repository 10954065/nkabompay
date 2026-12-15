import { all, get, run } from '../db/core';
import type { Role } from '../db/types';
import { sendMessage } from './notify';
import { normalisePhone } from './payments';

/**
 * Email and SMS alerts to the team, following each person's choices in
 * Settings, Notifications. The bell in the dashboard always shows everything.
 */

export type AlertEvent = 'settlements' | 'refunds' | 'disputes' | 'cases';
export type AlertChannel = 'email' | 'sms';

export interface AlertEventInfo {
  event: AlertEvent;
  label: string;
  description: string;
  /** Roles that can see what the alert is about. Others never get it. */
  roles: readonly Role[];
}

export const ALERT_EVENTS: readonly AlertEventInfo[] = [
  { event: 'settlements', label: 'Settlements and payouts', description: 'When a batch is paid to your bank and when a new settlement account is confirmed.', roles: ['owner', 'finance', 'accountant'] },
  { event: 'refunds', label: 'Refunds', description: 'When a refund needs an owner to approve it and when the PSP partner has sent the money back.', roles: ['owner', 'finance'] },
  { event: 'disputes', label: 'Customer disputes', description: 'When a customer disputes a payment and when the PSP partner decides.', roles: ['owner', 'finance', 'accountant'] },
  { event: 'cases', label: 'Support cases', description: 'When a case you can see is opened or resolved.', roles: ['owner', 'finance', 'outlet_manager', 'accountant', 'developer'] },
];

/** What a person gets before they change anything. Texts only for disputes, which have deadlines. */
export function defaultChoice(event: AlertEvent, role: Role): Record<AlertChannel, boolean> {
  if (role === 'accountant') return { email: event === 'settlements', sms: false };
  return { email: true, sms: event === 'disputes' && role === 'owner' };
}

export interface AlertChoice extends AlertEventInfo {
  email: boolean;
  sms: boolean;
}

/** The alerts a person can get in this business, with their current choices. */
export function alertChoices(userId: number, merchantId: number, role: Role): AlertChoice[] {
  const saved = all<{ event: AlertEvent; email: number; sms: number }>(
    'SELECT event, email, sms FROM notification_preferences WHERE user_id = ? AND merchant_id = ?',
    [userId, merchantId],
  );
  return ALERT_EVENTS.filter((e) => e.roles.includes(role)).map((e) => {
    const row = saved.find((s) => s.event === e.event);
    const fallback = defaultChoice(e.event, role);
    return { ...e, email: row ? row.email === 1 : fallback.email, sms: row ? row.sms === 1 : fallback.sms };
  });
}

export class AlertError extends Error {}

export function setAlertChoice(userId: number, merchantId: number, role: Role, event: AlertEvent, channel: AlertChannel, on: boolean): void {
  const current = alertChoices(userId, merchantId, role).find((c) => c.event === event);
  if (!current) throw new AlertError('That alert is not available for your role.');
  const next = { email: current.email, sms: current.sms, [channel]: on };
  run(
    `INSERT INTO notification_preferences (user_id, merchant_id, event, email, sms) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, merchant_id, event) DO UPDATE SET email = excluded.email, sms = excluded.sms`,
    [userId, merchantId, event, next.email ? 1 : 0, next.sms ? 1 : 0],
  );
}

interface Recipient {
  user_id: number;
  role: Role;
  email: string;
  phone: string | null;
}

export interface AlertMessage {
  subject: string;
  /** The email text. */
  body: string;
  /** A shorter text for SMS. Defaults to the subject. */
  sms?: string;
  at?: string;
  /** Narrows who may get it, for example only people who can see a case. */
  include?: (person: { user_id: number; role: Role }) => boolean;
}

/** Sends an alert to everyone in the business who can see it and chose to get it. Returns how many messages went out. */
export function alertTeam(merchantId: number, event: AlertEvent, message: AlertMessage): number {
  const info = ALERT_EVENTS.find((e) => e.event === event);
  if (!info) return 0;
  const people = all<Recipient>(
    `SELECT m.user_id, m.role, u.email, u.phone FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.merchant_id = ? AND m.status = 'active' ORDER BY m.id`,
    [merchantId],
  ).filter((p) => info.roles.includes(p.role) && (!message.include || message.include(p)));
  let sent = 0;
  for (const person of people) {
    const choice = alertChoices(person.user_id, merchantId, person.role).find((c) => c.event === event);
    if (!choice) continue;
    if (choice.email) {
      sendMessage('email', person.email, message.body, { subject: message.subject, merchantId, at: message.at });
      sent += 1;
    }
    if (choice.sms && person.phone) {
      sendMessage('sms', normalisePhone(person.phone), `NkabomPay: ${message.sms ?? message.subject}`, { merchantId, at: message.at });
      sent += 1;
    }
  }
  return sent;
}

/** The business's trading name, for alert texts. */
export function tradingName(merchantId: number): string {
  return get<{ trading_name: string }>('SELECT trading_name FROM merchants WHERE id = ?', [merchantId])?.trading_name ?? 'your business';
}
