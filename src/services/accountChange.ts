import { all, get, run, transaction } from '../db/core';
import type { ApprovalRow, MembershipRow, SettlementAccountRow } from '../db/types';
import { now } from '../lib/clock';
import { MINUTE } from '../lib/dates';
import { alertTeam } from './alerts';
import { ApprovalError, createApproval } from './approvals';
import type { Requester } from './approvals';
import { audit, notify, sendMessage } from './notify';
import { validateAccount } from './onboarding';
import type { AccountInput } from './onboarding';
import { normalisePhone } from './payments';
import { allowed } from './permissions';

/**
 * Changing where payouts go (Process 3). One owner asks, with a new proof of
 * account; a second owner approves; the bank partner then confirms the account.
 * Payouts pause from approval until the bank partner confirms.
 */

/** How long the bank partner takes to confirm a new account in this demo. */
export const BANK_CONFIRM_MINUTES = 3;
const MAX_PROOF_BYTES = 10 * 1024 * 1024;

export interface AccountActor extends Requester {
  membership: Pick<MembershipRow, 'role' | 'merchant_id'> | null;
}

export interface AccountChangeInput extends AccountInput {
  proof: { name: string; size: number } | null;
}

export function maskedAccount(account: Pick<SettlementAccountRow, 'provider' | 'account_number'>): string {
  return `${account.provider} ••••${account.account_number.slice(-4)}`;
}

export function activeAccount(merchantId: number): SettlementAccountRow | undefined {
  return get<SettlementAccountRow>('SELECT * FROM settlement_accounts WHERE merchant_id = ? AND is_active = 1', [merchantId]);
}

/** A new account that is waiting for a second owner or for the bank partner. */
export function accountInReview(merchantId: number): SettlementAccountRow | undefined {
  return get<SettlementAccountRow>("SELECT * FROM settlement_accounts WHERE merchant_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", [merchantId]);
}

export function accountHistory(merchantId: number): SettlementAccountRow[] {
  return all<SettlementAccountRow>('SELECT * FROM settlement_accounts WHERE merchant_id = ? ORDER BY id DESC', [merchantId]);
}

function accountNumberFor(input: AccountInput): string {
  return input.kind === 'bank' ? input.accountNumber.replace(/\D/g, '') : normalisePhone(input.accountNumber);
}

export function validateAccountChange(input: AccountChangeInput, active: Pick<SettlementAccountRow, 'provider' | 'account_number'> | undefined): Record<string, string> {
  const errors = validateAccount(input);
  if (!input.proof) errors.proof = 'Upload a bank letter or statement for the new account.';
  else if (!/\.(pdf|jpe?g|png|heic)$/i.test(input.proof.name)) errors.proof = 'Upload a PDF, JPG or PNG file.';
  else if (input.proof.size > MAX_PROOF_BYTES) errors.proof = 'That file is larger than 10 MB. Upload a smaller scan or photo.';
  if (!errors.accountNumber && active && active.provider === input.provider && active.account_number === accountNumberFor(input)) {
    errors.accountNumber = 'This is already your settlement account.';
  }
  return errors;
}

function otherOwners(merchantId: number, userId: number): { email: string; display_name: string }[] {
  return all<{ email: string; display_name: string }>(
    "SELECT email, display_name FROM memberships WHERE merchant_id = ? AND role = 'owner' AND status = 'active' AND COALESCE(user_id, 0) <> ?",
    [merchantId, userId],
  );
}

