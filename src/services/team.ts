import { all, get, run, scalar, transaction } from '../db/core';
import type { ApprovalKind, ApprovalRow, MembershipRow, Role } from '../db/types';
import { now } from '../lib/clock';
import { hashPassword, newSalt, randomString, verifyPassword } from '../lib/crypto';
import { DAY } from '../lib/dates';
import { canAsk, closeRequest, createApproval, payloadOf } from './approvals';
import type { Requester } from './approvals';
import { isValidEmail, passwordRules } from './auth';
import { absoluteUrl } from './links';
import { audit, notify, sendMessage } from './notify';
import { ROLE_LABEL } from './permissions';
import { isValidGhanaMobile, normalisePhone } from './payments';

/**
 * Team members and their roles (Settings, Team & roles). Inviting, changing a
 * role and removing someone need a second owner when the business has one.
 */

export const INVITE_DAYS = 7;
export const ROLES: readonly Role[] = ['owner', 'finance', 'outlet_manager', 'accountant', 'developer'];
const TOKEN_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export class TeamError extends Error {}

export interface TeamActor extends Requester {
  membership: Pick<MembershipRow, 'role' | 'merchant_id'> | null;
}

export interface TeamMember {
  id: number;
  user_id: number | null;
  display_name: string;
  email: string;
  role: Role;
  outlet_id: number | null;
  outlet_name: string | null;
  status: MembershipRow['status'];
  last_active_at: string | null;
  invite_expires_at: string | null;
  pending_id: number | null;
  pending_summary: string | null;
}

/** "Outlet manager (Osu)", "Accountant". */
export function roleName(role: Role, outletName: string | null = null): string {
  return role === 'outlet_manager' && outletName ? `${ROLE_LABEL[role]} (${outletName})` : ROLE_LABEL[role];
}

/** Everyone in the business sees who else is on the team. */
export function teamMembers(merchantId: number, viewer: Pick<TeamActor, 'membership'>): TeamMember[] {
  if (viewer.membership?.merchant_id !== merchantId) throw new TeamError('That business was not found.');
  return all<TeamMember>(
    `SELECT m.id, m.user_id, m.display_name, m.email, m.role, m.outlet_id, o.name AS outlet_name, m.status, m.last_active_at, m.invite_expires_at,
       p.id AS pending_id, p.summary AS pending_summary
     FROM memberships m
     LEFT JOIN outlets o ON o.id = m.outlet_id
     LEFT JOIN approval_requests p ON p.id = (
       SELECT a.id FROM approval_requests a
       WHERE a.merchant_id = m.merchant_id AND a.subject_id = m.id AND a.status = 'pending' AND a.kind IN ('invite_member', 'change_role', 'remove_member')
       ORDER BY a.id LIMIT 1)
     WHERE m.merchant_id = ? AND m.status <> 'removed'
     ORDER BY CASE m.status WHEN 'active' THEN 0 ELSE 1 END,
       CASE m.role WHEN 'owner' THEN 0 WHEN 'finance' THEN 1 WHEN 'outlet_manager' THEN 2 WHEN 'accountant' THEN 3 ELSE 4 END, m.id`,
    [merchantId],
  );
}

function isOwner(actor: TeamActor, merchantId: number): boolean {
  return actor.membership?.merchant_id === merchantId && actor.membership.role === 'owner';
}

function requireOwner(actor: TeamActor, merchantId: number, action: string): void {
  if (!isOwner(actor, merchantId)) throw new TeamError(`Only an owner can ${action}.`);
}

function otherOwners(merchantId: number, userId: number): { user_id: number; email: string }[] {
  return all<{ user_id: number; email: string }>(
    "SELECT user_id, email FROM memberships WHERE merchant_id = ? AND role = 'owner' AND status = 'active' AND user_id IS NOT NULL AND user_id <> ?",
    [merchantId, userId],
  );
}

function activeOwners(merchantId: number): number {
  return scalar<number>("SELECT COUNT(*) FROM memberships WHERE merchant_id = ? AND role = 'owner' AND status = 'active'", [merchantId], 0);
}

