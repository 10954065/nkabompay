import { all, get, run, scalar, transaction } from '../db/core';
import type { CaseAttachmentRow, CaseMessageRow, CaseRow, CaseStatus, CaseTopic, DisputeRow, MembershipRow, Mode, TransactionRow } from '../db/types';
import { now } from '../lib/clock';
import { DAY, MINUTE, iso, monthName } from '../lib/dates';
import { cedis } from '../lib/money';
import { alertTeam } from './alerts';
import { CaseError, openCase, validateCase } from './cases';
import { audit, notify } from './notify';
import { access, allowed, outletScope } from './permissions';
import { dispatchWebhook } from './webhooks';

/** The merchant side of Support & disputes (Process 4): listing, replying, evidence and ratings. */

export interface SupportActor {
  userId: number;
  name: string;
  membership: Pick<MembershipRow, 'role' | 'outlet_id' | 'merchant_id'> | null;
}

export interface SupportAccess {
  canView: boolean;
  /** Owners, finance and accountants see every case; others see the cases they opened. */
  seesAll: boolean;
  /** Accountants read cases but do not open or answer them. */
  canAct: boolean;
}

export const OPEN_STATUSES: readonly CaseStatus[] = ['new', 'in_progress', 'with_partner', 'waiting_on_merchant'];
const OPEN_SQL = `('new', 'in_progress', 'with_partner', 'waiting_on_merchant')`;

/** How far back "Median first reply" looks. */
const FIRST_REPLY_WINDOW_DAYS = 90;
/** The PSP partner's decision arrives this long after the evidence, in the demo. */
export const DISPUTE_DECISION_MINUTES = 5;
export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_REPLY = 2000;
const SUBJECT_MAX = 80;

const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
};
export const FILE_ACCEPT = Object.keys(FILE_TYPES).map((ext) => `.${ext}`).join(',');

export function supportAccess(membership: Pick<MembershipRow, 'role'> | null): SupportAccess {
  if (!membership) return { canView: false, seesAll: false, canAct: false };
  if (membership.role === 'owner' || membership.role === 'finance') return { canView: true, seesAll: true, canAct: true };
  if (membership.role === 'accountant') return { canView: true, seesAll: true, canAct: false };
  return { canView: true, seesAll: false, canAct: true };
}

/** The WHERE clause for the cases this person may see, on a table aliased "c". */
function scope(merchantId: number, actor: SupportActor): { where: string; params: (string | number)[] } {
  const rights = supportAccess(actor.membership);
  if (!rights.canView || actor.membership?.merchant_id !== merchantId) return { where: '0', params: [] };
  if (rights.seesAll) return { where: 'c.merchant_id = ?', params: [merchantId] };
  return { where: 'c.merchant_id = ? AND c.raised_by_user = ?', params: [merchantId, actor.userId] };
}

/** Open cases this person can see, for the sidebar count. */
export function openCaseCount(merchantId: number, actor: SupportActor): number {
  const s = scope(merchantId, actor);
  return scalar<number>(`SELECT COUNT(*) FROM cases c WHERE ${s.where} AND c.status IN ${OPEN_SQL}`, s.params, 0);
}

export interface CaseListItem {
  id: number;
  reference: string;
  topic: CaseTopic;
  subject: string;
  status: CaseStatus;
  owner_party: string;
  created_at: string;
  updated_at: string;
  /** "Chargeback request on card payment", "Dashboard and tools". */
  kind: string;
}

const TOPIC_KIND: Record<CaseTopic, string> = {
  payment: 'Payment status',
  settlement: 'Settlement difference',
  dispute: 'Refund request',
  tools: 'Dashboard and tools',
  account: 'Account and documents',
};

export function listCases(merchantId: number, actor: SupportActor): CaseListItem[] {
  const s = scope(merchantId, actor);
  const rows = all<Omit<CaseListItem, 'kind'> & { dispute_id: number | null; channel_kind: string | null }>(
    `SELECT c.id, c.reference, c.topic, c.subject, c.status, c.owner_party, c.created_at, c.updated_at,
       d.id AS dispute_id, ch.kind AS channel_kind
     FROM cases c
     LEFT JOIN disputes d ON d.case_id = c.id
     LEFT JOIN transactions t ON t.id = d.transaction_id
     LEFT JOIN channels ch ON ch.code = t.channel
     WHERE ${s.where}
     ORDER BY c.updated_at DESC, c.id DESC`,
    s.params,
  );
  return rows.map(({ dispute_id, channel_kind, ...row }) => ({
    ...row,
    kind: dispute_id ? (channel_kind === 'card' ? 'Chargeback request on card payment' : 'Chargeback request') : TOPIC_KIND[row.topic],
  }));
}

