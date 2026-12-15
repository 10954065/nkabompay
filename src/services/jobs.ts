import { all, run, transaction } from '../db/core';
import type { EndpointHealth } from '../db/types';
import { iso } from '../lib/dates';
import { confirmAccountChanges } from './accountChange';
import { simulateIntegrationPolling } from './apiRequests';
import { expireLinks } from './links';
import { trackFirstMoney } from './opsOnboarding';
import { expireStalePayments } from './payments';
import { processPartnerRefunds } from './refunds';
import { runDueSchedules } from './reportSchedules';
import { runSettlementCycle } from './settlements';
import { simulateTraffic } from './simulator';
import { decideDisputes } from './support';
import { RECOVERY_CHANCE, isDelivered, nextAttemptAfter, pauseAfterFailures, responseFor } from './webhooks';

/**
 * Background work the real platform would do on its servers. In the demo it
 * runs in one browser tab at a time (the "leader"), every few seconds.
 */

const TICK_MS = 15_000;

interface DueDelivery {
  id: number;
  attempt: number;
  endpoint_id: number;
  status: EndpointHealth;
}

/**
 * Retries webhook deliveries whose next attempt is due, following the retry
 * schedule. When a delivery's last try fails, its endpoint is paused.
 */
export function retryWebhooks(at: Date, roll: () => number = Math.random): number {
  const due = all<DueDelivery>(
    `SELECT d.id, d.attempt, d.endpoint_id, e.status FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
     WHERE d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ? AND e.paused_at IS NULL ORDER BY d.next_attempt_at`,
    [iso(at)],
  );
  if (due.length === 0) return 0;
  const when = iso(at);
  transaction(() => {
    const health = new Map<number, EndpointHealth>();
    const paused = new Set<number>();
    for (const d of due) {
      if (paused.has(d.endpoint_id)) continue;
      const status = health.get(d.endpoint_id) ?? d.status;
      const attempt = d.attempt + 1;
      const recovered = status === 'retrying' && roll() < RECOVERY_CHANCE;
      const code = recovered ? 200 : responseFor(status);
      const next = isDelivered(code) ? null : nextAttemptAfter(attempt, when);
      run('UPDATE webhook_deliveries SET http_status = ?, attempt = ?, attempted_at = ?, next_attempt_at = ? WHERE id = ?', [code, attempt, when, next, d.id]);
      if (recovered) {
        health.set(d.endpoint_id, 'healthy');
        run("UPDATE webhook_endpoints SET status = 'healthy' WHERE id = ?", [d.endpoint_id]);
      }
      if (!isDelivered(code) && next === null) {
        paused.add(d.endpoint_id);
        pauseAfterFailures(d.endpoint_id, when);
      }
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
    ['api', () => simulateIntegrationPolling(at)],
    ['first-money', () => trackFirstMoney(at)],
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
