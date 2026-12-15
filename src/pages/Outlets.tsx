import { useState } from 'react';
import { Link } from 'react-router';
import { Icon } from '../components/Icon';
import { useNow } from '../components/listing';
import { Topbar } from '../components/Shell';
import { Badge, EmptyState, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import type { OutletRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant, useSession } from '../hooks/useSession';
import { ago } from '../lib/dates';
import { cedis, cedisWhole, count, percent } from '../lib/money';
import { FIRST_HOUR, METHOD_LABEL, OUTLET_REVIEW_SLA, OUTLET_STATUS_LABEL, counterList, fullAddress, outletAccess, outletCards, outletHeadline } from '../services/outlets';
import type { OutletActor, OutletCard } from '../services/outlets';
import { AddCounterDialog, AddOutletDialog } from './OutletDialogs';

const SUBTITLE = 'Performance and setup for each of your locations';
const STATUS_TONE: Record<OutletRow['status'], Tone> = { active: 'success', setup_review: 'pending', closed: 'neutral' };

/** "7am", "12pm", "9pm". */
function hourLabel(hour: number): string {
  const h = hour % 24;
  if (h === 0) return '12am';
  if (h === 12) return '12pm';
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

function plural(n: number, one: string, many: string): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

function HourBars({ hours }: { hours: number[] }) {
  const max = Math.max(...hours);
  const peak = hours.indexOf(max);
  const summary = max > 0 ? `Busiest hour: ${hourLabel(FIRST_HOUR + peak)} to ${hourLabel(FIRST_HOUR + peak + 1)}` : 'No payments in the last 30 days';
  return (
    <div className="hour-chart">
      <span className="small muted">Busiest hours</span>
      <div className="hour-bars" role="img" aria-label={summary}>
        {hours.map((value, i) => (
          <span
            key={FIRST_HOUR + i}
            className="hour-bar"
            style={{ height: `${max > 0 ? Math.max(6, Math.round((value / max) * 100)) : 6}%` }}
            title={`${hourLabel(FIRST_HOUR + i)}: ${cedisWhole(value)}`}
          />
        ))}
      </div>
      <div className="hour-axis tiny muted" aria-hidden="true">
        <span>{hourLabel(FIRST_HOUR)}</span>
        <span>{hourLabel(FIRST_HOUR + Math.floor(hours.length / 2))}</span>
        <span>{hourLabel(FIRST_HOUR + hours.length - 1)}</span>
      </div>
    </div>
  );
}

function OutletTile({ outlet }: { outlet: OutletCard }) {
  return (
    <article className="card outlet-card" aria-labelledby={`outlet-${outlet.id}`}>
      <div className="outlet-head">
        <div className="stack" style={{ gap: 2, minWidth: 0 }}>
          <h2 id={`outlet-${outlet.id}`} className="card-title" style={{ fontSize: 17 }}>
            {outlet.name}
          </h2>
          <span className="small muted">{fullAddress(outlet.address, outlet.city)}</span>
        </div>
        <Badge tone={STATUS_TONE[outlet.status]} plain>
          {OUTLET_STATUS_LABEL[outlet.status]}
        </Badge>
      </div>
      <dl className="outlet-figures">
        <div>
          <dt>Today</dt>
          <dd className="outlet-big">{cedisWhole(outlet.today)}</dd>
        </div>
        <div>
          <dt>Last 30 days</dt>
          <dd className="outlet-big">{cedisWhole(outlet.last30)}</dd>
        </div>
        <div>
          <dt>Average payment</dt>
          <dd>{outlet.average === null ? 'No payments yet' : cedis(outlet.average)}</dd>
        </div>
        <div>
          <dt>Success rate</dt>
          <dd>{outlet.successRate === null ? 'No payments yet' : percent(outlet.successRate)}</dd>
        </div>
      </dl>
      <HourBars hours={outlet.hours} />
      <div className="outlet-foot">
        <span className="small muted">
          {plural(outlet.counters, 'counter', 'counters')}
          {outlet.manager_name ? ` · Manager: ${outlet.manager_name}` : ''}
        </span>
        <Link to={`/transactions?outlet=${outlet.id}`} className="small strong">
          View payments
        </Link>
      </div>
    </article>
  );
}

type Dialog = 'outlet' | 'counter' | null;

export function Outlets() {
  const { merchant, membership, user, mode } = useMerchant();
  const { setMode } = useSession();
  const toast = useToast();
  const now = useNow();
  const [dialog, setDialog] = useState<Dialog>(null);
  const rights = outletAccess(membership, mode);
  const actor: OutletActor = { userId: user.id, name: `${user.first_name} ${user.last_name}`, membership };
  const scope = rights.outletId;
  const cards = useQuery(() => (rights.canView ? outletCards(merchant.id, mode, scope, now) : []), [merchant.id, mode, scope, now, rights.canView]);
  const counters = useQuery(() => (rights.canView ? counterList(merchant.id, mode, scope, now) : []), [merchant.id, mode, scope, now, rights.canView]);
  const headline = useQuery(() => outletHeadline(merchant.id, scope), [merchant.id, scope]);

  if (!rights.canView) {
    return (
      <>
        <Topbar title="Outlets" subtitle={SUBTITLE} />
        <main className="page">
          <section className="card">
            <EmptyState title="Outlet figures come from live payments">
              <p className="small">Developers work with test data. Switch to Test to see how each outlet is doing with test payments.</p>
              <button type="button" className="btn btn-primary" style={{ marginTop: 8 }} onClick={() => setMode('test')}>
                Switch to Test
              </button>
            </EmptyState>
          </section>
        </main>
      </>
    );
  }

  const outletDone = (name: string, caseReference: string): void => {
    setDialog(null);
    toast.show(`${name} added for review. NkabomPay onboarding answers within ${OUTLET_REVIEW_SLA} on case ${caseReference}.`);
  };
  const counterDone = (name: string, method: string): void => {
    setDialog(null);
    toast.show(method === 'payment_link' ? `${name} added.` : `${name} added. Its QR code is ready under Payment links & QR.`);
  };

  return (
    <>
      <Topbar title="Outlets" subtitle={SUBTITLE} />
      <main className="page">
        {mode === 'test' ? (
          <div className="notice notice-info" role="note">
            <span>You are looking at test payments. Switch to Live to see what each outlet really collected.</span>
          </div>
        ) : null}
        <div className="spread row-wrap" style={{ gap: 12 }}>
          <p className="muted">
            {plural(headline.outlets, 'outlet', 'outlets')} · {plural(headline.counters, 'counter', 'counters')} · {count(headline.staff)} staff with dashboard access
          </p>
          {rights.canAddOutlet ? (
            <button type="button" className="btn btn-primary" onClick={() => setDialog('outlet')}>
              <Icon name="plus" size={16} />
              Add outlet
            </button>
          ) : null}
        </div>

        {cards.length ? (
          <div className="outlet-grid">
            {cards.map((o) => (
              <OutletTile key={o.id} outlet={o} />
            ))}
          </div>
        ) : (
          <section className="card">
            <EmptyState title={scope !== null ? 'Your membership is not linked to an outlet' : 'No outlets yet'}>
              <p className="small">{scope !== null ? 'Ask an owner to link you to the outlet you manage.' : 'Add your first location to start collecting payments there.'}</p>
            </EmptyState>
          </section>
        )}

        <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="counters-title">
          <div className="spread card-head">
            <h2 id="counters-title" className="card-title">
              Counters and collection points
            </h2>
            {rights.canAddCounter && cards.length ? (
              <button type="button" className="btn btn-sm" onClick={() => setDialog('counter')}>
                <Icon name="plus" size={14} />
                Add counter
              </button>
            ) : null}
          </div>
          {counters.length === 0 ? (
            <EmptyState title="No counters yet">
              <p className="small">Add a counter to give each till its own QR code.</p>
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="table" style={{ minWidth: 640 }}>
                <thead>
                  <tr>
                    <th>Counter</th>
                    <th>Outlet</th>
                    <th>Method</th>
                    <th className="right">Today</th>
                    <th>Last payment</th>
                  </tr>
                </thead>
                <tbody>
                  {counters.map((c) => (
                    <tr key={c.id}>
                      <td className="strong">{c.name}</td>
                      <td>{c.outlet}</td>
                      <td>{METHOD_LABEL[c.method]}</td>
                      <td className="right num nowrap">{cedis(c.today)}</td>
                      <td className="nowrap small muted">{c.last_payment_at ? ago(c.last_payment_at, now) : 'No payments yet'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {dialog === 'outlet' ? <AddOutletDialog merchantId={merchant.id} actor={actor} onClose={() => setDialog(null)} onDone={outletDone} /> : null}
      {dialog === 'counter' ? (
        <AddCounterDialog
          merchantId={merchant.id}
          actor={actor}
          mode={mode}
          outlets={cards.map((o) => ({ id: o.id, name: o.name }))}
          scopeOutlet={scope}
          onClose={() => setDialog(null)}
          onDone={counterDone}
        />
      ) : null}
    </>
  );
}
