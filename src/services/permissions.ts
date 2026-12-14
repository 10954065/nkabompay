import type { MembershipRow, Mode, Role } from '../db/types';

/**
 * What each team role may do, as agreed in "Settings: team & roles".
 * "own_outlet" limits the person to the outlet on their membership.
 * "with_approval" means a second person (an Owner) must approve the action.
 */
export type Access = 'yes' | 'own_outlet' | 'with_approval' | 'no';
export type Permission = 'view_transactions' | 'export' | 'create_links' | 'request_refunds' | 'approve_refunds' | 'manage_developers';

const MATRIX: Record<Permission, Record<Role, Access>> = {
  view_transactions: { owner: 'yes', finance: 'yes', outlet_manager: 'own_outlet', accountant: 'yes', developer: 'no' },
  export: { owner: 'yes', finance: 'yes', outlet_manager: 'own_outlet', accountant: 'yes', developer: 'no' },
  create_links: { owner: 'yes', finance: 'yes', outlet_manager: 'own_outlet', accountant: 'no', developer: 'no' },
  request_refunds: { owner: 'yes', finance: 'with_approval', outlet_manager: 'no', accountant: 'no', developer: 'no' },
  approve_refunds: { owner: 'yes', finance: 'no', outlet_manager: 'no', accountant: 'no', developer: 'no' },
  manage_developers: { owner: 'yes', finance: 'no', outlet_manager: 'no', accountant: 'no', developer: 'yes' },
};

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  finance: 'Finance',
  outlet_manager: 'Outlet manager',
  accountant: 'Accountant',
  developer: 'Developer',
};

/**
 * The access a membership has. Developers work with test data, so they may read
 * test payments even though live payments are closed to them.
 */
export function access(membership: Pick<MembershipRow, 'role'> | null, permission: Permission, mode: Mode = 'live'): Access {
  if (!membership) return 'no';
  if (membership.role === 'developer' && mode === 'test' && (permission === 'view_transactions' || permission === 'export')) return 'yes';
  return MATRIX[permission][membership.role];
}

export function allowed(membership: Pick<MembershipRow, 'role'> | null, permission: Permission, mode: Mode = 'live'): boolean {
  return access(membership, permission, mode) !== 'no';
}

/** Matches no outlet: used when someone limited to their outlet has none on their membership. */
export const NO_OUTLET = -1;

/** The outlet a person is limited to for a permission, or null when they see every outlet. */
export function outletScope(membership: Pick<MembershipRow, 'role' | 'outlet_id'> | null, permission: Permission, mode: Mode = 'live'): number | null {
  if (access(membership, permission, mode) !== 'own_outlet') return null;
  return membership?.outlet_id ?? NO_OUTLET;
}
