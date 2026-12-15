import { all, get } from '../db/core';

/** NkabomPay employees using the operations console. Every action they take is written to the audit log. */

export class StaffError extends Error {}

export interface StaffActor {
  userId: number;
  name: string;
  team: string;
}

export interface StaffMember extends StaffActor {
  title: string;
}

interface StaffRow {
  id: number;
  first_name: string;
  last_name: string;
  staff_team: string | null;
  staff_title: string | null;
}

function toMember(u: StaffRow): StaffMember {
  return { userId: u.id, name: `${u.first_name} ${u.last_name}`, team: u.staff_team ?? 'NkabomPay', title: u.staff_title ?? '' };
}

/** The staff member behind a user id, read from the database each time; null for anyone else. */
export function staffById(userId: number): StaffMember | null {
  const u = get<StaffRow>("SELECT id, first_name, last_name, staff_team, staff_title FROM users WHERE id = ? AND kind = 'staff'", [userId]);
  return u ? toMember(u) : null;
}

export function requireStaff(actor: Pick<StaffActor, 'userId'>): StaffMember {
  const staff = staffById(actor.userId);
  if (!staff) throw new StaffError('Only NkabomPay staff can use the operations console.');
  return staff;
}

export function staffMembers(actor: Pick<StaffActor, 'userId'>): StaffMember[] {
  requireStaff(actor);
  return all<StaffRow>("SELECT id, first_name, last_name, staff_team, staff_title FROM users WHERE kind = 'staff' ORDER BY first_name").map(toMember);
}

export interface OpsAction {
  id: number;
  actor: string;
  team: string | null;
  action: string;
  business: string | null;
  created_at: string;
}

/** The latest actions by NkabomPay staff and automatic checks, newest first. */
export function recentOpsActions(actor: Pick<StaffActor, 'userId'>, limit: number): OpsAction[] {
  requireStaff(actor);
  return all<OpsAction>(
    `SELECT a.id, a.actor, u.staff_team AS team, a.action, m.trading_name AS business, a.created_at
     FROM audit_log a
     LEFT JOIN users u ON u.kind = 'staff' AND u.first_name || ' ' || u.last_name = a.actor
     LEFT JOIN merchants m ON m.id = a.merchant_id
     WHERE (u.id IS NOT NULL OR a.actor LIKE 'NkabomPay%' OR a.actor LIKE 'Reconciliation%') AND a.action <> 'Signed in'
     ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
    [limit],
  );
}
