import { all, get, run, transaction } from '../db/core';
import type { ChannelCode, ChannelKind, CounterRow, MembershipRow, MerchantRow, Mode, PaymentLinkRow } from '../db/types';
import { now } from '../lib/clock';
import { fromDayKey, iso, shortDate, startOfDay } from '../lib/dates';
import { cedis, parseCedis } from '../lib/money';
import { audit, sendMessage } from './notify';
import { customerInScope } from './customers';
import { NO_OUTLET, access, outletScope } from './permissions';

/** Payment links and counter QR codes (Process 2, collection points). */

export const LINK_KINDS: ChannelKind[] = ['momo', 'card', 'bank'];
export const KIND_NAME: Record<ChannelKind, string> = { momo: 'Mobile money', card: 'Card', bank: 'Bank transfer' };
export const QR_METHODS: CounterRow['method'][] = ['static_qr', 'qr_prompt'];
export const LINK_NAME_MAX = 60;
export const LINK_DESCRIPTION_MAX = 280;
/** Payment links cap a single payment the same way the PSP partner does. */
/** The most one payment can be: GH₵ 50,000.00. */
export const MAX_LINK_AMOUNT = 5_000_000;

const KIND_OF: Record<ChannelCode, ChannelKind> = {
  momo_mtn: 'momo',
  momo_telecel: 'momo',
  momo_at: 'momo',
  card_visa: 'card',
  card_mastercard: 'card',
  bank_transfer: 'bank',
};

export function kindOf(code: ChannelCode): ChannelKind {
  return KIND_OF[code];
}

export function parseKinds(list: string | null): ChannelKind[] {
  const set = new Set((list ?? '').split(',').map((k) => k.trim()));
  return LINK_KINDS.filter((k) => set.has(k));
}

/** The channel codes a business may take in a mode. Test mode accepts everything. */
export function acceptedCodes(merchant: Pick<MerchantRow, 'approved_channels' | 'requested_channels'>, mode: Mode): ChannelCode[] {
  if (mode === 'test') return Object.keys(KIND_OF) as ChannelCode[];
  return (merchant.approved_channels ?? '').split(',').filter((c): c is ChannelCode => c in KIND_OF);
}

export function linkPath(slug: string): string {
  return `/pay/${slug}`;
}

export function counterPath(code: string, mode: Mode): string {
  return mode === 'test' ? `/pay/c/${code}?test=1` : `/pay/c/${code}`;
}

/** Full address for sharing, on whatever host the app is served from. */
export function absoluteUrl(path: string): string {
  return typeof window === 'undefined' ? `https://nkabompay.netlify.app${path}` : `${window.location.origin}${path}`;
}

export interface LinkSummary extends PaymentLinkRow {
  outlet: string | null;
  payments: number;
  collected: number;
}

export function listLinks(merchantId: number, mode: Mode, outletScope: number | null = null): LinkSummary[] {
  return all<LinkSummary>(
    `SELECT l.*, o.name AS outlet,
       (SELECT COUNT(*) FROM transactions t WHERE t.link_id = l.id AND t.status = 'successful') AS payments,
       (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t WHERE t.link_id = l.id AND t.status = 'successful') AS collected
     FROM payment_links l LEFT JOIN outlets o ON o.id = l.outlet_id
     WHERE l.merchant_id = ? AND l.mode = ? ${outletScope !== null ? 'AND l.outlet_id = ?' : ''}
     ORDER BY CASE l.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, l.created_at DESC`,
    outletScope !== null ? [merchantId, mode, outletScope] : [merchantId, mode],
  );
}

