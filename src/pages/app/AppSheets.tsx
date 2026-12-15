import { useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Field, Modal, errorMessage, useToast } from '../../components/ui';
import { printHtml } from '../../lib/files';
import { canSendToPayer, sendCustomerReceipt } from '../../services/mobileApp';
import type { ReceiptChannel, ReceiptTo } from '../../services/mobileApp';
import { receiptHtml } from '../../services/receipts';
import { raiseCase, raiseCaseErrors } from '../../services/support';
import type { TxnDetail } from '../../services/transactions';
import { useAppActor } from './AppShell';

const CHANNEL_NAME: Record<ReceiptChannel, string> = { sms: 'SMS', whatsapp: 'WhatsApp' };

/** Receipt by SMS, WhatsApp or the printer, for a successful payment. */
export function ReceiptSheet({ detail, onClose, initial = null }: { detail: TxnDetail; onClose: () => void; initial?: ReceiptChannel | null }) {
  const { actor, merchant } = useAppActor();
  const toast = useToast();
  const [channel, setChannel] = useState<ReceiptChannel | null>(initial);
  const payerKnown = canSendToPayer(detail.txn);
  const [toPayer, setToPayer] = useState(payerKnown);
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);

  const send = (event: FormEvent): void => {
    event.preventDefault();
    if (!channel) return;
    const to: ReceiptTo = toPayer ? { kind: 'payer' } : { kind: 'number', phone };
    try {
      const masked = sendCustomerReceipt(actor, detail.txn.reference, channel, to);
      toast.show(`Receipt sent by ${CHANNEL_NAME[channel]} to ${masked}.`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const print = (): void => {
    printHtml(receiptHtml(detail, merchant));
    onClose();
  };
  const choose = (next: ReceiptChannel): void => {
    setChannel(next);
    setError(null);
  };

  return (
    <Modal title="Send the customer a receipt" description={`${detail.txn.reference} · paid by ${detail.txn.payer_name}`} onClose={onClose}>
      <div className="stack" style={{ gap: 16 }}>
        <div className="app-choice-row" role="group" aria-label="How to send it">
          {(['sms', 'whatsapp'] as const).map((c) => (
            <button key={c} type="button" className="btn app-btn" aria-pressed={channel === c} onClick={() => choose(c)}>
              {CHANNEL_NAME[c]}
            </button>
          ))}
          <button type="button" className="btn app-btn" onClick={print}>
            Print
          </button>
        </div>
        {channel ? (
          <form className="stack" style={{ gap: 12 }} onSubmit={send} noValidate>
            {payerKnown ? (
              <div className="stack" style={{ gap: 8 }} role="radiogroup" aria-label="Send to">
                <label className="row" style={{ gap: 8 }}>
                  <input type="radio" name="receipt-to" checked={toPayer} onChange={() => setToPayer(true)} />
                  <span className="small">The number that paid ({detail.txn.payer_contact})</span>
                </label>
                <label className="row" style={{ gap: 8 }}>
                  <input type="radio" name="receipt-to" checked={!toPayer} onChange={() => setToPayer(false)} />
                  <span className="small">Another number</span>
                </label>
              </div>
            ) : null}
            {!toPayer ? (
              <Field label="Customer's phone number" error={error ?? undefined}>
                {(id, describedBy) => (
                  <input id={id} aria-describedby={describedBy} className="input" type="tel" inputMode="tel" autoComplete="off" placeholder="024 551 9087" value={phone} onChange={(e) => setPhone(e.target.value)} />
                )}
              </Field>
            ) : error ? (
              <p className="small" role="alert" style={{ color: 'var(--bad-fg)' }}>
                {error}
              </p>
            ) : null}
            <button type="submit" className="btn btn-primary app-btn">
              Send by {CHANNEL_NAME[channel]}
            </button>
          </form>
        ) : (
          <p className="small muted">Choose how the customer gets it. Print opens your phone's print screen.</p>
        )}
      </div>
    </Modal>
  );
}

/** Opens a support case about one payment and takes the person to it. */
export function ConcernSheet({ reference, onClose }: { reference: string; onClose: () => void }) {
  const { actor, merchant } = useAppActor();
  const toast = useToast();
  const navigate = useNavigate();
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const problem = raiseCaseErrors({ description }).description;
    if (problem) {
      setError(problem);
      return;
    }
    try {
      const caseRef = raiseCase({ merchantId: merchant.id, topic: 'payment', description, reference }, actor);
      toast.show(`Case ${caseRef} opened. NkabomPay replies here and by email.`);
      navigate(`/app/support?case=${caseRef}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Modal title="Raise a concern" description={`About payment ${reference}`} onClose={onClose}>
      <form className="stack" style={{ gap: 14 }} onSubmit={submit} noValidate>
        <Field label="What went wrong?" error={error ?? undefined} hint="For example: the customer says they were charged twice.">
          {(id, describedBy) => (
            <textarea id={id} aria-describedby={describedBy} className="textarea" rows={4} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
          )}
        </Field>
        <button type="submit" className="btn btn-primary app-btn">
          Open a case
        </button>
      </form>
    </Modal>
  );
}
