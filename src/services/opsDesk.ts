import { all, get, run, scalar, transaction } from '../db/core';
import type { CaseRow, CaseStatus, ChannelCode, IncidentRow } from '../db/types';
import { now } from '../lib/clock';
import { DAY, iso } from '../lib/dates';
import { cedis } from '../lib/money';
import { audit, notify, sendMessage } from './notify';
import { requireStaff, staffById } from './staff';
import type { StaffActor } from './staff';

/**
 * The work desks behind Processes 3 to 5: clearing settlement differences,
 * answering support cases, and running partner incidents.
 */

export class DeskError extends Error {}

type Actor = Pick<StaffActor, 'userId'>;
const TEXT_MIN = 10;

function message(caseId: number, kind: 'staff' | 'partner' | 'system', author: string, body: string, at: string, internal = false): void {
  run('INSERT INTO case_messages (case_id, author_kind, author_name, body, internal, created_at) VALUES (?, ?, ?, ?, ?, ?)', [caseId, kind, author, body, internal ? 1 : 0, at]);
  run('UPDATE cases SET updated_at = ? WHERE id = ?', [at, caseId]);
}

function longEnough(text: string, what: string): string {
  const trimmed = text.trim();
  if (trimmed.length < TEXT_MIN) throw new DeskError(`Write the ${what} in a sentence.`);
  return trimmed;
}

/* ------------------------------------------------------------------------ */
/* Process 3: settlement differences                                        */
/* ------------------------------------------------------------------------ */

export interface DifferenceItem {
  id: number;
  batch: string;
  merchant: string;
  merchantId: number;
  amount: number;
  description: string;
  caseReference: string | null;
  partnerReference: string | null;
  raised: boolean;
  owner: string | null;
  foundAt: string;
}

export function differenceDesk(actor: Actor): DifferenceItem[] {
  requireStaff(actor);
  return all<Omit<DifferenceItem, 'raised'> & { raised: number }>(
    `SELECT d.id, s.reference AS batch, m.trading_name AS merchant, m.id AS merchantId, d.amount, d.description, c.reference AS caseReference,
       c.partner_reference AS partnerReference, d.raised_at IS NOT NULL AS raised, d.owner, d.found_at AS foundAt
     FROM settlement_differences d JOIN settlements s ON s.id = d.settlement_id JOIN merchants m ON m.id = s.merchant_id
     LEFT JOIN cases c ON c.id = d.case_id WHERE d.status = 'checking' ORDER BY d.found_at`,
  ).map((d) => ({ ...d, raised: Boolean(d.raised) }));
}

/** Logs that the difference was raised with the partner, under the partner's case number. */
export function raiseDifference(id: number, partner: 'bank' | 'psp', partnerReference: string, actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  const ref = partnerReference.trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,24}$/.test(ref)) throw new DeskError('Enter the partner’s case number, such as BNK-CASE-88213.');
  transaction(() => {
    const d = get<{ case_id: number | null; status: string; description: string }>('SELECT * FROM settlement_differences WHERE id = ?', [id]);
    if (!d || d.status !== 'checking') throw new DeskError('That difference is no longer open.');
    const when = at.toISOString();
    const name = partner === 'bank' ? 'bank partner' : 'PSP partner';
    run('UPDATE settlement_differences SET raised_at = ?, owner = ? WHERE id = ?', [when, staff.name, id]);
    if (d.case_id && get("SELECT 1 FROM cases WHERE id = ? AND status NOT IN ('resolved', 'closed')", [d.case_id])) {
      run("UPDATE cases SET status = 'with_partner', partner_reference = ?, owner_party = ?, assignee = COALESCE(assignee, ?) WHERE id = ?", [
        ref,
        partner === 'bank' ? 'Bank partner via NkabomPay' : 'PSP partner via NkabomPay',
        staff.name,
        d.case_id,
      ]);
      message(d.case_id, 'staff', staff.name, `We raised this with the ${name} under their case ${ref}. You do not need to do anything; we will update you here.`, when);
    }
    audit(staff.name, `Raised a settlement difference with the ${name}`, { detail: `${d.description} · ${ref}`, at: when });
  });
}

