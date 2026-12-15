import { all, get } from '../db/core';
import type { IntegrationProjectRow, MembershipRow, Role } from '../db/types';
import type { Requester } from './approvals';
import { allowed } from './permissions';

/**
 * Shared rules for the Developers page: API keys, webhooks, the request log,
 * test payments and integration projects. Owners and developers manage them.
 */

export class DeveloperError extends Error {}

export interface DevActor extends Requester {
  membership: Pick<MembershipRow, 'role' | 'merchant_id'> | null;
}

/**
 * Owners and developers of this business. The role is read again from the
 * database, so someone whose role changed a moment ago is judged on the new one.
 */
export function canManageDevelopers(actor: Pick<DevActor, 'userId' | 'membership'>, merchantId: number): boolean {
  if (actor.membership?.merchant_id !== merchantId) return false;
  const current = get<{ role: Role }>("SELECT role FROM memberships WHERE user_id = ? AND merchant_id = ? AND status = 'active'", [actor.userId, merchantId]);
  return Boolean(current) && allowed(current ?? null, 'manage_developers');
}

export function requireDeveloperAccess(actor: Pick<DevActor, 'userId' | 'membership'>, merchantId: number): void {
  if (!canManageDevelopers(actor, merchantId)) throw new DeveloperError('Only owners and developers can manage API keys and webhooks.');
}

/** The five stages every integration project goes through with the partner. */
export const PROJECT_STAGES = ['Scoping', 'Build', 'Partner test', 'Pilot', 'Live'] as const;
const STAGE_BY_STATUS: Record<string, number> = { scoping: 1, build: 2, partner_test: 3, pilot: 4, live: 5 };

export interface ProjectView {
  id: number;
  name: string;
  partner: string;
  note: string;
  /** Stages finished, 1 to 5. */
  stage: number;
  stageLabel: string;
  isLive: boolean;
}

export function integrationProjects(merchantId: number, actor: DevActor): ProjectView[] {
  requireDeveloperAccess(actor, merchantId);
  return all<IntegrationProjectRow>('SELECT * FROM integration_projects WHERE merchant_id = ? ORDER BY updated_at', [merchantId]).map((p) => {
    const stage = STAGE_BY_STATUS[p.status] ?? 1;
    return { id: p.id, name: p.name, partner: p.partner, note: p.note ?? '', stage, stageLabel: PROJECT_STAGES[stage - 1], isLive: stage === PROJECT_STAGES.length };
  });
}

/** "East Legon" to "east-legon", for API paths. */
export function slugOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
