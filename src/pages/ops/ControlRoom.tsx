import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { useNow } from '../../components/listing';
import { useStaff } from '../../components/OpsShell';
import { Field, Modal, errorMessage, useToast } from '../../components/ui';
import { useQuery } from '../../hooks/useDb';
import { dayMonth, longDate, relativeDayTime, time24 } from '../../lib/dates';
import { count } from '../../lib/money';
import { decisionBoard, decisionErrors, recordDecision } from '../../services/decisions';
import type { DecisionRow } from '../../services/decisions';
import { CHAIN, PROCESS_DESC, processDef } from '../../services/opsCatalog';
import { allProcessHealth } from '../../services/opsHealth';
import type { ProcessHealth } from '../../services/opsHealth';
import { GLOSSARY, LEADERSHIP_ROLES, RACI, RACI_LABEL, UNMAPPED } from '../../services/opsReference';
import { recentOpsActions } from '../../services/staff';
import { HealthBadge, pct } from './ProcessParts';

function HealthCard({ health }: { health: ProcessHealth }) {
  const def = processDef(health.key);
  return (
    <article className="card health-card" aria-labelledby={`health-${health.key}`}>
      <div className="spread" style={{ alignItems: 'flex-start', gap: 10 }}>
        <div className="stack" style={{ gap: 2 }}>
          <span className="tiny strong muted">PROCESS {def.no}</span>
          <h3 id={`health-${health.key}`} className="card-title">
            {def.title}
          </h3>
        </div>
        <HealthBadge state={health.state} />
      </div>
      <p className="small muted">{PROCESS_DESC[health.key]}</p>
      <dl className="health-figures">
        <div>
          <dt>In progress</dt>
          <dd>{count(health.wip)}</dd>
        </div>
        <div>
          <dt>Finished this week</dt>
          <dd>{count(health.done)}</dd>
        </div>
        <div>
          <dt>Average time</dt>
          <dd>{health.avg}</dd>
          <dd className="tiny muted">Target {health.target}</dd>
        </div>
        <div>
          <dt>On time</dt>
          <dd className={health.onTime !== null && health.onTime < 0.7 ? 'tone-bad' : health.onTime !== null && health.onTime < 0.9 ? 'tone-warn' : 'tone-ok'}>{pct(health.onTime)}</dd>
        </div>
      </dl>
      <div className="stack" style={{ gap: 2 }}>
        <span className="tiny strong">Biggest delay right now</span>
        <span className="small">{health.delay}</span>
      </div>
      <div className="spread small" style={{ flexWrap: 'wrap', gap: 8, marginTop: 'auto' }}>
        <span className="muted">
          Owner: <b style={{ color: 'var(--ink)' }}>{def.owner}</b>
        </span>
        <Link to={def.path} className="strong" style={{ color: 'var(--green)' }}>
          Open process map
        </Link>
      </div>
    </article>
  );
}

