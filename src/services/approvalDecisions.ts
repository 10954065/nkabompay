import { get, transaction } from '../db/core';
import type { ApprovalKind, ApprovalRow } from '../db/types';
import { now } from '../lib/clock';
import { applyAccountApproval, dropAccountChange } from './accountChange';
import { applyLiveRoll, dropLiveRoll } from './apiKeys';
import { ApprovalError, approvalById, closeRequest, decisionBlocker } from './approvals';
import type { Approver, Requester } from './approvals';
import { audit, sendMessage } from './notify';
import { applyRemoval, applyRoleChange, approveInvite, dropInvite, dropTeamChange } from './team';

/** Applies a second owner's decision on a request, using the code for its kind. */

interface Handler {
  approve: (request: ApprovalRow, approver: Requester, at: Date) => void;
  drop: (request: ApprovalRow) => void;
}

const HANDLERS: Record<ApprovalKind, Handler> = {
  settlement_account: { approve: applyAccountApproval, drop: dropAccountChange },
  invite_member: { approve: approveInvite, drop: dropInvite },
  change_role: { approve: applyRoleChange, drop: dropTeamChange },
  remove_member: { approve: applyRemoval, drop: dropTeamChange },
  roll_live_keys: { approve: applyLiveRoll, drop: dropLiveRoll },
};

function handlerFor(kind: ApprovalKind): Handler {
  return HANDLERS[kind];
}

const NOTE_MAX = 280;

function tellRequester(request: ApprovalRow, text: string, at: Date): void {
  const email = get<{ email: string }>('SELECT email FROM users WHERE id = ?', [request.requested_by])?.email;
  if (email) sendMessage('email', email, text, { subject: request.summary, merchantId: request.merchant_id, at: at.toISOString() });
}

export function decideApproval(id: number, merchantId: number, decision: 'approve' | 'decline', approver: Approver, note = '', at: Date = now()): ApprovalRow {
  const trimmed = note.trim().slice(0, NOTE_MAX);
  return transaction(() => {
    const request = approvalById(id, merchantId);
    if (!request) throw new ApprovalError('That request was not found.');
    const blocker = decisionBlocker(request, approver, decision);
    if (blocker) throw new ApprovalError(blocker);
    const handler = handlerFor(request.kind);
    closeRequest(id, decision === 'approve' ? 'approved' : 'declined', approver, trimmed || null, at);
    if (decision === 'approve') handler.approve(request, approver, at);
    else handler.drop(request);
    const verb = decision === 'approve' ? 'approved' : 'declined';
    audit(approver.name, `${decision === 'approve' ? 'Approved' : 'Declined'}: ${request.summary}`, { merchantId, at: at.toISOString() });
    tellRequester(request, `${approver.name} ${verb} your request: ${request.summary}.${trimmed ? ` Note: ${trimmed}` : ''}`, at);
    return approvalById(id, merchantId) as ApprovalRow;
  });
}

/** The person who asked can withdraw a request before anyone decides it. */
export function cancelApproval(id: number, merchantId: number, actor: Requester, at: Date = now()): void {
  transaction(() => {
    const request = approvalById(id, merchantId);
    if (!request || request.status !== 'pending') throw new ApprovalError('This request has already been decided.');
    if (request.requested_by !== actor.userId) throw new ApprovalError('Only the person who asked can withdraw this request.');
    closeRequest(id, 'cancelled', actor, null, at);
    handlerFor(request.kind).drop(request);
    audit(actor.name, `Withdrew: ${request.summary}`, { merchantId, at: at.toISOString() });
  });
}
