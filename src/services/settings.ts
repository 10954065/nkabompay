import { all, get, run, scalar, transaction } from '../db/core';
import type { ChannelCode, MembershipRow, MerchantSettingsRow, Role } from '../db/types';
import { now } from '../lib/clock';
import { hashPassword, newSalt, verifyPassword } from '../lib/crypto';
import { iso, monthName } from '../lib/dates';
import { cedis, parseCedis } from '../lib/money';
import { isValidEmail, passwordRules } from './auth';
import { openCase } from './cases';
import { audit, notify } from './notify';
import { DOCUMENT_LABEL, uploadDocument } from './onboarding';
import type { DocumentKind } from './onboarding';
import { normalisePhone } from './payments';

/** Business profile, security, documents and plan (Settings). Team & roles lives in team.ts. */

export class SettingsError extends Error {}

export interface SettingsActor {
  userId: number;
  name: string;
  membership: Pick<MembershipRow, 'role' | 'merchant_id'> | null;
}

function requireOwner(actor: SettingsActor, merchantId: number, action: string): void {
  if (actor.membership?.merchant_id !== merchantId || actor.membership.role !== 'owner') throw new SettingsError(`Only an owner can ${action}.`);
}

/** Owners, finance and accountants follow the money, so they see the audit log, documents and plan. */
export function seesBusinessRecords(role: Role | undefined): boolean {
  return role === 'owner' || role === 'finance' || role === 'accountant';
}

/** Readers of the audit log, documents and plan must belong to the business in one of those roles. */
function requireRecords(actor: SettingsActor, merchantId: number): void {
  if (actor.membership?.merchant_id !== merchantId || !seesBusinessRecords(actor.membership.role)) {
    throw new SettingsError('Only owners, finance and accountants can see this.');
  }
}

/* ------------------------------------------------------------------------ */
/* Business profile                                                         */
/* ------------------------------------------------------------------------ */

export interface ProfileInput {
  tradingName: string;
  email: string;
  phone: string;
}

export function profileErrors(input: ProfileInput): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = input.tradingName.trim();
  if (name.length < 2) errors.tradingName = 'Enter the name customers know you by.';
  else if (name.length > 80) errors.tradingName = 'Keep the name under 80 characters.';
  if (!isValidEmail(input.email)) errors.email = 'Enter an email address like hello@business.com.gh.';
  if (!/^0\d{9}$/.test(normalisePhone(input.phone))) errors.phone = 'Enter a Ghana phone number, like 024 412 7781 or 030 277 1100.';
  return errors;
}

/** Owners update the contact details customers and NkabomPay use. Registered details change through onboarding. */
export function updateProfile(merchantId: number, input: ProfileInput, actor: SettingsActor, at: Date = now()): void {
  requireOwner(actor, merchantId, 'change the business profile');
  const first = Object.values(profileErrors(input))[0];
  if (first) throw new SettingsError(first);
  const before = get<{ trading_name: string; email: string; phone: string }>('SELECT trading_name, email, phone FROM merchants WHERE id = ?', [merchantId]);
  const next = { trading_name: input.tradingName.trim(), email: input.email.trim().toLowerCase(), phone: normalisePhone(input.phone) };
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => before?.[k] !== next[k]);
  if (changed.length === 0) return;
  run('UPDATE merchants SET trading_name = ?, email = ?, phone = ? WHERE id = ?', [next.trading_name, next.email, next.phone, merchantId]);
  const labels: Record<keyof typeof next, string> = { trading_name: 'trading name', email: 'contact email', phone: 'contact phone' };
  audit(actor.name, 'Updated the business profile', { merchantId, detail: `Changed ${changed.map((k) => labels[k]).join(', ')}`, at: at.toISOString() });
}

/* ------------------------------------------------------------------------ */
/* Security                                                                 */
/* ------------------------------------------------------------------------ */

export const TIMEOUT_CHOICES: readonly MerchantSettingsRow['session_timeout_minutes'][] = [15, 30, 60, 240];
export const ALERT_LABEL: Record<MerchantSettingsRow['sign_in_alerts'], string> = { email_sms: 'Email + SMS', email: 'Email only', off: 'Off' };

