import { all, get, run, scalar, transaction } from '../db/core';
import type { ChannelCode, MerchantRow, OutletRow, SettlementAccountRow } from '../db/types';
import { now } from '../lib/clock';
import { apiKey, randomString } from '../lib/crypto';
import { HOUR } from '../lib/dates';
import { cedis } from '../lib/money';
import { audit, notify, sendMessage } from './notify';
import { CHANNEL_NAMES, DOCUMENT_LABEL } from './onboarding';
import type { DocumentKind, OwnerRow } from './onboarding';
import { STEP_WAITING, moveToStep, reassignOpenStep } from './onboardingTimings';
import { processDef } from './opsCatalog';
import { requireStaff, staffById } from './staff';
import type { StaffActor, StaffMember } from './staff';

/** Process 1 from the operations side: the work queue and what staff do at each step. */

export class OnboardingOpsError extends Error {}

const ALL_DOCUMENTS = Object.keys(DOCUMENT_LABEL) as DocumentKind[];
const STEPS = processDef('onboarding').steps;
const NOTE_MIN = 5;
const REASON_MIN = 10;
const LIMIT_MIN = 100_000;
const LIMIT_MAX = 100_000_000;

export function stepTitle(step: number): string {
  return STEPS.find((s) => s.n === step)?.title ?? 'Complete';
}

/** The step's target in hours; steps without a measured target never count as late. */
function targetHours(step: number): number | null {
  return STEPS.find((s) => s.n === step)?.targetHours ?? null;
}

export interface QueueRow {
  id: number;
  name: string;
  sector: string;
  step: number;
  stepTitle: string;
  waiting: string;
  handler: string;
  since: string;
  hours: number;
  late: boolean;
}

/** Every submitted application not yet live, longest waiting first. */
export function onboardingQueue(actor: Pick<StaffActor, 'userId'>, at: Date = now()): QueueRow[] {
  requireStaff(actor);
  return all<{ id: number; trading_name: string; industry: string; city: string; onboarding_step: number; waiting_on: string | null; step_started_at: string; handler: string | null }>(
    `SELECT m.id, m.trading_name, m.industry, m.city, m.onboarding_step, m.waiting_on, m.step_started_at, u.first_name || ' ' || u.last_name AS handler
     FROM merchants m LEFT JOIN users u ON u.id = m.onboarding_owner_id
     WHERE m.status = 'onboarding' AND m.submitted_at IS NOT NULL ORDER BY m.step_started_at`,
  ).map((m) => {
    const hours = (at.getTime() - new Date(m.step_started_at).getTime()) / HOUR;
    const target = targetHours(m.onboarding_step);
    return {
      id: m.id,
      name: m.trading_name,
      sector: `${m.industry} · ${m.city}`,
      step: m.onboarding_step,
      stepTitle: stepTitle(m.onboarding_step),
      waiting: m.waiting_on ?? STEP_WAITING[m.onboarding_step] ?? '',
      handler: m.handler ?? 'Not assigned',
      since: m.step_started_at,
      hours,
      late: target !== null && hours > target,
    };
  });
}

export interface DocumentView {
  kind: DocumentKind;
  label: string;
  fileName: string | null;
  status: 'missing' | 'uploaded' | 'accepted' | 'rejected';
  note: string | null;
}

export interface ApplicationView {
  merchant: MerchantRow;
  owners: OwnerRow[];
  outlets: OutletRow[];
  account: SettlementAccountRow | undefined;
  documents: DocumentView[];
  events: { id: number; step: number; action: string; actor: string; note: string | null; created_at: string }[];
  handler: StaffMember | null;
  requested: ChannelCode[];
}

