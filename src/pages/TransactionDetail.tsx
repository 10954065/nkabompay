import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/Icon';
import { Topbar } from '../components/Shell';
import { Badge, EmptyState, TxnBadge, errorMessage, useToast } from '../components/ui';
import type { RefundRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant } from '../hooks/useSession';
import { dayMonth, shortDate, weekdayDayMonth } from '../lib/dates';
import { downloadBlob } from '../lib/files';
import { cedis } from '../lib/money';
import { allowed, outletScope } from '../services/permissions';
import { receiptFileName, receiptHtml } from '../services/receipts';
import { approveRefund, isRequester } from '../services/refunds';
import { supportAccess } from '../services/support';
import type { Actor } from '../services/refunds';
import { takenByName } from '../services/mobileApp';
import { buildTimeline, collectedThrough, paidWith, refundTotals, transactionDetail } from '../services/transactions';
import type { TxnDetail } from '../services/transactions';
import { ConcernDialog, DeclineRefundDialog, RefundDialog } from './TransactionDialogs';

const SUBTITLE = 'Every payment received across your outlets and channels';

/** "Thu 3 Dec 2026, 10:42:18" (Accra time is UTC). */
function fullTime(at: string): string {
  return `${weekdayDayMonth(at)} ${at.slice(0, 4)}, ${at.slice(11, 19)}`;
}

