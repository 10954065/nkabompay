import { all, get, run, transaction } from '../db/core';
import type { MembershipRow, MerchantRow, Mode, SessionRow, UserRow } from '../db/types';
import { now } from '../lib/clock';
import { apiKey, hashPassword, newSalt, randomDigits, randomHex, safeEqual, verifyPassword } from '../lib/crypto';
import { HOUR, MINUTE, dayMonth, time24 } from '../lib/dates';
import { audit, sendMessage } from './notify';
import { isValidGhanaMobile, normalisePhone } from './payments';

/** Password used by every demo account. It meets all four password rules. */
export const DEMO_PASSWORD = 'Kente&Jollof26';
export const CODE_TTL_MINUTES = 10;
export const MAX_CODE_ATTEMPTS = 5;
const KEEP_SIGNED_IN_HOURS = 12;
const SESSION_HOURS = 8;

export class AuthError extends Error {}

export interface PasswordRule {
  label: string;
  met: boolean;
}

export function passwordRules(password: string): PasswordRule[] {
  return [
    { label: 'At least 12 characters', met: password.length >= 12 },
    { label: 'Upper and lower case', met: /[a-z]/.test(password) && /[A-Z]/.test(password) },
    { label: 'At least one number', met: /\d/.test(password) },
    { label: 'At least one symbol', met: /[^A-Za-z0-9]/.test(password) },
  ];
}