export function applicationView(merchantId: number, actor: Pick<StaffActor, 'userId'>): ApplicationView {
  requireStaff(actor);
  const merchant = get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [merchantId]);
  if (!merchant) throw new OnboardingOpsError('That application was not found.');
  const docs = new Map(
    all<{ kind: DocumentKind; file_name: string; status: DocumentView['status']; review_note: string | null }>('SELECT * FROM merchant_documents WHERE merchant_id = ?', [merchantId]).map(
      (d) => [d.kind, d],
    ),
  );
  return {
    merchant,
    owners: all<OwnerRow>('SELECT * FROM merchant_owners WHERE merchant_id = ? ORDER BY id', [merchantId]),
    outlets: all<OutletRow>("SELECT * FROM outlets WHERE merchant_id = ? AND status <> 'closed' ORDER BY id", [merchantId]),
    account: get<SettlementAccountRow>("SELECT * FROM settlement_accounts WHERE merchant_id = ? AND status <> 'replaced' ORDER BY id DESC LIMIT 1", [merchantId]),
    documents: ALL_DOCUMENTS.map((kind) => {
      const d = docs.get(kind);
      return { kind, label: DOCUMENT_LABEL[kind], fileName: d?.file_name ?? null, status: d?.status ?? 'missing', note: d?.review_note ?? null };
    }),
    events: all('SELECT id, step, action, actor, note, created_at FROM onboarding_events WHERE merchant_id = ? ORDER BY created_at DESC, id DESC', [merchantId]),
    handler: merchant.onboarding_owner_id ? staffById(merchant.onboarding_owner_id) : null,
    requested: ((merchant.requested_channels ?? merchant.approved_channels ?? '').split(',').filter(Boolean) as ChannelCode[]),
  };
}

/* ------------------------------------------------------------------------ */
/* Actions                                                                  */
/* ------------------------------------------------------------------------ */

function atStep(merchantId: number, step: number): MerchantRow {
  const merchant = get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [merchantId]);
  if (!merchant) throw new OnboardingOpsError('That application was not found.');
  if (merchant.status !== 'onboarding' || merchant.onboarding_step !== step) {
    throw new OnboardingOpsError(`This application is no longer at step ${step}. Reload to see where it is now.`);
  }
  return merchant;
}

function event(merchantId: number, step: number, action: string, actor: string, note: string | null, at: string): void {
  run('INSERT INTO onboarding_events (merchant_id, step, action, actor, note, created_at) VALUES (?, ?, ?, ?, ?, ?)', [merchantId, step, action, actor, note, at]);
}

/** A short email to the business at each step, as the application page promises. */
function tellMerchant(merchant: MerchantRow, subject: string, body: string, at: string): void {
  sendMessage('email', merchant.email, `${body} Application APP-${merchant.id}.`, { subject, merchantId: merchant.id, at });
}

interface Done {
  merchant: MerchantRow;
  staff: StaffMember;
  at: string;
}

/** Runs one staff action in a transaction, checking the application is still at the expected step. */
function act(merchantId: number, step: number, actor: Pick<StaffActor, 'userId'>, at: Date, body: (done: Done) => void): void {
  const staff = requireStaff(actor);
  transaction(() => body({ merchant: atStep(merchantId, step), staff, at: at.toISOString() }));
}

/** Step 3: accept a document, or return it with a note saying what is wrong. */
export function reviewDocument(
  merchantId: number,
  kind: DocumentKind,
  decision: 'accept' | 'return',
  note: string,
  actor: Pick<StaffActor, 'userId'>,
  at: Date = now(),
): void {
  if (!ALL_DOCUMENTS.includes(kind)) throw new OnboardingOpsError('That is not one of the application documents.');
  if (decision === 'return' && note.trim().length < NOTE_MIN) throw new OnboardingOpsError('Say what is wrong, so the merchant knows what to send.');
  act(merchantId, 3, actor, at, ({ staff, at: when }) => {
    const doc = get<{ id: number }>('SELECT id FROM merchant_documents WHERE merchant_id = ? AND kind = ?', [merchantId, kind]);
    if (!doc) throw new OnboardingOpsError('The merchant has not uploaded this document. Return the application to ask for it.');
    run('UPDATE merchant_documents SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?', [
      decision === 'accept' ? 'accepted' : 'rejected',
      decision === 'accept' ? null : note.trim(),
      staff.userId,
      when,
      doc.id,
    ]);
    audit(staff.name, decision === 'accept' ? 'Accepted an onboarding document' : 'Returned an onboarding document', { merchantId, detail: DOCUMENT_LABEL[kind], at: when });
  });
}