/** Clears a difference. When a batch has none left, it is matched; when a case has none left, it is resolved. */
export function resolveDifference(id: number, resolution: string, actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  const text = longEnough(resolution, 'outcome');
  transaction(() => {
    const d = get<{ settlement_id: number; case_id: number | null; status: string; amount: number }>('SELECT * FROM settlement_differences WHERE id = ?', [id]);
    if (!d || d.status !== 'checking') throw new DeskError('That difference is no longer open.');
    const batch = get<{ merchant_id: number; reference: string; status: string }>('SELECT merchant_id, reference, status FROM settlements WHERE id = ?', [d.settlement_id]);
    if (batch?.status === 'bounced') {
      throw new DeskError('This payout bounced, so the money has not reached the merchant. Clear it after the new account is approved and the payout is made again.');
    }
    const when = at.toISOString();
    run("UPDATE settlement_differences SET status = 'resolved', resolved_at = ?, resolution = ? WHERE id = ?", [when, text, id]);
    if (scalar<number>("SELECT COUNT(*) FROM settlement_differences WHERE settlement_id = ? AND status = 'checking'", [d.settlement_id], 0) === 0) {
      run("UPDATE settlements SET reconciliation = 'matched', status = CASE WHEN status = 'under_review' THEN 'paid' ELSE status END WHERE id = ?", [d.settlement_id]);
    }
    if (d.case_id && scalar<number>("SELECT COUNT(*) FROM settlement_differences WHERE case_id = ? AND status = 'checking'", [d.case_id], 0) === 0) {
      run("UPDATE cases SET status = 'resolved', resolved_at = ?, root_cause = COALESCE(root_cause, 'Settlement difference cleared') WHERE id = ?", [when, d.case_id]);
      message(d.case_id, 'staff', staff.name, `Resolved: ${text}`, when);
    }
    if (batch) notify(batch.merchant_id, 'success', `Difference on ${batch.reference} cleared`, { body: text, link: '/settlements', at: when });
    audit(staff.name, 'Cleared a settlement difference', { merchantId: batch?.merchant_id ?? null, detail: `${cedis(d.amount)} · ${text}`, at: when });
  });
}

/* ------------------------------------------------------------------------ */
/* Process 4: the support desk                                              */
/* ------------------------------------------------------------------------ */

export type DeskFilter = 'open' | 'new' | 'with_partner' | 'waiting_on_merchant' | 'resolved';
const FILTER_SQL: Record<DeskFilter, string> = {
  open: "c.status NOT IN ('resolved', 'closed')",
  new: "c.status = 'new'",
  with_partner: "c.status = 'with_partner'",
  waiting_on_merchant: "c.status = 'waiting_on_merchant'",
  resolved: "c.status IN ('resolved', 'closed')",
};

export interface DeskCase extends CaseRow {
  merchant: string;
}

export function caseDesk(actor: Actor, filter: DeskFilter, limit = 60): DeskCase[] {
  requireStaff(actor);
  const order = filter === 'resolved' ? 'c.resolved_at DESC' : 'c.created_at';
  return all<DeskCase>(`SELECT c.*, m.trading_name AS merchant FROM cases c JOIN merchants m ON m.id = c.merchant_id WHERE ${FILTER_SQL[filter]} ORDER BY ${order} LIMIT ?`, [limit]);
}

export function deskCounts(actor: Actor): Record<DeskFilter, number> {
  requireStaff(actor);
  const count = (f: DeskFilter): number => scalar<number>(`SELECT COUNT(*) FROM cases c WHERE ${FILTER_SQL[f]}`, [], 0);
  return { open: count('open'), new: count('new'), with_partner: count('with_partner'), waiting_on_merchant: count('waiting_on_merchant'), resolved: count('resolved') };
}

export interface DeskThread {
  item: DeskCase;
  messages: { id: number; author_kind: string; author_name: string; body: string; internal: number; created_at: string }[];
}

