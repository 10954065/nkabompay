import { get, run, scalar, transaction } from '../db/core';
import type { CaseTopic } from '../db/types';
import { now } from '../lib/clock';
import { HOUR } from '../lib/dates';
import { alertTeam } from './alerts';
import { audit, notify } from './notify';

/** Support cases (Process 4). Each topic goes to the party that can actually fix it. */

export interface CaseRoute {
  label: string;
  owner: string;
  note: string;
  sla: string;
  slaHours: number;
}

export const CASE_ROUTES: Record<CaseTopic, CaseRoute> = {
  payment: {
    label: 'A payment is missing or shows the wrong status',
    owner: 'NkabomPay, then the licensed PSP partner',
    note: 'We check our records first, then ask the PSP partner to confirm the payment with the mobile network or card scheme.',
    sla: '4 working hours',
    slaHours: 4,
  },
  settlement: {
    label: 'A settlement is late or the amount differs',
    owner: 'NkabomPay, then the settlement bank partner',
    note: 'We match the batch against partner files and raise any difference with the bank partner on your behalf.',
    sla: '1 working day',
    slaHours: 24,
  },
  dispute: {
    label: 'A customer disputes a payment or wants a refund',
    owner: 'Licensed PSP partner, coordinated by NkabomPay',
    note: 'Refund and chargeback decisions are made by the PSP partner. We collect your evidence and track the deadline.',
    sla: '1 working day',
    slaHours: 24,
  },
  tools: {
    label: 'The dashboard, a report or a QR code is not working',
    owner: 'NkabomPay support',
    note: 'Our own team fixes this end to end.',
    sla: '2 working hours',
    slaHours: 2,
  },
  account: {
    label: 'Account details, team access or documents',
    owner: 'NkabomPay onboarding',
    note: 'Some changes, like the settlement account, also need partner approval.',
    sla: '1 working day',
    slaHours: 24,
  },
};

export class CaseError extends Error {}

/** The next support reference: SUP-3343 after SUP-3342. */
export function nextCaseReference(): string {
  const highest = scalar<number>("SELECT COALESCE(MAX(CAST(substr(reference, 5) AS INTEGER)), 3000) FROM cases WHERE reference LIKE 'SUP-%'", [], 3000);
  return `SUP-${highest + 1}`;
}

export interface NewCase {
  merchantId: number;
  topic: CaseTopic;
  subject: string;
  description: string;
  raisedBy: string;
  /** The signed-in team member, so people who only see their own cases can find it. */
  raisedByUser?: number | null;
  transactionId?: number | null;
  settlementId?: number | null;
}

export function validateCase(input: Pick<NewCase, 'subject' | 'description'>): Record<string, string> {
  const errors: Record<string, string> = {};
  if (input.subject.trim().length < 4) errors.subject = 'Give the case a short title.';
  if (input.subject.trim().length > 120) errors.subject = 'Keep the title under 120 characters.';
  if (input.description.trim().length < 10) errors.description = 'Tell us what happened in a sentence or two.';
  return errors;
}

/** Opens a case with the right owner and response target. Returns its reference. */
export function openCase(input: NewCase, at: Date = now()): string {
  const errors = validateCase(input);
  const first = Object.values(errors)[0];
  if (first) throw new CaseError(first);
  const route = CASE_ROUTES[input.topic];
  return transaction(() => {
    if (input.transactionId && !get('SELECT 1 FROM transactions WHERE id = ? AND merchant_id = ?', [input.transactionId, input.merchantId])) {
      throw new CaseError('That payment was not found.');
    }
    if (input.settlementId && !get('SELECT 1 FROM settlements WHERE id = ? AND merchant_id = ?', [input.settlementId, input.merchantId])) {
      throw new CaseError('That settlement batch was not found.');
    }
    const reference = nextCaseReference();
    const created = at.toISOString();
    const caseId = run(
      `INSERT INTO cases (reference, merchant_id, topic, subject, description, status, priority, owner_party, raised_by, raised_by_user, transaction_id, settlement_id, due_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'new', 'normal', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [reference, input.merchantId, input.topic, input.subject.trim(), input.description.trim(), route.owner, input.raisedBy, input.raisedByUser ?? null, input.transactionId ?? null,
        input.settlementId ?? null, new Date(at.getTime() + route.slaHours * HOUR).toISOString(), created, created],
    ).lastId;
    run("INSERT INTO case_messages (case_id, author_kind, author_name, body, created_at) VALUES (?, 'merchant', ?, ?, ?)", [caseId, input.raisedBy, input.description.trim(), created]);
    run("INSERT INTO case_messages (case_id, author_kind, author_name, body, created_at) VALUES (?, 'system', 'NkabomPay', ?, ?)", [
      caseId,
      `Case received. ${route.owner} will answer within ${route.sla}.`,
      created,
    ]);
    notify(input.merchantId, 'info', `Case ${reference} opened`, { body: `${route.owner} will answer within ${route.sla}.`, link: `/support?case=${reference}`, at: created });
    alertTeam(input.merchantId, 'cases', {
      subject: `Case ${reference} opened`,
      body: `${input.raisedBy} opened case ${reference}: ${input.subject.trim()}. ${route.owner} will answer within ${route.sla}. Follow it under Support & disputes.`,
      at: created,
      // People who see every case, and whoever opened this one.
      include: (p) => p.role === 'owner' || p.role === 'finance' || p.role === 'accountant' || p.user_id === input.raisedByUser,
    });
    notify(input.merchantId, 'warning', `New case ${reference}`, { body: input.subject.trim(), link: '/ops/support', audience: 'staff', at: created });
    audit(input.raisedBy, 'Support case opened', { merchantId: input.merchantId, detail: `${reference} · ${input.subject.trim()}`, at: created });
    return reference;
  });
}