/**
 * Step 3 done: with every document accepted, the application goes to the risk
 * review. Otherwise it goes back to the merchant with a list of what to send.
 */
export function finishDocumentCheck(merchantId: number, actor: Pick<StaffActor, 'userId'>, at: Date = now()): 'risk_review' | 'returned' {
  let outcome: 'risk_review' | 'returned' = 'risk_review';
  act(merchantId, 3, actor, at, ({ merchant, staff, at: when }) => {
    const docs = applicationView(merchantId, actor).documents;
    if (docs.some((d) => d.status === 'uploaded')) throw new OnboardingOpsError('Accept or return every uploaded document first.');
    const needed = docs.filter((d) => d.status !== 'accepted');
    if (needed.length === 0) {
      moveToStep(merchantId, 4, when, staff.name);
      event(merchantId, 3, 'Documents checked and complete', staff.name, 'All 6 documents readable and in date', when);
      tellMerchant(merchant, 'Your documents are complete', 'We checked your documents and they are complete. Our Risk & Compliance team reviews your application next.', when);
      audit(staff.name, 'Finished the document check', { merchantId, at: when });
      return;
    }
    outcome = 'returned';
    const list = needed.map((d) => `${d.label}${d.note ? ` (${d.note})` : ' (missing)'}`).join('; ');
    moveToStep(merchantId, 2, when, staff.name, `Merchant to send ${needed.length === 1 ? '1 document' : `${needed.length} documents`} again`);
    event(merchantId, 3, 'Documents returned to the merchant', staff.name, list, when);
    tellMerchant(merchant, 'We need some documents again', `Please upload these again from your application page: ${list}.`, when);
    sendMessage('sms', merchant.phone, `NkabomPay: we need ${needed.length === 1 ? '1 document' : `${needed.length} documents`} again for APP-${merchant.id}. Check your email.`, {
      merchantId,
      at: when,
    });
    notify(merchantId, 'warning', 'We need some documents again', { body: list, link: '/onboarding', at: when });
    audit(staff.name, 'Returned documents to the merchant', { merchantId, detail: list, at: when });
  });
  return outcome;
}

export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/** Step 4: Risk & Compliance sets the risk level and why. */
export function setRiskLevel(merchantId: number, level: RiskLevel, reason: string, actor: Pick<StaffActor, 'userId'>, at: Date = now()): void {
  if (!RISK_LEVELS.includes(level)) throw new OnboardingOpsError('Choose low, medium or high.');
  if (reason.trim().length < REASON_MIN) throw new OnboardingOpsError('Give the reason for the risk level in a sentence.');
  act(merchantId, 4, actor, at, ({ merchant, staff, at: when }) => {
    run('UPDATE merchants SET risk_level = ?, risk_reason = ? WHERE id = ?', [level, reason.trim(), merchantId]);
    moveToStep(merchantId, 5, when, staff.name);
    event(merchantId, 4, `Risk level set to ${level}`, staff.name, reason.trim(), when);
    tellMerchant(merchant, 'Your application moved on', 'Our risk review is done. The bank partner now confirms your settlement account.', when);
    audit(staff.name, `Set the risk level to ${level}`, { merchantId, detail: reason.trim(), at: when });
  });
}

