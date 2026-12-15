import { beforeAll, describe, expect, it } from 'vitest';
import { all, get, run, scalar } from '../db/core';
import type { ApprovalRow, MembershipRow, Role } from '../db/types';
import { hashPassword, newSalt } from '../lib/crypto';
import { ASANTEWAA, DEVELOPER, FINANCE, OWNER, SECOND_OWNER, SEEDED_AT, openDemoDatabase } from '../test/demoDatabase';
import { decideApproval } from './approvalDecisions';
import { createApproval } from './approvals';
import {
  INVITE_DAYS, acceptInvitation, cancelInvitation, invitationFor, inviteErrors, inviteMember, requestRemoval, requestRoleChange, resendInvitation, teamMembers,
} from './team';
import type { TeamActor } from './team';

beforeAll(() => openDemoDatabase(), 120_000);

type Seeded = { userId: number; name: string; membership: { role: Role; outlet_id: number | null } };
const actor = (a: Seeded, merchantId = ASANTEWAA): TeamActor => ({ userId: a.userId, name: a.name, membership: { role: a.membership.role, merchant_id: merchantId } });
const AKOSUA = actor(OWNER);
const KWABENA = actor(SECOND_OWNER);
const AMA = actor(FINANCE);
const member = (email: string): MembershipRow => get<MembershipRow>('SELECT * FROM memberships WHERE merchant_id = ? AND email = ?', [ASANTEWAA, email])!;
const pending = (summaryLike: string): ApprovalRow => get<ApprovalRow>("SELECT * FROM approval_requests WHERE status = 'pending' AND summary LIKE ?", [summaryLike])!;
const lastEmailTo = (email: string): string => get<{ body: string }>("SELECT body FROM messages WHERE channel = 'email' AND recipient = ? ORDER BY id DESC LIMIT 1", [email])?.body ?? '';
const tokenIn = (body: string): string => /\/join\/([a-z0-9]{24})/.exec(body)?.[1] ?? '';
const later = (minutes: number): Date => new Date(SEEDED_AT.getTime() + minutes * 60_000);
const newcomer = { firstName: 'Efua', lastName: 'Sam', phone: '0244551234', password: 'Fresh&Jollof2026' };

describe('the team list', () => {
  it('is only for people in the business', () => {
    expect(() => teamMembers(ASANTEWAA, { membership: { role: 'owner', merchant_id: 10311 } })).toThrow('not found');
  });

  it('lists active members by role, then people who have not joined yet', () => {
    const team = teamMembers(ASANTEWAA, AKOSUA);
    expect(team.slice(0, 7).map((m) => m.display_name)).toEqual(['Akosua Mensah', 'Kwabena Mensah', 'Ama Kyei', 'Esi Mensah', 'Kojo Badu', 'K. Ofori & Associates', 'Kwesi Owusu']);
    const yaw = team.find((m) => m.display_name === 'Yaw Asante')!;
    expect(yaw.status).toBe('invited');
    expect(yaw.outlet_name).toBe('Kumasi · Adum');
    expect(team.find((m) => m.display_name === 'Kojo Badu')?.pending_summary).toBe('Change role: Kojo Badu to Finance');
  });
});

describe('approving a seeded role change', () => {
  it('needs an owner other than the one who asked', () => {
    const request = pending('Change role: Kojo Badu%');
    expect(() => decideApproval(request.id, ASANTEWAA, 'approve', KWABENA)).toThrow('second owner');
    expect(() => decideApproval(request.id, ASANTEWAA, 'approve', AMA)).toThrow('Only an owner');
  });

  it('applies the new role once approved', () => {
    decideApproval(pending('Change role: Kojo Badu%').id, ASANTEWAA, 'approve', AKOSUA, '', later(1));
    const kojo = member('kojo@asantewaakitchen.com.gh');
    expect(kojo.role).toBe('finance');
    expect(kojo.outlet_id).toBeNull();
    expect(lastEmailTo('kojo@asantewaakitchen.com.gh')).toContain('is now Finance');
  });
});