export function timeoutLabel(minutes: number): string {
  return minutes >= 60 ? `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'} idle` : `${minutes} minutes idle`;
}

export function securitySettings(merchantId: number): MerchantSettingsRow {
  return (
    get<MerchantSettingsRow>('SELECT * FROM merchant_settings WHERE merchant_id = ?', [merchantId]) ?? {
      merchant_id: merchantId,
      session_timeout_minutes: 30,
      sign_in_alerts: 'email_sms',
      updated_by: null,
      updated_at: null,
    }
  );
}

export function updateSecurity(
  merchantId: number,
  input: Pick<MerchantSettingsRow, 'session_timeout_minutes' | 'sign_in_alerts'>,
  actor: SettingsActor,
  at: Date = now(),
): void {
  requireOwner(actor, merchantId, 'change security settings');
  if (!TIMEOUT_CHOICES.includes(input.session_timeout_minutes)) throw new SettingsError('Choose a session timeout from the list.');
  if (!(input.sign_in_alerts in ALERT_LABEL)) throw new SettingsError('Choose how sign-in alerts are sent.');
  run(
    `INSERT INTO merchant_settings (merchant_id, session_timeout_minutes, sign_in_alerts, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (merchant_id) DO UPDATE SET session_timeout_minutes = excluded.session_timeout_minutes, sign_in_alerts = excluded.sign_in_alerts,
       updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [merchantId, input.session_timeout_minutes, input.sign_in_alerts, actor.name, at.toISOString()],
  );
  audit(actor.name, 'Changed security settings', {
    merchantId,
    detail: `Sign out after ${timeoutLabel(input.session_timeout_minutes)} · sign-in alerts: ${ALERT_LABEL[input.sign_in_alerts]}`,
    at: at.toISOString(),
  });
}

export interface SessionInfo {
  /** The last characters of the token, enough to tell sessions apart. */
  label: string;
  business: string | null;
  created_at: string;
  expires_at: string;
  current: boolean;
}

/** Where this person is signed in. The demo runs in the browser, so every session is on this device. */
export function userSessions(userId: number, currentToken: string | null, at: Date = now()): SessionInfo[] {
  return all<{ token: string; business: string | null; created_at: string; expires_at: string }>(
    `SELECT s.token, m.trading_name AS business, s.created_at, s.expires_at FROM sessions s LEFT JOIN merchants m ON m.id = s.merchant_id
     WHERE s.user_id = ? AND s.expires_at > ? ORDER BY s.created_at DESC`,
    [userId, iso(at)],
  ).map((s) => ({ label: s.token.slice(-6).toUpperCase(), business: s.business, created_at: s.created_at, expires_at: s.expires_at, current: s.token === currentToken }));
}

export function signOutOtherSessions(userId: number, currentToken: string, actorName: string, merchantId: number | null): number {
  const { changes } = run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', [userId, currentToken]);
  if (changes) audit(actorName, 'Signed out other sessions', { merchantId, detail: `${changes} ${changes === 1 ? 'session' : 'sessions'}` });
  return changes;
}

/** Changes the person's password and signs out their other sessions. */
export async function changePassword(userId: number, current: string, next: string, currentToken: string, merchantId: number | null): Promise<void> {
  const user = get<{ password_hash: string; password_salt: string; first_name: string; last_name: string }>(
    'SELECT password_hash, password_salt, first_name, last_name FROM users WHERE id = ?',
    [userId],
  );
  if (!user) throw new SettingsError('Your account was not found.');
  if (!(await verifyPassword(current, user.password_salt, user.password_hash))) throw new SettingsError('Your current password is not right.');
  if (passwordRules(next).some((r) => !r.met)) throw new SettingsError('Your new password needs to meet all four rules.');
  if (next === current) throw new SettingsError('Choose a password you have not used here.');
  const salt = newSalt();
  const hash = await hashPassword(next, salt);
  transaction(() => {
    run('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?', [hash, salt, userId]);
    run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', [userId, currentToken]);
    audit(`${user.first_name} ${user.last_name}`, 'Changed password', { merchantId });
  });
}

export interface AuditEntry {
  id: number;
  actor: string;
  action: string;
  detail: string | null;
  created_at: string;
}

/** The business's audit log, newest first, optionally filtered by words in the person, action or detail. */
export function auditLog(merchantId: number, actor: SettingsActor, search = '', limit = 25, offset = 0): { rows: AuditEntry[]; total: number } {
  requireRecords(actor, merchantId);
  const term = search.trim().toLowerCase();
  // Typed % and _ match themselves, not any text.
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const filter = term
    ? "AND (LOWER(actor) LIKE ? ESCAPE '\\' OR LOWER(action) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(detail, '')) LIKE ? ESCAPE '\\')"
    : '';
  const params = term ? [merchantId, like, like, like] : [merchantId];
  return {
    rows: all<AuditEntry>(`SELECT id, actor, action, detail, created_at FROM audit_log WHERE merchant_id = ? ${filter} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, [
      ...params,
      limit,
      offset,
    ]),
    total: scalar<number>(`SELECT COUNT(*) FROM audit_log WHERE merchant_id = ? ${filter}`, params, 0),
  };
}

