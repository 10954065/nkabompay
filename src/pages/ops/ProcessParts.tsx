import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { Health, ProcessHealth, StepHealth } from '../../services/opsHealth';
import type { LaneTone, ProcessDef } from '../../services/opsCatalog';

/** Pieces every process page shares: header, facts, figures, the swimlane map, the step table, risks and SIPOC. */

export const HEALTH_LABEL: Record<Health, string> = { ok: 'On track', slow: 'Slowing down', stuck: 'Stuck' };

export function HealthBadge({ state, step }: { state: Health; step?: number | null }) {
  const label = HEALTH_LABEL[state] + (step && state !== 'ok' ? ` at step ${step}` : '');
  return <span className={`health health-${state}`}>{label}</span>;
}

export function ProcessHeader({ def, health }: { def: ProcessDef; health: ProcessHealth }) {
  return (
    <>
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <Link to="/ops">Control room</Link>
        <span aria-hidden="true">/</span>
        <span>Process {def.no}</span>
      </nav>
      <section className="ops-head">
        <div className="stack" style={{ gap: 8, maxWidth: 760 }}>
          <div className="row-wrap" style={{ gap: 12 }}>
            <h1 className="ops-title">{def.title}</h1>
            <HealthBadge state={health.state} step={health.bottleneck} />
          </div>
          <p className="muted">{def.intro}</p>
        </div>
        <button type="button" className="btn no-print" onClick={() => window.print()}>
          Download as PDF
        </button>
      </section>
      <section className="ops-facts" aria-label="Process facts">
        {def.facts.map(([label, value]) => (
          <div key={label}>
            <span className="tiny strong muted">{label}</span>
            <span className="small">{value}</span>
          </div>
        ))}
      </section>
    </>
  );
}

export interface Kpi {
  label: string;
  value: string;
  sub: string;
  tone?: 'bad' | 'warn';
}

export function Kpis({ items, label }: { items: Kpi[]; label: string }) {
  return (
    <section className="ops-kpis" aria-label={label}>
      {items.map((k) => (
        <div key={k.label} className="ops-kpi">
          <span className="small muted">{k.label}</span>
          <span className={`ops-kpi-value${k.tone ? ` tone-${k.tone}` : ''}`}>{k.value}</span>
          <span className="tiny muted">{k.sub}</span>
        </div>
      ))}
    </section>
  );
}

/* ------------------------------------------------------------------------ */
/* Swimlane map                                                             */
/* ------------------------------------------------------------------------ */

const LABEL_W = 156;
const COL_W = 156;
const LANE_H = 112;
const BOX_W = 132;
const BOX_H = 70;
const TONES: LaneTone[] = ['merchant', 'nkabompay', 'bank', 'partner', 'customer'];
const LEGEND: Record<LaneTone, string> = { merchant: 'Merchant', nkabompay: 'NkabomPay', bank: 'Bank partner', partner: 'PSP or partner', customer: 'Customer' };

function box(lane: number, col: number): { x: number; y: number } {
  return { x: LABEL_W + (col - 1) * COL_W + (COL_W - BOX_W) / 2, y: lane * LANE_H + (LANE_H - BOX_H) / 2 };
}

/** An arrow from one step to the next: straight across, straight up or down, or across then up or down. */
function arrow(from: { lane: number; col: number }, to: { lane: number; col: number }): string {
  const a = box(from.lane, from.col);
  const b = box(to.lane, to.col);
  const aMidY = a.y + BOX_H / 2;
  const bMidX = b.x + BOX_W / 2;
  if (from.lane === to.lane) {
    return to.col > from.col ? `M ${a.x + BOX_W} ${aMidY} L ${b.x} ${aMidY}` : `M ${a.x} ${aMidY} L ${b.x + BOX_W} ${aMidY}`;
  }
  const down = to.lane > from.lane;
  const endY = down ? b.y : b.y + BOX_H;
  if (from.col === to.col) return `M ${bMidX} ${down ? a.y + BOX_H : a.y} L ${bMidX} ${endY}`;
  return `M ${a.x + BOX_W} ${aMidY} L ${bMidX} ${aMidY} L ${bMidX} ${endY}`;
}