export interface SupportFigures {
  open: number;
  waiting: number;
  resolvedThisMonth: number;
  month: string;
  /** Median time to the first answer from NkabomPay or a partner, or null with nothing to measure. */
  medianFirstReplyMs: number | null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function supportFigures(merchantId: number, actor: SupportActor, at: Date = now()): SupportFigures {
  const s = scope(merchantId, actor);
  const monthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const counts = get<{ open: number; waiting: number; resolved: number }>(
    `SELECT COALESCE(SUM(c.status IN ${OPEN_SQL}), 0) AS open,
       COALESCE(SUM(c.status = 'waiting_on_merchant'), 0) AS waiting,
       COALESCE(SUM(c.status IN ('resolved', 'closed') AND c.resolved_at >= ?), 0) AS resolved
     FROM cases c WHERE ${s.where}`,
    [iso(monthStart), ...s.params],
  );
  // Only cases the business asked about: the first message is theirs and someone answered it.
  const replies = all<{ asked: string; answered: string }>(
    `SELECT asked, answered FROM (
       SELECT
         (SELECT m.created_at FROM case_messages m WHERE m.case_id = c.id ORDER BY m.created_at, m.id LIMIT 1) AS asked,
         (SELECT m.author_kind FROM case_messages m WHERE m.case_id = c.id ORDER BY m.created_at, m.id LIMIT 1) AS first_kind,
         (SELECT MIN(m.created_at) FROM case_messages m WHERE m.case_id = c.id AND m.author_kind IN ('staff', 'partner') AND m.internal = 0) AS answered
       FROM cases c WHERE ${s.where} AND c.created_at >= ?
     ) WHERE first_kind = 'merchant' AND answered IS NOT NULL`,
    [...s.params, iso(new Date(at.getTime() - FIRST_REPLY_WINDOW_DAYS * DAY))],
  );
  return {
    open: counts?.open ?? 0,
    waiting: counts?.waiting ?? 0,
    resolvedThisMonth: counts?.resolved ?? 0,
    month: monthName(monthStart),
    medianFirstReplyMs: median(replies.map((r) => new Date(r.answered).getTime() - new Date(r.asked).getTime()).filter((ms) => ms >= 0)),
  };
}

export interface CaseThreadMessage extends CaseMessageRow {
  attachments: CaseAttachmentRow[];
}

export interface CasePayment {
  reference: string;
  amount: number;
  payer_name: string;
  created_at: string;
}

export interface CaseDetail {
  case: CaseRow;
  messages: CaseThreadMessage[];
  dispute: DisputeRow | null;
  payment: CasePayment | null;
  batch: { reference: string } | null;
}

function visibleCase(reference: string, merchantId: number, actor: SupportActor): CaseRow | undefined {
  const s = scope(merchantId, actor);
  return get<CaseRow>(`SELECT c.* FROM cases c WHERE c.reference = ? AND ${s.where}`, [reference.trim().toUpperCase(), ...s.params]);
}

export function caseDetail(reference: string, merchantId: number, actor: SupportActor): CaseDetail | null {
  const found = visibleCase(reference, merchantId, actor);
  if (!found) return null;
  const attachments = all<CaseAttachmentRow>('SELECT * FROM case_attachments WHERE case_id = ? ORDER BY id', [found.id]);
  const messages = all<CaseMessageRow>('SELECT * FROM case_messages WHERE case_id = ? AND internal = 0 ORDER BY created_at, id', [found.id]).map((m) => ({
    ...m,
    attachments: attachments.filter((a) => a.message_id === m.id),
  }));
  const payment = found.transaction_id
    ? (get<Pick<TransactionRow, keyof CasePayment>>('SELECT reference, amount, payer_name, created_at FROM transactions WHERE id = ?', [found.transaction_id]) ?? null)
    : null;
  const batch = found.settlement_id ? (get<{ reference: string }>('SELECT reference FROM settlements WHERE id = ?', [found.settlement_id]) ?? null) : null;
  return { case: found, messages, dispute: get<DisputeRow>('SELECT * FROM disputes WHERE case_id = ?', [found.id]) ?? null, payment, batch };
}

/* ------------------------------------------------------------------------ */
/* Actions                                                                   */
/* ------------------------------------------------------------------------ */

export interface FileInfo {
  name: string;
  size: number;
}

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/** The problem with a set of files, or null when they can be sent. */
export function filesError(files: readonly FileInfo[]): string | null {
  if (files.length > MAX_FILES) return `Send up to ${MAX_FILES} files at a time.`;
  for (const file of files) {
    if (!FILE_TYPES[extension(file.name)]) return `${file.name} is not a PDF, JPG or PNG file.`;
    if (file.size <= 0) return `${file.name} is empty.`;
    if (file.size > MAX_FILE_BYTES) return `${file.name} is larger than 10 MB.`;
  }
  return null;
}

/** Loads a case the person may act on, or explains why they cannot. */
function actionable(reference: string, merchantId: number, actor: SupportActor): CaseRow {
  const found = visibleCase(reference, merchantId, actor);
  if (!found) throw new CaseError('That case was not found.');
  if (!supportAccess(actor.membership).canAct) throw new CaseError('Accountants can read cases but cannot answer them.');
  return found;
}

function isOpen(c: Pick<CaseRow, 'status'>): boolean {
  return OPEN_STATUSES.includes(c.status);
}

function addMessage(caseId: number, kind: CaseMessageRow['author_kind'], author: string, body: string, at: string): number {
  return run('INSERT INTO case_messages (case_id, author_kind, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)', [caseId, kind, author, body, at]).lastId;
}

function attach(caseId: number, messageId: number, files: readonly FileInfo[], by: string, at: string): void {
  files.forEach((f) =>
    run('INSERT INTO case_attachments (case_id, message_id, file_name, file_size, content_type, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      caseId, messageId, f.name.trim().slice(0, 120), f.size, FILE_TYPES[extension(f.name)], by, at,
    ]),
  );
}

