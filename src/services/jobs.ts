import { all, run, transaction } from '../db/core';
import { addMinutes, iso } from '../lib/dates';
import { confirmAccountChanges } from './accountChange';
import { expireLinks } from './links';
import { expireStalePayments } from './payments';
import { processPartnerRefunds } from './refunds';
import { runDueSchedules } from './reportSchedules';
import { runSettlementCycle } from './settlements';
import { simulateTraffic } from './simulator';
import { decideDisputes } from './support';
import { MAX_ATTEMPTS, RETRY_MINUTES, responseFor } from './webhooks';

/**
 * Background work the real platform would do on its servers. In the demo it
 * runs in one browser tab at a time (the "leader"), every few seconds.
 */

const TICK_MS = 15_000;
/** Chance that a busy (503) endpoint answers on its next retry, after which it is healthy again. */
const RECOVERY_CHANCE = 0.6;

interface DueDelivery {
  id: number;
  attempt: number;
  endpoint_id: number;
  status: 'healthy' | 'failing' | 'retrying' | 'paused';
}

/** Retries webhook deliveries whose next attempt is due, following the retry schedule. */
export function retryWebhooks(at: Date): number {
  const due = all<DueDelivery>(
    `SELECT d.id, d.attempt, d.endpoint_id, e.status FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
     WHERE d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ? AND e.status <> 'paused'`,
    [iso(at)],
  );
  if (due.length === 0) return 0;
  transaction(() => {
    for (const d of due) {
      const attempt = d.attempt + 1;
      const recovered = d.status === 'retrying' && Math.random() < RECOVERY_CHANCE;
      const code = recovered ? 200 : responseFor(d.status);
      const giveUp = attempt >= MAX_ATTEMPTS;
      const next = code === 200 || giveUp ? null : addMinutes(at, RETRY_MINUTES[attempt - 1]).toISOString();
      run('UPDATE webhook_deliveries SET http_status = ?, attempt = ?, next_attempt_at = ? WHERE id = ?', [code, attempt, next, d.id]);
      if (recovered) run("UPDATE webhook_endpoints SET status = 'healthy' WHERE id = ?", [d.endpoint_id]);
    }
  });
  return due.length;
}

/** One pass of every background job. Each job is independent, so one failure does not stop the rest. */
export function runJobs(at: Date = new Date()): void {
  const jobs: [string, () => unknown][] = [
    ['traffic', () => simulateTraffic(at)],
    ['expire', () => expireStalePayments(at)],
    ['links', () => expireLinks(at)],
    ['refunds', () => processPartnerRefunds(at)],
    ['accounts', () => confirmAccountChanges(at)],
    ['disputes', () => decideDisputes(at)],
    ['settlement', () => runSettlementCycle(at)],
    ['reports', () => runDueSchedules(at)],
    ['webhooks', () => retryWebhooks(at)],
  ];
  for (const [name, job] of jobs) {
    try {
      job();
    } catch (error) {
      console.error(`Background job "${name}" failed`, error);
    }
  }
}

let stopped = false;

/**
 * Starts the job loop in whichever tab wins the lock. Other tabs wait and take
 * over automatically if the leader tab is closed.
 */
export function startJobs(): () => void {
  stopped = false;
  const loop = (): Promise<void> =>
    new Promise<void>((resolve) => {
      runJobs();
      const timer = setInterval(() => {
        if (stopped) {
          clearInterval(timer);
          resolve();
          return;
        }
        runJobs();
      }, TICK_MS);
    });

  if ('locks' in navigator) {
    navigator.locks.request('nkabompay-jobs', loop).catch((error: unknown) => console.error('Job leader lock failed', error));
  } else {
    loop().catch(() => undefined);
  }
  return () => {
    stopped = true;
  };
}