describe('inviting someone', () => {
  it('checks who can invite and the details', () => {
    const input = { merchantId: ASANTEWAA, name: 'Efua Sam', email: 'efua@asantewaakitchen.com.gh', role: 'outlet_manager' as Role, outletId: null };
    expect(() => inviteMember(input, AMA)).toThrow('Only an owner');
    expect(inviteErrors(input).outlet).toBe('Choose the outlet they manage.');
    expect(inviteErrors({ ...input, email: 'esi@asantewaakitchen.com.gh' }).email).toBe('This person is already on your team.');
    expect(inviteErrors({ ...input, email: 'yaw@asantewaakitchen.com.gh' }).email).toBe('This person has already been invited.');
  });

  it('waits for a second owner, then emails a link that lets the person join', async () => {
    const kumasi = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = ? AND name = 'Kumasi · Adum'", [ASANTEWAA])!.id;
    const { memberId, needsApproval } = inviteMember(
      { merchantId: ASANTEWAA, name: 'Efua Sam', email: 'Efua@AsantewaaKitchen.com.gh', role: 'outlet_manager', outletId: kumasi },
      AKOSUA,
      later(2),
    );
    expect(needsApproval).toBe(true);
    expect(member('efua@asantewaakitchen.com.gh').status).toBe('awaiting_approval');
    expect(lastEmailTo('kwabena@asantewaakitchen.com.gh')).toContain('Invite Efua Sam as Outlet manager (Kumasi · Adum)');

    decideApproval(pending('Invite Efua Sam%').id, ASANTEWAA, 'approve', KWABENA, '', later(3));
    const invitedRow = member('efua@asantewaakitchen.com.gh');
    expect(invitedRow.status).toBe('invited');
    const token = tokenIn(lastEmailTo('efua@asantewaakitchen.com.gh'));
    expect(token).toBe(invitedRow.invite_token);

    expect(invitationFor(token, later(4))).toMatchObject({ businessName: 'Asantewaa Kitchen', roleName: 'Outlet manager (Kumasi · Adum)', hasAccount: false, invitedBy: 'Akosua Mensah' });
    await expect(acceptInvitation(token, { ...newcomer, password: 'short' }, later(5))).rejects.toThrow('four rules');
    const { email } = await acceptInvitation(token, newcomer, later(5));
    expect(email).toBe('efua@asantewaakitchen.com.gh');
    const joined = get<MembershipRow>('SELECT * FROM memberships WHERE id = ?', [memberId])!;
    expect(joined.status).toBe('active');
    expect(joined.display_name).toBe('Efua Sam');
    expect(joined.invite_token).toBeNull();
    expect(get<{ phone: string }>('SELECT phone FROM users WHERE id = ?', [joined.user_id])?.phone).toBe('0244551234');
    await expect(acceptInvitation(token, newcomer, later(6))).rejects.toThrow('not valid');
  });

  it('refuses expired links and lets owners resend or cancel', () => {
    const yaw = member('yaw@asantewaakitchen.com.gh');
    expect(invitationFor(yaw.invite_token!, new Date(SEEDED_AT.getTime() + (INVITE_DAYS + 1) * 86_400_000))).toEqual({ problem: expect.stringContaining('expired') });
    resendInvitation(ASANTEWAA, yaw.id, AKOSUA, later(7));
    const fresh = member('yaw@asantewaakitchen.com.gh');
    expect(fresh.invite_token).not.toBe(yaw.invite_token);
    expect(invitationFor(yaw.invite_token!, later(7))).toEqual({ problem: expect.stringContaining('not valid') });
    expect(tokenIn(lastEmailTo('yaw@asantewaakitchen.com.gh'))).toBe(fresh.invite_token);
    cancelInvitation(ASANTEWAA, yaw.id, AKOSUA, later(8));
    expect(member('yaw@asantewaakitchen.com.gh').status).toBe('removed');
    expect(invitationFor(fresh.invite_token!, later(8))).toHaveProperty('problem');
  });

  it('lets someone who already has a login join with their password', async () => {
    const other = get<{ email: string }>("SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.merchant_id = 10311 AND m.role = 'owner'")!;
    const salt = newSalt();
    run('UPDATE users SET password_hash = ?, password_salt = ? WHERE email = ?', [await hashPassword('Known&Password26', salt), salt, other.email]);
    inviteMember({ merchantId: ASANTEWAA, name: 'Nii Lartey', email: other.email, role: 'accountant', outletId: null }, AKOSUA, later(9));
    decideApproval(pending('Invite Nii Lartey%').id, ASANTEWAA, 'approve', KWABENA, '', later(10));
    const token = member(other.email).invite_token!;
    expect(invitationFor(token, later(11))).toMatchObject({ hasAccount: true });
    await expect(acceptInvitation(token, { ...newcomer, password: 'Wrong&Password26' }, later(11))).rejects.toThrow('does not match');
    await acceptInvitation(token, { firstName: '', lastName: '', phone: '', password: 'Known&Password26' }, later(12));
    expect(member(other.email).status).toBe('active');
  });
});

