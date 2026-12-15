import type { MembershipRow, Mode, Role } from '../db/types';

/**
 * What each team role may do, as agreed in "Settings: team & roles".
 * "own_outlet" limits the person to the outlet on their membership.
 * "with_approval" means a second person (an Owner) must approve the action.
 */
export type Access = 'yes' | 'own_outlet' | 'with_approval' | 'no';
export type Permission =
  | 'view_transactions'
  | 'export'
  | 'create_links'
  | 'take_payments'
  | 'request_refunds'
  | 'approve_refunds'
  | 'view_settlements'
  | 'change_settlement_account'
  | 'manage_team'
  | 'schedule_reports'
  | 'manage_developers';

const MATRIX: Record<Permission, Record<Role, Access>> = {
  view_transactions: { owner: 'yes', finance: 'yes', outlet_manager: 'own_outlet', accountant: 'yes', developer: 'no' },
  export: { owner: 'yes', finance: 'yes', outlet_manager: 'own_outlet', accountant: 'yes', developer: 'no' },
  create_links: { owner: 'yes', finance: 'yes', outlet_manager: 'own_outlet', accountant: 'no', developer: 'no' },
  // Counter payments in the mobile app: a QR code, a mobile money prompt or Tap to Pay.
  take_payments: { owner: 'yes', finance: 'yes', outlet_manager: 'own_outlet', accountant: 'no', developer: 'no' },
  request_refunds: { owner: 'yes', finance: 'with_approval', outlet_manager: 'no', accountant: 'no', developer: 'no' },
  approve_refunds: { owner: 'yes', finance: 'no', outlet_manager: 'no', accountant: 'no', developer: 'no' },
  // Payout batches cover the whole business, so they are not split by outlet.
  view_settlements: { owner: 'yes', finance: 'yes', outlet_manager: 'no', accountant: 'yes', developer: 'no' },
  change_settlement_account: { owner: 'with_approval', finance: 'no', outlet_manager: 'no', accountant: 'no', developer: 'no' },
  manage_team: { owner: 'with_approval', finance: 'no', outlet_manager: 'no', accountant: 'no', developer: 'no' },
  schedule_reports: { owner: 'yes', finance: 'yes', outlet_manager: 'no', accountant: 'no', developer: 'no' },
  manage_developers: { owner: 'yes', finance: 'no', outlet_manager: 'no', accountant: 'no', developer: 'yes' },
};

/** The rows of "What each role can do" in Settings, in the order the design lists them. */
export const PERMISSION_ROWS: { permission: Permission; label: string }[] = [
  { permission: 'view_transactions', label: 'View transactions' },
  { permission: 'export', label: 'Export reports' },
  { permission: 'create_links', label: 'Create payment links' },
  { permission: 'take_payments', label: 'Take payments in the app' },
  { permission: 'request_refunds', label: 'Request refunds' },
  { permission: 'view_settlements', label: 'See settlements' },
  { permission: 'change_settlement_account', label: 'Change settlement account' },
  { permission: 'manage_team', label: 'Invite or remove members' },
  { permission: 'manage_developers', label: 'Manage API keys & webhooks' },
];

export const ACCESS_LABEL: Record<Access, string> = { yes: 'Yes', own_outlet: 'Own outlet', with_approval: 'With approval', no: 'No' };

/** The raw matrix entry, for showing the table. Use access() for decisions. */
export function matrixAccess(permission: Permission, role: Role): Access {
  return MATRIX[permission][role];
}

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
