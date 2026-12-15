import { useState } from 'react';
import { Icon } from '../components/Icon';
import { errorMessage, useToast } from '../components/ui';
import { useQuery } from '../hooks/useDb';
import { useMerchant } from '../hooks/useSession';
import { dayMonth } from '../lib/dates';
import { cedis } from '../lib/money';
import { accountInReview, activeAccount, maskedAccount } from '../services/accountChange';
import type { AccountActor } from '../services/accountChange';
import { cancelApproval, decideApproval } from '../services/approvalDecisions';
import { decisionBlocker, ownerNames, pendingFor } from '../services/approvals';
import { allowed } from '../services/permissions';
import { MIN_PAYOUT } from '../services/settlements';
import { AccountChangeDialog } from './SettlementDialogs';

/** The settlement account card: where payouts go, and any change waiting for approval. */
export function SettlementAccountCard() {
  const { merchant, membership, user } = useMerchant();
  const toast = useToast();
  const [changing, setChanging] = useState(false);
  const name = `${user.first_name} ${user.last_name}`;
  const actor: AccountActor = { userId: user.id, name, membership };
  const active = useQuery(() => activeAccount(merchant.id), [merchant.id]);
  const review = useQuery(() => {
    const account = accountInReview(merchant.id);
    return account ? { account, request: pendingFor(merchant.id, 'settlement_account', account.id) } : null;
  }, [merchant.id]);
  const owners = useQuery(() => ownerNames(merchant.id), [merchant.id]);
  const canChange = allowed(membership, 'change_settlement_account');
  const request = review?.request ?? null;
  const blocker = request ? decisionBlocker(request, actor) : null;

  const act = (fn: () => void, message: string): void => {
    try {
      fn();
      toast.show(message);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };

  return (
    <section className="card card-pad stack" style={{ gap: 16 }} aria-labelledby="account-title">
      <h2 id="account-title" className="card-title">
        Settlement account
      </h2>
      {active ? (
        <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
          <span className="tile-icon" style={{ background: 'var(--neutral-bg)', color: 'var(--slate-2)', justifyContent: 'center' }}>
            <Icon name="bank" size={18} />
          </span>
          <span className="stack" style={{ gap: 2, minWidth: 0 }}>
            <span className="strong">{active.account_name}</span>
            <span className="small muted">
              {active.provider} · ••••{active.account_number.slice(-4)}
              {active.branch ? ` · ${active.branch}` : ''}
            </span>
          </span>
        </div>
      ) : (
        <p className="small muted">No settlement account is active yet.</p>
      )}
      <dl className="dl-pairs small">
        <dt>Schedule</dt>
        <dd>Next working day (T+1), by 10:00</dd>
        <dt>Minimum payout</dt>
        <dd>{cedis(MIN_PAYOUT)}</dd>
        <dt>Paid by</dt>
        <dd>Settlement bank partner</dd>
      </dl>

      {review ? (
        <div className="review-box stack" style={{ gap: 8 }} role="status">
          {request ? (
            <>
              <span className="small strong">Change to {maskedAccount(review.account)} is waiting for a second owner</span>
              <span className="tiny muted">
                Asked by {request.requested_by_name} · {dayMonth(request.created_at)}
              </span>
              {blocker === null ? (
                <span className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => act(() => decideApproval(request.id, merchant.id, 'approve', actor), 'Approved. The bank partner is now confirming the new account.')}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => act(() => decideApproval(request.id, merchant.id, 'decline', actor), 'Declined. Payouts carry on to the current account.')}
                  >
                    Decline
                  </button>
                </span>
              ) : request.requested_by === user.id ? (
                <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span className="tiny muted">Approvers: {owners.filter((o) => o !== name).join(', ') || 'another owner'}</span>
                  <button type="button" className="link-btn small" onClick={() => act(() => cancelApproval(request.id, merchant.id, actor), 'Request withdrawn.')}>
                    Withdraw request
                  </button>
                </span>
              ) : (
                <span className="tiny muted">Approvers: {owners.join(', ')} (owners)</span>
              )}
            </>
          ) : (
            <>
              <span className="small strong">The bank partner is confirming {maskedAccount(review.account)}</span>
              <span className="tiny muted">Payouts are paused until the account is confirmed. We tell you by SMS and email.</span>
            </>
          )}
        </div>
      ) : null}

      {canChange && !review ? (
        <button type="button" className="btn btn-block" onClick={() => setChanging(true)}>
          Request account change
        </button>
      ) : null}
      <p className="tiny muted">
        {canChange || review
          ? 'Changes need approval from two account owners and a new proof of account. Settlements pause for up to 2 working days.'
          : 'Only owners can change the settlement account, with a second owner approving.'}
      </p>

      {changing ? (
        <AccountChangeDialog
          merchantId={merchant.id}
          actor={actor}
          current={active}
          onClose={() => setChanging(false)}
          onDone={() => {
            setChanging(false);
            toast.show('Sent for approval. The other owners have been emailed.');
          }}
        />
      ) : null}
    </section>
  );
}