export function slugBase(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/** "asantewaa-christmas-catering-deposit", with -2, -3 added when taken. */
export function uniqueSlug(tradingName: string, linkName: string): string {
  const prefix = slugBase(tradingName.split(/\s+/)[0] ?? 'pay') || 'pay';
  const base = `${prefix}-${slugBase(linkName) || 'payment'}`;
  if (!get('SELECT 1 FROM payment_links WHERE slug = ?', [base])) return base;
  for (let n = 2; n < 500; n++) {
    const candidate = `${base}-${n}`;
    if (!get('SELECT 1 FROM payment_links WHERE slug = ?', [candidate])) return candidate;
  }
  throw new LinkError('Could not create a unique link address. Try another name.');
}

export class LinkError extends Error {}

export interface LinkInput {
  name: string;
  description: string;
  amountMode: 'fixed' | 'open';
  amount: string;
  kinds: ChannelKind[];
  outletId: number | null;
  /** 'YYYY-MM-DD' or empty for no expiry. */
  expires: string;
}

export function validateLink(input: LinkInput, at: Date = now()): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = input.name.trim();
  if (name.length < 3) errors.name = 'Give the link a name your customers will recognise.';
  else if (name.length > LINK_NAME_MAX) errors.name = `Keep the name under ${LINK_NAME_MAX} characters.`;
  if (input.description.trim().length > LINK_DESCRIPTION_MAX) errors.description = `Keep the description under ${LINK_DESCRIPTION_MAX} characters.`;
  if (input.amountMode === 'fixed') {
    const amount = parseCedis(input.amount);
    if (amount === null || amount < 100) errors.amount = 'Enter an amount of at least GH₵ 1.00.';
    else if (amount > MAX_LINK_AMOUNT) errors.amount = `The most one payment can be is ${cedis(MAX_LINK_AMOUNT)}.`;
  }
  if (input.kinds.length === 0) errors.kinds = 'Choose at least one way to pay.';
  if (input.expires) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expires) || Number.isNaN(fromDayKey(input.expires).getTime())) errors.expires = 'Pick a valid date.';
    else if (fromDayKey(input.expires) < startOfDay(at)) errors.expires = 'Pick today or a later date.';
  }
  return errors;
}

export interface LinkActor {
  userId: number;
  name: string;
  membership: Pick<MembershipRow, 'role' | 'outlet_id'> | null;
}

/** The outlet this person's links belong to, or null for any outlet. Throws when they may not manage links. */
function linkScope(actor: Pick<LinkActor, 'membership'>): number | null {
  if (access(actor.membership, 'create_links') === 'no') throw new LinkError('Your role cannot create or change payment links.');
  const scope = outletScope(actor.membership, 'create_links');
  if (scope === NO_OUTLET) throw new LinkError('Your account is not linked to an outlet yet. Ask an Owner.');
  return scope;
}