/** Step 5: logs the bank partner's answer on the settlement account. */
export function recordBankResult(merchantId: number, result: 'confirmed' | 'mismatch', note: string, actor: Pick<StaffActor, 'userId'>, at: Date = now()): void {
  if (result === 'mismatch' && note.trim().length < NOTE_MIN) throw new OnboardingOpsError('Say what the bank partner found, so the merchant can fix it.');
  act(merchantId, 5, actor, at, ({ merchant, staff, at: when }) => {
    if (result === 'confirmed') {
      run("UPDATE settlement_accounts SET status = 'verified', is_active = 1, verified_at = ? WHERE merchant_id = ? AND status = 'pending'", [when, merchantId]);
      moveToStep(merchantId, 6, when, 'Bank partner');
      event(merchantId, 5, 'Bank confirmed the account', 'Bank partner', `Logged by ${staff.name}`, when);
      tellMerchant(merchant, 'Your bank account is confirmed', 'The bank partner confirmed your settlement account. The PSP partner now runs its background checks.', when);
      audit(staff.name, 'Logged the bank partner’s account confirmation', { merchantId, at: when });
      return;
    }
    run("UPDATE merchant_documents SET status = 'rejected', review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE merchant_id = ? AND kind = 'bank_letter'", [
      note.trim(),
      staff.userId,
      when,
      merchantId,
    ]);
    moveToStep(merchantId, 2, when, 'Bank partner', 'Merchant to send a bank letter for an account in the business name');
    event(merchantId, 5, 'Bank could not match the account name', 'Bank partner', note.trim(), when);
    tellMerchant(merchant, 'We need a different bank letter', `The bank partner could not confirm your account: ${note.trim()}. Upload a bank letter for an account in the registered business name. Personal accounts cannot be used.`, when);
    notify(merchantId, 'warning', 'Your bank account could not be confirmed', { body: note.trim(), link: '/onboarding', at: when });
    audit(staff.name, 'Logged a bank account mismatch', { merchantId, detail: note.trim(), at: when });
  });
}

/** Step 6: logs the PSP partner's background check result and the channels it approved. */
export function recordKybResult(
  merchantId: number,
  result: 'approved' | 'more_info' | 'declined',
  channels: ChannelCode[],
  note: string,
  actor: Pick<StaffActor, 'userId'>,
  at: Date = now(),
): void {
  if (result !== 'approved' && note.trim().length < NOTE_MIN) throw new OnboardingOpsError('Write down what the partner said.');
  act(merchantId, 6, actor, at, ({ merchant, staff, at: when }) => {
    if (result === 'more_info') {
      run('UPDATE merchants SET waiting_on = ? WHERE id = ?', ['Merchant to send more information to the PSP partner', merchantId]);
      event(merchantId, 6, 'PSP partner asked for more information', 'PSP partner', note.trim(), when);
      tellMerchant(merchant, 'The partner needs more information', `The PSP partner asked for more information: ${note.trim()}. Reply to this email with it and we will pass it on.`, when);
      audit(staff.name, 'Logged a request for more information from the PSP partner', { merchantId, detail: note.trim(), at: when });
      return;
    }
    if (result === 'declined') {
      run("UPDATE merchants SET status = 'closed' WHERE id = ?", [merchantId]);
      moveToStep(merchantId, 12, when, 'PSP partner');
      run('UPDATE merchants SET waiting_on = ? WHERE id = ?', ['Declined by the PSP partner', merchantId]);
      event(merchantId, 6, 'PSP partner declined the business', 'PSP partner', note.trim(), when);
      tellMerchant(merchant, 'About your NkabomPay application', `We are sorry: the PSP partner could not approve your business. Their reason: ${note.trim()}. Our Risk & Compliance team will call you to explain the options.`, when);
      audit(staff.name, 'Logged a KYB decline from the PSP partner', { merchantId, detail: note.trim(), at: when });
      return;
    }
    const requested = (merchant.requested_channels ?? '').split(',').filter(Boolean);
    const approved = channels.filter((c) => requested.length === 0 || requested.includes(c));
    if (approved.length === 0) throw new OnboardingOpsError('Choose the channels the partner approved.');
    run('UPDATE merchants SET approved_channels = ? WHERE id = ?', [approved.join(','), merchantId]);
    moveToStep(merchantId, 7, when, 'PSP partner');
    const names = approved.map((c) => CHANNEL_NAMES[c]).join(', ');
    event(merchantId, 6, 'KYB passed and channels approved', 'PSP partner', names, when);
    tellMerchant(merchant, 'Background checks passed', `The PSP partner approved your business for ${names}. They now create your merchant ID.`, when);
    audit(staff.name, 'Logged KYB approval from the PSP partner', { merchantId, detail: names, at: when });
  });
}

