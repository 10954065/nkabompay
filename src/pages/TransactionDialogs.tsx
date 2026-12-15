import { useState } from 'react';
import type { FormEvent } from 'react';
import { Field, Modal, errorMessage } from '../components/ui';
import type { RefundRow } from '../db/types';
import { cedis, parseCedis } from '../lib/money';
import { CASE_ROUTES, openCase, validateCase } from '../services/cases';
import { access } from '../services/permissions';
import { declineRefund, refundBlocker, refundableAmount, requestRefund } from '../services/refunds';
import type { Actor } from '../services/refunds';
import type { TxnDetail } from '../services/transactions';

/** The dialogs on a transaction: refund, decline a refund, and raise a concern. */

const REFUND_REASONS = [
  'Customer returned the order',
  'Customer was charged twice',
  'Order could not be delivered',
  'Wrong amount was charged',
  'Other',
];

type RefundDialogProps = {
  detail: TxnDetail;
  actor: Actor;
  onClose: () => void;
  onDone: (refund: RefundRow) => void;
};

export function RefundDialog({ detail, actor, onClose, onDone }: RefundDialogProps) {
  const txn = detail.txn;
  const left = refundableAmount(txn);
  const blocker = refundBlocker(txn);
  const needsApproval = access(actor.membership, 'request_refunds') === 'with_approval';
  const [amount, setAmount] = useState((left / 100).toFixed(2));
  const [reason, setReason] = useState(REFUND_REASONS[0]);
  const [details, setDetails] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const pesewas = parseCedis(amount);
    if (pesewas === null) {
      setError('Enter the amount to refund, for example 50.00.');
      return;
    }
    const extra = details.trim();
    const fullReason = reason === 'Other' ? extra : extra ? `${reason}. ${extra}` : reason;
    try {
      onDone(requestRefund({ merchantId: txn.merchant_id, reference: txn.reference, amount: pesewas, reason: fullReason, actor }));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  if (blocker) {
    return (
      <Modal title="This payment cannot be refunded" onClose={onClose}>
        <p className="muted">{blocker}</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Refund this payment" description={`${txn.payer_name} paid ${cedis(txn.amount)} by ${detail.channelLabel}.`} onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <Field label="Amount to refund" error={error ?? undefined} hint={`Up to ${cedis(left)} can be refunded.`}>
          {(id, describedBy) => (
            <div className="input-group">
              <span className="input-addon">GH₵</span>
              <input id={id} className="input num" inputMode="decimal" value={amount} aria-describedby={describedBy} aria-invalid={Boolean(error)} onChange={(e) => setAmount(e.target.value)} />
            </div>
          )}
        </Field>
        <Field label="Reason">
          {(id) => (
            <select id={id} className="select" value={reason} onChange={(e) => setReason(e.target.value)}>
              {REFUND_REASONS.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          )}
        </Field>
        <Field label={reason === 'Other' ? 'Tell the partner why' : 'Details for the partner (optional)'}>
          {(id) => <textarea id={id} className="textarea" maxLength={240} value={details} onChange={(e) => setDetails(e.target.value)} />}
        </Field>
        <div className="notice notice-info small">
          The PSP partner returns the money to the payer&apos;s {detail.channelKind === 'card' ? 'card' : detail.channelKind === 'bank' ? 'bank account' : 'wallet'}. The amount comes off your next settlement.
        </div>
        {needsApproval ? <div className="notice small">An Owner must approve refunds you request before they go to the partner.</div> : null}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {needsApproval ? 'Ask an Owner to approve' : 'Send refund'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

type DeclineDialogProps = { refund: RefundRow; actor: Actor; onClose: () => void; onDone: () => void };

export function DeclineRefundDialog({ refund, actor, onClose, onDone }: DeclineDialogProps) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    try {
      declineRefund(refund.id, refund.merchant_id, actor, note);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Decline refund ${refund.reference}`} description={`${refund.requested_by} asked to refund ${cedis(refund.amount)}.`} onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit}>
        <Field label="Note for the requester (optional)" error={error ?? undefined}>
          {(id) => <textarea id={id} className="textarea" maxLength={240} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-danger">
            Decline refund
          </button>
        </div>
      </form>
    </Modal>
  );
}

type ConcernDialogProps = { detail: TxnDetail; raisedBy: string; raisedByUser: number; onClose: () => void; onDone: (reference: string) => void };

export function ConcernDialog({ detail, raisedBy, raisedByUser, onClose, onDone }: ConcernDialogProps) {
  const route = CASE_ROUTES.payment;
  const [subject, setSubject] = useState(`Question about payment ${detail.txn.reference}`);
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validateCase({ subject, description });
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      onDone(openCase({ merchantId: detail.txn.merchant_id, topic: 'payment', subject, description, raisedBy, raisedByUser, transactionId: detail.txn.id }));
    } catch (e) {
      setErrors({ description: errorMessage(e) });
    }
  };
  return (
    <Modal title="Raise a concern" description="NkabomPay looks into it and brings in the partner if needed." onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <Field label="Title" error={errors.subject}>
          {(id, describedBy) => <input id={id} className="input" maxLength={120} value={subject} aria-describedby={describedBy} aria-invalid={Boolean(errors.subject)} onChange={(e) => setSubject(e.target.value)} />}
        </Field>
        <Field label="What happened?" error={errors.description} hint="For example: the customer says the money left their wallet but the payment shows failed.">
          {(id, describedBy) => (
            <textarea id={id} className="textarea" maxLength={1000} value={description} aria-describedby={describedBy} aria-invalid={Boolean(errors.description)} onChange={(e) => setDescription(e.target.value)} />
          )}
        </Field>
        <div className="notice notice-info small" style={{ display: 'block' }}>
          <strong>Handled by {route.owner}.</strong> {route.note} First reply within {route.sla}.
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Open case
          </button>
        </div>
      </form>
    </Modal>
  );
}