function memberById(merchantId: number, memberId: number): (MembershipRow & { outlet_name: string | null }) | undefined {
  return get<MembershipRow & { outlet_name: string | null }>(
    'SELECT m.*, o.name AS outlet_name FROM memberships m LEFT JOIN outlets o ON o.id = m.outlet_id WHERE m.id = ? AND m.merchant_id = ?',
    [memberId, merchantId],
  );
}

function outletName(merchantId: number, outletId: number | null): string | null {
  if (outletId === null) return null;
  return get<{ name: string }>("SELECT name FROM outlets WHERE id = ? AND merchant_id = ? AND status <> 'closed'", [outletId, merchantId])?.name ?? null;
}

function tradingName(merchantId: number): string {
  return get<{ trading_name: string }>('SELECT trading_name FROM merchants WHERE id = ?', [merchantId])?.trading_name ?? 'your business';
}

function pendingAbout(merchantId: number, memberId: number): ApprovalRow | undefined {
  return get<ApprovalRow>(
    `SELECT * FROM approval_requests WHERE merchant_id = ? AND subject_id = ? AND status = 'pending' AND kind IN ('invite_member', 'change_role', 'remove_member')`,
    [merchantId, memberId],
  );
}

/** Tells the other owners a team change is waiting for them. */
function askOwners(merchantId: number, owners: { email: string }[], actor: Requester, summary: string, at: string): void {
  notify(merchantId, 'warning', 'A team change needs a second owner', { body: `${actor.name} asked: ${summary}.`, link: '/settings?tab=team', at });
  owners.forEach((o) =>
    sendMessage('email', o.email, `${actor.name} asked: ${summary}. Sign in and open Settings, Team & roles to approve or decline it.`, {
      subject: 'Approve a team change',
      merchantId,
      at,
    }),
  );
}

/** Records a request for another owner, or applies it straight away when there is no other owner. */
function requestOrApply(
  merchantId: number,
  kind: ApprovalKind,
  memberId: number,
  summary: string,
  payload: Record<string, string | number | null>,
  actor: TeamActor,
  at: Date,
  apply: (request: ApprovalRow) => void,
): { needsApproval: boolean } {
  const owners = otherOwners(merchantId, actor.userId);
  const id = createApproval({ merchantId, kind, summary, subjectId: memberId, payload, requester: actor }, at);
  audit(actor.name, owners.length ? `Asked for approval: ${summary}` : summary, { merchantId, at: at.toISOString() });
  if (owners.length === 0) {
    // A business with one owner cannot get a second approval; the owner's own request stands.
    closeRequest(id, 'approved', actor, 'Applied straight away: the business has one owner.', at);
    apply(get<ApprovalRow>('SELECT * FROM approval_requests WHERE id = ?', [id]) as ApprovalRow);
    return { needsApproval: false };
  }
  askOwners(merchantId, owners, actor, summary, at.toISOString());
  return { needsApproval: true };
}

/* ------------------------------------------------------------------------ */
/* Inviting                                                                  */
/* ------------------------------------------------------------------------ */

export interface InviteInput {
  merchantId: number;
  name: string;
  email: string;
  role: Role;
  outletId: number | null;
}

export function inviteErrors(input: InviteInput): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = input.name.trim();
  if (name.length < 2) errors.name = 'Enter their full name.';
  else if (name.length > 60) errors.name = 'Keep the name under 60 characters.';
  if (!isValidEmail(input.email)) errors.email = 'Enter an email address like name@business.com.gh.';
  else {
    const existing = get<{ status: string }>("SELECT status FROM memberships WHERE merchant_id = ? AND email = ? AND status <> 'removed'", [
      input.merchantId,
      input.email.trim().toLowerCase(),
    ]);
    if (existing) errors.email = existing.status === 'active' ? 'This person is already on your team.' : 'This person has already been invited.';
  }
  if (!ROLES.includes(input.role)) errors.role = 'Choose a role.';
  if (input.role === 'outlet_manager' && !outletName(input.merchantId, input.outletId)) errors.outlet = 'Choose the outlet they manage.';
  return errors;
}

