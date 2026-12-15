import { all, get, run } from '../db/core';
import type { ApprovalKind, ApprovalRow, MembershipRow, Role } from '../db/types';
import { now } from '../lib/clock';

/**
 * Two-owner approvals. A sensitive change (settlement account, team members,
 * rolling live API keys) is recorded as a request; a different owner of the
 * same business approves or declines it. The code that applies each kind lives
 * in approvalDecisions.ts.
 */

export class ApprovalError extends Error {}

/** Who may ask for each kind of change. A request stays valid only while its asker still has one of these roles. */
export const ASKER_ROLES: Record<ApprovalKind, readonly Role[]> = {
  settlement_account: ['owner'],
  invite_member: ['owner'],
  change_role: ['owner'],
  remove_member: ['owner'],
  roll_live_keys: ['owner', 'developer'],
};

/** Whether someone with this role (or no longer on the team) can keep a request of this kind open. */
export function canAsk(kind: ApprovalKind, role: Role | null): boolean {
  return role !== null && ASKER_ROLES[kind].includes(role);
}

export interface Requester {
  userId: number;
  name: string;
}

export interface Approver extends Requester {
  membership: Pick<MembershipRow, 'role' | 'merchant_id'> | null;
}

export interface NewApproval {
  merchantId: number;
  kind: ApprovalKind;
  summary: string;
  subjectId: number;
  payload?: Record<string, string | number | null>;
  requester: Requester;
}

export function createApproval(input: NewApproval, at: Date = now()): number {
  return run(
    `INSERT INTO approval_requests (merchant_id, kind, summary, subject_id, payload, requested_by, requested_by_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.merchantId, input.kind, input.summary, input.subjectId, JSON.stringify(input.payload ?? {}), input.requester.userId, input.requester.name, at.toISOString()],
  ).lastId;
}

export function approvalById(id: number, merchantId: number): ApprovalRow | undefined {
  return get<ApprovalRow>('SELECT * FROM approval_requests WHERE id = ? AND merchant_id = ?', [id, merchantId]);
}

export function pendingRequests(merchantId: number, kind: ApprovalKind | null = null): ApprovalRow[] {
  return all<ApprovalRow>(
    "SELECT * FROM approval_requests WHERE merchant_id = ? AND status = 'pending' AND (? IS NULL OR kind = ?) ORDER BY created_at",
    [merchantId, kind, kind],
  );
}

/** The pending request about one subject, such as a settlement account or a membership. */
export function pendingFor(merchantId: number, kind: ApprovalKind, subjectId: number): ApprovalRow | undefined {
  return get<ApprovalRow>("SELECT * FROM approval_requests WHERE merchant_id = ? AND kind = ? AND subject_id = ? AND status = 'pending'", [merchantId, kind, subjectId]);
}

/** The owners who can approve, by name. */
export function ownerNames(merchantId: number): string[] {
  return all<{ display_name: string }>(
    "SELECT display_name FROM memberships WHERE merchant_id = ? AND role = 'owner' AND status = 'active' ORDER BY id",
    [merchantId],
  ).map((m) => m.display_name);
}

/** Why this person may not decide the request, or null when they may. */
export function decisionBlocker(
  request: Pick<ApprovalRow, 'merchant_id' | 'requested_by' | 'status' | 'kind'>,
  approver: Approver,
  decision: 'approve' | 'decline' = 'approve',
): string | null {
  if (request.status !== 'pending') return 'This request has already been decided.';
  if (!approver.membership || approver.membership.merchant_id !== request.merchant_id || approver.membership.role !== 'owner') {
    return 'Only an owner of the business can approve this.';
  }
  if (approver.userId === request.requested_by) return 'A second owner must approve a change you asked for.';
  if (decision === 'decline') return null;
  const asker = get<{ role: Role }>("SELECT role FROM memberships WHERE merchant_id = ? AND user_id = ? AND status = 'active'", [request.merchant_id, request.requested_by]);
  if (!canAsk(request.kind, asker?.role ?? null)) {
    const was = ASKER_ROLES[request.kind].length === 1 ? 'an owner' : 'allowed to ask for this';
    return `The person who asked is no longer ${was}, so this cannot be approved. Decline it instead.`;
  }
  return null;
}

export function payloadOf(request: Pick<ApprovalRow, 'payload'>): Record<string, string | number | null> {
  try {
    const parsed: unknown = JSON.parse(request.payload);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string | number | null>) : {};
  } catch {
    return {};
  }
}

export function closeRequest(id: number, status: 'approved' | 'declined' | 'cancelled', by: Requester, note: string | null, at: Date): void {
  run("UPDATE approval_requests SET status = ?, decided_by = ?, decided_by_name = ?, decision_note = ?, decided_at = ? WHERE id = ? AND status = 'pending'", [
    status,
    by.userId,
    by.name,
    note,
    at.toISOString(),
    id,
  ]);
}