describe('changing roles and removing people', () => {
  it('keeps owners from changing themselves and stacking requests', () => {
    const akosua = member('akosua@asantewaakitchen.com.gh');
    const kwesi = member('dev@asantewaakitchen.com.gh');
    expect(() => requestRoleChange(ASANTEWAA, akosua.id, { role: 'finance', outletId: null }, AKOSUA)).toThrow('Ask another owner');
    expect(() => requestRoleChange(ASANTEWAA, kwesi.id, { role: 'developer', outletId: null }, AKOSUA)).toThrow('different role');
    expect(() => requestRoleChange(ASANTEWAA, kwesi.id, { role: 'outlet_manager', outletId: null }, AKOSUA)).toThrow('Choose the outlet');
    expect(requestRemoval(ASANTEWAA, kwesi.id, AKOSUA, later(20))).toEqual({ needsApproval: true });
    expect(() => requestRoleChange(ASANTEWAA, kwesi.id, { role: 'accountant', outletId: null }, AKOSUA)).toThrow('already waiting');
  });

  it('removes someone once a second owner agrees, and signs them out', () => {
    run("INSERT INTO sessions (token, user_id, merchant_id, mode, created_at, expires_at) VALUES ('test-dev-session', ?, ?, 'test', ?, ?)", [
      DEVELOPER.userId, ASANTEWAA, later(0).toISOString(), later(600).toISOString(),
    ]);
    decideApproval(pending('Remove Kwesi Owusu%').id, ASANTEWAA, 'approve', KWABENA, '', later(21));
    expect(member('dev@asantewaakitchen.com.gh').status).toBe('removed');
    expect(scalar<number>('SELECT COUNT(*) FROM sessions WHERE user_id = ? AND merchant_id = ?', [DEVELOPER.userId, ASANTEWAA], 0)).toBe(0);
    expect(teamMembers(ASANTEWAA, AKOSUA).some((m) => m.email === 'dev@asantewaakitchen.com.gh')).toBe(false);
  });

  it('applies changes straight away in a business with one owner', () => {
    const owner = get<{ user_id: number; display_name: string }>("SELECT user_id, display_name FROM memberships WHERE merchant_id = 10377 AND role = 'owner'")!;
    const soleOwner: TeamActor = { userId: owner.user_id, name: owner.display_name, membership: { role: 'owner', merchant_id: 10377 } };
    const { needsApproval } = inviteMember({ merchantId: 10377, name: 'Adwoa Boakye', email: 'adwoa@example.com.gh', role: 'finance', outletId: null }, soleOwner, later(30));
    expect(needsApproval).toBe(false);
    expect(get<{ status: string }>("SELECT status FROM memberships WHERE merchant_id = 10377 AND email = 'adwoa@example.com.gh'")?.status).toBe('invited');
    expect(all<{ status: string }>("SELECT status FROM approval_requests WHERE merchant_id = 10377 AND kind = 'invite_member'").map((r) => r.status)).toEqual(['approved']);
  });

  it('records every step in the audit log', () => {
    const actions = all<{ action: string }>('SELECT action FROM audit_log WHERE merchant_id = ?', [ASANTEWAA]).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['Approved: Change role: Kojo Badu to Finance', 'Joined the team', 'Resent an invitation', 'Cancelled an invitation']));
  });
});

describe('requests from people who are no longer owners', () => {
  it('can be declined but not approved', () => {
    const esi = member('esi@asantewaakitchen.com.gh');
    const id = createApproval(
      { merchantId: ASANTEWAA, kind: 'change_role', summary: 'Change role: Esi Mensah to Finance', subjectId: esi.id, payload: { role: 'finance', outlet_id: null }, requester: { userId: esi.user_id!, name: 'Esi Mensah' } },
      later(40),
    );
    expect(() => decideApproval(id, ASANTEWAA, 'approve', AKOSUA, '', later(41))).toThrow('no longer an owner');
    expect(decideApproval(id, ASANTEWAA, 'decline', AKOSUA, '', later(41)).status).toBe('declined');
  });

  it('are withdrawn when an owner is removed', () => {
    const efua = member('efua@asantewaakitchen.com.gh');
    run("UPDATE memberships SET role = 'owner' WHERE id = ?", [efua.id]);
    const efuaActor: TeamActor = { userId: efua.user_id!, name: 'Efua Sam', membership: { role: 'owner', merchant_id: ASANTEWAA } };
    const ama = member('finance@asantewaakitchen.com.gh');
    requestRoleChange(ASANTEWAA, ama.id, { role: 'accountant', outletId: null }, efuaActor, later(42));
    requestRemoval(ASANTEWAA, efua.id, AKOSUA, later(43));
    decideApproval(pending('Remove Efua Sam%').id, ASANTEWAA, 'approve', KWABENA, '', later(44));
    expect(get<{ status: string }>("SELECT status FROM approval_requests WHERE summary = 'Change role: Ama Kyei to Accountant'")?.status).toBe('cancelled');
    expect(member('finance@asantewaakitchen.com.gh').role).toBe('finance');
  });
});

describe('staff accounts', () => {
  it('cannot join a business from an invitation', async () => {
    const staff = get<{ email: string }>("SELECT email FROM users WHERE kind = 'staff' LIMIT 1")!;
    inviteMember({ merchantId: ASANTEWAA, name: 'Ops Person', email: staff.email, role: 'accountant', outletId: null }, AKOSUA, later(50));
    decideApproval(pending('Invite Ops Person%').id, ASANTEWAA, 'approve', KWABENA, '', later(51));
    await expect(acceptInvitation(member(staff.email).invite_token!, { firstName: '', lastName: '', phone: '', password: 'Anything&2026x' }, later(52))).rejects.toThrow('staff account');
  });
});

