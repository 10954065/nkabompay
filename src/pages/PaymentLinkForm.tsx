import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { Icon } from '../components/Icon';
import { Field, errorMessage, useToast } from '../components/ui';
import type { ChannelKind, MerchantRow, Mode, PaymentLinkRow } from '../db/types';
import { dayKey } from '../lib/dates';
import { copyText } from '../lib/files';
import { cedis } from '../lib/money';
import { KIND_NAME, LINK_DESCRIPTION_MAX, LINK_KINDS, LINK_NAME_MAX, MAX_LINK_AMOUNT, absoluteUrl, acceptedCodes, createLink, kindOf, linkPath, validateLink } from '../services/links';
import type { LinkActor, LinkInput } from '../services/links';

/** The "Create a payment link" panel, and what it shows once the link exists. */

type Props = {
  merchant: Pick<MerchantRow, 'id' | 'trading_name' | 'approved_channels' | 'requested_channels'>;
  mode: Mode;
  actor: LinkActor;
  outlets: { id: number; name: string }[];
  /** The outlet an outlet manager is limited to. */
  fixedOutlet: number | null;
  autoFocus: boolean;
};

function offeredKinds(merchant: Props['merchant'], mode: Mode): ChannelKind[] {
  const kinds = new Set(acceptedCodes(merchant, mode).map(kindOf));
  return LINK_KINDS.filter((k) => kinds.has(k));
}

function emptyInput(kinds: ChannelKind[], outletId: number | null): LinkInput {
  return { name: '', description: '', amountMode: 'fixed', amount: '', kinds: kinds.filter((k) => k !== 'bank'), outletId, expires: '' };
}

function Created({ link, onAnother }: { link: PaymentLinkRow; onAnother: () => void }) {
  const toast = useToast();
  const url = absoluteUrl(linkPath(link.slug));
  const copy = async (): Promise<void> => {
    const copied = await copyText(url);
    toast.show(copied ? 'Link copied.' : 'Could not copy. Select the address and copy it.', copied ? 'info' : 'error');
  };
  return (
    <section className="card card-pad stack link-form" style={{ gap: 16 }} aria-live="polite">
      <span className="tile-icon" style={{ background: 'var(--ok-bg)', color: 'var(--ok-fg)', width: 40, height: 40 }}>
        <Icon name="check" size={20} strokeWidth={2.2} />
      </span>
      <div className="stack" style={{ gap: 4 }}>
        <h2 className="card-title" style={{ fontSize: 18 }}>
          Your link is ready
        </h2>
        <span className="small muted">
          {link.name} · {link.amount ? cedis(link.amount) : 'customer enters the amount'}
        </span>
      </div>
      <div className="copy-box mono">{url}</div>
      <div className="row-wrap">
        <button type="button" className="btn btn-primary" onClick={() => void copy()}>
          Copy link
        </button>
        <a className="btn" href={linkPath(link.slug)} target="_blank" rel="noopener noreferrer">
          Open checkout
        </a>
      </div>
      <p className="small muted">
        Share it by WhatsApp, SMS or email, or send it to a saved customer from <Link to="/customers">Customers</Link>.
      </p>
      <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={onAnother}>
        Create another link
      </button>
    </section>
  );
}