function tellStaff(c: CaseRow, title: string, body: string, at: string): void {
  notify(c.merchant_id, 'info', title, { body, link: '/ops/support', audience: 'staff', at });
}

/** Adds the business's reply to the thread. Answering a question moves the case back to NkabomPay. */
export function replyToCase(reference: string, merchantId: number, actor: SupportActor, body: string, files: readonly FileInfo[] = [], at: Date = now()): void {
  const c = actionable(reference, merchantId, actor);
  if (!isOpen(c)) throw new CaseError('This case is closed. Open a new case if you need more help.');
  const text = body.trim();
  if (text.length < 2 && files.length === 0) throw new CaseError('Write a reply or attach a file.');
  if (text.length > MAX_REPLY) throw new CaseError(`Keep the reply under ${MAX_REPLY} characters.`);
  const problem = filesError(files);
  if (problem) throw new CaseError(problem);
  const when = at.toISOString();
  transaction(() => {
    const messageId = addMessage(c.id, 'merchant', actor.name, text || `Sent ${files.length === 1 ? 'a file' : `${files.length} files`}.`, when);
    attach(c.id, messageId, files, actor.name, when);
    const waitingOnEvidence = get<{ id: number }>("SELECT id FROM disputes WHERE case_id = ? AND status = 'evidence_needed'", [c.id]);
    const status = c.status === 'waiting_on_merchant' && !waitingOnEvidence ? 'in_progress' : c.status;
    run('UPDATE cases SET status = ?, updated_at = ? WHERE id = ?', [status, when, c.id]);
    tellStaff(c, `Reply on ${c.reference}`, `${actor.name}: ${(text || 'sent files').slice(0, 120)}`, when);
    audit(actor.name, 'Replied to support case', { merchantId, detail: c.reference, at: when });
  });
}

