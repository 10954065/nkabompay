import { useSearchParams } from 'react-router';
import { useNow } from '../../components/listing';
import { useStaff } from '../../components/OpsShell';
import { useQuery } from '../../hooks/useDb';
import { count } from '../../lib/money';
import { processDef } from '../../services/opsCatalog';
import { onboardingFigures, onboardingSteps, processHealth, span } from '../../services/opsHealth';
import { onboardingQueue } from '../../services/opsOnboarding';
import { ApplicationDialog } from './OnboardingApplication';
import { Kpis, ProcessHeader, ProcessMap, RisksAndSipoc, StepTable, pct } from './ProcessParts';

const DEF = processDef('onboarding');

function Queue({ onOpen }: { onOpen: (id: number) => void }) {
  const staff = useStaff();
  const now = useNow();
  const queue = useQuery(() => onboardingQueue(staff, now), [staff.userId, now]);
  return (
    <section className="card ops-card" aria-labelledby="queue-title">
      <div className="ops-card-head stack" style={{ gap: 4 }}>
        <h2 id="queue-title" className="card-title">
          Applications in progress right now
        </h2>
        <span className="small muted">Red means the application has waited longer than the step’s target. Open one to move it on.</span>
      </div>
      {queue.length === 0 ? (
        <p className="small muted ops-card-body">No application is waiting. New ones appear here as soon as a business submits.</p>
      ) : (
        <div className="table-wrap">
          <table className="table" style={{ minWidth: 880 }}>
            <thead>
              <tr>
                <th>Business</th>
                <th>Type and town</th>
                <th className="center">Step</th>
                <th>Waiting for</th>
                <th>Handled by</th>
                <th>Waiting</th>
              </tr>
            </thead>
            <tbody>
              {queue.map((q) => (
                <tr key={q.id} className="clickable" onClick={() => onOpen(q.id)}>
                  <td>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpen(q.id);
                      }}
                    >
                      {q.name}
                    </button>
                  </td>
                  <td className="small">{q.sector}</td>
                  <td className="center strong" title={q.stepTitle}>
                    {q.step}
                  </td>
                  <td className="small">{q.waiting}</td>
                  <td className="small">{q.handler}</td>
                  <td className={`small nowrap${q.late ? ' tone-bad strong' : ''}`}>{span(q.hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function OnboardingProcess() {
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const health = useQuery(() => processHealth('onboarding', now), [now]);
  const steps = useQuery(() => onboardingSteps(now), [now]);
  const f = useQuery(() => onboardingFigures(now), [now]);
  const open = Number(params.get('app')) || null;
  const setOpen = (id: number | null): void => {
    const next = new URLSearchParams(params);
    if (id) next.set('app', String(id));
    else next.delete('app');
    setParams(next, { replace: true });
  };
  return (
    <main className="ops-page">
      <ProcessHeader def={DEF} health={health} />
      <Kpis
        label="This week"
        items={[
          { label: 'Applications in progress', value: count(f.inProgress), sub: `${count(f.waitingOnMerchant)} waiting on the merchant` },
          { label: 'Went live this week', value: count(f.liveThisWeek), sub: `Last week: ${count(f.liveLastWeek)}` },
          {
            label: 'Average time to go live',
            value: f.avgDays === null ? 'None yet' : `${f.avgDays.toFixed(1)} days`,
            sub: 'Target 5 days, last 30 days',
            tone: f.avgDays !== null && f.avgDays > 5 ? 'bad' : undefined,
          },
          { label: 'Finished on time', value: pct(f.onTime), sub: `${f.onTimeCount[0]} of ${f.onTimeCount[1]}`, tone: f.onTime !== null && f.onTime < 0.7 ? 'warn' : undefined },
          { label: 'Documents late or incomplete', value: pct(f.docsLate), sub: 'Step 2 took more than a day' },
        ]}
      />
      <ProcessMap def={DEF} steps={steps} bottleneck={health.bottleneck} />
      <StepTable def={DEF} steps={steps} />
      <RisksAndSipoc def={DEF} />
      <Queue onOpen={setOpen} />
      {open ? <ApplicationDialog merchantId={open} onClose={() => setOpen(null)} /> : null}
    </main>
  );
}
