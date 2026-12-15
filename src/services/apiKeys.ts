import { all, get, run, transaction } from '../db/core';
import type { ApiKeyRow, ApprovalRow, Mode } from '../db/types';
import { now } from '../lib/clock';
import { apiKey } from '../lib/crypto';
import { ApprovalError, closeRequest, createApproval, pendingRequests } from './approvals';
import type { Requester } from './approvals';
import { DeveloperError, requireDeveloperAccess } from './developers';
import type { DevActor } from './developers';
import { audit, notify, sendMessage } from './notify';
import { webhookContacts } from './webhooks';

/**
 * Test and live API keys. Anyone who manages developers can roll test keys at
 * once. Rolling live keys stops the business's integrations, so an owner must
 * approve it, and every reveal or copy of a live secret is logged.
 */

export const LIVE_ROLL_SUMMARY = 'Roll the live API keys';

export interface KeySet {
  id: number;
  mode: Mode;
  publicKey: string;
  maskedSecret: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** The waiting request to roll live keys, if there is one. */
  pendingRoll: ApprovalRow | null;
}

/** "sk_test_" followed by dots and the last four characters. */
export function maskSecret(secret: string): string {
  const prefix = secret.slice(0, secret.indexOf('_', secret.indexOf('_') + 1) + 1);
  return `${prefix}${'•'.repeat(20)}${secret.slice(-4)}`;
}

export function activeKey(merchantId: number, mode: Mode): ApiKeyRow | undefined {
  return get<ApiKeyRow>("SELECT * FROM api_keys WHERE merchant_id = ? AND mode = ? AND status = 'active' ORDER BY id DESC LIMIT 1", [merchantId, mode]);
}

function pendingLiveRoll(merchantId: number): ApprovalRow | null {
  return pendingRequests(merchantId, 'roll_live_keys')[0] ?? null;
}

/** The keys shown on one card, with the secret masked. Null when the business has no keys in that mode yet. */
export function keySet(merchantId: number, mode: Mode, actor: DevActor): KeySet | null {
  requireDeveloperAccess(actor, merchantId);
  const key = activeKey(merchantId, mode);
  if (!key) return null;
  return {
    id: key.id,
    mode,
    publicKey: key.public_key,
    maskedSecret: maskSecret(key.secret_key),
    createdBy: key.created_by,
    createdAt: key.created_at,
    lastUsedAt: key.last_used_at,
    pendingRoll: mode === 'live' ? pendingLiveRoll(merchantId) : null,
  };
}

/** Hands over the full secret key. Live secrets are logged each time, so the business can see who had them. */
export function revealSecret(merchantId: number, mode: Mode, actor: DevActor, purpose: 'reveal' | 'copy', at: Date = now()): string {
  requireDeveloperAccess(actor, merchantId);
  const key = activeKey(merchantId, mode);
  if (!key) throw new DeveloperError(`There are no ${mode} keys yet.`);
  if (mode === 'live') {
    audit(actor.name, purpose === 'reveal' ? 'Revealed the live secret key' : 'Copied the live secret key', {
      merchantId,
      detail: maskSecret(key.secret_key),
      at: at.toISOString(),
    });
  }
  return key.secret_key;
}

/** Retires the current keys and issues new ones. The old secret stops working at once. */
function issueKeys(merchantId: number, mode: Mode, by: string, at: string): ApiKeyRow {
  run("UPDATE api_keys SET status = 'rolled', rolled_at = ? WHERE merchant_id = ? AND mode = ? AND status = 'active'", [at, merchantId, mode]);
  const id = run('INSERT INTO api_keys (merchant_id, mode, public_key, secret_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    merchantId,
    mode,
    apiKey('pk', mode, merchantId),
    apiKey('sk', mode, merchantId),
    by,
    at,
  ]).lastId;
  return get<ApiKeyRow>('SELECT * FROM api_keys WHERE id = ?', [id]) as ApiKeyRow;
}