export function caseThread(reference: string, actor: Actor): DeskThread | null {
  requireStaff(actor);
  const item = get<DeskCase>('SELECT c.*, m.trading_name AS merchant FROM cases c JOIN merchants m ON m.id = c.merchant_id WHERE c.reference = ?', [reference]);
  if (!item) return null;
  return { item, messages: all('SELECT id, author_kind, author_name, body, internal, created_at FROM case_messages WHERE case_id = ? ORDER BY created_at, id', [item.id]) };
}

function openCase(reference: string): CaseRow {
  const c = get<CaseRow>('SELECT * FROM cases WHERE reference = ?', [reference]);
  if (!c) throw new DeskError('That case was not found.');
  if (c.status === 'resolved' || c.status === 'closed') throw new DeskError('This case is resolved. The merchant can reopen it by replying.');
  return c;
}

/** A reply to the merchant, or an internal note only staff see. The first reply takes the case. */
export function staffReply(reference: string, body: string, internal: boolean, actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  const text = body.trim();
  if (text.length < 2) throw new DeskError('Write a reply first.');
  transaction(() => {
    const c = openCase(reference);
    const when = at.toISOString();
    message(c.id, 'staff', staff.name, text, when, internal);
    if (!internal) {
      run("UPDATE cases SET status = CASE WHEN status = 'new' THEN 'in_progress' ELSE status END, assignee = COALESCE(assignee, ?) WHERE id = ?", [staff.name, c.id]);
      notify(c.merchant_id, 'info', `Reply on ${c.reference}`, { body: text.slice(0, 140), link: `/support?case=${c.reference}`, at: when });
    }
    audit(staff.name, internal ? 'Added an internal note to a case' : 'Replied to a merchant case', { merchantId: c.merchant_id, detail: c.reference, at: when });
  });
}

export const DESK_STATUSES: { value: CaseStatus; label: string }[] = [
  { value: 'in_progress', label: 'We are working on it' },
  { value: 'with_partner', label: 'With the partner' },
  { value: 'waiting_on_merchant', label: 'Waiting on the merchant' },
];

export function setCaseStatus(reference: string, status: CaseStatus, partnerReference: string, actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  const label = DESK_STATUSES.find((s) => s.value === status)?.label;
  if (!label) throw new DeskError('Choose one of the working statuses. Use Resolve to close a case.');
  const ref = partnerReference.trim().toUpperCase();
  if (status === 'with_partner' && !/^[A-Z0-9-]{4,24}$/.test(ref)) throw new DeskError('Enter the partner’s case number.');
  transaction(() => {
    const c = openCase(reference);
    const when = at.toISOString();
    run("UPDATE cases SET status = ?, partner_reference = CASE WHEN ? = 'with_partner' THEN ? ELSE partner_reference END WHERE id = ?", [status, status, ref, c.id]);
    message(c.id, 'system', 'NkabomPay', status === 'with_partner' ? `Sent to the partner under case ${ref}.` : `Status: ${label.toLowerCase()}.`, when);
    audit(staff.name, `Moved a case to "${label}"`, { merchantId: c.merchant_id, detail: c.reference, at: when });
  });
}

export function assignCase(reference: string, toUserId: number, actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  const to = staffById(toUserId);
  if (!to) throw new DeskError('Choose someone from the NkabomPay team.');
  transaction(() => {
    const c = openCase(reference);
    run('UPDATE cases SET assignee = ? WHERE id = ?', [to.name, c.id]);
    audit(staff.name, 'Assigned a case', { merchantId: c.merchant_id, detail: `${c.reference} to ${to.name}`, at: at.toISOString() });
  });
}

export const ROOT_CAUSES = ['Partner delay', 'Customer error', 'Our configuration', 'Network timeout', 'Bank file error', 'Question answered'] as const;