/* ------------------------------------------------------------------------ */
/* Documents                                                                 */
/* ------------------------------------------------------------------------ */

export interface BusinessDocument {
  kind: DocumentKind;
  label: string;
  file_name: string | null;
  file_size: number | null;
  status: 'uploaded' | 'accepted' | 'rejected' | 'missing';
  review_note: string | null;
  uploaded_at: string | null;
}

export function businessDocuments(merchantId: number, actor: SettingsActor): BusinessDocument[] {
  requireRecords(actor, merchantId);
  const rows = all<{ kind: DocumentKind; file_name: string; file_size: number; status: BusinessDocument['status']; review_note: string | null; uploaded_at: string }>(
    'SELECT kind, file_name, file_size, status, review_note, uploaded_at FROM merchant_documents WHERE merchant_id = ?',
    [merchantId],
  );
  return (Object.keys(DOCUMENT_LABEL) as DocumentKind[]).map((kind) => {
    const row = rows.find((r) => r.kind === kind);
    return {
      kind,
      label: DOCUMENT_LABEL[kind],
      file_name: row?.file_name ?? null,
      file_size: row?.file_size ?? null,
      status: row?.status ?? 'missing',
      review_note: row?.review_note ?? null,
      uploaded_at: row?.uploaded_at ?? null,
    };
  });
}

/** Owners send a newer copy of a document. NkabomPay onboarding checks it again. */
export function replaceDocument(merchantId: number, kind: DocumentKind, file: { name: string; size: number }, actor: SettingsActor, at: Date = now()): void {
  requireOwner(actor, merchantId, 'replace documents');
  if (!(kind in DOCUMENT_LABEL)) throw new SettingsError('Choose a document to replace.');
  if (file.size <= 0) throw new SettingsError('That file is empty.');
  transaction(() => {
    try {
      uploadDocument(merchantId, kind, file, actor.name);
    } catch (error) {
      throw new SettingsError(error instanceof Error ? error.message : 'That file could not be uploaded.');
    }
    notify(merchantId, 'info', `New ${DOCUMENT_LABEL[kind].toLowerCase()} to check`, { body: file.name, link: '/ops/onboarding', audience: 'staff', at: at.toISOString() });
    audit(actor.name, 'Replaced a document', { merchantId, detail: `${DOCUMENT_LABEL[kind]} · ${file.name}`, at: at.toISOString() });
  });
}

/* ------------------------------------------------------------------------ */
/* Plan & billing                                                           */
/* ------------------------------------------------------------------------ */

export interface PriceRow {
  code: ChannelCode;
  label: string;
  kind: 'momo' | 'card' | 'bank';
  partner: string;
  rate: string;
  enabled: boolean;
  payments: number;
  gross: number;
  fees: number;
}