export function passwordStrength(password: string): { score: number; label: string } {
  const met = passwordRules(password).filter((r) => r.met).length;
  if (!password) return { score: 0, label: '' };
  if (met === 4) return { score: 4, label: password.length >= 14 ? 'Strong' : 'Good' };
  if (met === 3) return { score: 3, label: 'Fair' };
  return { score: Math.max(1, met), label: 'Weak' };
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function maskPhone(phone: string | null): string {
  if (!phone) return 'your phone';
  const p = normalisePhone(phone);
  return `${p.slice(0, 3)} ••• ${p.slice(-4)}`;
}

function issueCode(user: UserRow, purpose: 'verify_email' | 'sign_in'): string {
  const at = now();
  const code = randomDigits(6);
  run("UPDATE verification_codes SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL", [at.toISOString(), user.id, purpose]);
  run('INSERT INTO verification_codes (user_id, purpose, code, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', [
    user.id,
    purpose,
    code,
    at.toISOString(),
    new Date(at.getTime() + CODE_TTL_MINUTES * MINUTE).toISOString(),
  ]);
  if (purpose === 'sign_in') {
    sendMessage('sms', maskPhone(user.phone), `Your NkabomPay sign-in code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes. NkabomPay staff will never ask for it.`);
  } else {
    sendMessage('email', user.email, `Hello ${user.first_name}, your NkabomPay confirmation code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes.`, {
      subject: 'Confirm your email for NkabomPay',
    });
  }
  return code;
}

function checkCode(userId: number, purpose: 'verify_email' | 'sign_in', code: string): void {
  const row = get<{ id: number; code: string; attempts: number; expires_at: string }>(
    'SELECT id, code, attempts, expires_at FROM verification_codes WHERE user_id = ? AND purpose = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1',
    [userId, purpose],
  );
  if (!row) throw new AuthError('That code has already been used. Ask for a new one.');
  if (row.attempts >= MAX_CODE_ATTEMPTS) throw new AuthError('Too many wrong codes. Ask for a new one.');
  if (new Date(row.expires_at) < now()) throw new AuthError('That code has expired. Ask for a new one.');
  if (!safeEqual(row.code, code.trim())) {
    run('UPDATE verification_codes SET attempts = attempts + 1 WHERE id = ?', [row.id]);
    const left = MAX_CODE_ATTEMPTS - row.attempts - 1;
    throw new AuthError(left > 0 ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Ask for a new one.');
  }
  run('UPDATE verification_codes SET used_at = ? WHERE id = ?', [now().toISOString(), row.id]);
}

/** Tells the person about the sign-in, as the business chose in Settings, Security. */
function signInAlert(user: UserRow, merchantId: number, at: Date): void {
  const choice = get<{ sign_in_alerts: string }>('SELECT sign_in_alerts FROM merchant_settings WHERE merchant_id = ?', [merchantId])?.sign_in_alerts ?? 'email_sms';
  if (choice === 'off') return;
  const when = `${time24(at)} on ${dayMonth(at)}`;
  sendMessage('email', user.email, `You signed in to NkabomPay at ${when}. If this was not you, change your password in Settings, Security and call the merchant line.`, {
    subject: 'New sign-in to your NkabomPay account',
    merchantId,
    at: at.toISOString(),
  });
  if (choice === 'email_sms' && user.phone) {
    sendMessage('sms', normalisePhone(user.phone), `NkabomPay: new sign-in at ${when}. Not you? Change your password now.`, { merchantId, at: at.toISOString() });
  }
}

/**
 * The mode a session opens in: live for a live business, test while it is
 * onboarding. Developers start in test, where their work happens.
 */
function startingMode(userId: number, merchantId: number): Mode {
  const row = get<{ status: string; role: string }>(
    "SELECT m.status, ms.role FROM merchants m JOIN memberships ms ON ms.merchant_id = m.id AND ms.user_id = ? AND ms.status = 'active' WHERE m.id = ?",
    [userId, merchantId],
  );
  return row?.status === 'live' && row.role !== 'developer' ? 'live' : 'test';
}

/**
 * After a demo update rebuilds the data, signs the same person back in under
 * the token their browser already holds, so the update does not sign them out.
 * People whose account is not in the fresh demo data (new sign-ups) are not
 * carried over. Returns whether a session was made.
 */
export function restoreSession(token: string, email: string, mode: Mode, merchantId: number | null = null, at: Date = now()): boolean {
  const user = get<UserRow>('SELECT * FROM users WHERE email = ?', [email]);
  if (!user || get('SELECT 1 FROM sessions WHERE token = ?', [token])) return false;
  // The business they were looking at, if they still belong to it; otherwise their first.
  const membership = get<{ merchant_id: number }>(
    "SELECT merchant_id FROM memberships WHERE user_id = ? AND status = 'active' ORDER BY merchant_id = ? DESC, id LIMIT 1",
    [user.id, merchantId ?? -1],
  );
  if (user.kind === 'merchant' && !membership) return false;
  const live = membership ? get<{ status: string }>('SELECT status FROM merchants WHERE id = ?', [membership.merchant_id])?.status === 'live' : true;
  run('INSERT INTO sessions (token, user_id, merchant_id, mode, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [
    token,
    user.id,
    membership?.merchant_id ?? null,
    live ? mode : 'test',
    at.toISOString(),
    new Date(at.getTime() + SESSION_HOURS * HOUR).toISOString(),
  ]);
  return true;
}

function createSession(user: UserRow, keepSignedIn: boolean): SessionRow {
  const at = now();
  const membership = get<{ merchant_id: number }>(
    "SELECT merchant_id FROM memberships WHERE user_id = ? AND status = 'active' ORDER BY id LIMIT 1",
    [user.id],
  );
  const token = randomHex(32);
  const expires = new Date(at.getTime() + (keepSignedIn ? KEEP_SIGNED_IN_HOURS : SESSION_HOURS) * HOUR);
  run('INSERT INTO sessions (token, user_id, merchant_id, mode, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [
    token,
    user.id,
    membership?.merchant_id ?? null,
    membership ? startingMode(user.id, membership.merchant_id) : 'live',
    at.toISOString(),
    expires.toISOString(),
  ]);
  run('UPDATE users SET last_active_at = ? WHERE id = ?', [at.toISOString(), user.id]);
  run('UPDATE memberships SET last_active_at = ? WHERE user_id = ?', [at.toISOString(), user.id]);
  audit(`${user.first_name} ${user.last_name}`, 'Signed in', { merchantId: membership?.merchant_id ?? null });
  if (membership) signInAlert(user, membership.merchant_id, at);
  return get<SessionRow>('SELECT * FROM sessions WHERE token = ?', [token]) as SessionRow;
}

