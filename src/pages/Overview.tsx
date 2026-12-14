import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/Icon';
import { Topbar } from '../components/Shell';
import { TxnBadge } from '../components/ui';
import { useQuery } from '../hooks/useDb';
import { useMerchant } from '../hooks/useSession';
import { DAYS_LONG, dayMonth, greeting, longDate, startOfDay, time24, weekdayDayMonth } from '../lib/dates';
import { cedis, cedisShort, count, percent } from '../lib/money';
import {
  PERIOD_LABEL, activeNotices, attention, channelShares, outletTotals, recentTransactions, todaySummary, upcomingPayout, volumeSeries,
} from '../services/metrics';
import type { Period } from '../services/metrics';

const KIND_LABEL = { momo: 'Mobile money', card: 'Card', bank: 'Bank transfer' } as const;
const KIND_COLOR = { momo: '#0B6E4F', card: '#5FB38E', bank: '#E3B45C' } as const;
const KIND_PARTNER = { momo: 'PSP partner', card: 'PSP partner', bank: 'bank partner' } as const;
const CHART_HEIGHT = 180;
const TICK_MS = 30_000;

/** Re-renders every 30 seconds so "today" figures and relative times stay current. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function niceMax(value: number): number {
  if (value <= 0) return 1000;
  const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
  const steps = [1, 2, 2.5, 5, 10];
  const step = steps.find((s) => s * magnitude >= value) ?? 10;
  return step * magnitude;
}

function VolumeChart({ merchantId, mode, period, now }: { merchantId: number; mode: 'live' | 'test'; period: Period; now: Date }) {
  const { buckets, total, from } = useQuery(() => volumeSeries(merchantId, mode, period, now), [merchantId, mode, period, now]);
  const peak = Math.max(...buckets.map((b) => b.momo + b.card + b.bank), 0);
  const max = niceMax(peak);
  const best = buckets.reduce((a, b) => (b.momo + b.card + b.bank > a.momo + a.card + a.bank ? b : a), buckets[0]);
  const range = period === 'today' ? `Today, by hour` : `${dayMonth(from)} to ${dayMonth(now)}`;
  const scale = (v: number): number => Math.round((v / max) * CHART_HEIGHT);
  const showEvery = buckets.length > 16 ? 2 : 1;
  return (
    <section className="card card-pad col-main stack" style={{ gap: 20 }}>
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <div className="stack" style={{ gap: 4 }}>
          <h2 className="card-title">Payment volume</h2>
          <span className="small muted">
            {range}, {cedis(total).replace(/\.\d\d$/, '')} in total
          </span>
        </div>
        <div className="row-wrap small" style={{ gap: 16, color: 'var(--slate-2)' }}>
          {(Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).map((k) => (
            <span key={k} className="row" style={{ gap: 6 }}>
              <span className="legend-dot" style={{ background: KIND_COLOR[k] }} />
              {KIND_LABEL[k]}
            </span>
          ))}
        </div>
      </div>
      <div className="row" style={{ gap: 12, alignItems: 'stretch' }}>
        <div aria-hidden="true" className="tiny muted" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', height: CHART_HEIGHT + 20, paddingBottom: 20, textAlign: 'right', minWidth: 28 }}>
          <span>{cedisShort(max)}</span>
          <span>{cedisShort(max / 2)}</span>
          <span>0</span>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            role="img"
            aria-label={peak ? `Payment volume by ${period === 'today' ? 'hour' : 'day'}, highest ${period === 'today' ? `at ${best.label}:00` : `on ${best.label}`} at ${cedis(peak)}` : 'No payments in this period yet'}
            style={{
              display: 'flex', alignItems: 'flex-end', gap: buckets.length > 20 ? 4 : 8, height: CHART_HEIGHT, borderBottom: '1px solid var(--line)',
              background: `linear-gradient(var(--track) 1px, transparent 1px) 0 0 / 100% ${CHART_HEIGHT / 2}px`,
            }}
          >
            {buckets.map((b) => {
              const sum = b.momo + b.card + b.bank;
              return (
                <div key={b.key} title={`${b.label}: ${cedis(sum)}`} style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', height: '100%', gap: 1 }}>
                  {b.bank ? <div style={{ height: scale(b.bank), background: KIND_COLOR.bank, borderRadius: '3px 3px 0 0' }} /> : null}
                  {b.card ? <div style={{ height: scale(b.card), background: KIND_COLOR.card, borderRadius: b.bank ? 0 : '3px 3px 0 0' }} /> : null}
                  {b.momo ? <div style={{ height: scale(b.momo), background: KIND_COLOR.momo, borderRadius: b.bank || b.card ? 0 : '3px 3px 0 0' }} /> : null}
                </div>
              );
            })}
          </div>
          <div className="tiny muted" style={{ display: 'flex', gap: buckets.length > 20 ? 4 : 8, marginTop: 6 }}>
            {buckets.map((b, i) => (
              <span key={b.key} style={{ flex: 1, textAlign: 'center', visibility: i % showEvery === 0 ? 'visible' : 'hidden' }}>
                {b.label}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function AttentionItem({ to, icon, bg, fg, title, detail }: { to: string; icon: IconName; bg: string; fg: string; title: string; detail: string }) {
  return (
    <Link to={to} className="attention-item">
      <span className="tile-icon" style={{ background: bg, color: fg }}>
        <Icon name={icon} size={16} />
      </span>
      <span className="stack" style={{ gap: 2 }}>
        <span className="strong" style={{ fontWeight: 500 }}>
          {title}
        </span>
        <span className="small muted">{detail}</span>
      </span>
    </Link>
  );
}

export function Overview() {
  const { merchant, user, mode } = useMerchant();
  const navigate = useNavigate();
  const now = useNow();
  const [period, setPeriod] = useState<Period>('14d');
  const id = merchant.id;

  const summary = useQuery(() => todaySummary(id, mode, now), [id, mode, now]);
  const shares = useQuery(() => channelShares(id, mode, now), [id, mode, now]);
  const outlets = useQuery(() => outletTotals(id, mode, now), [id, mode, now]);
  const recent = useQuery(() => recentTransactions(id, mode), [id, mode]);
  const todo = useQuery(() => attention(id, mode, now), [id, mode, now]);
  const notices = useQuery(() => activeNotices(merchant.approved_channels ?? merchant.requested_channels), [merchant.approved_channels, merchant.requested_channels]);
  const payout = useQuery(() => (mode === 'live' ? upcomingPayout(id) : null), [id, mode]);

  const lastWeekday = DAYS_LONG[now.getUTCDay()];
  const firstDayLive = mode === 'live' && merchant.live_at !== null && merchant.live_at >= startOfDay(now).toISOString();
  const items = [
    todo.failedToday > 0 && (
      <AttentionItem key="f" to="/transactions?status=failed" icon="failed" bg="var(--bad-bg)" fg="var(--bad-fg)" title={`${count(todo.failedToday)} failed ${todo.failedToday === 1 ? 'payment' : 'payments'} today`} detail={todo.topFailure ? `Mostly: ${todo.topFailure.toLowerCase()}` : 'See the reasons'} />
    ),
    todo.disputes.count > 0 && (
      <AttentionItem key="d" to="/support" icon="scale" bg="var(--warn-bg)" fg="var(--warn-fg)" title={`${todo.disputes.count} customer ${todo.disputes.count === 1 ? 'dispute' : 'disputes'} open`} detail={todo.disputes.respondBy ? `Respond by ${weekdayDayMonth(todo.disputes.respondBy)} · with PSP partner` : 'With PSP partner'} />
    ),
    todo.differences && (
      <AttentionItem key="s" to="/settlements" icon="bank" bg="var(--neutral-bg)" fg="var(--neutral-fg)" title={`Batch ${todo.differences.reference} has ${todo.differences.count} ${todo.differences.count === 1 ? 'difference' : 'differences'}`} detail={`${cedis(todo.differences.amount)} under review with bank partner`} />
    ),
    todo.statement && <AttentionItem key="r" to="/reports" icon="file" bg="var(--ok-bg)" fg="var(--ok-fg)" title={`${todo.statement.name} is ready`} detail={`Generated ${dayMonth(todo.statement.created_at)}`} />,
    merchant.status === 'onboarding' && (
      <AttentionItem key="o" to="/onboarding" icon="clock" bg="var(--warn-bg)" fg="var(--warn-fg)" title="Your application is being checked" detail={merchant.waiting_on ?? 'NkabomPay is reviewing it'} />
    ),
  ].filter(Boolean);

  return (
    <>
      <Topbar title="Overview" subtitle={`${longDate(now)} · All outlets`} />
      <main className="page">
        <div className="spread">
          <div className="stack" style={{ gap: 4 }}>
            <h1 style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.01em' }}>
              {greeting(now)}, {user.first_name}
            </h1>
            <p className="muted">Here is how {merchant.trading_name} is doing today.</p>
          </div>
          <div className="row-wrap">
            <label className="row small muted" style={{ gap: 8 }}>
              Period
              <select className="select select-sm" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
                {(Object.keys(PERIOD_LABEL) as Period[]).map((p) => (
                  <option key={p} value={p}>
                    {PERIOD_LABEL[p]}
                  </option>
                ))}
              </select>
            </label>
            <Link to="/payments" className="btn btn-primary">
              <Icon name="plus" size={16} strokeWidth={2.2} />
              New payment link
            </Link>
          </div>
        </div>

        {notices.map((n) => (
          <div key={n.id} className="notice" role="status">
            <span className="row" style={{ alignItems: 'flex-start' }}>
              <Icon name="clock" />
              {n.merchant_notice}
            </span>
            <Link to="/support">Status details</Link>
          </div>
        ))}

        <section aria-label="Key figures" className="kpis">
          <div className="card kpi">
            <span className="kpi-label">Collected today</span>
            <span className="kpi-value">{cedis(summary.collected)}</span>
            {summary.change === null ? (
              <span className="small muted">
                {firstDayLive ? 'Your first day live' : summary.baselinePayments === 0 ? `No sales last ${lastWeekday} to compare` : `Too early to compare with last ${lastWeekday}`}
              </span>
            ) : (
              <span className={`small ${summary.change >= 0 ? 'up' : 'down'}`}>
                {summary.change >= 0 ? '+' : '-'}
                {percent(Math.abs(summary.change), 1)} vs last {lastWeekday}
              </span>
            )}
          </div>
          <div className="card kpi">
            <span className="kpi-label">Transactions today</span>
            <span className="kpi-value">{count(summary.count)}</span>
            <span className="small muted">
              {count(summary.successful)} successful · {count(summary.failed)} failed
            </span>
          </div>
          <div className="card kpi">
            <span className="kpi-label">Success rate</span>
            <span className="kpi-value">{summary.successRate === null ? 'No data' : percent(summary.successRate, 1)}</span>
            {mode === 'test' ? (
              <span className="small muted">Set by the test numbers you use</span>
            ) : summary.rateDelta === null ? (
              <span className="small muted">{firstDayLive ? 'Your first day live' : 'Compared with the last 7 days'}</span>
            ) : (
              <span className={`small ${summary.rateDelta >= -0.05 ? 'up' : 'down'}`}>
                {summary.rateDelta >= 0 ? '+' : '-'}
                {Math.abs(summary.rateDelta).toFixed(1)} pts{summary.rateDelta < -0.5 && notices.length ? ' · mobile money delays' : ' vs last 7 days'}
              </span>
            )}
          </div>
          {payout ? (
            <Link to="/settlements" className="card kpi kpi-dark">
              <span className="kpi-label">Next settlement · {weekdayDayMonth(payout.payoutDay)}</span>
              <span className="kpi-value">{cedis(payout.net)}</span>
              <span className="small">{payout.account ? `To bank account ••••${payout.account} by bank partner` : 'Paid by the bank partner'}</span>
            </Link>
          ) : (
            <div className="card kpi kpi-dark">
              <span className="kpi-label">Next settlement</span>
              <span className="kpi-value">{mode === 'test' ? 'Test mode' : cedis(0)}</span>
              <span className="small">{mode === 'test' ? 'Test payments are never settled' : 'Nothing waiting to be paid'}</span>
            </div>
          )}
        </section>

        <div className="cols">
          <VolumeChart merchantId={id} mode={mode} period={period} now={now} />
          <section className="card card-pad col-side stack" style={{ gap: 18 }}>
            <h2 className="card-title">Today by channel</h2>
            {shares.map((c) => (
              <div key={c.kind} className="stack" style={{ gap: 8 }}>
                <div className="spread">
                  <span style={{ fontWeight: 500 }}>{KIND_LABEL[c.kind]}</span>
                  <span className="num">{cedis(c.amount)}</span>
                </div>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${Math.round(c.share * 100)}%`, background: KIND_COLOR[c.kind] }} />
                </div>
                <span className="tiny muted">
                  {Math.round(c.share * 100)}% · {count(c.count)} {c.count === 1 ? 'payment' : 'payments'} · via {KIND_PARTNER[c.kind]}
                </span>
              </div>
            ))}
            <div className="divider" />
            <h2 className="card-title">Today by outlet</h2>
            {outlets.map((o) => (
              <div key={o.id} className="spread">
                <span>{o.name}</span>
                <span className="num" style={{ fontWeight: 500 }}>
                  {cedis(o.amount)}
                </span>
              </div>
            ))}
            <Link to="/outlets" className="strong">
              Compare outlets
            </Link>
          </section>
        </div>

        <div className="cols">
          <section className="card col-main" style={{ overflow: 'hidden' }}>
            <div className="spread" style={{ padding: '18px 24px' }}>
              <span className="row">
                <h2 className="card-title">Recent transactions</h2>
                <span className="row tiny muted" style={{ gap: 6 }}>
                  <span className="live-dot" />
                  Updating live
                </span>
              </span>
              <Link to="/transactions" className="strong">
                View all
              </Link>
            </div>
            <div className="table-wrap">
              <table className="table" style={{ minWidth: 620 }}>
                <thead>
                  <tr>
                    <th>Payer</th>
                    <th>Channel</th>
                    <th>Outlet</th>
                    <th className="right">Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 32 }}>
                        {mode === 'test' ? 'No test payments yet. Try one from the Developers page.' : 'No payments yet. They appear here the moment a customer pays.'}
                      </td>
                    </tr>
                  ) : null}
                  {recent.map((t) => (
                    <tr key={t.id} className="clickable" onClick={() => navigate(`/transactions/${t.reference}`)}>
                      <td>
                        <div className="cell-main">
                          <Link to={`/transactions/${t.reference}`} style={{ color: 'var(--ink)' }}>
                            {t.payer_name}
                          </Link>
                        </div>
                        <div className="cell-sub">{time24(t.created_at)}</div>
                      </td>
                      <td style={{ color: 'var(--slate-2)' }}>{t.channel_label}</td>
                      <td style={{ color: 'var(--slate-2)' }}>{t.outlet ?? 'Online'}</td>
                      <td className="right num" style={{ fontWeight: 500 }}>
                        {cedis(t.amount)}
                      </td>
                      <td>
                        <TxnBadge status={t.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="card card-pad col-side stack" style={{ gap: 4 }}>
            <h2 className="card-title" style={{ marginBottom: 10 }}>
              Needs your attention
            </h2>
            {items.length ? items : <p className="small muted">Nothing needs you right now. Payments are flowing normally.</p>}
          </section>
        </div>
      </main>
    </>
  );
}