function DecisionDialog({ decision, onClose }: { decision: DecisionRow; onClose: () => void }) {
  const staff = useStaff();
  const toast = useToast();
  const [text, setText] = useState('');
  const [by, setBy] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = (event: FormEvent): void => {
    event.preventDefault();
    const found = decisionErrors({ decision: text, decidedBy: by });
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      recordDecision(decision.id, { decision: text, decidedBy: by }, staff);
      toast.show('Decision recorded. The process is no longer marked as stuck on it.');
      onClose();
    } catch (e) {
      setErrors({ decision: errorMessage(e) });
    }
  };
  return (
    <Modal title="Record the decision" description={decision.issue} onClose={onClose} width={560}>
      <form className="stack" style={{ gap: 16 }} onSubmit={save} noValidate>
        <p className="small muted">Options on the table: {decision.options}</p>
        <Field label="What was decided" error={errors.decision}>
          {(id, describedBy) => <textarea id={id} className="textarea" rows={4} value={text} aria-describedby={describedBy} onChange={(e) => setText(e.target.value)} />}
        </Field>
        <Field label="Who decided" error={errors.decidedBy} hint={`Expected: ${decision.decider || 'leadership'}`}>
          {(id, describedBy) => (
            <input id={id} className="input" list="leadership-roles" value={by} aria-describedby={describedBy} onChange={(e) => setBy(e.target.value)} />
          )}
        </Field>
        <datalist id="leadership-roles">
          {LEADERSHIP_ROLES.map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>
        <div className="row" style={{ gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Record decision
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Decisions() {
  const staff = useStaff();
  const { open: decisions, decided } = useQuery(() => decisionBoard(staff, 2), [staff.userId]);
  const [open, setOpen] = useState<DecisionRow | null>(null);
  return (
    <section className="card ops-card" aria-labelledby="decisions-title">
      <div className="ops-card-head stack" style={{ gap: 4 }}>
        <h2 id="decisions-title" className="card-title">
          Decisions needed from management
        </h2>
        <span className="small muted">Issues the teams cannot fix alone. Each one is linked to the step where it shows up. While it is open, that step shows as stuck.</span>
      </div>
      {decisions.length === 0 ? <p className="small muted ops-card-body">Nothing is waiting for a decision.</p> : null}
      {decisions.map((d) => (
        <div key={d.id} className="decision-row">
          <div className="stack" style={{ gap: 4 }}>
            <span className="tiny muted">The issue</span>
            <b className="small">{d.issue}</b>
            <Link to={d.link} className="tiny strong" style={{ color: 'var(--green)' }}>
              {d.process}
            </Link>
          </div>
          <div className="stack" style={{ gap: 4 }}>
            <span className="tiny muted">Why it matters</span>
            <span className="small">{d.why}</span>
          </div>
          <div className="stack" style={{ gap: 4 }}>
            <span className="tiny muted">Options on the table</span>
            <span className="small">{d.options}</span>
          </div>
          <div className="stack" style={{ gap: 8 }}>
            <span className="tiny muted">Who decides, by when</span>
            <span className="small">{d.decider}</span>
            <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(d)}>
              Record the decision
            </button>
          </div>
        </div>
      ))}
      {decided.map((d) => (
        <div key={d.id} className="decision-done small">
          <b>Decided {d.decided_at ? dayMonth(d.decided_at) : ''}:</b> {d.issue}. {d.decision} <span className="muted">({d.decided_by})</span>
        </div>
      ))}
      {open ? <DecisionDialog decision={open} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

function Raci() {
  return (
    <section className="card ops-card" aria-labelledby="raci-title">
      <div className="ops-card-head stack" style={{ gap: 6 }}>
        <h2 id="raci-title" className="card-title">
          Who is responsible for what
        </h2>
        <p className="small muted">
          One row per process, one column per leadership role. Every process has exactly one <b>A</b>, the person who answers for the result.
        </p>
        <div className="row-wrap small" style={{ gap: 16 }}>
          {(Object.keys(RACI_LABEL) as (keyof typeof RACI_LABEL)[]).map((k) => (
            <span key={k} className="row" style={{ gap: 6 }}>
              <span className={`raci raci-${k}`}>{k}</span>
              {RACI_LABEL[k]}
            </span>
          ))}
        </div>
      </div>
      <div className="table-wrap">
        <table className="table table-compact raci-table" style={{ minWidth: 980 }}>
          <thead>
            <tr>
              <th scope="col">Process</th>
              {LEADERSHIP_ROLES.map((r) => (
                <th key={r} scope="col" className="center">
                  {r}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {RACI.map((row) => (
              <tr key={row.name}>
                <th scope="row" className="small">
                  {row.name}
                </th>
                {row.cells.map((c, i) => (
                  <td key={LEADERSHIP_ROLES[i]} className="center">
                    {c ? (
                      <span className={`raci raci-${c}`} title={`${LEADERSHIP_ROLES[i]}: ${RACI_LABEL[c]}`}>
                        {c}
                      </span>
                    ) : (
                      <span className="sr-only">None</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Unmapped() {
  return (
    <section className="card ops-card" aria-labelledby="unmapped-title">
      <div className="ops-card-head stack" style={{ gap: 4 }}>
        <h2 id="unmapped-title" className="card-title">
          Other processes, not yet mapped
        </h2>
        <span className="small muted">These recur in the business but have not been studied in detail. Each has a proposed owner and the next discovery action.</span>
      </div>
      <div className="table-wrap">
        <table className="table table-compact" style={{ minWidth: 640 }}>
          <thead>
            <tr>
              <th>Process</th>
              <th>Starts when</th>
              <th>Proposed owner</th>
              <th>How often</th>
              <th>Next discovery action</th>
            </tr>
          </thead>
          <tbody>
            {UNMAPPED.map((u) => (
              <tr key={u.name}>
                <td className="small strong">{u.name}</td>
                <td className="small">{u.trigger}</td>
                <td className="small">{u.owner}</td>
                <td className="small nowrap">{u.freq}</td>
                <td className="small">{u.next}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RecentActions({ now }: { now: Date }) {
  const staff = useStaff();
  const actions = useQuery(() => recentOpsActions(staff, 6), [staff.userId]);
  return (
    <section className="card ops-card" aria-labelledby="actions-title">
      <div className="ops-card-head">
        <h2 id="actions-title" className="card-title">
          Recent actions (audit log)
        </h2>
      </div>
      {actions.map((a) => (
        <div key={a.id} className="spread action-row" style={{ alignItems: 'flex-start', gap: 12 }}>
          <span className="stack" style={{ gap: 2 }}>
            <span className="small">
              {a.action}
              {a.business ? ` · ${a.business}` : ''}
            </span>
            <span className="tiny muted">
              {a.actor}
              {a.team ? `, ${a.team}` : ''}
            </span>
          </span>
          <span className="tiny muted nowrap">{relativeDayTime(a.created_at, now)}</span>
        </div>
      ))}
    </section>
  );
}

/** The Control room: how the five core processes are running, decisions needed, and who answers for what. */
export function ControlRoom() {
  const now = useNow();
  const health = useQuery(() => allProcessHealth(now), [now]);
  const byKey = new Map(health.map((h) => [h.key, h]));
  const incidents = byKey.get('incidents');
  return (
    <main className="ops-page">
      <div className="ops-head">
        <div className="stack" style={{ gap: 8, maxWidth: 760 }}>
          <h1 className="ops-title">Control room</h1>
          <p className="muted">
            How NkabomPay’s five core processes are running today. Each one has its own page with a step-by-step map, who does what, how long it takes and where work
            is getting stuck. No technical knowledge is needed to read it.
          </p>
        </div>
        <div className="stack small" style={{ alignItems: 'flex-end', gap: 2 }}>
          <b>
            {longDate(now)} · {time24(now)}
          </b>
          <span className="muted">Figures are live and update as work happens</span>
        </div>
      </div>

      <section className="card legend-strip" aria-label="How to read this page">
        <b className="small">How to read the colours</b>
        <span className="small">
          <span className="dot dot-ok" />
          <b>On track:</b> meeting its time target
        </span>
        <span className="small">
          <span className="dot dot-slow" />
          <b>Slowing down:</b> behind target, team is handling it
        </span>
        <span className="small">
          <span className="dot dot-stuck" />
          <b>Stuck:</b> needs a management decision
        </span>
      </section>

      <section aria-labelledby="chain-title" className="stack" style={{ gap: 12 }}>
        <h2 id="chain-title" className="ops-section-title">
          How the business works, end to end
        </h2>
        <div className="chain">
          {CHAIN.map((c, i) => {
            const state = byKey.get(c.key)?.state ?? 'ok';
            return (
              <Link key={c.key} to={processDef(c.key).path} className="card chain-step">
                <span className="spread">
                  <span className="tiny strong muted">STEP {i + 1}</span>
                  <span className={`dot dot-${state}`} title={state} />
                </span>
                <span className="strong">{c.title}</span>
                <span className="small muted">{c.desc}</span>
                <span className="tiny muted">Led by {c.owner}</span>
              </Link>
            );
          })}
        </div>
        <Link to="/ops/incidents" className="safety-net">
          <span className="small">
            <b>Safety net: Process 5, partner incidents.</b> When a partner’s system slows or fails, this process protects all four steps above.
          </span>
          <span className="small strong nowrap">
            <span className={`dot dot-${incidents?.state ?? 'ok'}`} />
            {incidents?.wip ? `${incidents.wip} ${incidents.wip === 1 ? 'incident' : 'incidents'} open` : 'No incident open'}
          </span>
        </Link>
      </section>

      <section aria-labelledby="health-title" className="stack" style={{ gap: 12 }}>
        <h2 id="health-title" className="ops-section-title">
          Process health this week
        </h2>
        <div className="health-grid">
          {health.map((h) => (
            <HealthCard key={h.key} health={h} />
          ))}
        </div>
      </section>

      <Decisions />
      <Raci />
      <div className="ops-pair ops-pair-wide">
        <Unmapped />
        <RecentActions now={now} />
      </div>

      <section className="card ops-card" aria-labelledby="glossary-title">
        <div className="ops-card-head stack" style={{ gap: 4 }}>
          <h2 id="glossary-title" className="card-title">
            Words used on these pages
          </h2>
          <span className="small muted">Plain explanations of the terms that appear in the process maps.</span>
        </div>
        <dl className="glossary">
          {GLOSSARY.map(([term, def]) => (
            <div key={term}>
              <dt className="small strong">{term}</dt>
              <dd className="small muted">{def}</dd>
            </div>
          ))}
        </dl>
      </section>
    </main>
  );
}