export function PaymentLinkForm({ merchant, mode, actor, outlets, fixedOutlet, autoFocus }: Props) {
  const kinds = offeredKinds(merchant, mode);
  const [input, setInput] = useState<LinkInput>(() => emptyInput(kinds, fixedOutlet));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<PaymentLinkRow | null>(null);
  const set = (patch: Partial<LinkInput>): void => setInput((current) => ({ ...current, ...patch }));
  const toggleKind = (kind: ChannelKind): void =>
    set({ kinds: input.kinds.includes(kind) ? input.kinds.filter((k) => k !== kind) : [...input.kinds, kind] });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validateLink(input);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      setCreated(createLink(merchant, mode, input, actor));
    } catch (e) {
      setErrors({ name: errorMessage(e) });
    }
  };

  if (created) {
    return (
      <Created
        link={created}
        onAnother={() => {
          setCreated(null);
          setInput(emptyInput(kinds, fixedOutlet));
        }}
      />
    );
  }

  return (
    <form className="card card-pad stack link-form" style={{ gap: 16 }} onSubmit={submit} noValidate aria-labelledby="new-link-title">
      <div className="stack" style={{ gap: 4 }}>
        <h2 id="new-link-title" className="card-title" style={{ fontSize: 18 }}>
          Create a payment link
        </h2>
        <span className="small muted">{mode === 'test' ? 'Test link. Only test numbers and cards work on it.' : 'Processed by the licensed PSP partner.'}</span>
      </div>
      <Field label="Link name" error={errors.name}>
        {(id, describedBy) => (
          <input
            id={id}
            className="input"
            maxLength={LINK_NAME_MAX}
            placeholder="Christmas catering deposit"
            autoFocus={autoFocus}
            value={input.name}
            aria-describedby={describedBy}
            aria-invalid={Boolean(errors.name)}
            onChange={(e) => set({ name: e.target.value })}
          />
        )}
      </Field>
      <fieldset className="stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 500, marginBottom: 8 }}>
          Amount
        </legend>
        <div className="segmented" role="group" aria-label="Amount type" style={{ width: 'fit-content' }}>
          <button type="button" aria-pressed={input.amountMode === 'fixed'} onClick={() => set({ amountMode: 'fixed' })}>
            Fixed
          </button>
          <button type="button" aria-pressed={input.amountMode === 'open'} onClick={() => set({ amountMode: 'open' })}>
            Customer enters
          </button>
        </div>
        {input.amountMode === 'fixed' ? (
          <Field label={<span className="sr-only">Amount in cedis</span>} error={errors.amount}>
            {(id, describedBy) => (
              <div className="input-group">
                <span className="input-addon">GH₵</span>
                <input id={id} className="input num" inputMode="decimal" placeholder="500.00" value={input.amount} aria-describedby={describedBy} aria-invalid={Boolean(errors.amount)} onChange={(e) => set({ amount: e.target.value })} />
              </div>
            )}
          </Field>
        ) : (
          <span className="small muted">The customer types what they are paying, up to {cedis(MAX_LINK_AMOUNT)}.</span>
        )}
      </fieldset>
      <Field label="Description shown to customer" error={errors.description}>
        {(id, describedBy) => (
          <textarea
            id={id}
            className="textarea"
            rows={3}
            maxLength={LINK_DESCRIPTION_MAX}
            placeholder="50% deposit for event catering. Balance due on delivery."
            value={input.description}
            aria-describedby={describedBy}
            onChange={(e) => set({ description: e.target.value })}
          />
        )}
      </Field>
      <fieldset className="stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 500, marginBottom: 8 }}>
          Accept payment by
        </legend>
        {kinds.map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={input.kinds.includes(k)} onChange={() => toggleKind(k)} />
            {KIND_NAME[k]}
          </label>
        ))}
        {errors.kinds ? (
          <span className="field-error" role="alert">
            {errors.kinds}
          </span>
        ) : null}
        {mode === 'live' && kinds.length < LINK_KINDS.length ? <span className="tiny muted">Only channels the PSP partner approved for you are shown.</span> : null}
      </fieldset>
      <div className="form-pair">
        <Field label="Outlet">
          {(id) => (
            <select
              id={id}
              className="select"
              disabled={fixedOutlet !== null}
              value={input.outletId === null ? '' : String(input.outletId)}
              onChange={(e) => set({ outletId: e.target.value ? Number(e.target.value) : null })}
            >
              {fixedOutlet === null ? <option value="">Online, no outlet</option> : null}
              {outlets
                .filter((o) => fixedOutlet === null || o.id === fixedOutlet)
                .map((o) => (
                  <option key={o.id} value={String(o.id)}>
                    {o.name}
                  </option>
                ))}
            </select>
          )}
        </Field>
        <Field label="Expires" error={errors.expires} hint={errors.expires ? undefined : 'Leave empty to keep it open'}>
          {(id, describedBy) => (
            <input id={id} type="date" className="input" min={dayKey(new Date())} value={input.expires} aria-describedby={describedBy} aria-invalid={Boolean(errors.expires)} onChange={(e) => set({ expires: e.target.value })} />
          )}
        </Field>
      </div>
      <button type="submit" className="btn btn-primary btn-lg">
        Create link
      </button>
    </form>
  );
}
