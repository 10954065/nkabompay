import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Icon } from '../components/Icon';
import { useNow } from '../components/listing';
import { Topbar } from '../components/Shell';
import { Badge, EmptyState, useToast } from '../components/ui';
import { useQuery } from '../hooks/useDb';
import { useMerchant, useSession } from '../hooks/useSession';
import { dayKey, fromDayKey, monthLong, payoutDayFor, periodLabel, weekdayDayMonth, workingDaysBetween } from '../lib/dates';
import { downloadCsv } from '../lib/files';
import { cedis, count } from '../lib/money';
import { DIFFERENCE_TITLE, batchMonths, batchesCsv, batchesForMonth, batchesInReview, payoutSummary } from '../services/payouts';
import type { PayoutSummary, ReviewBatch } from '../services/payouts';
import { allowed } from '../services/permissions';
import { BATCH_STATUS, BatchDialog, batchWhen } from './SettlementDialogs';
import { SettlementAccountCard } from './SettlementAccount';

const SUBTITLE = 'When and how your money reaches your bank account';

const HOW_IT_WORKS: [string, string, string][] = [
  ['Today', 'You collect card, MoMo and bank payments.', 'var(--green-light)'],
  ['After midnight', 'The PSP partner batches them and takes fees.', 'var(--green-light)'],
  ['Next working day, by 10:00', 'The bank partner pays the batch to you.', 'var(--green)'],
  ['Same day', 'NkabomPay checks the bank file for differences.', 'var(--warn-dot)'],
];

function unbatchedNote(s: PayoutSummary, now: Date): string {
  const days = s.unbatched.payoutDays;
  if (days.length === 0) return 'Nothing waiting to be batched';
  if (days.length === 1 && days[0] === payoutDayFor(dayKey(now))) return `Today's payments · settles ${weekdayDayMonth(fromDayKey(days[0]))}`;
  return `${count(s.unbatched.count)} payments · settles from ${weekdayDayMonth(fromDayKey(days[0]))}`;
}

function Figures({ summary, now }: { summary: PayoutSummary; now: Date }) {
  const { next, settled, review } = summary;
  return (
    <section aria-label="Key figures" className="kpis">
      <div className="card kpi">
        <span className="kpi-label">{next ? `Next settlement · ${weekdayDayMonth(fromDayKey(next.payoutDay))}` : 'Next settlement'}</span>
        <span className="kpi-value">{next ? cedis(next.net) : 'Nothing due'}</span>
        <span className="small muted">
          {summary.onHold
            ? 'Paused until the bank partner confirms your new account'
            : next
              ? `${count(next.count)} ${next.scheduled ? 'transactions' : 'payments so far'} · batch ${next.reference}`
              : 'New payments settle the next working day'}
        </span>
      </div>
      <div className="card kpi">
        <span className="kpi-label">Collected, not yet batched</span>
        <span className="kpi-value">{cedis(summary.unbatched.net)}</span>
        <span className="small muted">{unbatchedNote(summary, now)}</span>
      </div>
      <div className="card kpi">
        <span className="kpi-label">Settled in {settled.month}</span>
        <span className="kpi-value">{cedis(settled.net)}</span>
        <span className="small muted">
          {count(settled.batches)} {settled.batches === 1 ? 'batch' : 'batches'} · fees {cedis(settled.fees)}
        </span>
      </div>
      <div className="card kpi">
        <span className="kpi-label row" style={{ gap: 6 }}>
          {review.items ? <span className="legend-dot" style={{ background: 'var(--warn-dot)', borderRadius: '50%', width: 7, height: 7 }} /> : null}
          Under review
        </span>
        <span className="kpi-value">{cedis(review.amount)}</span>
        <span className="small muted">
          {review.items
            ? `${count(review.items)} ${review.items === 1 ? 'item' : 'items'} in ${review.batches.join(', ')}${review.answerBy ? ` · answer by ${weekdayDayMonth(review.answerBy)}` : ''}`
            : 'Every batch matched'}
        </span>
      </div>
    </section>
  );
}