/** Records the new account and asks the other owners to approve it. Returns the approval request id. */
export function requestAccountChange(merchantId: number, input: AccountChangeInput, actor: AccountActor, at: Date = now()): number {
  if (actor.membership?.merchant_id !== merchantId || !allowed(actor.membership, 'change_settlement_account')) {
    throw new ApprovalError('Only an owner can change the settlement account.');
  }
  const active = activeAccount(merchantId);
  const first = Object.values(validateAccountChange(input, active))[0];
  if (first) throw new ApprovalError(first);
  if (accountInReview(merchantId)) throw new ApprovalError('A settlement account change is already in progress.');
  const owners = otherOwners(merchantId, actor.userId);
  if (owners.length === 0) throw new ApprovalError('A second owner must approve this change. Invite another owner in Settings first.');
  return transaction(() => {
    const created = at.toISOString();
    const number = accountNumberFor(input);
    const legalName = get<{ legal_name: string }>('SELECT legal_name FROM merchants WHERE id = ?', [merchantId])?.legal_name ?? '';
    const accountId = run(
      `INSERT INTO settlement_accounts (merchant_id, kind, provider, branch, account_name, account_number, status, is_active, requested_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
      [merchantId, input.kind, input.provider, input.kind === 'bank' ? input.branch.trim() : null, legalName.replace(/\.$/, '').toUpperCase(), number, actor.userId, created],
    ).lastId;
    const proof = input.proof as { name: string; size: number };
    run(
      `INSERT INTO merchant_documents (merchant_id, kind, file_name, file_size, status, uploaded_at) VALUES (?, 'bank_letter', ?, ?, 'uploaded', ?)
       ON CONFLICT (merchant_id, kind) DO UPDATE SET file_name = excluded.file_name, file_size = excluded.file_size, status = 'uploaded',
         review_note = NULL, reviewed_by = NULL, reviewed_at = NULL, uploaded_at = excluded.uploaded_at`,
      [merchantId, proof.name, proof.size, created],
    );
    const masked = maskedAccount({ provider: input.provider, account_number: number });
    const summary = `Change settlement account to ${masked}`;
    const requestId = createApproval(
      { merchantId, kind: 'settlement_account', summary, subjectId: accountId, payload: { provider: input.provider, last4: number.slice(-4) }, requester: actor },
      at,
    );
    notify(merchantId, 'warning', 'Settlement account change needs a second owner', {
      body: `${actor.name} asked to send payouts to ${masked}. Another owner must approve it.`,
      link: '/settings?tab=team',
      at: created,
    });
    owners.forEach((o) =>
      sendMessage('email', o.email, `${actor.name} asked to change your settlement account to ${masked}. Sign in and open Settings to approve or decline it.`, {
        subject: 'Approve a settlement account change',
        merchantId,
        at: created,
      }),
    );
    audit(actor.name, 'Requested settlement account change', { merchantId, detail: masked, at: created });
    return requestId;
  });
}

/** A second owner approved: the bank partner now checks the account, and payouts pause. */
export function applyAccountApproval(request: ApprovalRow, approver: Requester, at: Date): void {
  run("UPDATE settlement_accounts SET approved_by = ? WHERE id = ? AND status = 'pending'", [approver.userId, request.subject_id]);
  notify(request.merchant_id, 'info', 'Payouts paused while the bank partner confirms your new account', {
    body: `${approver.name} approved the change. Payouts restart as soon as the bank partner confirms the account.`,
    link: '/settlements',
    at: at.toISOString(),
  });
}

/** Declined or withdrawn: the new account is dropped and payouts carry on to the current one. */
export function dropAccountChange(request: ApprovalRow): void {
  run("UPDATE settlement_accounts SET status = 'rejected' WHERE id = ? AND status = 'pending'", [request.subject_id]);
}

/** The bank partner confirms approved accounts after a short check. Returns how many were confirmed. */
export function confirmAccountChanges(at: Date = now()): number {
  const due = all<SettlementAccountRow & { decided_at: string }>(
    `SELECT a.*, r.decided_at FROM settlement_accounts a
     JOIN approval_requests r ON r.kind = 'settlement_account' AND r.subject_id = a.id AND r.status = 'approved'
     WHERE a.status = 'pending' AND a.approved_by IS NOT NULL AND r.decided_at <= ?`,
    [new Date(at.getTime() - BANK_CONFIRM_MINUTES * MINUTE).toISOString()],
  );
  for (const account of due) {
    const confirmed = new Date(new Date(account.decided_at).getTime() + BANK_CONFIRM_MINUTES * MINUTE).toISOString();
    transaction(() => {
      run("UPDATE settlement_accounts SET status = 'replaced', is_active = 0 WHERE merchant_id = ? AND is_active = 1", [account.merchant_id]);
      run("UPDATE settlement_accounts SET status = 'verified', is_active = 1, verified_at = ? WHERE id = ?", [confirmed, account.id]);
      run("UPDATE merchant_documents SET status = 'accepted', reviewed_at = ? WHERE merchant_id = ? AND kind = 'bank_letter'", [confirmed, account.merchant_id]);
      notify(account.merchant_id, 'success', 'New settlement account confirmed', {
        body: `The bank partner confirmed ${maskedAccount(account)}. Payouts go there from now on.`,
        link: '/settlements',
        at: confirmed,
      });
      alertTeam(account.merchant_id, 'settlements', {
        subject: 'New settlement account confirmed',
        body: `The bank partner confirmed ${maskedAccount(account)}. Your payouts go there from now on.`,
        sms: `New settlement account ${maskedAccount(account)} confirmed. Payouts go there from now on.`,
        at: confirmed,
      });
      audit('Settlement bank partner', 'Confirmed new settlement account', { merchantId: account.merchant_id, detail: maskedAccount(account), at: confirmed });
    });
  }
  return due.length;
}