export type SignInStep =
  | { kind: 'code'; userId: number; sentTo: string }
  | { kind: 'verify_email'; userId: number; sentTo: string };

/** Step 1 of signing in: check the password, then send a one-time code. */
export async function startSignIn(email: string, password: string): Promise<SignInStep> {
  const user = get<UserRow>('SELECT * FROM users WHERE email = ?', [email.trim()]);
  const valid = user ? await verifyPassword(password, user.password_salt, user.password_hash) : false;
  if (!user || !valid) throw new AuthError('That email and password do not match an account.');
  if (!user.email_verified_at) {
    issueCode(user, 'verify_email');
    return { kind: 'verify_email', userId: user.id, sentTo: user.email };
  }
  issueCode(user, 'sign_in');
  return { kind: 'code', userId: user.id, sentTo: maskPhone(user.phone) };
}

/** Step 2 of signing in: check the code and open a session. */
export function completeSignIn(userId: number, code: string, keepSignedIn: boolean): SessionRow {
  return transaction(() => {
    checkCode(userId, 'sign_in', code);
    return createSession(getUser(userId), keepSignedIn);
  });
}

export function resendCode(userId: number, purpose: 'verify_email' | 'sign_in'): void {
  issueCode(getUser(userId), purpose);
}

export interface SignUpInput {
  businessType: 'company' | 'sole_proprietor';
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  businessName: string;
  industry: string;
  region: string;
  password: string;
  acceptedTerms: boolean;
}

/** Field-level problems with a sign-up form, keyed by field name. Empty when valid. */
export function validateSignUp(input: SignUpInput): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!input.firstName.trim()) errors.firstName = 'Enter your first name.';
  if (!input.lastName.trim()) errors.lastName = 'Enter your last name.';
  if (!isValidEmail(input.email)) errors.email = 'Enter an email address like name@business.com.gh.';
  else if (get('SELECT 1 FROM users WHERE email = ?', [input.email.trim()])) errors.email = 'An account already uses this email. Sign in instead.';
  if (!isValidGhanaMobile(input.phone)) errors.phone = 'Enter a Ghana mobile number, like 024 412 7781.';
  if (input.businessName.trim().length < 3) errors.businessName = 'Enter your business name.';
  if (!input.industry) errors.industry = 'Choose your industry.';
  if (!input.region) errors.region = 'Choose your region.';
  if (passwordRules(input.password).some((r) => !r.met)) errors.password = 'Your password needs to meet all four rules.';
  if (!input.acceptedTerms) errors.terms = 'You need to accept the merchant terms to continue.';
  return errors;
}

function nextMerchantId(): number {
  return (get<{ id: number }>('SELECT MAX(id) AS id FROM merchants')?.id ?? 10000) + 1;
}