/** Emails an invitation link that works for INVITE_DAYS. */
function sendInvitation(memberId: number, invitedBy: Requester, at: Date): void {
  const m = get<MembershipRow & { outlet_name: string | null }>('SELECT m.*, o.name AS outlet_name FROM memberships m LEFT JOIN outlets o ON o.id = m.outlet_id WHERE m.id = ?', [memberId]);
  if (!m) throw new TeamError('That invitation was not found.');
  const token = randomString(24, TOKEN_ALPHABET);
  const expires = new Date(at.getTime() + INVITE_DAYS * DAY).toISOString();
  run("UPDATE memberships SET status = 'invited', invite_token = ?, invite_expires_at = ?, invited_by = ? WHERE id = ?", [token, expires, invitedBy.userId, memberId]);
  const business = tradingName(m.merchant_id);
  sendMessage(
    'email',
    m.email,
    `Hello ${m.display_name.split(' ')[0]}, ${invitedBy.name} invited you to join ${business} on NkabomPay as ${roleName(m.role, m.outlet_name)}. ` +
      `Accept the invitation here: ${absoluteUrl(`/join/${token}`)} The link works for ${INVITE_DAYS} days.`,
    { subject: `Join ${business} on NkabomPay`, merchantId: m.merchant_id, at: at.toISOString() },
  );
}

/** Adds someone to the team. They get an invitation email once a second owner approves. */
export function inviteMember(input: InviteInput, actor: TeamActor, at: Date = now()): { memberId: number; needsApproval: boolean } {
  requireOwner(actor, input.merchantId, 'invite people');
  const first = Object.values(inviteErrors(input))[0];
  if (first) throw new TeamError(first);
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const outletId = input.role === 'outlet_manager' ? input.outletId : null;
  const when = at.toISOString();
  return transaction(() => {
    // Someone removed earlier keeps their row (emails are unique per business), so invite them again on it.
    const removed = get<{ id: number }>("SELECT id FROM memberships WHERE merchant_id = ? AND email = ? AND status = 'removed'", [input.merchantId, email]);
    let memberId: number;
    if (removed) {
      run(
        `UPDATE memberships SET display_name = ?, role = ?, outlet_id = ?, status = 'awaiting_approval', user_id = NULL, invited_by = ?, approved_by = NULL,
           invite_token = NULL, invite_expires_at = NULL, created_at = ?, last_active_at = NULL WHERE id = ?`,
        [name, input.role, outletId, actor.userId, when, removed.id],
      );
      memberId = removed.id;
    } else {
      memberId = run(
        "INSERT INTO memberships (merchant_id, display_name, email, role, outlet_id, status, invited_by, created_at) VALUES (?, ?, ?, ?, ?, 'awaiting_approval', ?, ?)",
        [input.merchantId, name, email, input.role, outletId, actor.userId, when],
      ).lastId;
    }
    const summary = `Invite ${name} as ${roleName(input.role, outletName(input.merchantId, outletId))}`;
    const { needsApproval } = requestOrApply(input.merchantId, 'invite_member', memberId, summary, { role: input.role, outlet_id: outletId }, actor, at, (request) =>
      approveInvite(request, actor, at),
    );
    return { memberId, needsApproval };
  });
}

/** A second owner approved the invitation: email it. */
export function approveInvite(request: ApprovalRow, approver: Requester, at: Date): void {
  const m = get<{ status: string }>('SELECT status FROM memberships WHERE id = ?', [request.subject_id]);
  if (m?.status !== 'awaiting_approval') throw new TeamError('This invitation was already cancelled.');
  run('UPDATE memberships SET approved_by = ? WHERE id = ?', [approver.userId, request.subject_id]);
  sendInvitation(request.subject_id, { userId: request.requested_by, name: request.requested_by_name }, at);
}

/** Declined or withdrawn: the person is not invited. */
export function dropInvite(request: ApprovalRow): void {
  run("UPDATE memberships SET status = 'removed' WHERE id = ? AND status = 'awaiting_approval'", [request.subject_id]);
}