/** Resolves the case with a plain explanation and the root cause, so repeat problems can be spotted. */
export function resolveCase(reference: string, rootCause: string, explanation: string, actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  if (!(ROOT_CAUSES as readonly string[]).includes(rootCause)) throw new DeskError('Choose the root cause.');
  const text = longEnough(explanation, 'explanation for the merchant');
  transaction(() => {
    const c = openCase(reference);
    if (scalar<number>("SELECT COUNT(*) FROM settlement_differences WHERE case_id = ? AND status = 'checking'", [c.id], 0) > 0) {
      throw new DeskError('This case has open settlement differences. Clear them on the Settlement page and the case resolves with them.');
    }
    const when = at.toISOString();
    message(c.id, 'staff', staff.name, text, when);
    run("UPDATE cases SET status = 'resolved', resolved_at = ?, root_cause = ?, assignee = COALESCE(assignee, ?) WHERE id = ?", [when, rootCause, staff.name, c.id]);
    notify(c.merchant_id, 'success', `${c.reference} is resolved`, { body: text.slice(0, 140), link: `/support?case=${c.reference}`, at: when });
    audit(staff.name, 'Resolved a merchant case', { merchantId: c.merchant_id, detail: `${c.reference} · ${rootCause}`, at: when });
  });
}

/* ------------------------------------------------------------------------ */
/* Process 5: partner incidents                                             */
/* ------------------------------------------------------------------------ */

export interface IncidentView extends IncidentRow {
  updates: { id: number; body: string; author: string; source: string; created_at: string }[];
}

export function incidentBoard(actor: Actor, at: Date = now()): { open: IncidentView[]; history: IncidentRow[] } {
  requireStaff(actor);
  const open = all<IncidentRow>("SELECT * FROM incidents WHERE status <> 'resolved' ORDER BY opened_at").map((i) => ({
    ...i,
    updates: all<IncidentView['updates'][number]>('SELECT id, body, author, source, created_at FROM incident_updates WHERE incident_id = ? ORDER BY created_at, id', [i.id]),
  }));
  return { open, history: all<IncidentRow>("SELECT * FROM incidents WHERE status = 'resolved' AND opened_at >= ? ORDER BY opened_at DESC", [iso(new Date(at.getTime() - 120 * DAY))]) };
}

function liveIncident(id: string): IncidentRow {
  const i = get<IncidentRow>('SELECT * FROM incidents WHERE id = ?', [id]);
  if (!i) throw new DeskError('That incident was not found.');
  if (i.status === 'resolved') throw new DeskError('This incident is already resolved.');
  return i;
}

/** Live merchants who accept the affected channel, or every live merchant when the whole service is affected. */
function affected(channel: ChannelCode | null): { id: number }[] {
  const live = all<{ id: number; approved_channels: string | null }>("SELECT id, approved_channels FROM merchants WHERE status = 'live'");
  return channel ? live.filter((m) => (m.approved_channels ?? '').split(',').includes(channel)) : live;
}

function update(id: string, body: string, author: string, source: 'nkabompay' | 'partner', at: string): void {
  run('INSERT INTO incident_updates (incident_id, body, author, source, created_at) VALUES (?, ?, ?, ?, ?)', [id, body, author, source, at]);
}

export function postIncidentUpdate(id: string, body: string, source: 'nkabompay' | 'partner', actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  const text = longEnough(body, 'update');
  transaction(() => {
    const i = liveIncident(id);
    update(i.id, source === 'partner' ? `Partner update: ${text}` : text, source === 'partner' ? 'PSP partner' : `${staff.name}, ${staff.team}`, source, at.toISOString());
    audit(staff.name, `Logged an update on ${i.id}`, { detail: text, at: at.toISOString() });
  });
}

/** Steps 5 to 6: the partner confirms a fix; payments recover while we watch. */
export function markFixed(id: string, actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  transaction(() => {
    const i = liveIncident(id);
    if (i.status === 'monitoring') throw new DeskError('The fix is already logged. Resolve the incident once payments have recovered.');
    const when = at.toISOString();
    run("UPDATE incidents SET status = 'monitoring' WHERE id = ?", [i.id]);
    update(i.id, 'Partner confirmed a fix. Watching live payments for 30 minutes before closing.', `${staff.name}, ${staff.team}`, 'nkabompay', when);
    audit(staff.name, `Logged the partner’s fix for ${i.id}`, { at: when });
  });
}

