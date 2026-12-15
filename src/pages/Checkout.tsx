import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { Icon, Logo } from '../components/Icon';
import { Field, Spinner, errorMessage, initials } from '../components/ui';
import type { ChannelKind, TransactionRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { shortDate, time24 } from '../lib/dates';
import { cedis } from '../lib/money';
import { EMPTY_CHECKOUT, NETWORK_NAME, beginCheckout, channelFor, checkoutAmount, checkoutForCounter, checkoutForLink, finishCheckout, payerFailureMessage, presetAmount, rawContact, saleTokenParam, validateCheckout } from '../services/checkout';
import type { CheckoutInput, CheckoutTarget } from '../services/checkout';
import { KIND_NAME } from '../services/links';
import { TEST_INSTRUMENTS } from '../services/payments';

/** The public page a customer pays on: /pay/:slug for links, /pay/c/:code for counter QR codes. */

const WAIT_MS: Record<ChannelKind, number> = { momo: 6000, card: 2500, bank: 4000 };
/** The test number that times out keeps the payer waiting longer, as a real unanswered prompt would. */
const TIMEOUT_WAIT_MS = 14_000;
const KIND_TAB: Record<ChannelKind, string> = { momo: 'Mobile money', card: 'Card', bank: 'Bank' };

type Step = { kind: 'form' } | { kind: 'waiting'; txn: TransactionRow; contact: string } | { kind: 'done'; txn: TransactionRow };

function formatCard(value: string): string {
  return value.replace(/\D/g, '').slice(0, 16).replace(/(\d{4})(?=\d)/g, '$1 ');
}

function formatExpiry(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

function Frame({ target, children }: { target: CheckoutTarget | null; children: ReactNode }) {
  return (
    <div className="checkout">
      {target?.mode === 'test' ? (
        <div className="test-strip" role="note" style={{ textAlign: 'center' }}>
          Test checkout. No real money moves. Use the test numbers below.
        </div>
      ) : null}
      <main className="checkout-main">
        <div className="checkout-card">{children}</div>
        <p className="checkout-foot">
          <Icon name="lock" size={14} />
          Payments processed by a licensed PSP partner
          <span aria-hidden="true">·</span>
          <span className="row" style={{ gap: 6 }}>
            <Logo size={16} />
            NkabomPay
          </span>
        </p>
      </main>
    </div>
  );
}

function Merchant({ target }: { target: CheckoutTarget }) {
  return (
    <div className="row" style={{ gap: 12 }}>
      <span className="avatar" aria-hidden="true" style={{ width: 40, height: 40, background: 'var(--forest)', color: '#fff' }}>
        {initials(target.merchant.trading_name)}
      </span>
      <span className="stack" style={{ gap: 2 }}>
        <span className="strong">{target.merchant.trading_name}</span>
        <span className="small muted">{target.outletName ?? target.merchant.city}</span>
      </span>
    </div>
  );
}

function Message({ icon, tone, title, children }: { icon: 'check' | 'alert' | 'clock'; tone: 'ok' | 'bad' | 'neutral'; title: string; children: ReactNode }) {
  const colors = { ok: ['var(--ok-bg)', 'var(--ok-fg)'], bad: ['var(--bad-bg)', 'var(--bad-fg)'], neutral: ['var(--neutral-bg)', 'var(--neutral-fg)'] }[tone];
  return (
    <div className="stack" style={{ gap: 14, alignItems: 'center', textAlign: 'center', padding: '8px 0' }}>
      <span className="tile-icon" style={{ width: 52, height: 52, borderRadius: '50%', background: colors[0], color: colors[1] }}>
        <Icon name={icon} size={24} strokeWidth={2.2} />
      </span>
      <h1 style={{ fontSize: 20, fontWeight: 600 }}>{title}</h1>
      {children}
    </div>
  );
}

function TestNumbers({ kinds, onPick }: { kinds: ChannelKind[]; onPick: (kind: ChannelKind, number: string) => void }) {
  const rows = TEST_INSTRUMENTS.filter((t) => kinds.includes(t.kind));
  return (
    <details className="test-numbers">
      <summary>Test numbers and cards</summary>
      <ul>
        {rows.map((t) => (
          <li key={t.number}>
            <button type="button" className="link-btn" onClick={() => onPick(t.kind, t.number)}>
              {t.display}
            </button>
            <span className="muted">
              {t.label} · {t.result}
            </span>
          </li>
        ))}
      </ul>
      <p className="tiny muted">Cards: any future expiry and any 3 digit CVV. Bank: any 10 digit account number approves.</p>
    </details>
  );
}

function Waiting({ target, txn, contact, onFinished }: { target: CheckoutTarget; txn: TransactionRow; contact: string; onFinished: (txn: TransactionRow) => void }) {
  const kind: ChannelKind = txn.channel.startsWith('momo') ? 'momo' : txn.channel.startsWith('card') ? 'card' : 'bank';
  useEffect(() => {
    const slow = target.mode === 'test' && TEST_INSTRUMENTS.some((t) => t.number === contact && t.outcome === 'timeout');
    const timer = setTimeout(() => {
      try {
        onFinished(finishCheckout(txn.reference, contact));
      } catch {
        onFinished({ ...txn, status: 'failed', failure_reason: 'We could not confirm the payment.' });
      }
    }, slow ? TIMEOUT_WAIT_MS : WAIT_MS[kind]);
    return () => clearTimeout(timer);
  }, [txn, contact, kind, target.mode, onFinished]);
  const text = {
    momo: { title: 'Approve on your phone', body: `We sent a prompt to ${txn.payer_contact}. Enter your mobile money PIN to approve ${cedis(txn.amount)}.` },
    card: { title: 'Checking with your bank', body: 'Your bank is confirming the payment. This takes a few seconds.' },
    bank: { title: 'Confirming your transfer', body: 'The bank partner is confirming the transfer. This takes a few seconds.' },
  }[kind];
  return (
    <div className="stack" style={{ gap: 14, alignItems: 'center', textAlign: 'center', padding: '12px 0' }} role="status" aria-live="polite">
      <Spinner dark />
      <h1 style={{ fontSize: 20, fontWeight: 600 }}>{text.title}</h1>
      <p className="muted">{text.body}</p>
      <p className="tiny muted">Reference {txn.reference}. Keep this page open.</p>
      {kind === 'momo' ? <p className="tiny muted">In this demo the prompt appears in the Demo inbox and is answered for you.</p> : null}
    </div>
  );
}

function Result({ target, txn, onRetry }: { target: CheckoutTarget; txn: TransactionRow; onRetry: () => void }) {
  if (txn.status === 'successful') {
    return (
      <Message icon="check" tone="ok" title="Payment successful">
        <span className="num" style={{ fontSize: 30, fontWeight: 600, letterSpacing: '-0.02em' }}>
          {cedis(txn.amount)}
        </span>
        <p className="muted">Paid to {target.merchant.trading_name}</p>
        <dl className="dl-pairs" style={{ width: '100%', textAlign: 'left', marginTop: 8 }}>
          <dt>Reference</dt>
          <dd className="mono">{txn.reference}</dd>
          <dt>Paid with</dt>
          <dd>{txn.payer_contact}</dd>
          <dt>Date</dt>
          <dd>
            {shortDate(txn.completed_at ?? txn.created_at)}, {time24(txn.completed_at ?? txn.created_at)}
          </dd>
        </dl>
        <p className="small muted">{txn.channel.startsWith('momo') ? 'A receipt was sent to your phone by SMS.' : 'Keep the reference in case you need help.'} You can close this page.</p>
      </Message>
    );
  }
  return (
    <Message icon="alert" tone="bad" title="Payment did not go through">
      <p className="muted">{payerFailureMessage(txn.failure_reason)}</p>
      <p className="small muted">Nothing was taken from your account.</p>
      <button type="button" className="btn btn-primary btn-block" onClick={onRetry}>
        Try again
      </button>
    </Message>
  );
}

type FormProps = { target: CheckoutTarget; initial: CheckoutInput | null; onStarted: (txn: TransactionRow, contact: string, input: CheckoutInput) => void };

function CheckoutForm({ target, initial, onStarted }: FormProps) {
  const [input, setInput] = useState<CheckoutInput>(() => initial ?? { ...EMPTY_CHECKOUT, kind: target.kinds[0] ?? 'momo' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<CheckoutInput>): void => setInput((current) => ({ ...current, ...patch }));
  const amount = checkoutAmount(target, input);
  const network = input.kind === 'momo' ? channelFor(input) : null;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validateCheckout(target, input);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      onStarted(beginCheckout(target, input), rawContact(input), input);
    } catch (e) {
      setErrors({ form: errorMessage(e) });
    }
  };
  const pick = (kind: ChannelKind, number: string): void => {
    if (kind === 'momo') set({ kind, phone: number });
    else set({ kind, cardNumber: formatCard(number), expiry: '12/30', cvv: '123' });
  };
  const bind = (key: keyof CheckoutInput) => (id: string, describedBy: string | undefined) => ({ id, 'aria-describedby': describedBy, 'aria-invalid': Boolean(errors[key]) });

  return (
    <form className="stack" style={{ gap: 18 }} onSubmit={submit} noValidate>
      <div className="stack" style={{ gap: 6 }}>
        <h1 style={{ fontSize: 18, fontWeight: 600 }}>{target.title}</h1>
        {target.description ? <p className="muted small">{target.description}</p> : null}
      </div>
      {target.amount !== null ? (
        <div className="checkout-amount num">{cedis(target.amount)}</div>
      ) : (
        <Field label="Amount" error={errors.amount}>
          {(id, describedBy) => (
            <div className="input-group">
              <span className="input-addon">GH₵</span>
              <input {...bind('amount')(id, describedBy)} className="input num" inputMode="decimal" placeholder="0.00" value={input.amount} onChange={(e) => set({ amount: e.target.value })} />
            </div>
          )}
        </Field>
      )}
      {target.kinds.length > 1 ? (
        <div className="segmented checkout-tabs" role="group" aria-label="Pay with">
          {target.kinds.map((k) => (
            <button key={k} type="button" aria-pressed={input.kind === k} onClick={() => set({ kind: k })}>
              {KIND_TAB[k]}
            </button>
          ))}
        </div>
      ) : (
        <p className="small muted">Pay by {KIND_NAME[target.kinds[0]].toLowerCase()}</p>
      )}
      {input.kind === 'momo' ? (
        <Field label="Mobile money number" error={errors.phone} hint={network ? NETWORK_NAME[network] : 'MTN, Telecel or AT'}>
          {(id, describedBy) => <input {...bind('phone')(id, describedBy)} className="input" type="tel" inputMode="tel" autoComplete="tel" placeholder="024 412 7781" value={input.phone} onChange={(e) => set({ phone: e.target.value })} />}
        </Field>
      ) : null}
      {input.kind === 'card' ? (
        <>
          <Field label="Card number" error={errors.cardNumber}>
            {(id, describedBy) => (
              <input {...bind('cardNumber')(id, describedBy)} className="input num" inputMode="numeric" autoComplete="cc-number" placeholder="4123 4500 0000 0019" value={input.cardNumber} onChange={(e) => set({ cardNumber: formatCard(e.target.value) })} />
            )}
          </Field>
          <div className="form-pair">
            <Field label="Expiry" error={errors.expiry}>
              {(id, describedBy) => <input {...bind('expiry')(id, describedBy)} className="input num" inputMode="numeric" autoComplete="cc-exp" placeholder="MM/YY" value={input.expiry} onChange={(e) => set({ expiry: formatExpiry(e.target.value) })} />}
            </Field>
            <Field label="CVV" error={errors.cvv}>
              {(id, describedBy) => (
                <input {...bind('cvv')(id, describedBy)} className="input num" inputMode="numeric" autoComplete="cc-csc" maxLength={3} placeholder="123" value={input.cvv} onChange={(e) => set({ cvv: e.target.value.replace(/\D/g, '') })} />
              )}
            </Field>
          </div>
        </>
      ) : null}
      {input.kind === 'bank' ? (
        <Field label="Your bank account number" error={errors.account} hint="The bank partner confirms the transfer with your bank.">
          {(id, describedBy) => <input {...bind('account')(id, describedBy)} className="input num" inputMode="numeric" value={input.account} onChange={(e) => set({ account: e.target.value })} />}
        </Field>
      ) : null}
      <Field label="Your name" error={errors.name}>
        {(id, describedBy) => <input {...bind('name')(id, describedBy)} className="input" autoComplete="name" value={input.name} onChange={(e) => set({ name: e.target.value })} />}
      </Field>
      <Field label="Email for receipt (optional)" error={errors.email}>
        {(id, describedBy) => <input {...bind('email')(id, describedBy)} className="input" type="email" autoComplete="email" value={input.email} onChange={(e) => set({ email: e.target.value })} />}
      </Field>
      {errors.form || errors.kind ? (
        <p className="field-error" role="alert">
          {errors.form ?? errors.kind}
        </p>
      ) : null}
      <button type="submit" className="btn btn-primary btn-lg btn-block">
        {amount !== null && amount >= 100 ? `Pay ${cedis(amount)}` : 'Pay'}
      </button>
      {target.mode === 'test' ? <TestNumbers kinds={target.kinds} onPick={pick} /> : null}
    </form>
  );
}

function useTarget(): CheckoutTarget | null {
  const { slug, code } = useParams();
  const [params] = useSearchParams();
  const test = params.get('test') === '1';
  const amount = presetAmount(params.get('amount'));
  const sale = saleTokenParam(params.get('sale'));
  return useQuery(() => (code ? checkoutForCounter(code, test, amount, sale) : slug ? checkoutForLink(slug, new Date()) : null), [slug, code, test, amount, sale]);
}

export function Checkout() {
  const target = useTarget();
  const [step, setStep] = useState<Step>({ kind: 'form' });
  const [lastInput, setLastInput] = useState<CheckoutInput | null>(null);
  const started = useCallback((txn: TransactionRow, contact: string, input: CheckoutInput) => {
    setLastInput(input);
    setStep({ kind: 'waiting', txn, contact });
  }, []);
  const finished = useCallback((txn: TransactionRow) => setStep({ kind: 'done', txn }), []);

  useEffect(() => {
    document.title = target ? `Pay ${target.merchant.trading_name}` : 'NkabomPay checkout';
  }, [target]);

  if (!target) {
    return (
      <Frame target={null}>
        <Message icon="alert" tone="neutral" title="Payment page not found">
          <p className="muted">Check the link or code with the business that sent it.</p>
        </Message>
      </Frame>
    );
  }
  if (target.closed && step.kind === 'form') {
    return (
      <Frame target={target}>
        <Merchant target={target} />
        <div className="divider" />
        <Message icon="clock" tone="neutral" title="Payments are closed here">
          <p className="muted">{target.closed}</p>
        </Message>
      </Frame>
    );
  }
  return (
    <Frame target={target}>
      <Merchant target={target} />
      <div className="divider" />
      {step.kind === 'form' ? <CheckoutForm target={target} initial={lastInput} onStarted={started} /> : null}
      {step.kind === 'waiting' ? <Waiting target={target} txn={step.txn} contact={step.contact} onFinished={finished} /> : null}
      {step.kind === 'done' ? <Result target={target} txn={step.txn} onRetry={() => setStep({ kind: 'form' })} /> : null}
    </Frame>
  );
}
