import { useNow } from '../../components/listing';
import { useQuery } from '../../hooks/useDb';
import { cedis, cedisWhole, count } from '../../lib/money';
import { processDef } from '../../services/opsCatalog';
import {
  incidentFigures, incidentSteps, paymentFigures, paymentSteps, processHealth, settlementFigures, settlementSteps, span, supportFigures, supportSteps,
} from '../../services/opsHealth';
import type { PaymentFigures } from '../../services/opsHealth';
import { CaseDeskCard, DifferencesDesk, IncidentDesk } from './OpsDesks';
import { HealthBadge, Kpis, ProcessHeader, ProcessMap, RisksAndSipoc, StepTable, pct } from './ProcessParts';

/** Processes 2 to 5. Each page shares the map, step table and risks, with its own live figures. */

function Reasons({ f }: { f: PaymentFigures }) {
  return (
    <section className="card ops-card" aria-labelledby="reasons-title">
      <div className="ops-card-head stack" style={{ gap: 4 }}>
        <h2 id="reasons-title" className="card-title">
          Why payments failed today
        </h2>
        <span className="small muted">Share of today’s failed live payments, by the reason the partner gave.</span>
      </div>
      <div className="ops-card-body stack" style={{ gap: 12 }}>
        {f.reasons.length === 0 ? <p className="small muted">No payment has failed today.</p> : null}
        {f.reasons.map((r) => (
          <div key={r.reason} className="stack" style={{ gap: 4 }}>
            <div className="spread small">
              <span>{r.reason}</span>
              <span className="strong num">
                {Math.round(r.share * 100)}% <span className="muted">({count(r.count)})</span>
              </span>
            </div>
            <div className="bar-track" aria-hidden="true">
              <div className={`bar-fill${r.reason.startsWith('Network') ? ' bar-bad' : ' bar-warn'}`} style={{ width: `${Math.max(2, r.share * 100)}%` }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Methods({ f }: { f: PaymentFigures }) {
  return (
    <section className="card ops-card" aria-labelledby="methods-title">
      <div className="ops-card-head stack" style={{ gap: 4 }}>
        <h2 id="methods-title" className="card-title">
          Success rate by payment method
        </h2>
        <span className="small muted">Live payments today, across every merchant.</span>
      </div>
      <div className="table-wrap">
        <table className="table table-compact" style={{ minWidth: 520 }}>
          <thead>
            <tr>
              <th>Method</th>
              <th className="right">Share</th>
              <th className="right">Successful</th>
              <th className="right">Time to "Paid"</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {f.channels.map((c) => (
              <tr key={c.code}>
                <td className="small strong nowrap">{c.label}</td>
                <td className="small num right">{pct(c.share)}</td>
                <td className={`small num right${c.state !== 'ok' ? ' tone-bad strong' : ''}`}>{c.success === null ? 'None yet' : `${(c.success * 100).toFixed(1)}%`}</td>
                <td className="small num right">{c.seconds === null ? 'None yet' : `${Math.round(c.seconds)} sec`}</td>
                <td>
                  {c.incident ? (
                    <span className="health health-slow" title={`Incident ${c.incident}`}>
                      Incident
                    </span>
                  ) : (
                    <HealthBadge state={c.state} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function PaymentsProcess() {
  const now = useNow();
  const def = processDef('payments');
  const health = useQuery(() => processHealth('payments', now), [now]);
  const f = useQuery(() => paymentFigures(now), [now]);
  const steps = useQuery(() => paymentSteps(now, f), [now, f]);
  return (
    <main className="ops-page">
      <ProcessHeader def={def} health={health} />
      <Kpis
        label="Today"
        items={[
          { label: 'Payments today', value: count(f.attempts), sub: `${cedisWhole(f.volume)} collected` },
          { label: 'Successful', value: f.success === null ? 'None yet' : `${(f.success * 100).toFixed(1)}%`, sub: 'Normal day: 97%', tone: f.success !== null && f.success < 0.95 ? 'warn' : undefined },
          { label: 'Average time to "Paid"', value: f.avgSeconds === null ? 'None yet' : `${Math.round(f.avgSeconds)} sec`, sub: 'Target 30 sec' },
          { label: 'Waiting for a result now', value: count(f.pending), sub: 'Checked again every 2 minutes' },
          { label: 'Result unclear after 30 min', value: count(f.unclear), sub: 'Sent to Support (Process 4)', tone: f.unclear ? 'bad' : undefined },
        ]}
      />
      <ProcessMap def={def} steps={steps} bottleneck={health.bottleneck} />
      <StepTable def={def} steps={steps} />
      <div className="ops-pair ops-pair-even">
        <Reasons f={f} />
        <Methods f={f} />
      </div>
      <RisksAndSipoc def={def} />
    </main>
  );
}

export function SettlementProcess() {
  const now = useNow();
  const def = processDef('settlement');
  const health = useQuery(() => processHealth('settlement', now), [now]);
  const f = useQuery(() => settlementFigures(now), [now]);
  const steps = useQuery(() => settlementSteps(now, f), [now, f]);
  return (
    <main className="ops-page">
      <ProcessHeader def={def} health={health} />
      <Kpis
        label="Today"
        items={[
          { label: 'Payouts today', value: count(f.paidToday), sub: `${cedisWhole(f.paidTodayNet)} to merchants` },
          { label: 'Paid on time this week', value: pct(f.paidOnTime), sub: `${count(f.lateOrBounced)} late, ${count(f.bounced)} bounced` },
          { label: 'Open differences', value: count(f.openDifferences), sub: `${cedis(f.openAmount)} in total`, tone: f.openDifferences ? 'warn' : undefined },
          {
            label: 'Time to clear a difference',
            value: f.clearHours === null ? 'None open' : span(f.clearHours),
            sub: f.clearMeasuredOn === 'open' ? 'Open so far, target 2 days' : 'Target 2 days',
            tone: f.clearHours !== null && f.clearHours > 48 ? 'bad' : undefined,
          },
          { label: 'Batches paid this week', value: count(f.doneWeek), sub: 'Across every merchant' },
        ]}
      />
      <ProcessMap def={def} steps={steps} bottleneck={health.bottleneck} />
      <StepTable def={def} steps={steps} />
      <DifferencesDesk />
      <RisksAndSipoc def={def} />
    </main>
  );
}

export function SupportProcess() {
  const now = useNow();
  const def = processDef('support');
  const health = useQuery(() => processHealth('support', now), [now]);
  const f = useQuery(() => supportFigures(now), [now]);
  const steps = useQuery(() => supportSteps(now, f), [now, f]);
  return (
    <main className="ops-page">
      <ProcessHeader def={def} health={health} />
      <Kpis
        label="This week"
        items={[
          { label: 'Open cases', value: count(f.open), sub: `${count(f.withPartner)} waiting on partners, ${count(f.waitingOnMerchant)} on merchants` },
          { label: 'New today', value: count(f.newToday), sub: `${count(f.incidentToday)} linked to an incident` },
          { label: 'Average first reply', value: f.firstReplyHours === null ? 'None yet' : span(f.firstReplyHours), sub: 'Target 4 hours' },
          { label: 'Resolved within target', value: pct(f.onTime), sub: `${count(f.resolvedWeek)} resolved this week`, tone: f.onTime !== null && f.onTime < 0.8 ? 'warn' : undefined },
          { label: 'Merchant rating', value: f.rating === null ? 'None yet' : `${f.rating.toFixed(1)} / 5`, sub: `From ${count(f.ratings)} ratings` },
        ]}
      />
      <ProcessMap def={def} steps={steps} bottleneck={health.bottleneck} />
      <StepTable def={def} steps={steps} />
      <CaseDeskCard />
      <RisksAndSipoc def={def} />
    </main>
  );
}

export function IncidentsProcess() {
  const now = useNow();
  const def = processDef('incidents');
  const health = useQuery(() => processHealth('incidents', now), [now]);
  const f = useQuery(() => incidentFigures(now), [now]);
  const steps = useQuery(() => incidentSteps(now, f), [now, f]);
  const first = f.open[0];
  return (
    <main className="ops-page">
      <ProcessHeader def={def} health={health} />
      <Kpis
        label="This quarter"
        items={[
          { label: 'Open now', value: count(f.open.length), sub: first ? `${first.id} · Level ${first.level}` : 'Nothing open', tone: f.open.length ? 'warn' : undefined },
          { label: 'Incidents this quarter', value: count(f.quarter), sub: `${count(f.quarterPartner)} partner, ${count(f.quarter - f.quarterPartner)} our own` },
          { label: 'Average time to warn merchants', value: f.warnMinutes === null ? 'None yet' : span(f.warnMinutes / 60), sub: 'Target 30 min' },
          { label: 'Average time to fix', value: f.fixHours === null ? 'None yet' : span(f.fixHours), sub: 'Target 4 hours' },
          { label: 'Reviews written', value: `${f.reviews[0]} of ${f.reviews[1]}`, sub: 'For incidents fixed this quarter' },
        ]}
      />
      <IncidentDesk />
      <ProcessMap def={def} steps={steps} bottleneck={health.bottleneck} />
      <StepTable def={def} steps={steps} />
      <RisksAndSipoc def={def} />
    </main>
  );
}