/** Step 7: the final notice goes to every affected merchant and the banner comes down. */
export function resolveIncident(id: string, finalNotice: string, actor: Actor, at: Date = now()): number {
  const staff = requireStaff(actor);
  const notice = longEnough(finalNotice, 'final notice to merchants');
  return transaction(() => {
    const i = liveIncident(id);
    const when = at.toISOString();
    run("UPDATE incidents SET status = 'resolved', resolved_at = ?, merchant_notice = ? WHERE id = ?", [when, notice, i.id]);
    if (i.channel && !get("SELECT 1 FROM incidents WHERE channel = ? AND status <> 'resolved'", [i.channel])) {
      run("UPDATE channels SET status = 'normal' WHERE code = ?", [i.channel]);
    }
    const merchants = affected(i.channel);
    merchants.forEach((m) => notify(m.id, 'success', `Resolved: ${i.title}`, { body: notice, at: when }));
    update(i.id, `Resolved. Final notice sent to ${merchants.length} merchants.`, `${staff.name}, ${staff.team}`, 'nkabompay', when);
    audit(staff.name, `Resolved incident ${i.id}`, { detail: notice, at: when });
    return merchants.length;
  });
}

/** Step 9: the written review, what happened and what will change. */
export function writeReview(id: string, lesson: string, actor: Actor, at: Date = now()): void {
  const staff = requireStaff(actor);
  const text = longEnough(lesson, 'lesson');
  transaction(() => {
    const i = get<IncidentRow>('SELECT * FROM incidents WHERE id = ?', [id]);
    if (!i || i.status !== 'resolved') throw new DeskError('Write the review once the incident is resolved.');
    run('UPDATE incidents SET lesson = ? WHERE id = ?', [text, id]);
    audit(staff.name, `Wrote the review for ${id}`, { detail: text, at: at.toISOString() });
  });
}

export interface NewIncident {
  title: string;
  channel: ChannelCode | null;
  level: 1 | 2 | 3;
  notice: string;
}

/** Step 2: opens the incident, marks the channel degraded and warns affected merchants. */
export function openIncident(input: NewIncident, actor: Actor, at: Date = now()): string {
  const staff = requireStaff(actor);
  const title = input.title.trim();
  if (title.length < 6) throw new DeskError('Give the incident a short title.');
  if (![1, 2, 3].includes(input.level)) throw new DeskError('Choose the level.');
  const notice = longEnough(input.notice, 'notice to merchants');
  const channel = input.channel ? get<{ processor_partner_id: string }>('SELECT processor_partner_id FROM channels WHERE code = ?', [input.channel]) : null;
  if (input.channel && !channel) throw new DeskError('Choose a payment method from the list.');
  return transaction(() => {
    const last = get<{ id: string }>('SELECT id FROM incidents ORDER BY CAST(substr(id, 5) AS INTEGER) DESC LIMIT 1')?.id ?? 'INC-0400';
    const id = `INC-${String(Number(last.slice(4)) + 1).padStart(4, '0')}`;
    const when = at.toISOString();
    const merchants = affected(input.channel);
    run(
      `INSERT INTO incidents (id, title, channel, partner_id, level, status, merchant_notice, affected_merchants, owner, opened_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
      [id, title, input.channel, channel?.processor_partner_id ?? null, input.level, notice, merchants.length, staff.name, when],
    );
    if (input.channel) run("UPDATE channels SET status = 'degraded' WHERE code = ?", [input.channel]);
    update(id, `Incident opened at Level ${input.level}`, `${staff.name}, ${staff.team}`, 'nkabompay', when);
    merchants.forEach((m) => notify(m.id, 'warning', title, { body: notice, at: when }));
    update(id, `Notice sent to ${merchants.length} affected merchants`, `${staff.name}, ${staff.team}`, 'nkabompay', when);
    if (input.level === 1) sendMessage('email', 'md@nkabompay.com.gh', `Level 1 incident ${id}: ${title}. ${notice}`, { subject: `Level 1 incident ${id}`, at: when });
    audit(staff.name, `Opened incident ${id} · ${title}`, { at: when });
    return id;
  });
}