export function resendInvitation(merchantId: number, memberId: number, actor: TeamActor, at: Date = now()): void {
  requireOwner(actor, merchantId, 'resend invitations');
  const m = memberById(merchantId, memberId);
  if (m?.status !== 'invited') throw new TeamError('Only a sent invitation can be sent again.');
  transaction(() => {
    sendInvitation(memberId, actor, at);
    audit(actor.name, 'Resent an invitation', { merchantId, detail: m.display_name, at: at.toISOString() });
  });
}

export function cancelInvitation(merchantId: number, memberId: number, actor: TeamActor, at: Date = now()): void {
  requireOwner(actor, merchantId, 'cancel invitations');
  const m = memberById(merchantId, memberId);
  if (!m || (m.status !== 'invited' && m.status !== 'awaiting_approval')) throw new TeamError('That invitation was not found.');
  transaction(() => {
    run("UPDATE memberships SET status = 'removed', invite_token = NULL, invite_expires_at = NULL WHERE id = ?", [memberId]);
    const pending = pendingAbout(merchantId, memberId);
    if (pending) closeRequest(pending.id, 'cancelled', actor, 'Invitation cancelled', at);
    audit(actor.name, 'Cancelled an invitation', { merchantId, detail: m.display_name, at: at.toISOString() });
  });
}

/* ------------------------------------------------------------------------ */
/* Changing a role and removing someone                                     */
/* ------------------------------------------------------------------------ */

function activeMember(merchantId: number, memberId: number, actor: TeamActor, ownAction: string): MembershipRow & { outlet_name: string | null } {
  const m = memberById(merchantId, memberId);
  if (!m || m.status !== 'active') throw new TeamError('That person is not on your team.');
  if (m.user_id === actor.userId) throw new TeamError(`Ask another owner to ${ownAction}.`);
  if (pendingAbout(merchantId, memberId)) throw new TeamError(`A change for ${m.display_name} is already waiting for approval.`);
  return m;
}

export interface RoleChange {
  role: Role;
  outletId: number | null;
}

export function roleChangeErrors(merchantId: number, change: RoleChange): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!ROLES.includes(change.role)) errors.role = 'Choose a role.';
  if (change.role === 'outlet_manager' && !outletName(merchantId, change.outletId)) errors.outlet = 'Choose the outlet they manage.';
  return errors;
}

export function requestRoleChange(merchantId: number, memberId: number, change: RoleChange, actor: TeamActor, at: Date = now()): { needsApproval: boolean } {
  requireOwner(actor, merchantId, 'change roles');
  const m = activeMember(merchantId, memberId, actor, 'change your own role');
  const first = Object.values(roleChangeErrors(merchantId, change))[0];
  if (first) throw new TeamError(first);
  const outletId = change.role === 'outlet_manager' ? change.outletId : null;
  if (m.role === change.role && m.outlet_id === outletId) throw new TeamError('Choose a different role or outlet.');
  const summary = `Change role: ${m.display_name} to ${roleName(change.role, outletName(merchantId, outletId))}`;
  return transaction(() =>
    requestOrApply(merchantId, 'change_role', memberId, summary, { role: change.role, outlet_id: outletId }, actor, at, (request) => applyRoleChange(request, actor, at)),
  );
}

/** Applies an approved role change. It takes effect on the person's next screen. */
export function applyRoleChange(request: ApprovalRow, approver: Requester, at: Date): void {
  const payload = payloadOf(request);
  const role = payload.role as Role;
  const outletId = typeof payload.outlet_id === 'number' ? payload.outlet_id : null;
  const m = memberById(request.merchant_id, request.subject_id);
  if (!m || m.status !== 'active') throw new TeamError('That person is no longer on the team.');
  if (!ROLES.includes(role)) throw new TeamError('That role is not valid.');
  if (m.role === 'owner' && role !== 'owner' && activeOwners(request.merchant_id) <= 1) throw new TeamError('Every business needs at least one owner.');
  run('UPDATE memberships SET role = ?, outlet_id = ?, approved_by = ? WHERE id = ?', [role, outletId, approver.userId, m.id]);
  withdrawRequestsBy(request.merchant_id, m, at, role);
  const label = roleName(role, outletName(request.merchant_id, outletId));
  notify(request.merchant_id, 'info', `${m.display_name} is now ${label}`, { link: '/settings?tab=team', at: at.toISOString() });
  sendMessage('email', m.email, `Your role at ${tradingName(request.merchant_id)} on NkabomPay is now ${label}.`, {
    subject: 'Your NkabomPay role changed',
    merchantId: request.merchant_id,
    at: at.toISOString(),
  });
}

