import { useState } from 'react';
import type { FormEvent } from 'react';
import { Field, Modal, errorMessage } from '../components/ui';
import type { CounterRow, Mode } from '../db/types';
import { METHOD_LABEL, NEW_COUNTER_METHODS, addCounter, addOutlet, counterErrors, outletErrors } from '../services/outlets';
import type { OutletActor } from '../services/outlets';

const METHOD_HINT: Partial<Record<CounterRow['method'], string>> = {
  qr_prompt: 'A printed QR code. MoMo customers can also get a prompt on their phone.',
  static_qr: 'A printed QR code customers scan to pay.',
  payment_link: 'A link your staff send, for riders and phone orders.',
};

type AddOutletProps = { merchantId: number; actor: OutletActor; onClose: () => void; onDone: (name: string, caseReference: string) => void };

export function AddOutletDialog({ merchantId, actor, onClose, onDone }: AddOutletProps) {
  const [form, setForm] = useState({ name: '', address: '', city: '', manager: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (key: keyof typeof form) => (value: string): void => setForm((f) => ({ ...f, [key]: value }));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const input = { merchantId, ...form };
    const found = outletErrors(input);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      const { caseReference } = addOutlet(input, actor);
      onDone(form.name.trim(), caseReference);
    } catch (e) {
      setErrors({ name: errorMessage(e) });
    }
  };
  const text = (key: keyof typeof form, label: string, placeholder: string, max: number, hint?: string) => (
    <Field label={label} error={errors[key]} hint={hint}>
      {(id, describedBy) => (
        <input
          id={id}
          className="input"
          maxLength={max}
          placeholder={placeholder}
          value={form[key]}
          aria-describedby={describedBy}
          aria-invalid={Boolean(errors[key])}
          onChange={(e) => set(key)(e.target.value)}
        />
      )}
    </Field>
  );
  return (
    <Modal title="Add an outlet" description="NkabomPay onboarding checks new locations before they take live payments." onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        {text('name', 'Outlet name', 'Tema Community 1', 60)}
        {text('address', 'Street address', 'Market Road, Community 1', 120)}
        {text('city', 'Town or city', 'Tema', 40)}
        {text('manager', 'Manager (optional)', 'Efua Sam', 60, 'You can give them dashboard access from Settings.')}
        <div className="notice notice-info small" style={{ display: 'block' }}>
          The outlet shows as <strong>Setup review</strong> until NkabomPay onboarding approves it, usually within 1 working day. We open a case so you can follow it.
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Add outlet
          </button>
        </div>
      </form>
    </Modal>
  );
}

type AddCounterProps = {
  merchantId: number;
  actor: OutletActor;
  mode: Mode;
  outlets: { id: number; name: string }[];
  scopeOutlet: number | null;
  onClose: () => void;
  onDone: (name: string, method: CounterRow['method']) => void;
};

export function AddCounterDialog({ merchantId, actor, mode, outlets, scopeOutlet, onClose, onDone }: AddCounterProps) {
  const choices = scopeOutlet === null ? outlets : outlets.filter((o) => o.id === scopeOutlet);
  const [outletId, setOutletId] = useState(choices[0]?.id ?? 0);
  const [name, setName] = useState('');
  const [method, setMethod] = useState<CounterRow['method']>('qr_prompt');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const input = { merchantId, outletId, name, method };
    const found = counterErrors(input, scopeOutlet);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      addCounter(input, actor, mode);
      onDone(name.trim(), method);
    } catch (e) {
      setErrors({ name: errorMessage(e) });
    }
  };
  return (
    <Modal title="Add a counter" description="Each counter gets its own QR code, so you can see what every till collects." onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <Field label="Outlet" error={errors.outlet}>
          {(id, describedBy) => (
            <select id={id} className="select" value={outletId} aria-describedby={describedBy} disabled={choices.length < 2} onChange={(e) => setOutletId(Number(e.target.value))}>
              {choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Counter name" error={errors.name}>
          {(id, describedBy) => (
            <input
              id={id}
              className="input"
              maxLength={40}
              placeholder="Counter 3"
              value={name}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.name)}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <fieldset className="fieldset">
          <legend className="fieldset-label">How customers pay here</legend>
          <div className="topic-options">
            {NEW_COUNTER_METHODS.map((m) => (
              <label key={m} className={`topic-option${m === method ? ' is-on' : ''}`}>
                <input type="radio" name="method" value={m} checked={m === method} onChange={() => setMethod(m)} />
                <span className="stack" style={{ gap: 2 }}>
                  <span>{METHOD_LABEL[m]}</span>
                  <span className="tiny muted">{METHOD_HINT[m]}</span>
                </span>
              </label>
            ))}
          </div>
          {errors.method ? (
            <span className="field-error" role="alert">
              {errors.method}
            </span>
          ) : null}
        </fieldset>
        <p className="small muted">Card terminals come from the PSP partner. To request one, open a case under Support & disputes.</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Add counter
          </button>
        </div>
      </form>
    </Modal>
  );
}
