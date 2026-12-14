import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { Field, Modal, errorMessage } from '../components/ui';
import type { Mode } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { cedis } from '../lib/money';
import { NOTE_MAX, addCustomer, saveCustomerNote, validateCustomer } from '../services/customers';
import type { CustomerActor, CustomerSummary, NewCustomer } from '../services/customers';
import { listLinks, sendLinkToCustomer } from '../services/links';

/** Dialogs on the Customers page. */

type AddCustomerProps = { merchantId: number; actor: CustomerActor; onClose: () => void; onDone: (customerId: number) => void };

export function AddCustomerDialog({ merchantId, actor, onClose, onDone }: AddCustomerProps) {
  const [input, setInput] = useState<NewCustomer>({ name: '', phone: '', email: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<NewCustomer>): void => setInput((current) => ({ ...current, ...patch }));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validateCustomer(input);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      onDone(addCustomer(merchantId, input, actor));
    } catch (e) {
      setErrors({ phone: errorMessage(e) });
    }
  };
  return (
    <Modal title="Add a customer" description="Save someone who has not paid yet so you can send them a payment link." onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <Field label="Full name" error={errors.name}>
          {(id, describedBy) => <input id={id} className="input" autoComplete="off" value={input.name} aria-describedby={describedBy} aria-invalid={Boolean(errors.name)} onChange={(e) => set({ name: e.target.value })} />}
        </Field>
        <Field label="Mobile money number" error={errors.phone} hint="MTN, Telecel or AT number, like 024 412 7781.">
          {(id, describedBy) => (
            <input id={id} className="input" type="tel" inputMode="tel" autoComplete="off" value={input.phone} aria-describedby={describedBy} aria-invalid={Boolean(errors.phone)} onChange={(e) => set({ phone: e.target.value })} />
          )}
        </Field>
        <Field label="Email (optional)" error={errors.email}>
          {(id, describedBy) => (
            <input id={id} className="input" type="email" autoComplete="off" value={input.email} aria-describedby={describedBy} aria-invalid={Boolean(errors.email)} onChange={(e) => set({ email: e.target.value })} />
          )}
        </Field>
        <p className="small muted">Only add people who asked to pay you. They can ask for their details to be removed through Support.</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Save customer
          </button>
        </div>
      </form>
    </Modal>
  );
}

type NoteProps = { merchantId: number; customer: CustomerSummary; actor: CustomerActor; onClose: () => void; onDone: () => void };

export function CustomerNoteDialog({ merchantId, customer, actor, onClose, onDone }: NoteProps) {
  const [note, setNote] = useState(customer.note ?? '');
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    try {
      saveCustomerNote(merchantId, customer.id, note, actor);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Note on ${customer.name}`} description="Only your team sees notes. Customers never do." onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit}>
        <Field label="Note" hint={`${note.length} of ${NOTE_MAX} characters`}>
          {(id, describedBy) => <textarea id={id} className="textarea" maxLength={NOTE_MAX} value={note} aria-describedby={describedBy} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Save note
          </button>
        </div>
      </form>
    </Modal>
  );
}

type SendLinkProps = {
  merchantId: number;
  mode: Mode;
  outletScope: number | null;
  customer: CustomerSummary;
  actor: CustomerActor;
  onClose: () => void;
  onDone: (sent: { channel: 'sms' | 'email'; to: string }) => void;
};

export function SendLinkDialog({ merchantId, mode, outletScope, customer, actor, onClose, onDone }: SendLinkProps) {
  const links = useQuery(() => listLinks(merchantId, mode, outletScope).filter((l) => l.status === 'active'), [merchantId, mode, outletScope]);
  const [linkId, setLinkId] = useState<number | null>(links[0]?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (linkId === null) return;
    try {
      onDone(sendLinkToCustomer(linkId, customer.id, merchantId, actor));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Send a payment link to ${customer.name}`} description="They get it by SMS, or by email when no number is saved." onClose={onClose}>
      {links.length === 0 ? (
        <>
          <p className="muted">There are no active payment links{mode === 'test' ? ' in test mode' : ''} yet.</p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            <Link to="/payments?new=1" className="btn btn-primary">
              Create a payment link
            </Link>
          </div>
        </>
      ) : (
        <form className="stack" style={{ gap: 16 }} onSubmit={submit}>
          <fieldset className="stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
            <legend className="small strong" style={{ marginBottom: 8 }}>
              Which link?
            </legend>
            {links.map((l) => (
              <button key={l.id} type="button" className="choice" aria-pressed={l.id === linkId} onClick={() => setLinkId(l.id)}>
                <span className="stack" style={{ gap: 2 }}>
                  <span style={{ fontWeight: 600 }}>{l.name}</span>
                  <span className="small muted">
                    {l.amount ? cedis(l.amount) : 'Customer enters the amount'}
                    {l.outlet ? ` · ${l.outlet}` : ''}
                  </span>
                </span>
              </button>
            ))}
          </fieldset>
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={linkId === null}>
              Send link
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