/** Sends the business's side of a chargeback to the PSP partner, before the deadline. */
export function sendDisputeEvidence(reference: string, merchantId: number, actor: SupportActor, explanation: string, files: readonly FileInfo[], at: Date = now()): void {
  const c = actionable(reference, merchantId, actor);
  const dispute = get<DisputeRow>('SELECT * FROM disputes WHERE case_id = ?', [c.id]);
  if (!dispute) throw new CaseError('This case is not a dispute.');
  if (dispute.status !== 'evidence_needed') throw new CaseError('Evidence for this dispute has already been sent.');
  if (at.getTime() > new Date(dispute.respond_by).getTime()) throw new CaseError('The deadline to respond has passed.');
  const text = explanation.trim();
  if (text.length < 10) throw new CaseError('Explain what happened in a sentence or two.');
  if (text.length > 1500) throw new CaseError('Keep the explanation under 1,500 characters.');
  if (files.length === 0) throw new CaseError('Attach at least one file, such as a delivery note or receipt.');
  const problem = filesError(files);
  if (problem) throw new CaseError(problem);
  const when = at.toISOString();
  transaction(() => {
    const messageId = addMessage(c.id, 'merchant', actor.name, `Evidence for the PSP partner: ${text}`, when);
    attach(c.id, messageId, files, actor.name, when);
    addMessage(c.id, 'system', 'NkabomPay', 'Evidence sent to the PSP partner. Their decision will be posted here.', when);
    run("UPDATE disputes SET status = 'with_partner', evidence = ?, evidence_at = ? WHERE id = ?", [text, when, dispute.id]);
    // The business's deadline no longer applies; the partner's decision is posted when it arrives.
    run("UPDATE cases SET status = 'with_partner', due_at = NULL, updated_at = ? WHERE id = ?", [when, c.id]);
    tellStaff(c, `Evidence sent on ${c.reference}`, `${files.length} ${files.length === 1 ? 'file' : 'files'} for the PSP partner.`, when);
    audit(actor.name, 'Dispute evidence sent', { merchantId, detail: `${c.reference} · ${files.map((f) => f.name).join(', ')}`, at: when });
  });
}

/** The business closes a case it no longer needs help with. Disputes close when the partner decides. */
export function markCaseSolved(reference: string, merchantId: number, actor: SupportActor, at: Date = now()): void {
  const c = actionable(reference, merchantId, actor);
  if (!isOpen(c)) throw new CaseError('This case is already closed.');
  if (get("SELECT 1 FROM disputes WHERE case_id = ? AND status IN ('evidence_needed', 'with_partner')", [c.id])) {
    throw new CaseError('The PSP partner decides disputes. This case closes when they do.');
  }
  const when = at.toISOString();
  transaction(() => {
    addMessage(c.id, 'system', 'NkabomPay', `${actor.name} marked this case as solved.`, when);
    run("UPDATE cases SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?", [when, when, c.id]);
    audit(actor.name, 'Support case marked solved', { merchantId, detail: c.reference, at: when });
  });
}

export function rateCase(reference: string, merchantId: number, actor: SupportActor, rating: number, at: Date = now()): void {
  const c = actionable(reference, merchantId, actor);
  if (isOpen(c)) throw new CaseError('You can rate a case once it is resolved.');
  if (c.rating !== null) throw new CaseError('This case has already been rated.');
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new CaseError('Choose between 1 and 5.');
  run('UPDATE cases SET rating = ? WHERE id = ?', [rating, c.id]);
  audit(actor.name, 'Support case rated', { merchantId, detail: `${c.reference} · ${rating} of 5`, at: at.toISOString() });
}

/**
 * The PSP partner decides disputes whose evidence it has held long enough. Returns how many it decided.
 * In the demo, evidence sent before the deadline always wins; losing needs the operations console.
 */