export function requestRemoval(merchantId: number, memberId: number, actor: TeamActor, at: Date = now()): { needsApproval: boolean } {
  requireOwner(actor, merchantId, 'remove people');
  const m = activeMember(merchantId, memberId, actor, 'remove you');
  const summary = `Remove ${m.display_name} from the team`;
  return transaction(() => requestOrApply(merchantId, 'remove_member', memberId, summary, {}, actor, at, (request) => applyRemoval(request, actor, at)));
}

/** Applies an approved removal: access ends at once and the person is signed out of this business. */
export function applyRemoval(request: ApprovalRow, _approver: Requester, at: Date): void {
  const m = memberById(request.merchant_id, request.subject_id);
  if (!m || m.status !== 'active') throw new TeamError('That person is no longer on the team.');
  if (m.role === 'owner' && activeOwners(request.merchant_id) <= 1) throw new TeamError('Every business needs at least one owner.');
  run("UPDATE memberships SET status = 'removed', invite_token = NULL, invite_expires_at = NULL WHERE id = ?", [m.id]);
  if (m.user_id) run('DELETE FROM sessions WHERE user_id = ? AND merchant_id = ?', [m.user_id, request.merchant_id]);
  withdrawRequestsBy(request.merchant_id, m, at, null);
  notify(request.merchant_id, 'info', `${m.display_name} was removed from the team`, { link: '/settings?tab=team', at: at.toISOString() });
  sendMessage('email', m.email, `Your access to ${tradingName(request.merchant_id)} on NkabomPay has ended. Contact the business owner if this is a mistake.`, {
    subject: 'Your NkabomPay access has ended',
    merchantId: request.merchant_id,
    at: at.toISOString(),
  });
}

/**
 * Requests someone can no longer make are withdrawn when their role changes or
 * they leave: a former owner's team changes, a former developer's key roll.
 */
function withdrawRequestsBy(merchantId: number, m: Pick<MembershipRow, 'user_id' | 'display_name'>, at: Date, newRole: Role | null): void {
  if (!m.user_id) return;
  const open = all<ApprovalRow>("SELECT * FROM approval_requests WHERE merchant_id = ? AND requested_by = ? AND status = 'pending'", [merchantId, m.user_id]);
  open
    .filter((r) => !canAsk(r.kind, newRole))
    .forEach((r) => {
      const note = newRole ? 'Withdrawn: the person who asked has a new role.' : 'Withdrawn: the person who asked left the team.';
      closeRequest(r.id, 'cancelled', { userId: m.user_id as number, name: m.display_name }, note, at);
      if (r.kind === 'invite_member') dropInvite(r);
      if (r.kind === 'settlement_account') run("UPDATE settlement_accounts SET status = 'rejected' WHERE id = ? AND status = 'pending'", [r.subject_id]);
    });
}

/** A declined change or removal leaves the person as they were. */
export function dropTeamChange(): void {
  // Nothing was changed while the request waited.
}

/* ------------------------------------------------------------------------ */
/* Joining from an invitation                                               */
/* ------------------------------------------------------------------------ */

export interface Invitation {
  memberId: number;
  merchantId: number;
  businessName: string;
  role: Role;
  roleName: string;
  email: string;
  displayName: string;
  invitedBy: string | null;
  expiresAt: string;
  hasAccount: boolean;
}

const INVALID_LINK = 'This invitation link is not valid any more. Ask the person who invited you to send a new one.';