export function ProcessMap({ def, steps, bottleneck }: { def: ProcessDef; steps: StepHealth[]; bottleneck: number | null }) {
  const cols = Math.max(...def.steps.map((s) => s.col));
  const width = LABEL_W + cols * COL_W + 12;
  const height = def.lanes.length * LANE_H;
  const tones = TONES.filter((t) => def.lanes.some((l) => l.tone === t));
  return (
    <section className="card ops-card" aria-labelledby={`map-${def.key}`}>
      <div className="ops-card-head spread">
        <div className="stack" style={{ gap: 4 }}>
          <h2 id={`map-${def.key}`} className="card-title">
            Process map
          </h2>
          <span className="small muted">Read left to right. Each row is one party. A box is a step; an arrow is a hand-off.</span>
        </div>
        <div className="map-legend" aria-hidden="true">
          {tones.map((t) => (
            <span key={t}>
              <span className={`map-swatch lane-${t}`} />
              {LEGEND[t]}
            </span>
          ))}
          <span>
            <span className="map-swatch is-bottleneck" />
            Bottleneck now
          </span>
        </div>
      </div>
      <div className="map-scroll">
        <div className="map" style={{ width, height }} role="img" aria-label={`${def.title}: ${def.steps.map((s) => `step ${s.n}, ${s.label}, ${def.lanes[s.lane].name}`).join('; ')}`}>
          {def.lanes.map((lane, i) => (
            <div key={`${lane.name}-${lane.sub}`} className={`map-lane lane-${lane.tone}`} style={{ top: i * LANE_H, height: LANE_H }}>
              <span className="map-lane-label">
                <b>{lane.name}</b>
                <span>{lane.sub}</span>
              </span>
            </div>
          ))}
          <svg className="map-arrows" width={width} height={height} aria-hidden="true">
            <defs>
              <marker id={`head-${def.key}`} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,0 L8,4 L0,8 z" fill="#586174" />
              </marker>
            </defs>
            {def.steps.slice(1).map((s, i) => (
              <path key={s.n} d={arrow(def.steps[i], s)} fill="none" stroke="#586174" strokeWidth="1.4" markerEnd={`url(#head-${def.key})`} />
            ))}
          </svg>
          {def.steps.map((s) => {
            const { x, y } = box(s.lane, s.col);
            const hot = s.n === bottleneck;
            const state = steps.find((h) => h.n === s.n)?.state ?? 'ok';
            return (
              <div key={s.n} className={`map-box lane-${def.lanes[s.lane].tone}${hot ? ' is-bottleneck' : ''}${state === 'slow' && !hot ? ' is-slow' : ''}`} style={{ left: x, top: y, width: BOX_W, height: BOX_H }}>
                <span>
                  <b>{s.n}</b> · {s.label}
                </span>
                {hot ? <span className="map-hot">Bottleneck now</span> : null}
              </div>
            );
          })}
        </div>
      </div>
      {def.mapNote ? <p className="small muted ops-card-foot">{def.mapNote}</p> : null}
    </section>
  );
}

/* ------------------------------------------------------------------------ */
/* Step table, risks and SIPOC                                              */
/* ------------------------------------------------------------------------ */

export function StepTable({ def, steps }: { def: ProcessDef; steps: StepHealth[] }) {
  return (
    <section className="card ops-card" aria-labelledby={`steps-${def.key}`}>
      <div className="ops-card-head stack" style={{ gap: 4 }}>
        <h2 id={`steps-${def.key}`} className="card-title">
          Step by step
        </h2>
        <span className="small muted">What happens at each step, who does it, what record it leaves, and how it is performing now.</span>
      </div>
      <div className="table-wrap">
        <table className="table ops-steps" style={{ minWidth: 980 }}>
          <thead>
            <tr>
              <th>#</th>
              <th>What happens</th>
              <th>Who does it</th>
              <th>Record kept</th>
              <th>Target</th>
              <th>Average now</th>
              <th>Waiting here</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {def.steps.map((s) => {
              const h = steps.find((x) => x.n === s.n) as StepHealth;
              return (
                <tr key={s.n} className={h.state === 'stuck' ? 'row-stuck' : undefined}>
                  <td className="strong">{s.n}</td>
                  <td>
                    <span className="stack" style={{ gap: 2 }}>
                      <span className="strong small">{s.title}</span>
                      <span className="tiny muted">{s.what}</span>
                    </span>
                  </td>
                  <td className="small">{s.who}</td>
                  <td className="small">{s.record}</td>
                  <td className="small">{s.target}</td>
                  <td className={`small${h.state !== 'ok' && h.measured ? ` tone-${h.state === 'stuck' ? 'bad' : 'warn'}` : ''}`}>
                    {h.avg}
                    {h.measured ? null : <span className="tiny muted"> typical</span>}
                  </td>
                  <td className="small num">{h.waiting ?? ''}</td>
                  <td>
                    <HealthBadge state={h.state} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="tiny muted ops-card-foot">
        Averages are measured from our records over the last 30 days. Times marked "typical" come from the partners’ weekly reports, because those steps happen on
        their systems.
      </p>
    </section>
  );
}

export function RisksAndSipoc({ def, children }: { def: ProcessDef; children?: ReactNode }) {
  return (
    <div className="ops-pair">
      <section className="card ops-card" aria-labelledby={`risks-${def.key}`}>
        <div className="ops-card-head">
          <h2 id={`risks-${def.key}`} className="card-title">
            What can go wrong, and what we do
          </h2>
        </div>
        {def.risks.map((r) => (
          <div key={`${r.step}-${r.problem}`} className="risk-row">
            <div className="stack" style={{ gap: 2 }}>
              <span className="tiny muted">
                Step {r.step} · {r.freq}
              </span>
              <b className="small">{r.problem}</b>
            </div>
            <div className="stack" style={{ gap: 2 }}>
              <span className="tiny muted">What we do</span>
              <span className="small">{r.action}</span>
            </div>
          </div>
        ))}
      </section>
      <section className="card ops-card" aria-labelledby={`sipoc-${def.key}`}>
        <div className="ops-card-head stack" style={{ gap: 4 }}>
          <h2 id={`sipoc-${def.key}`} className="card-title">
            Process on one page (SIPOC)
          </h2>
          <span className="small muted">Items marked "provisional" still need to be confirmed.</span>
        </div>
        <div className="sipoc">
          {def.sipoc.map(([letter, label, text]) => (
            <div key={letter} className="sipoc-row">
              <span className="sipoc-letter">{letter}</span>
              <span className="stack" style={{ gap: 2 }}>
                <b className="small">{label}</b>
                <span className="small muted">{text}</span>
              </span>
            </div>
          ))}
        </div>
        {children}
      </section>
    </div>
  );
}

/** "64%" or "None yet". */
export function pct(ratio: number | null): string {
  if (ratio === null) return 'None yet';
  return `${Math.round(ratio * 100)}%`;
}