export function decideDisputes(at: Date = now()): number {
  const cutoff = new Date(at.getTime() - DISPUTE_DECISION_MINUTES * MINUTE).toISOString();
  const due = all<DisputeRow & { reference: string }>(
    "SELECT d.*, c.reference FROM disputes d JOIN cases c ON c.id = d.case_id WHERE d.status = 'with_partner' AND d.evidence_at IS NOT NULL AND d.evidence_at <= ?",
    [cutoff],
  );
  if (due.length === 0) return 0;
  const when = at.toISOString();
  transaction(() => {
    for (const d of due) {
      run("UPDATE disputes SET status = 'won', decided_at = ? WHERE id = ?", [when, d.id]);
      run("UPDATE cases SET status = 'resolved', resolved_at = ?, updated_at = ?, root_cause = COALESCE(root_cause, 'Chargeback defended') WHERE id = ?", [when, when, d.case_id]);
      addMessage(d.case_id, 'partner', 'PSP partner', `We reviewed your evidence and decided in your favour. You keep the ${cedis(d.amount)} and nothing is deducted from your settlement.`, when);
      notify(d.merchant_id, 'success', `Dispute ${d.reference} decided in your favour`, { body: `You keep the ${cedis(d.amount)}.`, link: `/support?case=${d.reference}`, at: when });
      dispatchWebhook(d.merchant_id, 'live', 'dispute.resolved', d.reference, when);
      alertTeam(d.merchant_id, 'disputes', {
        subject: `Dispute ${d.reference} decided in your favour`,
        body: `The PSP partner reviewed your evidence on case ${d.reference} and decided in your favour. You keep the ${cedis(d.amount)}.`,
        sms: `Dispute ${d.reference} decided in your favour. You keep the ${cedis(d.amount)}.`,
        at: when,
      });
    }
  });
  return due.length;
}

/* ------------------------------------------------------------------------ */
/* Opening a case from the Support page                                     */
/* ------------------------------------------------------------------------ */

/** A short title from the first sentence of the description. */
export function subjectFrom(description: string): string {
  const text = description.trim().replace(/\s+/g, ' ');
  const first = text.split(/(?<=[.!?])\s/)[0].replace(/[.!?]+$/, '');
  const base = first.length >= 4 ? first : text;
  if (base.length <= SUBJECT_MAX) return base;
  const cut = base.slice(0, SUBJECT_MAX - 3);
  const space = cut.lastIndexOf(' ');
  return `${(space > 40 ? cut.slice(0, space) : cut).trim()}...`;
}

export interface RaiseCaseInput {
  merchantId: number;
  topic: CaseTopic;
  description: string;
  /** A payment (NKP-...) or settlement batch (STL-...) reference, optional. */
  reference: string;
}

/** Finds the payment or batch a case is about, within what this person may see. */
function linkedRecord(input: RaiseCaseInput, actor: SupportActor): { transactionId: number | null; settlementId: number | null } {
  const ref = input.reference.trim().toUpperCase();
  if (!ref) return { transactionId: null, settlementId: null };
  const notFound = new CaseError('No payment or settlement batch with that reference in your business.');
  if (ref.startsWith('STL-')) {
    if (!allowed(actor.membership, 'view_settlements')) throw notFound;
    const batch = get<{ id: number }>('SELECT id FROM settlements WHERE merchant_id = ? AND reference = ?', [input.merchantId, ref]);
    if (!batch) throw notFound;
    return { transactionId: null, settlementId: batch.id };
  }
  const txn = get<{ id: number; mode: Mode; outlet_id: number | null }>('SELECT id, mode, outlet_id FROM transactions WHERE merchant_id = ? AND reference = ?', [input.merchantId, ref]);
  if (!txn || access(actor.membership, 'view_transactions', txn.mode) === 'no') throw notFound;
  const outlet = outletScope(actor.membership, 'view_transactions', txn.mode);
  if (outlet !== null && txn.outlet_id !== outlet) throw notFound;
  return { transactionId: txn.id, settlementId: null };
}

/** Field errors for the new case form. */
export function raiseCaseErrors(input: Pick<RaiseCaseInput, 'description'>): Record<string, string> {
  const errors = validateCase({ subject: subjectFrom(input.description), description: input.description });
  return Object.keys(errors).length ? { description: errors.description ?? 'Tell us what happened in a sentence or two.' } : {};
}

/** Opens a case from the Support page and returns its reference. */
export function raiseCase(input: RaiseCaseInput, actor: SupportActor, at: Date = now()): string {
  if (actor.membership?.merchant_id !== input.merchantId) throw new CaseError('That business was not found.');
  if (!supportAccess(actor.membership).canAct) throw new CaseError('Accountants can read cases but cannot open them.');
  const first = Object.values(raiseCaseErrors(input))[0];
  if (first) throw new CaseError(first);
  const linked = linkedRecord(input, actor);
  return openCase(
    {
      merchantId: input.merchantId,
      topic: input.topic,
      subject: subjectFrom(input.description),
      description: input.description,
      raisedBy: actor.name,
      raisedByUser: actor.userId,
      ...linked,
    },
    at,
  );
}