/** Creates the owner login and a merchant application in onboarding, then emails a code. */
export async function signUp(input: SignUpInput): Promise<{ userId: number; merchantId: number; sentTo: string }> {
  const errors = validateSignUp(input);
  const first = Object.values(errors)[0];
  if (first) throw new AuthError(first);
  const salt = newSalt();
  const hash = await hashPassword(input.password, salt);
  return transaction(() => {
    const at = now().toISOString();
    const phone = normalisePhone(input.phone);
    const userId = run(
      `INSERT INTO users (email, password_hash, password_salt, first_name, last_name, phone, kind, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'merchant', ?)`,
      [input.email.trim().toLowerCase(), hash, salt, input.firstName.trim(), input.lastName.trim(), phone, at],
    ).lastId;
    const merchantId = nextMerchantId();
    const name = input.businessName.trim();
    run(
      `INSERT INTO merchants (id, legal_name, trading_name, business_type, industry, region, city, email, phone, status,
         onboarding_step, waiting_on, step_started_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'onboarding', 1, 'Merchant to finish the application', ?, ?)`,
      [merchantId, name, name.replace(/\s+(Ltd\.?|Limited)$/i, ''), input.businessType, input.industry, input.region, input.region, input.email.trim().toLowerCase(), phone, at, at],
    );
    run(
      `INSERT INTO memberships (merchant_id, user_id, display_name, email, role, status, created_at)
       VALUES (?, ?, ?, ?, 'owner', 'active', ?)`,
      [merchantId, userId, `${input.firstName.trim()} ${input.lastName.trim()}`, input.email.trim().toLowerCase(), at],
    );
    run('INSERT INTO api_keys (merchant_id, mode, public_key, secret_key, created_at) VALUES (?, ?, ?, ?, ?)', [
      merchantId, 'test', apiKey('pk', 'test', merchantId), apiKey('sk', 'test', merchantId), at,
    ]);
    run('INSERT INTO onboarding_events (merchant_id, step, action, actor, created_at) VALUES (?, 1, ?, ?, ?)', [
      merchantId, 'Account created', `${input.firstName.trim()} ${input.lastName.trim()}`, at,
    ]);
    audit(`${input.firstName.trim()} ${input.lastName.trim()}`, 'Created a merchant account', { merchantId, detail: name });
    issueCode(getUser(userId), 'verify_email');
    return { userId, merchantId, sentTo: input.email.trim().toLowerCase() };
  });
}

/** Confirms the email code from sign up and signs the person in. */
export function verifyEmail(userId: number, code: string): SessionRow {
  return transaction(() => {
    checkCode(userId, 'verify_email', code);
    run('UPDATE users SET email_verified_at = ? WHERE id = ?', [now().toISOString(), userId]);
    return createSession(getUser(userId), true);
  });
}

export function getUser(userId: number): UserRow {
  const user = get<UserRow>('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) throw new AuthError('That account no longer exists.');
  return user;
}

export interface SessionContext {
  session: SessionRow;
  user: UserRow;
  merchant: MerchantRow | null;
  membership: MembershipRow | null;
}

/** Resolves a session token into the signed-in person and their current business. */
export function loadSession(token: string | null): SessionContext | null {
  if (!token) return null;
  const session = get<SessionRow>('SELECT * FROM sessions WHERE token = ?', [token]);
  if (!session || new Date(session.expires_at) < now()) return null;
  const user = get<UserRow>('SELECT * FROM users WHERE id = ?', [session.user_id]);
  if (!user) return null;
  const merchant = session.merchant_id ? get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [session.merchant_id]) ?? null : null;
  const membership = merchant
    ? get<MembershipRow>("SELECT * FROM memberships WHERE merchant_id = ? AND user_id = ? AND status = 'active'", [merchant.id, user.id]) ?? null
    : null;
  return { session, user, merchant, membership };
}

export function signOut(token: string): void {
  run('DELETE FROM sessions WHERE token = ?', [token]);
}

export function setSessionMode(token: string, mode: Mode): void {
  run('UPDATE sessions SET mode = ? WHERE token = ?', [mode, token]);
}

/** Businesses the person can switch between in the sidebar. */
export function merchantsForUser(userId: number): { id: number; trading_name: string; legal_name: string; status: string; outlets: number }[] {
  return all(
    `SELECT m.id, m.trading_name, m.legal_name, m.status,
       (SELECT COUNT(*) FROM outlets o WHERE o.merchant_id = m.id AND o.status <> 'closed') AS outlets
     FROM memberships ms JOIN merchants m ON m.id = ms.merchant_id
     WHERE ms.user_id = ? AND ms.status = 'active' ORDER BY m.id`,
    [userId],
  );
}

export function switchMerchant(token: string, userId: number, merchantId: number): void {
  const allowed = get("SELECT 1 FROM memberships WHERE user_id = ? AND merchant_id = ? AND status = 'active'", [userId, merchantId]);
  if (!allowed) throw new AuthError('You do not have access to that business.');
  run('UPDATE sessions SET merchant_id = ?, mode = ? WHERE token = ?', [merchantId, startingMode(userId, merchantId), token]);
}