function ReviewCard({ review, now }: { review: ReviewBatch; now: Date }) {
  const { batch, differences } = review;
  const bounced = batch.status === 'bounced';
  const paid = batch.paid_at ? weekdayDayMonth(batch.paid_at) : weekdayDayMonth(batch.due_at);
  const items = differences.length === 1 ? '1 item' : `${differences.length} items`;
  const steps = [
    { label: 'Found by daily check', note: `${weekdayDayMonth(review.foundAt)}, at payout`, state: 'done' },
    { label: 'Raised with bank partner', note: review.raisedAt ? `${weekdayDayMonth(review.raisedAt)}${review.caseReference ? `, case ${review.caseReference}` : ''}` : 'Today', state: review.raisedAt ? 'done' : 'current' },
    {
      label: 'Bank partner checking',
      note: review.raisedAt ? `${workingDaysBetween(review.raisedAt, now)} working ${workingDaysBetween(review.raisedAt, now) === 1 ? 'day' : 'days'} so far` : 'Next',
      state: review.raisedAt ? 'current' : 'next',
    },
    { label: 'Resolved', note: review.caseDue ? `Expected by ${weekdayDayMonth(review.caseDue)}` : 'We tell you by SMS and email', state: 'next' },
  ];
  return (
    <section className="card review-card" aria-labelledby={`review-${batch.id}`}>
      <div className="review-head">
        <span className="tile-icon" style={{ background: 'var(--warn-bg)', color: 'var(--warn-fg)', justifyContent: 'center', width: 40, height: 40 }}>
          <Icon name={bounced ? 'alert' : 'search'} size={18} />
        </span>
        <div className="stack" style={{ gap: 6, flex: 1, minWidth: 0 }}>
          <div className="row-wrap" style={{ gap: 10 }}>
            <h2 id={`review-${batch.id}`} className="card-title" style={{ fontSize: 17 }}>
              {bounced ? `Batch ${batch.reference} was returned by the bank` : `Batch ${batch.reference} is under review`}
            </h2>
            <Badge tone={bounced ? 'failed' : 'pending'}>{bounced ? 'Returned' : 'Under review'}</Badge>
          </div>
          <p className="small muted">
            {bounced
              ? `The bank partner could not pay this batch on ${paid}. The money is held safely by the PSP partner until it can be paid again.`
              : `This batch was paid on ${paid}. Our daily check found ${items} that do not match the bank partner's file, worth ${cedis(review.amount)} in total. Everything else in the batch is matched.`}
          </p>
        </div>
        {review.caseReference ? (
          <Link className="btn" to={`/support?case=${review.caseReference}`}>
            View case {review.caseReference}
          </Link>
        ) : null}
      </div>

      <ol className="progress" aria-label="Progress">
        {steps.map((s) => (
          <li key={s.label} className={`progress-step ${s.state}`} aria-current={s.state === 'current' ? 'step' : undefined}>
            <span className="progress-dot">{s.state === 'done' ? <Icon name="check" size={12} strokeWidth={3} /> : null}</span>
            <span className="small strong">{s.label}</span>
            <span className="tiny muted">{s.note}</span>
          </li>
        ))}
      </ol>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>What does not match</th>
              <th className="right">Amount</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {differences.map((d) => (
              <tr key={d.id}>
                <td>
                  <div className="cell-main">{DIFFERENCE_TITLE[d.kind]}</div>
                  <div className="small muted" style={{ maxWidth: 420 }}>
                    {d.description}
                  </div>
                  {d.transaction_reference ? (
                    <Link className="mono tiny" to={`/transactions/${d.transaction_reference}`}>
                      {d.transaction_reference}
                    </Link>
                  ) : null}
                </td>
                <td className="right num nowrap strong">{cedis(d.amount)}</td>
                <td>
                  <Badge tone="pending">Checking</Badge>
                </td>
              </tr>
            ))}
            <tr>
              <td className="strong">Total under review</td>
              <td className="right num nowrap strong">{cedis(review.amount)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>

      <div className="review-foot">
        <div className="stack" style={{ gap: 6 }}>
          <span className="small strong">What you need to do</span>
          <span className="small muted">
            {bounced
              ? 'Request a change to a working settlement account. The batch is paid again as soon as the bank partner confirms it.'
              : `Nothing for now. When the bank partner confirms, ${cedis(review.amount)} is added to your next settlement and we tell you by SMS and email. If a payment did not go through, the case explains why.`}
          </span>
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <span className="small strong">Who is handling it</span>
          <span className="small muted">Settlement bank partner, followed up by {review.owner ?? 'the reconciliation team'} from the NkabomPay reconciliation team.</span>
        </div>
      </div>
    </section>
  );
}

function HowItWorks() {
  return (
    <section className="card card-pad stack" style={{ gap: 14 }} aria-labelledby="how-title">
      <h2 id="how-title" className="card-title">
        How settlement works
      </h2>
      <ul className="how-list">
        {HOW_IT_WORKS.map(([when, what, colour]) => (
          <li key={when}>
            <span className="how-dot" style={{ background: colour }} />
            <span className="stack" style={{ gap: 2 }}>
              <span className="small strong">{when}</span>
              <span className="small muted">{what}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AllMatched() {
  return (
    <section className="card card-pad row" style={{ gap: 14, alignItems: 'flex-start' }}>
      <span className="tile-icon" style={{ background: 'var(--ok-bg)', color: 'var(--green)', justifyContent: 'center', width: 40, height: 40 }}>
        <Icon name="check" size={18} />
      </span>
      <span className="stack" style={{ gap: 4 }}>
        <span className="card-title">Every paid batch is matched</span>
        <span className="small muted">Our daily check compares each payout with the bank partner's file. If anything differs, it shows here with who is handling it.</span>
      </span>
    </section>
  );
}

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <>
      <Topbar title="Settlements" subtitle={SUBTITLE} />
      <main className="page">
        <section className="card">
          <EmptyState title={title}>{children}</EmptyState>
        </section>
      </main>
    </>
  );
}

export function Settlements() {
  const { merchant, membership, mode } = useMerchant();
  const { setMode } = useSession();
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const now = useNow();
  const [month, setMonth] = useState<string | null>(null);
  const canView = allowed(membership, 'view_settlements');
  const canExport = allowed(membership, 'export');
  const live = mode === 'live' && canView;
  const summary = useQuery(() => (live ? payoutSummary(merchant.id, now) : null), [merchant.id, now, live]);
  const reviews = useQuery(() => (live ? batchesInReview(merchant.id) : []), [merchant.id, live]);
  const months = useQuery(() => (live ? batchMonths(merchant.id) : []), [merchant.id, live]);
  const shownMonth = month && months.includes(month) ? month : months[0] ?? null;
  const rows = useQuery(() => (shownMonth ? batchesForMonth(merchant.id, shownMonth) : []), [merchant.id, shownMonth]);
  const openBatch = params.get('batch');

  if (!canView) {
    return (
      <Notice title="Settlements are shown to owners, finance and accountants">
        <p className="small">Payout batches cover the whole business. Ask an owner if you need a statement.</p>
      </Notice>
    );
  }
  if (mode === 'test' || !summary) {
    return (
      <Notice title="Test payments are never paid out">
        <p className="small">Switch to Live to see your settlement batches and payouts.</p>
        <button type="button" className="btn btn-primary" style={{ marginTop: 8 }} onClick={() => setMode('live')}>
          Switch to Live
        </button>
      </Notice>
    );
  }

  const showBatch = (reference: string | null): void => {
    const next = new URLSearchParams(params);
    if (reference) next.set('batch', reference);
    else next.delete('batch');
    setParams(next, { replace: true });
  };
  const exportMonth = (): void => {
    if (!shownMonth || rows.length === 0) return;
    downloadCsv(`nkabompay-settlements-${shownMonth}.csv`, batchesCsv(rows));
    toast.show(`Exported ${count(rows.length)} ${rows.length === 1 ? 'batch' : 'batches'}.`);
  };

  return (
    <>
      <Topbar title="Settlements" subtitle={SUBTITLE} />
      <main className="page" style={{ gap: 20 }}>
        <div className="notice notice-info" role="note">
          <span className="row" style={{ alignItems: 'flex-start' }}>
            <Icon name="info" size={16} />
            <span>
              Funds are held by the licensed PSP partner and paid out by the settlement bank partner. NkabomPay shows you the settlement information it receives from them and flags any differences.
            </span>
          </span>
        </div>

        <Figures summary={summary} now={now} />

        <div className="cols" style={{ gap: 20, alignItems: 'flex-start' }}>
          <div className="col-main stack" style={{ gap: 20 }}>
            {reviews.length ? reviews.map((r) => <ReviewCard key={r.batch.id} review={r} now={now} />) : <AllMatched />}
          </div>
          <div className="col-side stack" style={{ gap: 20 }}>
            <SettlementAccountCard />
            <HowItWorks />
          </div>
        </div>

        <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="batches-title">
          <div className="spread" style={{ padding: '18px 20px' }}>
            <h2 id="batches-title" className="card-title">
              Settlement batches
            </h2>
            <div className="row" style={{ gap: 10 }}>
              <label className="sr-only" htmlFor="batch-month">
                Month
              </label>
              <select id="batch-month" className="select select-sm" value={shownMonth ?? ''} onChange={(e) => setMonth(e.target.value)} disabled={months.length === 0}>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthLong(`${m}-01T00:00:00.000Z`)}
                  </option>
                ))}
              </select>
              {canExport ? (
                <button type="button" className="btn btn-sm" onClick={exportMonth} disabled={rows.length === 0}>
                  Export
                </button>
              ) : null}
            </div>
          </div>
          {rows.length === 0 ? (
            <EmptyState title="No settlement batches yet">
              <p className="small">Your first batch is created the night after your first successful payment.</p>
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="table table-compact" style={{ minWidth: 860 }}>
                <thead>
                  <tr>
                    <th>Batch</th>
                    <th>Payments from</th>
                    <th className="right">Count</th>
                    <th className="right">Gross</th>
                    <th className="right">Fees</th>
                    <th className="right">Net paid</th>
                    <th>Status</th>
                    <th>Reconciled</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((b) => (
                    <tr key={b.id} className={`clickable${b.open_differences ? ' row-warn' : ''}`} onClick={() => showBatch(b.reference)}>
                      <td>
                        <button type="button" className="link-btn mono" style={{ color: 'var(--ink)' }} onClick={(e) => { e.stopPropagation(); showBatch(b.reference); }}>
                          {b.reference}
                        </button>
                      </td>
                      <td>
                        <div className="cell-main nowrap">{periodLabel(b.period_start, b.period_end)}</div>
                        <div className="cell-sub nowrap">{batchWhen(b)}</div>
                      </td>
                      <td className="right num">{count(b.txn_count)}</td>
                      <td className="right num nowrap">{cedis(b.gross)}</td>
                      <td className="right num nowrap muted">{cedis(b.fees)}</td>
                      <td className="right num nowrap">
                        <div className="strong">{cedis(b.net)}</div>
                        {b.refunds ? <div className="cell-sub">after {cedis(b.refunds)} refunds</div> : null}
                      </td>
                      <td>
                        <Badge tone={BATCH_STATUS[b.status].tone}>{BATCH_STATUS[b.status].label}</Badge>
                      </td>
                      <td className="nowrap">
                        {b.open_differences ? (
                          <span className="row small" style={{ gap: 6, color: 'var(--warn-fg)' }}>
                            <Icon name="alert" size={14} />
                            {b.open_differences === 1 ? '1 difference' : `${b.open_differences} differences`}
                          </span>
                        ) : b.reconciliation === 'matched' ? (
                          <span className="small" style={{ color: 'var(--green)' }}>
                            Matched
                          </span>
                        ) : (
                          <span className="small muted">Not yet</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {openBatch ? (
        <BatchDialog
          merchantId={merchant.id}
          reference={openBatch}
          canExport={canExport}
          at={now}
          onClose={() => showBatch(null)}
          onExported={(n) => toast.show(`Exported ${count(n)} ${n === 1 ? 'payment' : 'payments'}.`)}
        />
      ) : null}
    </>
  );
}