export function invitationFor(token: string, at: Date = now()): Invitation | { problem: string } {
  if (!/^[a-z0-9]{24}$/.test(token)) return { problem: INVALID_LINK };
  const m = get<MembershipRow & { outlet_name: string | null; trading_name: string; inviter: string | null }>(
    `SELECT m.*, o.name AS outlet_name, b.trading_name, (u.first_name || ' ' || u.last_name) AS inviter
     FROM memberships m JOIN merchants b ON b.id = m.merchant_id LEFT JOIN outlets o ON o.id = m.outlet_id LEFT JOIN users u ON u.id = m.invited_by
     WHERE m.invite_token = ?`,
    [token],
  );
  if (!m || m.status !== 'invited' || !m.invite_expires_at) return { problem: INVALID_LINK };
  if (new Date(m.invite_expires_at) < at) return { problem: 'This invitation has expired. Ask the person who invited you to send a new one.' };
  return {
    memberId: m.id,
    merchantId: m.merchant_id,
    businessName: m.trading_name,
    role: m.role,
    roleName: roleName(m.role, m.outlet_name),
    email: m.email,
    displayName: m.display_name,
    invitedBy: m.inviter,
    expiresAt: m.invite_expires_at,
    hasAccount: Boolean(get('SELECT 1 FROM users WHERE email = ?', [m.email])),
  };
}

export interface JoinInput {
  firstName: string;
  lastName: string;
  phone: string;
  password: string;
}

export function joinErrors(input: JoinInput, hasAccount: boolean): Record<string, string> {
  const errors: Record<string, string> = {};
  if (hasAccount) {
    if (!input.password) errors.password = 'Enter the password for your NkabomPay account.';
    return errors;
  }
  if (!input.firstName.trim()) errors.firstName = 'Enter your first name.';
  if (!input.lastName.trim()) errors.lastName = 'Enter your last name.';
  if (!isValidGhanaMobile(input.phone)) errors.phone = 'Enter a Ghana mobile number, like 024 412 7781. Sign-in codes go here.';
  if (passwordRules(input.password).some((r) => !r.met)) errors.password = 'Your password needs to meet all four rules.';
  return errors;
}

/** Accepts an invitation: creates the login (or checks the existing one) and opens access. Returns the email to sign in with. */
export async function acceptInvitation(token: string, input: JoinInput, at: Date = now()): Promise<{ email: string }> {
  const invitation = invitationFor(token, at);
  if ('problem' in invitation) throw new TeamError(invitation.problem);
  const first = Object.values(joinErrors(input, invitation.hasAccount))[0];
  if (first) throw new TeamError(first);
  const existing = get<{ id: number; kind: string; password_hash: string; password_salt: string; first_name: string; last_name: string }>(
    'SELECT id, kind, password_hash, password_salt, first_name, last_name FROM users WHERE email = ?',
    [invitation.email],
  );
  if (existing?.kind === 'staff') throw new TeamError('This email belongs to an NkabomPay staff account, which cannot join a business.');
  if (existing && !(await verifyPassword(input.password, existing.password_salt, existing.password_hash))) {
    throw new TeamError('That password does not match your NkabomPay account.');
  }
  const salt = existing ? '' : newSalt();
  const hash = existing ? '' : await hashPassword(input.password, salt);
  const when = at.toISOString();
  return transaction(() => {
    const still = get<{ status: string; invite_token: string | null }>('SELECT status, invite_token FROM memberships WHERE id = ?', [invitation.memberId]);
    if (still?.status !== 'invited' || still.invite_token !== token) throw new TeamError(INVALID_LINK);
    const name = existing ? `${existing.first_name} ${existing.last_name}` : `${input.firstName.trim()} ${input.lastName.trim()}`;
    const userId =
      existing?.id ??
      run(
        `INSERT INTO users (email, password_hash, password_salt, first_name, last_name, phone, kind, email_verified_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'merchant', ?, ?)`,
        [invitation.email, hash, salt, input.firstName.trim(), input.lastName.trim(), normalisePhone(input.phone), when, when],
      ).lastId;
    run("UPDATE memberships SET user_id = ?, display_name = ?, status = 'active', invite_token = NULL, invite_expires_at = NULL WHERE id = ?", [userId, name, invitation.memberId]);
    notify(invitation.merchantId, 'success', `${name} joined your team`, { body: `As ${invitation.roleName}.`, link: '/settings?tab=team', at: when });
    audit(name, 'Joined the team', { merchantId: invitation.merchantId, detail: invitation.roleName, at: when });
    return { email: invitation.email };
  });
}