export interface Pricing {
  month: string;
  rows: PriceRow[];
  payments: number;
  gross: number;
  fees: number;
  dailyLimit: number | null;
}

export function feeRate(bps: number, cap: number | null): string {
  return `${(bps / 100).toFixed(2)}%${cap ? `, up to ${cedis(cap)} a payment` : ''}`;
}

/** Partner fees for each channel, and what the business paid this month in live payments. */
export function pricing(merchantId: number, actor: SettingsActor, at: Date = now()): Pricing {
  requireRecords(actor, merchantId);
  const merchant = get<{ approved_channels: string | null; requested_channels: string | null; daily_limit: number | null }>(
    'SELECT approved_channels, requested_channels, daily_limit FROM merchants WHERE id = ?',
    [merchantId],
  );
  const enabled = (merchant?.approved_channels ?? merchant?.requested_channels ?? '').split(',').filter(Boolean);
  const monthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const rows = all<Omit<PriceRow, 'rate' | 'enabled'> & { fee_bps: number; fee_cap: number | null }>(
    `SELECT c.code, c.label, c.kind, p.name AS partner, c.fee_bps, c.fee_cap,
       COUNT(t.id) AS payments, COALESCE(SUM(t.amount), 0) AS gross, COALESCE(SUM(t.fee), 0) AS fees
     FROM channels c JOIN partners p ON p.id = c.processor_partner_id
     LEFT JOIN transactions t ON t.channel = c.code AND t.merchant_id = ? AND t.mode = 'live' AND t.status = 'successful' AND t.created_at >= ?
     GROUP BY c.code ORDER BY CASE c.kind WHEN 'momo' THEN 0 WHEN 'card' THEN 1 ELSE 2 END, c.label`,
    [merchantId, iso(monthStart)],
  ).map(({ fee_bps, fee_cap, ...r }) => ({ ...r, rate: feeRate(fee_bps, fee_cap), enabled: enabled.includes(r.code) }));
  return {
    month: monthName(monthStart),
    rows,
    payments: rows.reduce((n, r) => n + r.payments, 0),
    gross: rows.reduce((n, r) => n + r.gross, 0),
    fees: rows.reduce((n, r) => n + r.fees, 0),
    dailyLimit: merchant?.daily_limit ?? null,
  };
}

export interface LimitRequest {
  amount: string;
  reason: string;
}

export function limitErrors(input: LimitRequest, current: number | null): Record<string, string> {
  const errors: Record<string, string> = {};
  const amount = parseCedis(input.amount);
  if (amount === null || amount <= 0) errors.amount = 'Enter the daily limit you need, in cedis.';
  else if (current !== null && amount <= current) errors.amount = `Enter more than your current limit of ${cedis(current)}.`;
  else if (amount > 1_000_000_000) errors.amount = 'For limits above GH₵ 10,000,000 a day, call the merchant line.';
  if (input.reason.trim().length < 10) errors.reason = 'Tell the PSP partner why, in a sentence or two.';
  return errors;
}

/** Owners and finance ask for a higher daily limit. It is a case for onboarding and the PSP partner. */
export function requestHigherLimit(merchantId: number, input: LimitRequest, actor: SettingsActor, at: Date = now()): string {
  const role = actor.membership?.merchant_id === merchantId ? actor.membership.role : undefined;
  if (role !== 'owner' && role !== 'finance') throw new SettingsError('Only owners and finance can ask for a higher limit.');
  const current = get<{ daily_limit: number | null }>('SELECT daily_limit FROM merchants WHERE id = ?', [merchantId])?.daily_limit ?? null;
  const first = Object.values(limitErrors(input, current))[0];
  if (first) throw new SettingsError(first);
  const amount = parseCedis(input.amount) as number;
  return openCase(
    {
      merchantId,
      topic: 'account',
      subject: `Raise the daily limit to ${cedis(amount)}`,
      description: `Please raise our daily limit from ${current === null ? 'the default' : cedis(current)} to ${cedis(amount)}. ${input.reason.trim()}`,
      raisedBy: actor.name,
      raisedByUser: actor.userId,
    },
    at,
  );
}
