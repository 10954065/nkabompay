import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { PillTabs, useNow } from '../../components/listing';
import { Badge, useToast } from '../../components/ui';
import type { ChannelKind } from '../../db/types';
import { useQuery } from '../../hooks/useDb';
import { periodLabel, weekdayDayMonth } from '../../lib/dates';
import { downloadCsv } from '../../lib/files';
import { cedis, count, percent } from '../../lib/money';
import { upcomingPayout } from '../../services/metrics';
import { appOutlet, appReport, recentBatches } from '../../services/mobileApp';
import type { AppPeriod } from '../../services/mobileApp';
import { allowed } from '../../services/permissions';
import { filtersFromParams, transactionsCsv } from '../../services/transactions';
import { BATCH_STATUS, BatchDialog, batchWhen } from '../SettlementDialogs';
import { AppHeader, AppScreen, useAppActor } from './AppShell';

export function AppSettlements() {
  const { merchant, membership, mode } = useAppActor();
  const toast = useToast();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const canView = allowed(membership, 'view_settlements', mode);
  const live = mode === 'live';
  const payout = useQuery(() => (canView && live ? upcomingPayout(merchant.id) : null), [merchant.id, canView, live]);
  const batches = useQuery(() => (canView && live ? recentBatches(merchant.id) : []), [merchant.id, canView, live]);
  if (!canView) return <Navigate to="/app" replace />;
  const open = params.get('batch');
  return (
    <AppScreen tabs>
      <AppHeader title="Settlements" />
      {!live ? (
        <p className="small muted app-pad">Test payments are never paid out. Switch to live data in the account menu on Home to see payouts.</p>
      ) : (
        <>
          {payout ? (
            <div className="app-pad">
              <div className="app-payout">
                <span className="small muted">Next payout · {weekdayDayMonth(payout.payoutDay)}</span>
                <span className="app-big-amount num" style={{ fontSize: 28 }}>
                  {cedis(payout.net)}
                </span>
                <span className="small muted">Paid by the bank partner{payout.account ? ` to Bank ••••${payout.account}` : ''}</span>
              </div>
            </div>
          ) : null}
          <section className="app-section" aria-labelledby="batches-title">
            <div className="app-section-head">
              <h2 id="batches-title" className="app-section-title">
                Payout batches
              </h2>
            </div>
            {batches.length === 0 ? <p className="small muted app-empty">No payouts yet.</p> : null}
            {batches.map((b) => (
              <button key={b.id} type="button" className="app-row app-row-button" onClick={() => setParams({ batch: b.reference })}>
                <span className="app-row-main">
                  <span className="app-row-title">{periodLabel(b.period_start, b.period_end)}</span>
                  <span className="app-row-meta">
                    {b.reference} · {batchWhen(b)}
                  </span>
                </span>
                <span className="app-row-side">
                  <span className="app-row-amount num">{cedis(b.net)}</span>
                  <Badge tone={BATCH_STATUS[b.status].tone} plain>
                    {BATCH_STATUS[b.status].label}
                  </Badge>
                </span>
              </button>
            ))}
          </section>
        </>
      )}
      {open ? (
        <BatchDialog
          merchantId={merchant.id}
          reference={open}
          canExport={allowed(membership, 'export', mode)}
          at={now}
          onClose={() => setParams({})}
          onExported={(n) => toast.show(`Exported ${count(n)} ${n === 1 ? 'payment' : 'payments'}.`)}
        />
      ) : null}
    </AppScreen>
  );
}

const KIND_LABEL: Record<ChannelKind, string> = { momo: 'Mobile money', card: 'Card', bank: 'Bank transfer' };
const PERIODS: { value: AppPeriod; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
];

export function AppReports() {
  const { actor, merchant, membership, mode } = useAppActor();
  const toast = useToast();
  const at = useNow();
  const [period, setPeriod] = useState<AppPeriod>('today');
  const canView = allowed(membership, 'view_transactions', mode);
  const outletId = appOutlet(actor, mode);
  const report = useQuery(() => (canView ? appReport(merchant.id, mode, outletId, period, at) : null), [merchant.id, mode, outletId, period, at, canView]);
  if (!canView || !report) return <Navigate to="/app" replace />;
  const download = (): void => {
    const { csv, count: rows } = transactionsCsv({ merchantId: merchant.id, mode, outletId: appOutlet(actor, mode), at }, filtersFromParams(new URLSearchParams({ range: period })));
    downloadCsv(`nkabompay-payments-${period === 'today' ? 'today' : 'last-7-days'}.csv`, csv);
    toast.show(`Downloaded ${count(rows)} ${rows === 1 ? 'payment' : 'payments'}.`);
  };
  const top = Math.max(1, ...report.byKind.map((k) => k.amount));
  return (
    <AppScreen>
      <AppHeader title="Reports" back="/app" />
      <div className="app-pad stack" style={{ gap: 16 }}>
        <PillTabs label="Period" tabs={PERIODS} value={period} onChange={setPeriod} />
        <div className="app-figures">
          <div>
            <span className="small muted">Collected</span>
            <span className="strong num">{cedis(report.collected)}</span>
          </div>
          <div>
            <span className="small muted">Payments</span>
            <span className="strong num">{count(report.successful)}</span>
          </div>
          <div>
            <span className="small muted">Success rate</span>
            <span className="strong num">{report.successRate === null ? 'None yet' : percent(report.successRate)}</span>
          </div>
        </div>
        <div className="app-card app-card-pad stack" style={{ gap: 12 }}>
          <span className="strong" style={{ fontSize: 14 }}>
            By payment method
          </span>
          {report.byKind.length === 0 ? <span className="small muted">No successful payments in this period.</span> : null}
          {report.byKind.map((k) => (
            <div key={k.kind} className="stack" style={{ gap: 6 }}>
              <div className="spread small">
                <span>
                  {KIND_LABEL[k.kind]} · {count(k.count)}
                </span>
                <span className="strong num">{cedis(k.amount)}</span>
              </div>
              <div className="app-bar-track" aria-hidden="true">
                <span style={{ width: `${(k.amount / top) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
        {outletId === null && report.byOutlet.length > 1 ? (
          <div className="app-card">
            {report.byOutlet.map((o) => (
              <div key={o.name} className="app-kv">
                <span className="muted">{o.name}</span>
                <span className="num">{cedis(o.amount)}</span>
              </div>
            ))}
          </div>
        ) : null}
        {allowed(membership, 'export', mode) ? (
          <button type="button" className="btn app-btn" onClick={download}>
            Download payments (CSV)
          </button>
        ) : null}
        <Link to="/reports" className="small" style={{ textAlign: 'center' }}>
          Statements and scheduled reports are on the full dashboard
        </Link>
      </div>
    </AppScreen>
  );
}