export function rollTestKeys(merchantId: number, actor: DevActor, at: Date = now()): void {
  requireDeveloperAccess(actor, merchantId);
  transaction(() => {
    if (!activeKey(merchantId, 'test')) throw new DeveloperError('There are no test keys to roll.');
    issueKeys(merchantId, 'test', actor.name, at.toISOString());
    audit(actor.name, 'Rolled the test API keys', { merchantId, at: at.toISOString() });
  });
}

function otherOwners(merchantId: number, userId: number): { email: string }[] {
  return all<{ email: string }>(
    "SELECT email FROM memberships WHERE merchant_id = ? AND role = 'owner' AND status = 'active' AND (user_id IS NULL OR user_id <> ?) ORDER BY id",
    [merchantId, userId],
  );
}

/**
 * Asks an owner to approve rolling the live keys. An owner who is the only
 * owner has nobody to ask, so their keys roll straight away.
 */
export function requestLiveRoll(merchantId: number, actor: DevActor, at: Date = now()): { needsApproval: boolean } {
  requireDeveloperAccess(actor, merchantId);
  return transaction(() => {
    const key = activeKey(merchantId, 'live');
    if (!key) throw new DeveloperError('Live keys are issued when NkabomPay approves your business.');
    if (pendingLiveRoll(merchantId)) throw new DeveloperError('A request to roll the live keys is already waiting for an owner.');
    const when = at.toISOString();
    const approvers = otherOwners(merchantId, actor.userId);
    const id = createApproval({ merchantId, kind: 'roll_live_keys', summary: LIVE_ROLL_SUMMARY, subjectId: key.id, requester: actor }, at);
    if (approvers.length === 0) {
      if (actor.membership?.role !== 'owner') throw new DeveloperError('The business has no owner who can approve this.');
      closeRequest(id, 'approved', actor, 'Applied straight away: the business has one owner.', at);
      applyLiveRoll(get<ApprovalRow>('SELECT * FROM approval_requests WHERE id = ?', [id]) as ApprovalRow, actor, at);
      return { needsApproval: false };
    }
    audit(actor.name, `Asked for approval: ${LIVE_ROLL_SUMMARY}`, { merchantId, at: when });
    notify(merchantId, 'warning', 'Rolling the live API keys needs an owner', { body: `${actor.name} asked to roll the live keys.`, link: '/developers', at: when });
    approvers.forEach((o) =>
      sendMessage('email', o.email, `${actor.name} asked to roll your live API keys. Sign in and open Developers or Settings, Team & roles to approve or decline it.`, {
        subject: 'Approve rolling the live API keys',
        merchantId,
        at: when,
      }),
    );
    return { needsApproval: true };
  });
}

/** Applies an approved roll: new live keys, and everyone who builds on them is told. */
export function applyLiveRoll(request: ApprovalRow, approver: Requester, at: Date): void {
  const current = activeKey(request.merchant_id, 'live');
  if (!current || current.id !== request.subject_id) throw new ApprovalError('These live keys have already been rolled.');
  const when = at.toISOString();
  issueKeys(request.merchant_id, 'live', request.requested_by_name, when);
  audit(approver.name, 'Rolled the live API keys', { merchantId: request.merchant_id, detail: `Asked by ${request.requested_by_name}`, at: when });
  notify(request.merchant_id, 'info', 'The live API keys were rolled', { body: 'Requests with the old secret key are refused from now on.', link: '/developers', at: when });
  webhookContacts(request.merchant_id).forEach((email) =>
    sendMessage('email', email, 'Your live API keys were rolled. Requests with the old secret key are refused from now on. Copy the new keys from the Developers page to your server.', {
      subject: 'Your live API keys were rolled',
      merchantId: request.merchant_id,
      at: when,
    }),
  );
}

/** A declined or withdrawn roll leaves the keys as they were. */
export function dropLiveRoll(): void {
  // Nothing changed while the request waited.
}
