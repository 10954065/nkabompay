import { get, run } from '../db/core';

/**
 * Moves an application from one Process 1 step to the next, closing the
 * timing of the step it leaves and opening the next, so every step's real
 * duration is on record for the operations console.
 */

/** What the merchant and the console show as "waiting on" at each step. */
export const STEP_WAITING: Record<number, string> = {
  2: 'Merchant to upload documents',
  3: 'NkabomPay Onboarding to check documents',
  4: 'Risk & Compliance to review',
  5: 'Bank partner to confirm the account',
  6: 'PSP partner background check',
  7: 'PSP partner to create the merchant ID',
  8: 'NkabomPay to set up the dashboard',
  9: 'Training call and test payment',
  10: 'Merchant to take the first live payment',
  11: 'Bank partner to pay the first settlement',
};

const PARTY: Record<number, string> = {
  2: 'Merchant',
  4: 'Risk & Compliance',
  5: 'Bank partner',
  6: 'PSP partner',
  7: 'PSP partner',
  9: 'NkabomPay Merchant Services',
  10: 'Merchant',
  11: 'Bank partner',
};

/** Who holds a step: the assigned onboarding specialist for our own steps, otherwise the party. */
function holderOf(merchantId: number, step: number): string {
  if (PARTY[step]) return PARTY[step];
  const owner = get<{ name: string }>(
    "SELECT u.first_name || ' ' || u.last_name AS name FROM merchants m JOIN users u ON u.id = m.onboarding_owner_id WHERE m.id = ?",
    [merchantId],
  );
  return owner?.name ?? 'NkabomPay Onboarding';
}

/** Closes the open timing at `from` (if any) and opens one at `to`, updating the merchant's place in the process. */
export function moveToStep(merchantId: number, to: number, at: string, finishedBy: string, waitingOn: string = STEP_WAITING[to] ?? ''): void {
  run('UPDATE onboarding_timings SET finished_at = ?, handled_by = ? WHERE merchant_id = ? AND finished_at IS NULL', [at, finishedBy, merchantId]);
  if (to <= 11) {
    run('INSERT INTO onboarding_timings (merchant_id, step, started_at, handled_by) VALUES (?, ?, ?, ?)', [merchantId, to, at, holderOf(merchantId, to)]);
  }
  run('UPDATE merchants SET onboarding_step = ?, step_started_at = ?, waiting_on = ? WHERE id = ?', [to, at, to <= 11 ? waitingOn : null, merchantId]);
}

/** Marks the open timing as belonging to someone else, without moving the application. */
export function reassignOpenStep(merchantId: number, holder: string): void {
  run('UPDATE onboarding_timings SET handled_by = ? WHERE merchant_id = ? AND finished_at IS NULL', [holder, merchantId]);
}