function feePercent(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

function Detail({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="dl-item">
      <dt>{label}</dt>
      <dd className={mono ? 'mono' : undefined}>{children}</dd>
    </div>
  );
}

function Party({ icon, tone, label, name, detail }: { icon: IconName; tone: 'neutral' | 'ok'; label: string; name: string; detail: string }) {
  return (
    <div className="row" style={{ alignItems: 'flex-start', gap: 12 }}>
      <span className="tile-icon" style={tone === 'ok' ? { background: 'var(--ok-bg)', color: 'var(--ok-fg)' } : { background: 'var(--neutral-bg)', color: 'var(--neutral-fg)' }}>
        <Icon name={icon} size={16} />
      </span>
      <span className="stack" style={{ gap: 2 }}>
        <span className="tiny muted">{label}</span>
        <span className="strong" style={{ fontSize: 14 }}>
          {name}
        </span>
        <span className="small muted">{detail}</span>
      </span>
    </div>
  );
}

function settlementText(d: TxnDetail): ReactNode {
  const t = d.txn;
  if (t.mode === 'test') return 'Test payments are never settled';
  if (d.settlement) {
    return (
      <Link to="/settlements" className="strong" style={{ fontWeight: 500 }}>
        {d.settlement.reference} · {weekdayDayMonth(d.settlement.paid_at ?? d.settlement.due_at)}
      </Link>
    );
  }
  return t.status === 'successful' ? 'Joins the next batch' : 'Not settled';
}

function Breakdown({ d }: { d: TxnDetail }) {
  const t = d.txn;
  const refunds = refundTotals(d.refunds);
  const capped = d.feeCap !== null && t.fee === d.feeCap;
  const line = (label: string, value: string, strong = false): ReactNode => (
    <div className="spread" style={strong ? { fontSize: 15, fontWeight: 600 } : { fontSize: 14 }}>
      <span style={strong ? undefined : { color: 'var(--slate-2)' }}>{label}</span>
      <span className="num">{value}</span>
    </div>
  );
  if (t.status !== 'successful') {
    const why = t.status === 'pending' ? 'Fees apply once the payment succeeds.' : t.status === 'reversed' ? 'The partner returned this payment to the payer.' : 'Nothing was collected, so no fee applies.';
    return (
      <section className="card card-pad stack" style={{ gap: 14 }}>
        <h2 className="card-title">Amount breakdown</h2>
        {line('Amount attempted', cedis(t.amount))}
        <p className="small muted">{why}</p>
      </section>
    );
  }
  return (
    <section className="card card-pad stack" style={{ gap: 14 }}>
      <h2 className="card-title">Amount breakdown</h2>
      {line('Amount paid', cedis(t.amount))}
      {line(`Partner processing fee (${feePercent(d.feeBps)}${capped ? ', capped' : ''})`, `− ${cedis(t.fee)}`)}
      {line('NkabomPay service fee', 'Included in plan')}
      <div className="divider" />
      {line('You receive', cedis(t.net), true)}
      {refunds.processed > 0 ? (
        <>
          {line('Refunded to payer', `− ${cedis(refunds.processed)}`)}
          {line('Net after refunds', cedis(t.net - refunds.processed), true)}
        </>
      ) : null}
      {refunds.inProgress > 0 ? <p className="small muted">A refund of {cedis(refunds.inProgress)} is in progress.</p> : null}
    </section>
  );
}

type ApprovalProps = { refund: RefundRow; canApprove: boolean; onApprove: () => void; onDecline: () => void };

function ApprovalNotice({ refund, canApprove, onApprove, onDecline }: ApprovalProps) {
  return (
    <div className="notice" role="status">
      <span className="row" style={{ alignItems: 'flex-start' }}>
        <Icon name="clock" />
        <span>
          <strong>{refund.requested_by}</strong> asked to refund {cedis(refund.amount)} ({refund.reference}). {canApprove ? 'Approve it to send it to the PSP partner.' : 'Waiting for an Owner to approve.'}
        </span>
      </span>
      {canApprove ? (
        <span className="row" style={{ gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={onDecline}>
            Decline
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={onApprove}>
            Approve refund
          </button>
        </span>
      ) : null}
    </div>
  );
}

function NotFound({ reference }: { reference: string }) {
  return (
    <>
      <Topbar title="Transactions" subtitle={SUBTITLE} />
      <main className="page">
        <section className="card">
          <EmptyState title="Payment not found">
            <p className="small">
              We could not find <span className="mono">{reference}</span> for this business, or your role cannot open it.
            </p>
            <Link to="/transactions" className="btn btn-sm" style={{ marginTop: 8 }}>
              Back to transactions
            </Link>
          </EmptyState>
        </section>
      </main>
    </>
  );
}

type Dialog = { kind: 'refund' } | { kind: 'concern' } | { kind: 'decline'; refund: RefundRow } | null;

export function TransactionDetail() {
  const { reference = '' } = useParams();
  const { merchant, membership, user } = useMerchant();
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const detail = useQuery(() => transactionDetail(merchant.id, reference), [merchant.id, reference]);
  const takenBy = useQuery(() => takenByName(detail?.txn.taken_by ?? null), [detail?.txn.taken_by]);
  const txnMode = detail?.txn.mode ?? 'live';
  const ownOutlet = outletScope(membership, 'view_transactions', txnMode);
  if (!detail || !allowed(membership, 'view_transactions', txnMode) || (ownOutlet !== null && detail.txn.outlet_id !== ownOutlet)) {
    return <NotFound reference={reference} />;
  }

  const t = detail.txn;
  const name = `${user.first_name} ${user.last_name}`;
  const actor: Actor = { userId: user.id, name, membership };
  const canRefund = allowed(membership, 'request_refunds', t.mode);
  const canApprove = allowed(membership, 'approve_refunds', t.mode);
  const refunds = refundTotals(detail.refunds);
  const waiting = detail.refunds.filter((r) => r.status === 'awaiting_approval');
  const timeline = buildTimeline(detail);

  const downloadReceipt = (): void => {
    downloadBlob(receiptFileName(t.reference), new Blob([receiptHtml(detail, merchant)], { type: 'text/html' }));
    toast.show('Receipt downloaded.');
  };
  const approve = (refund: RefundRow): void => {
    try {
      approveRefund(refund.id, merchant.id, actor);
      toast.show(`Refund ${refund.reference} approved and sent to the PSP partner.`);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  const refundSent = (refund: RefundRow): void => {
    setDialog(null);
    toast.show(
      refund.status === 'awaiting_approval'
        ? `Refund ${refund.reference} is waiting for an Owner to approve.`
        : `Refund ${refund.reference} sent to the PSP partner. It usually completes within minutes.`,
    );
  };

  return (
    <>
      <Topbar title="Transactions" subtitle={SUBTITLE} />
      <main className="page" style={{ gap: 20 }}>
        <nav aria-label="Breadcrumb" className="breadcrumb">
          <Link to="/transactions">Transactions</Link>
          <span aria-hidden="true">/</span>
          <span className="mono" aria-current="page">
            {t.reference}
          </span>
        </nav>

        <section className="card card-pad spread" style={{ gap: 20 }}>
          <div className="stack" style={{ gap: 8 }}>
            <div className="row-wrap" style={{ gap: 12 }}>
              <span className="detail-amount num">{cedis(t.amount)}</span>
              <TxnBadge status={t.status} />
              {refunds.processed > 0 ? <Badge tone="neutral">{refunds.processed >= t.amount ? 'Refunded' : 'Partly refunded'}</Badge> : null}
              {t.mode === 'test' ? <Badge tone="pending">Test payment</Badge> : null}
            </div>
            <span className="small muted" style={{ fontSize: 14 }}>
              From {t.payer_name} · {paidWith(detail.channelLabel, t.payer_contact)} · {fullTime(t.created_at)}
            </span>
          </div>
          <div className="row-wrap">
            {t.status !== 'pending' ? (
              <button type="button" className="btn" onClick={downloadReceipt}>
                <Icon name="download" size={16} strokeWidth={2} />
                Download receipt
              </button>
            ) : null}
            {canRefund && t.status === 'successful' ? (
              <button type="button" className="btn" onClick={() => setDialog({ kind: 'refund' })}>
                Request refund
              </button>
            ) : null}
            <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'concern' })}>
              Raise a concern
            </button>
          </div>
        </section>

        {waiting.map((r) => (
          <ApprovalNotice key={r.id} refund={r} canApprove={canApprove && !isRequester(r, actor)} onApprove={() => approve(r)} onDecline={() => setDialog({ kind: 'decline', refund: r })} />
        ))}
        {detail.dispute ? (
          <div className="notice notice-bad" role="status">
            <span>
              The customer disputed this payment. Case {detail.dispute.case_reference}, respond by {weekdayDayMonth(detail.dispute.respond_by)}.
            </span>
            {supportAccess(membership).seesAll ? <Link to={`/support?case=${detail.dispute.case_reference}`}>Open the case</Link> : null}
          </div>
        ) : null}
        {detail.incident ? (
          <div className="notice notice-info" role="status">
            <span>
              This happened during partner incident {detail.incident.id}: {detail.incident.title}.
            </span>
          </div>
        ) : null}

        <div className="cols" style={{ gap: 20, alignItems: 'flex-start' }}>
          <div className="col-main stack" style={{ gap: 20 }}>
            <section className="card card-pad stack" style={{ gap: 16 }}>
              <h2 className="card-title">Payment details</h2>
              <dl className="dl-grid">
                <Detail label="NkabomPay reference" mono>
                  {t.reference}
                </Detail>
                <Detail label="Partner reference" mono>
                  {t.psp_reference ?? 'Not issued'}
                </Detail>
                <Detail label="Channel">{detail.channelLabel}</Detail>
                <Detail label="Collected through">{collectedThrough(detail)}</Detail>
                {takenBy ? <Detail label="Taken by">{takenBy}</Detail> : null}
                <Detail label="Outlet">{detail.outlet?.name ?? 'Online'}</Detail>
                <Detail label="Outlet manager">{detail.outlet?.manager ?? 'Not set'}</Detail>
                <Detail label="Customer">
                  {detail.customer ? (
                    <Link to={`/customers?customer=${detail.customer.id}`} className="strong" style={{ fontWeight: 500 }}>
                      {detail.customer.name}
                    </Link>
                  ) : (
                    t.payer_name
                  )}
                </Detail>
                <Detail label="Customer note">{t.description ?? 'None'}</Detail>
                {t.failure_reason ? <Detail label="Why it failed">{t.failure_reason}</Detail> : null}
                <Detail label="Settlement batch">{settlementText(detail)}</Detail>
              </dl>
            </section>

            <section className="card card-pad stack" style={{ gap: 16 }}>
              <h2 className="card-title">Timeline</h2>
              <ol className="timeline">
                {timeline.map((e) => (
                  <li key={e.key} className={`timeline-item timeline-${e.tone}`}>
                    <span className="timeline-dot" aria-hidden="true" />
                    <div className="stack" style={{ gap: 2 }}>
                      <span style={{ fontWeight: 500, fontSize: 14 }}>{e.title}</span>
                      <span className="small muted">
                        {e.meta}
                        {e.at ? ` · ${dayMonth(e.at)}, ${e.at.slice(11, 19)}` : ''}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>

          <div className="col-side stack" style={{ gap: 20 }}>
            <Breakdown d={detail} />
            <section className="card card-pad stack" style={{ gap: 16 }}>
              <div className="stack" style={{ gap: 4 }}>
                <h2 className="card-title">Who is responsible</h2>
                <span className="small muted">Contact the right party for faster answers.</span>
              </div>
              <Party icon="lock" tone="neutral" label="Payment processed by" name="Licensed PSP partner" detail="Authorised the payment and holds it until settlement" />
              <Party
                icon="bank"
                tone="neutral"
                label="Settled by"
                name="Settlement bank partner"
                detail={detail.accountLast4 ? `Pays the net amount into account ••••${detail.accountLast4}` : 'Pays the net amount into your bank account'}
              />
              <Party icon="shield" tone="ok" label="Reporting and support by" name="NkabomPay" detail="Records, reports and routes your concerns" />
            </section>
            <p className="tiny muted">Recorded {shortDate(t.created_at)}. Times are Accra time.</p>
          </div>
        </div>
      </main>

      {dialog?.kind === 'refund' ? <RefundDialog detail={detail} actor={actor} onClose={() => setDialog(null)} onDone={refundSent} /> : null}
      {dialog?.kind === 'decline' ? (
        <DeclineRefundDialog
          refund={dialog.refund}
          actor={actor}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            toast.show(`Refund ${dialog.refund.reference} declined.`);
          }}
        />
      ) : null}
      {dialog?.kind === 'concern' ? (
        <ConcernDialog
          detail={detail}
          raisedBy={name}
          raisedByUser={user.id}
          onClose={() => setDialog(null)}
          onDone={(ref) => {
            setDialog(null);
            toast.show(`Case ${ref} opened. NkabomPay will reply on the Support page.`);
          }}
        />
      ) : null}
    </>
  );
}
