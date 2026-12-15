import { useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { PillTabs } from '../../components/listing';
import { TxnBadge } from '../../components/ui';
import { useQuery } from '../../hooks/useDb';
import { dayMonthTime, weekdayDayMonth } from '../../lib/dates';
import { cedis } from '../../lib/money';
import { appOutlet, appPayments, canSeePayment, canSendReceipt, takenByName } from '../../services/mobileApp';
import type { AppStatusFilter } from '../../services/mobileApp';
import { allowed } from '../../services/permissions';
import { supportAccess } from '../../services/support';
import { paidWith, refundTotals, transactionDetail } from '../../services/transactions';
import type { TxnDetail } from '../../services/transactions';
import { AppHeader, AppScreen, PaymentRow, useAppActor } from './AppShell';
import { ConcernSheet, ReceiptSheet } from './AppSheets';

const PAGE = 20;
const STATUS_TABS: { value: AppStatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'successful', label: 'Successful' },
  { value: 'pending', label: 'Pending' },
  { value: 'failed', label: 'Failed' },
];

function statusParam(value: string | null): AppStatusFilter {
  return STATUS_TABS.some((t) => t.value === value) ? (value as AppStatusFilter) : 'all';
}

export function AppPayments() {
  const { actor, merchant, membership, mode } = useAppActor();
  const [params, setParams] = useSearchParams();
  const status = statusParam(params.get('status'));
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const outletId = appOutlet(actor, mode);
  const canView = allowed(membership, 'view_transactions', mode);
  const list = useQuery(() => (canView ? appPayments(merchant.id, mode, outletId, { status, q }, limit) : { rows: [], total: 0 }), [merchant.id, mode, outletId, status, q, limit, canView]);
  if (!canView) return <Navigate to="/app" replace />;
  const pick = (next: AppStatusFilter): void => {
    setLimit(PAGE);
    setParams(next === 'all' ? {} : { status: next }, { replace: true });
  };
  return (
    <AppScreen tabs>
      <AppHeader title="Payments" />
      <div className="app-pad stack" style={{ gap: 12 }}>
        <label className="sr-only" htmlFor="app-search">
          Search payments
        </label>
        <input
          id="app-search"
          type="search"
          className="input"
          placeholder="Search name or reference"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setLimit(PAGE);
          }}
        />
        <PillTabs label="Payment status" tabs={STATUS_TABS} value={status} onChange={pick} />
      </div>
      <section className="app-section" aria-label="Payments">
        {list.rows.length === 0 ? <p className="small muted app-empty">No payments match.</p> : null}
        {list.rows.map((row) => (
          <PaymentRow key={row.reference} row={row} />
        ))}
        {list.rows.length < list.total ? (
          <button type="button" className="btn app-more" onClick={() => setLimit((n) => n + PAGE)}>
            Show more ({list.total - list.rows.length} left)
          </button>
        ) : null}
      </section>
    </AppScreen>
  );
}

function settledText(d: TxnDetail): string {
  if (d.settlement?.paid_at) return `Bank partner · paid ${weekdayDayMonth(d.settlement.paid_at)}`;
  if (d.settlement) return `Bank partner · ${weekdayDayMonth(d.settlement.due_at)}`;
  return d.txn.mode === 'test' ? 'Not paid out (test payment)' : 'Bank partner · next payout';
}

function Line({ label, value, strong = false, mono = false }: { label: string; value: string; strong?: boolean; mono?: boolean }) {
  return (
    <div className={`app-kv${strong ? ' strong' : ''}`}>
      <span className={strong ? undefined : 'muted'}>{label}</span>
      <span className={mono ? 'mono' : undefined}>{value}</span>
    </div>
  );
}