export function createLink(merchant: Pick<MerchantRow, 'id' | 'trading_name'>, mode: Mode, input: LinkInput, actor: LinkActor, at: Date = now()): PaymentLinkRow {
  const scope = linkScope(actor);
  const errors = validateLink(input, at);
  const first = Object.values(errors)[0];
  if (first) throw new LinkError(first);
  const outletId = scope ?? input.outletId;
  if (outletId !== null && !get("SELECT 1 FROM outlets WHERE id = ? AND merchant_id = ? AND status <> 'closed'", [outletId, merchant.id])) {
    throw new LinkError('Pick one of your open outlets.');
  }
  return transaction(() => {
    const slug = uniqueSlug(merchant.trading_name, input.name);
    const amount = input.amountMode === 'fixed' ? parseCedis(input.amount) : null;
    const expiresAt = input.expires ? `${input.expires}T23:59:00.000Z` : null;
    const id = run(
      `INSERT INTO payment_links (merchant_id, mode, slug, name, description, amount, channels, outlet_id, status, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [merchant.id, mode, slug, input.name.trim(), input.description.trim() || null, amount, LINK_KINDS.filter((k) => input.kinds.includes(k)).join(','),
        outletId, expiresAt, actor.userId, at.toISOString()],
    ).lastId;
    audit(actor.name, 'Payment link created', { merchantId: merchant.id, detail: `${input.name.trim()} · ${amount ? cedis(amount) : 'customer enters amount'}`, at: at.toISOString() });
    return get<PaymentLinkRow>('SELECT * FROM payment_links WHERE id = ?', [id]) as PaymentLinkRow;
  });
}

/** Pauses or reopens a link. Expired links cannot be reopened. */
export function setLinkStatus(linkId: number, merchantId: number, status: 'active' | 'paused', actor: LinkActor, at: Date = now()): void {
  const scope = linkScope(actor);
  const link = get<PaymentLinkRow>('SELECT * FROM payment_links WHERE id = ? AND merchant_id = ?', [linkId, merchantId]);
  if (!link || (scope !== null && link.outlet_id !== scope)) throw new LinkError('That link was not found.');
  if (link.status === 'expired') throw new LinkError('This link has expired. Create a new one instead.');
  run('UPDATE payment_links SET status = ? WHERE id = ?', [status, linkId]);
  audit(actor.name, status === 'paused' ? 'Payment link paused' : 'Payment link reopened', { merchantId, detail: link.name, at: at.toISOString() });
}

/** Links past their expiry date stop taking payments. Returns how many expired. */
export function expireLinks(at: Date = now()): number {
  const due = "status <> 'expired' AND expires_at IS NOT NULL AND expires_at < ?";
  if (!get(`SELECT 1 FROM payment_links WHERE ${due} LIMIT 1`, [at.toISOString()])) return 0;
  return run(`UPDATE payment_links SET status = 'expired' WHERE ${due}`, [at.toISOString()]).changes;
}

export interface CounterQr {
  id: number;
  name: string;
  outlet: string;
  method: CounterRow['method'];
  qr_code: string;
  today: number;
}

/** Counters with a printed QR code, and what each took today. */
export function counterQrs(merchantId: number, mode: Mode, at: Date = now(), outletScope: number | null = null): CounterQr[] {
  return all<CounterQr>(
    `SELECT k.id, k.name, o.name AS outlet, k.method, k.qr_code,
       (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t WHERE t.counter_id = k.id AND t.mode = ? AND t.status = 'successful' AND t.created_at >= ?) AS today
     FROM counters k JOIN outlets o ON o.id = k.outlet_id
     WHERE o.merchant_id = ? AND k.status = 'active' AND o.status <> 'closed' AND k.method IN ('static_qr', 'qr_prompt') ${outletScope !== null ? 'AND o.id = ?' : ''}
     ORDER BY o.id, k.id`,
    outletScope !== null ? [mode, iso(startOfDay(at)), merchantId, outletScope] : [mode, iso(startOfDay(at)), merchantId],
  );
}

/** Sends a link to a saved customer by SMS, or by email when there is no phone number. */
export function sendLinkToCustomer(
  linkId: number,
  customerId: number,
  merchantId: number,
  actor: Pick<LinkActor, 'name' | 'membership'>,
): { channel: 'sms' | 'email'; to: string } {
  const scope = linkScope(actor);
  const link = get<PaymentLinkRow & { trading_name: string }>(
    'SELECT l.*, m.trading_name FROM payment_links l JOIN merchants m ON m.id = l.merchant_id WHERE l.id = ? AND l.merchant_id = ?',
    [linkId, merchantId],
  );
  if (!link || (scope !== null && link.outlet_id !== scope)) throw new LinkError('That link was not found.');
  if (link.status !== 'active') throw new LinkError('Only active links can be sent. Reopen the link first.');
  const customer = get<{ name: string; contact_key: string; email: string | null }>('SELECT name, contact_key, email FROM customers WHERE id = ? AND merchant_id = ?', [customerId, merchantId]);
  if (!customer || !customerInScope(merchantId, customerId, scope)) throw new LinkError('That customer was not found.');
  const amount = link.amount ? ` for ${cedis(link.amount)}` : '';
  const expiry = link.expires_at ? ` It works until ${shortDate(link.expires_at)}.` : '';
  const body = `Hello ${customer.name.split(' ')[0]}, ${link.trading_name} sent you a payment link${amount}: ${link.name}. Pay here: ${absoluteUrl(linkPath(link.slug))}.${expiry}`;
  const phone = customer.contact_key.startsWith('tel:') ? customer.contact_key.slice(4) : null;
  if (!phone && !customer.email) throw new LinkError('This customer has no phone number or email saved.');
  const channel = phone ? 'sms' : 'email';
  const to = phone ?? (customer.email as string);
  sendMessage(channel, to, body, { merchantId, subject: channel === 'email' ? `Payment link from ${link.trading_name}` : undefined });
  audit(actor.name, 'Payment link sent', { merchantId, detail: `${link.name} to ${customer.name}` });
  return { channel, to };
}