/** Step 7: logs the merchant ID and daily limit the PSP partner created. */
export function recordMerchantId(merchantId: number, pspReference: string, dailyLimit: number, actor: Pick<StaffActor, 'userId'>, at: Date = now()): void {
  const ref = pspReference.trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,24}$/.test(ref)) throw new OnboardingOpsError('Enter the merchant ID exactly as the partner sent it, such as PSP-M-10501.');
  if (!Number.isInteger(dailyLimit) || dailyLimit < LIMIT_MIN || dailyLimit > LIMIT_MAX) {
    throw new OnboardingOpsError(`The daily limit must be between ${cedis(LIMIT_MIN)} and ${cedis(LIMIT_MAX)}.`);
  }
  act(merchantId, 7, actor, at, ({ staff, at: when }) => {
    run('UPDATE merchants SET psp_merchant_ref = ?, daily_limit = ? WHERE id = ?', [ref, dailyLimit, merchantId]);
    moveToStep(merchantId, 8, when, 'PSP partner');
    event(merchantId, 7, 'Merchant ID created', 'PSP partner', `${ref} · daily limit ${cedis(dailyLimit)}`, when);
    audit(staff.name, 'Logged the merchant ID from the PSP partner', { merchantId, detail: ref, at: when });
  });
}

/** Step 8: turns on the outlets, gives each a counter QR code and issues live keys. */
export function setUpDashboard(merchantId: number, actor: Pick<StaffActor, 'userId'>, at: Date = now()): void {
  act(merchantId, 8, actor, at, ({ staff, at: when }) => {
    const outlets = all<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND status <> 'closed'", [merchantId]);
    if (outlets.length === 0) throw new OnboardingOpsError('The application has no outlets. Ask the merchant to add one.');
    run("UPDATE outlets SET status = 'active' WHERE merchant_id = ? AND status = 'setup_review'", [merchantId]);
    let counters = 0;
    outlets.forEach((o) => {
      if (scalar<number>('SELECT COUNT(*) FROM counters WHERE outlet_id = ?', [o.id], 0) === 0) {
        run("INSERT INTO counters (outlet_id, name, method, qr_code, created_at) VALUES (?, 'Counter 1', 'static_qr', ?, ?)", [o.id, `q-${randomString(10)}`, when]);
        counters += 1;
      }
    });
    if (!get("SELECT 1 FROM api_keys WHERE merchant_id = ? AND mode = 'live' AND status = 'active'", [merchantId])) {
      run("INSERT INTO api_keys (merchant_id, mode, public_key, secret_key, created_at) VALUES (?, 'live', ?, ?, ?)", [
        merchantId,
        apiKey('pk', 'live', merchantId),
        apiKey('sk', 'live', merchantId),
        when,
      ]);
    }
    moveToStep(merchantId, 9, when, staff.name);
    event(merchantId, 8, 'Dashboard and QR codes set up', staff.name, `${outlets.length} ${outlets.length === 1 ? 'outlet' : 'outlets'}, ${counters} new counter QR ${counters === 1 ? 'code' : 'codes'}`, when);
    audit(staff.name, 'Set up the merchant dashboard', { merchantId, at: when });
  });
}

/** Step 9: after the training call and a test payment, the business goes live. */
export function completeTraining(merchantId: number, testPaymentDone: boolean, actor: Pick<StaffActor, 'userId'>, at: Date = now()): void {
  if (!testPaymentDone) throw new OnboardingOpsError('Make the test payment with the merchant before going live.');
  act(merchantId, 9, actor, at, ({ merchant, staff, at: when }) => {
    run("UPDATE merchants SET status = 'live', live_at = ? WHERE id = ?", [when, merchantId]);
    run("UPDATE merchant_documents SET status = 'accepted', reviewed_at = COALESCE(reviewed_at, ?) WHERE merchant_id = ? AND status = 'uploaded'", [when, merchantId]);
    moveToStep(merchantId, 10, when, staff.name);
    event(merchantId, 9, 'Training done; went live', staff.name, 'Test payment made and reversed', when);
    notify(merchantId, 'success', 'Your business is live', { body: 'You can now accept real payments. Your first settlement is paid the next working day.', link: '/', at: when });
    tellMerchant(merchant, 'You are live on NkabomPay', `Good news: ${merchant.trading_name} is approved and live. Sign in to start accepting payments.`, when);
    sendMessage('sms', merchant.phone, `NkabomPay: ${merchant.trading_name} is live. You can now accept payments.`, { merchantId, at: when });
    audit(staff.name, 'Took a merchant live after training', { merchantId, at: when });
  });
}

