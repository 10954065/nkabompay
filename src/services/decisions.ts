import { all, get, run, transaction } from '../db/core';
import { now } from '../lib/clock';
import { audit } from './notify';
import { requireStaff } from './staff';
import type { StaffActor } from './staff';

/**
 * Decisions the teams cannot make alone. While one is open, the process step
 * it belongs to shows as "Stuck" on the Control room.
 */

export class DecisionError extends Error {}

export interface DecisionRow {
  id: number;
  issue: string;
  process: string;
  process_no: number | null;
  step: number | null;
  link: string;
  why: string;
  options: string;
  decider: string;
  status: 'open' | 'decided';
  decision: string | null;
  decided_by: string | null;
  created_at: string;
  decided_at: string | null;
}

const DECISION_MAX = 600;

export function openDecisions(): DecisionRow[] {
  return all<DecisionRow>("SELECT * FROM management_decisions WHERE status = 'open' ORDER BY process_no IS NULL, process_no, created_at");
}

export function recentDecisions(limit: number): DecisionRow[] {
  return all<DecisionRow>("SELECT * FROM management_decisions WHERE status = 'decided' ORDER BY decided_at DESC LIMIT ?", [limit]);
}

/** The open decision holding up a process step, if any. */
export function openDecisionFor(processNo: number, step: number): DecisionRow | undefined {
  return get<DecisionRow>("SELECT * FROM management_decisions WHERE status = 'open' AND process_no = ? AND step = ? ORDER BY created_at LIMIT 1", [processNo, step]);
}

export function decisionErrors(input: { decision: string; decidedBy: string }): Record<string, string> {
  const errors: Record<string, string> = {};
  if (input.decision.trim().length < 10) errors.decision = 'Write what was decided, in a sentence or two.';
  else if (input.decision.trim().length > DECISION_MAX) errors.decision = `Keep it under ${DECISION_MAX} characters.`;
  if (!input.decidedBy.trim()) errors.decidedBy = 'Say who made the decision.';
  return errors;
}

/** The Control room list: open decisions and the latest ones made. Staff only. */
export function decisionBoard(actor: Pick<StaffActor, 'userId'>, decidedLimit: number): { open: DecisionRow[]; decided: DecisionRow[] } {
  requireStaff(actor);
  return { open: openDecisions(), decided: recentDecisions(decidedLimit) };
}

/** Records what management decided. The step it held up is no longer "Stuck". */
export function recordDecision(id: number, input: { decision: string; decidedBy: string }, actor: StaffActor, at: Date = now()): void {
  const staff = requireStaff(actor);
  const first = Object.values(decisionErrors(input))[0];
  if (first) throw new DecisionError(first);
  transaction(() => {
    const row = get<DecisionRow>('SELECT * FROM management_decisions WHERE id = ?', [id]);
    if (!row) throw new DecisionError('That decision was not found.');
    if (row.status !== 'open') throw new DecisionError('This has already been decided.');
    run("UPDATE management_decisions SET status = 'decided', decision = ?, decided_by = ?, decided_at = ? WHERE id = ?", [
      input.decision.trim(),
      input.decidedBy.trim(),
      at.toISOString(),
      id,
    ]);
    audit(staff.name, `Recorded a management decision: ${row.issue}`, { detail: `${input.decidedBy.trim()}: ${input.decision.trim()}`, at: at.toISOString() });
  });
}