export function AppPayment() {
  const { reference = '' } = useParams();
  const { actor, merchant, membership } = useAppActor();
  const [sheet, setSheet] = useState<'receipt' | 'concern' | null>(null);
  const detail = useQuery(() => {
    const d = transactionDetail(merchant.id, reference);
    return d && canSeePayment(actor, d.txn) ? d : null;
  }, [merchant.id, reference, actor.userId, membership?.role]);
  const takenBy = useQuery(() => takenByName(detail?.txn.taken_by ?? null), [detail?.txn.taken_by]);
  if (!detail) {
    return (
      <AppScreen>
        <AppHeader title="Payment" back="/app/payments" />
        <div className="app-pad stack" style={{ gap: 8 }}>
          <p className="strong">Payment not found</p>
          <p className="small muted">{reference} is not a payment you can see. Check the reference, or ask an owner.</p>
          <Link to="/app/payments" className="btn" style={{ alignSelf: 'flex-start' }}>
            Back to payments
          </Link>
        </div>
      </AppScreen>
    );
  }
  const t = detail.txn;
  const ok = t.status === 'successful';
  const canReceipt = canSendReceipt(actor, t);
  const refunded = refundTotals(detail.refunds).processed;
  const canRaise = supportAccess(membership).canAct;
  const where = detail.outlet ? `${detail.outlet.name}${detail.counter ? ` · ${detail.counter.name}` : ''}` : 'Online';
  const footer = (
    <div className="app-foot-grid" style={{ gridTemplateColumns: canReceipt && canRaise ? 'repeat(2, minmax(0, 1fr))' : '1fr' }}>
      {canReceipt ? (
        <button type="button" className="btn app-btn" onClick={() => setSheet('receipt')}>
          Share receipt
        </button>
      ) : null}
      {canRaise ? (
        <button type="button" className="btn btn-primary app-btn" onClick={() => setSheet('concern')}>
          Raise concern
        </button>
      ) : null}
    </div>
  );
  return (
    <AppScreen footer={canReceipt || canRaise ? footer : undefined}>
      <AppHeader title="Payment" back="/app/payments" />
      <div className="app-pad stack" style={{ gap: 16 }}>
        <div className="app-detail-head">
          <span className="app-big-amount num">{cedis(t.amount)}</span>
          <TxnBadge status={t.status} />
          <span className="small muted" style={{ textAlign: 'center' }}>
            {t.payer_name} · {paidWith(detail.channelLabel, t.payer_contact)}
          </span>
        </div>
        <div className="app-card">
          <Line label="Date" value={dayMonthTime(t.created_at)} />
          <Line label="Outlet" value={where} />
          {ok ? <Line label="Partner fee" value={cedis(t.fee)} /> : null}
          {ok ? <Line label="You receive" value={cedis(t.net)} strong /> : null}
          {refunded ? <Line label="Refunded" value={`−${cedis(refunded)}`} /> : null}
          {t.failure_reason ? <Line label="Why it failed" value={t.failure_reason} /> : null}
          {t.description ? <Line label="Note" value={t.description} /> : null}
          {takenBy ? <Line label="Taken by" value={takenBy} /> : null}
          <Line label="Reference" value={t.reference} mono />
        </div>
        <div className="app-card app-card-pad stack" style={{ gap: 12 }}>
          <span className="strong" style={{ fontSize: 14 }}>
            Who is responsible
          </span>
          <div className="app-kv-plain">
            <span className="muted">Processed by</span>
            <span>Licensed PSP partner</span>
          </div>
          {ok ? (
            <div className="app-kv-plain">
              <span className="muted">Settled by</span>
              <span>{settledText(detail)}</span>
            </div>
          ) : null}
          <div className="app-kv-plain">
            <span className="muted">Support by</span>
            <span>NkabomPay</span>
          </div>
        </div>
      </div>
      {sheet === 'receipt' ? <ReceiptSheet detail={detail} onClose={() => setSheet(null)} /> : null}
      {sheet === 'concern' ? <ConcernSheet reference={t.reference} onClose={() => setSheet(null)} /> : null}
    </AppScreen>
  );
}