/** Step 2: reminds the merchant which documents are still needed. */
export function remindMerchant(merchantId: number, actor: Pick<StaffActor, 'userId'>, at: Date = now()): void {
  act(merchantId, 2, actor, at, ({ merchant, staff, at: when }) => {
    const needed = applicationView(merchantId, actor).documents.filter((d) => d.status === 'missing' || d.status === 'rejected');
    const list = needed.length ? needed.map((d) => d.label).join('; ') : 'the documents we asked for';
    tellMerchant(merchant, 'Reminder: documents needed', `To keep your application moving, please upload: ${list}.`, when);
    sendMessage('whatsapp', merchant.phone, `NkabomPay: reminder to upload ${list} for application APP-${merchant.id}.`, { merchantId, at: when });
    event(merchantId, 2, 'Reminder sent to the merchant', staff.name, list, when);
    audit(staff.name, 'Reminded a merchant about documents', { merchantId, at: when });
  });
}

const PARTNER_AT: Record<number, string> = { 5: 'bank partner', 6: 'PSP partner', 7: 'PSP partner' };

/** Steps 5 to 7: chases the partner that holds the application. */
export function chasePartner(merchantId: number, actor: Pick<StaffActor, 'userId'>, at: Date = now()): void {
  const merchant = get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [merchantId]);
  const step = merchant?.onboarding_step ?? 0;
  if (!PARTNER_AT[step] || merchant?.status !== 'onboarding') throw new OnboardingOpsError('Only a step held by a partner can be chased.');
  act(merchantId, step, actor, at, ({ staff, at: when }) => {
    event(merchantId, step, `Chased the ${PARTNER_AT[step]}`, staff.name, null, when);
    audit(staff.name, `Chased the ${PARTNER_AT[step]} on an application`, { merchantId, at: when });
  });
}

/** Hands the application to another staff member. */
export function reassignApplication(merchantId: number, toUserId: number, actor: Pick<StaffActor, 'userId'>, at: Date = now()): void {
  const staff = requireStaff(actor);
  const to = staffById(toUserId);
  if (!to) throw new OnboardingOpsError('Choose someone from the NkabomPay team.');
  transaction(() => {
    const merchant = get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [merchantId]);
    if (!merchant || merchant.status !== 'onboarding' || !merchant.submitted_at) throw new OnboardingOpsError('That application is not in progress.');
    run('UPDATE merchants SET onboarding_owner_id = ? WHERE id = ?', [to.userId, merchantId]);
    if ([3, 8].includes(merchant.onboarding_step)) reassignOpenStep(merchantId, to.name);
    const when = at.toISOString();
    event(merchantId, merchant.onboarding_step, `Handed to ${to.name}`, staff.name, null, when);
    audit(staff.name, 'Reassigned an application', { merchantId, detail: to.name, at: when });
  });
}

/**
 * Steps 10 and 11 finish on their own: with the first real payment, then the
 * first paid settlement. Runs with the background jobs.
 */
export function trackFirstMoney(at: Date = now()): number {
  const waiting = all<{ id: number; onboarding_step: number }>("SELECT id, onboarding_step FROM merchants WHERE status = 'live' AND onboarding_step IN (10, 11)");
  let moved = 0;
  transaction(() => {
    for (const m of waiting) {
      if (m.onboarding_step === 10) {
        const first = get<{ at: string | null }>("SELECT MIN(completed_at) AS at FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'successful'", [m.id])?.at;
        if (!first || new Date(first) > at) continue;
        moveToStep(m.id, 11, first, 'Merchant');
        event(m.id, 10, 'First live payment', 'Merchant', null, first);
        moved += 1;
        continue;
      }
      const paid = get<{ at: string | null }>("SELECT MIN(paid_at) AS at FROM settlements WHERE merchant_id = ? AND status = 'paid'", [m.id])?.at;
      if (!paid || new Date(paid) > at) continue;
      moveToStep(m.id, 12, paid, 'Bank partner');
      event(m.id, 11, 'First settlement paid', 'Bank partner', null, paid);
      moved += 1;
    }
  });
  return moved;
}
