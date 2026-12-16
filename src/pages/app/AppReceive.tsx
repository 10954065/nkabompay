import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Icon } from '../../components/Icon';
import { QrCode } from '../../components/QrCode';
import { Field, Modal, errorMessage } from '../../components/ui';
import type { Mode } from '../../db/types';
import { useQuery } from '../../hooks/useDb';
import { cedis } from '../../lib/money';
import { presetAmount } from '../../services/checkout';
import {
  PROMPT_SECONDS,
  amountQrUrl,
  newSaleToken,
  appCounters,
  counterProblem,
  customerAnswers,
  promptErrors,
  promptExpired,
  promptNeverAnswered,
  scannedPayment,
  sendPrompt,
} from '../../services/mobileApp';
import type { AppActor, AppCounter } from '../../services/mobileApp';
import { printHtml } from '../../lib/files';
import { getTransactionByReference } from '../../services/payments';
import { allowed } from '../../services/permissions';
import { receiptHtml } from '../../services/receipts';
import { paidWith, transactionDetail } from '../../services/transactions';
import { AppHeader, AppScreen, useAppActor } from './AppShell';
import { ReceiptSheet } from './AppSheets';
import { AmountDisplay, Keypad, amountDigits } from './Keypad';

/** How long the demo customer takes to answer a prompt on their phone. */
const DEMO_ANSWER_MS = 5000;

type Stage = { kind: 'amount' } | { kind: 'collect' } | { kind: 'result'; reference: string };
type Prompt = { reference: string; phone: string; sentAt: number };

/** The counter this phone takes payments for, remembered per person. */
function useCounter(actor: AppActor, mode: Mode, merchantId: number, requested: number | null) {
  const key = `nkabompay.appCounter.${merchantId}.${actor.userId}`;
  const counters = useQuery(() => appCounters(actor, mode), [actor.userId, actor.membership?.role, actor.membership?.outlet_id, mode]);
  const [chosen, setChosen] = useState<number | null>(() => requested ?? (Number(localStorage.getItem(key)) || null));
  const counter = counters.find((c) => c.id === chosen) ?? counters[0] ?? null;
  const choose = (id: number): void => {
    localStorage.setItem(key, String(id));
    setChosen(id);
  };
  return { counter, counters, choose };
}

function CounterSheet({ counters, current, onPick, onClose }: { counters: AppCounter[]; current: number; onPick: (id: number) => void; onClose: () => void }) {
  return (
    <Modal title="Where are you taking the payment?" onClose={onClose}>
      <div className="app-menu" role="radiogroup" aria-label="Counter">
        {counters.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={c.id === current}
            className="app-menu-item"
            onClick={() => {
              onPick(c.id);
              onClose();
            }}
          >
            <span>
              {c.outlet_name} · {c.name}
            </span>
            {c.id === current ? <Icon name="check" size={16} /> : null}
          </button>
        ))}
      </div>
    </Modal>
  );
}

export function AppReceive() {
  const { actor, merchant, membership, mode } = useAppActor();
  const [params] = useSearchParams();
  // Tap to Pay hands over the amount, its counter and the way the customer wants to pay.
  const requested = Number(params.get('counter')) || null;
  const { counter, counters, choose } = useCounter(actor, mode, merchant.id, requested);
  const [amount, setAmount] = useState(() => presetAmount(params.get('amount')) ?? 0);
  const [note, setNote] = useState(() => (params.get('note') ?? '').slice(0, 80));
  // Straight to the QR code only when the counter asked for is one this person can use; otherwise they check it first.
  const [stage, setStage] = useState<Stage>(() =>
    params.get('go') === '1' && presetAmount(params.get('amount')) && counters.some((c) => c.id === requested) ? { kind: 'collect' } : { kind: 'amount' },
  );
  const [picking, setPicking] = useState(false);
  const focusPhone = params.get('focus') === 'phone';
  const finish = useCallback((reference: string) => setStage({ kind: 'result', reference }), []);
  const problem = useQuery(() => (counter && amount >= 100 ? counterProblem(actor, mode, counter.id, amount) : null), [counter?.id, amount, mode, actor.userId]);

  const canTake = allowed(membership, 'take_payments', mode);
  if (!canTake || !counter) {
    return (
      <AppScreen>
        <AppHeader title="Receive payment" back="close" />
        <div className="app-pad stack" style={{ gap: 8 }}>
          <p className="strong">{canTake ? 'No counter to take payments at' : 'Your role cannot take payments'}</p>
          <p className="small muted">{canTake ? 'Add a counter on the Outlets page of the dashboard first.' : 'Ask an Owner if you need to take payments at the counter.'}</p>
        </div>
      </AppScreen>
    );
  }

  const collect = (): void => setStage({ kind: 'collect' });
  const restart = (): void => {
    setAmount(0);
    setNote('');
    setStage({ kind: 'amount' });
  };
  const chip = (
    <button type="button" className="app-chip" onClick={() => setPicking(true)} aria-label={`Counter: ${counter.outlet_name} · ${counter.name}. Change`}>
      {counter.outlet_name} · {counter.name}
      <Icon name="updown" size={14} />
    </button>
  );
  const picker = picking ? <CounterSheet counters={counters} current={counter.id} onPick={choose} onClose={() => setPicking(false)} /> : null;

  if (stage.kind === 'result') return <ResultStage reference={stage.reference} onRetry={collect} onNew={restart} />;
  if (stage.kind === 'collect') {
    return <CollectStage actor={actor} mode={mode} counter={counter} amount={amount} note={note} focusPhone={focusPhone} onBack={() => setStage({ kind: 'amount' })} onDone={finish} />;
  }
  const ready = amount >= 100 && !problem;
  return (
    <AppScreen
      footer={
        <button type="button" className="app-cta" disabled={!ready} onClick={collect}>
          {amount >= 100 ? `Continue · ${cedis(amount)}` : 'Enter an amount'}
        </button>
      }
    >
      <AppHeader title="Receive payment" back="close" />
      <div className="app-amount-stage">
        {chip}
        <AmountDisplay amount={amount} />
        <label className="sr-only" htmlFor="receive-note">
          What is it for
        </label>
        <input id="receive-note" className="input app-note" placeholder="What's it for? (optional)" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
        {problem ? (
          <p className="small app-problem" role="alert">
            {problem}
          </p>
        ) : null}
      </div>
      <Keypad amount={amount} onChange={setAmount} />
      {picker}
    </AppScreen>
  );
}

type CollectProps = {
  actor: AppActor;
  mode: Mode;
  counter: AppCounter;
  amount: number;
  note: string;
  focusPhone: boolean;
  onBack: () => void;
  onDone: (reference: string) => void;
};

/** The QR code for the amount, and the mobile money prompt as the other way to pay. */
function CollectStage({ actor, mode, counter, amount, note, focusPhone, onBack, onDone }: CollectProps) {
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [sale] = useState(newSaleToken);
  const url = amountQrUrl(counter, mode, amount, sale);
  const scanned = useQuery(() => scannedPayment(counter.id, mode, amount, sale), [counter.id, mode, amount, sale]);
  const latest = useRef({ actor, prompt });
  useEffect(() => {
    latest.current = { actor, prompt };
  }, [actor, prompt]);

  // Only a successful scan ends the sale: after a failed try the customer can try again on their phone.
  useEffect(() => {
    if (scanned?.status !== 'successful') return;
    const open = latest.current.prompt;
    if (open) {
      try {
        promptExpired(latest.current.actor, open.reference, open.phone);
      } catch {
        // The prompt already finished.
      }
    }
    onDone(scanned.reference);
  }, [scanned, onDone]);

  const send = (event: FormEvent): void => {
    event.preventDefault();
    const input = { counterId: counter.id, amount, phone, note };
    const errors = promptErrors(actor, mode, input);
    const problem = errors.phone ?? errors.amount ?? errors.note;
    if (problem) {
      setError(problem);
      return;
    }
    try {
      const txn = sendPrompt(actor, mode, input);
      setError(null);
      setPrompt({ reference: txn.reference, phone, sentAt: Date.now() });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <AppScreen
      footer={
        <button type="submit" form="prompt-form" className="app-cta" disabled={prompt !== null}>
          {prompt ? 'Prompt sent' : 'Send prompt'}
        </button>
      }
    >
      <AppHeader title="Receive payment" back={prompt ? undefined : onBack} />
      <div className="app-collect">
        <span className="small muted">
          {counter.outlet_name} · {counter.name}
        </span>
        <span className="app-collect-amount num">{cedis(amount)}</span>
        <div className="app-qr">
          <QrCode value={url} label="QR code for this payment" size={196} />
        </div>
        <span className="app-collect-hint">Customer scans with any mobile money or banking app</span>
        {scanned?.status === 'pending' ? (
          <div className="app-wait" role="status">
            <span className="app-wait-dot" />
            {scanned.payer_name} is paying by QR code
          </div>
        ) : null}
        {scanned?.status === 'failed' ? (
          <div className="app-wait app-wait-bad" role="status">
            {scanned.payer_name}'s payment did not go through: {scanned.failure_reason ?? 'declined by the partner'}. They can try again on their phone.
          </div>
        ) : null}
        <a href={url} target="_blank" rel="noopener noreferrer" className="small app-demo-link">
          Demo: open the customer's payment page
        </a>
        <div className="app-divider">
          <span>or send a prompt</span>
        </div>
        <form id="prompt-form" className="stack" style={{ gap: 12, width: '100%' }} onSubmit={send} noValidate>
          <Field label="Customer's mobile money number" error={error ?? undefined}>
            {(id, describedBy) => (
              <input
                id={id}
                aria-describedby={describedBy}
                className="input app-input"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                placeholder="024 551 9087"
                autoFocus={focusPhone}
                value={phone}
                disabled={prompt !== null}
                onChange={(e) => setPhone(e.target.value)}
              />
            )}
          </Field>
        </form>
        {prompt ? <PromptWatcher actor={actor} mode={mode} prompt={prompt} onDone={onDone} /> : null}
      </div>
    </AppScreen>
  );
}

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Counts down the prompt window and reports the answer. In the demo the customer answers after a few seconds. */
function PromptWatcher({ actor, mode, prompt, onDone }: { actor: AppActor; mode: Mode; prompt: Prompt; onDone: (reference: string) => void }) {
  const [left, setLeft] = useState(PROMPT_SECONDS);
  const status = useQuery(() => getTransactionByReference(prompt.reference)?.status ?? 'pending', [prompt.reference]);
  // The actor is a new object on every render; the timers below read the latest one when they fire.
  const who = useRef(actor);
  useEffect(() => {
    who.current = actor;
  }, [actor]);

  useEffect(() => {
    const id = setInterval(() => setLeft(Math.max(0, PROMPT_SECONDS - Math.floor((Date.now() - prompt.sentAt) / 1000))), 1000);
    return () => clearInterval(id);
  }, [prompt.sentAt]);
  useEffect(() => {
    if (promptNeverAnswered(mode, prompt.phone)) return undefined;
    const id = setTimeout(() => {
      try {
        customerAnswers(who.current, prompt.reference, prompt.phone);
      } catch {
        // The payment already finished another way; the status query reports it.
      }
    }, DEMO_ANSWER_MS);
    return () => clearTimeout(id);
  }, [prompt.reference, prompt.phone, mode]);
  useEffect(() => {
    if (left > 0 || status !== 'pending') return;
    try {
      promptExpired(who.current, prompt.reference, prompt.phone);
    } catch {
      // The payment is no longer one this person can see; the status query reports what happened.
    }
  }, [left, status, prompt.reference, prompt.phone]);
  useEffect(() => {
    if (status !== 'pending') onDone(prompt.reference);
  }, [status, prompt.reference, onDone]);

  return (
    <div className="app-wait" role="status">
      <span className="app-wait-dot" />
      Waiting for the customer to approve · {clock(left)}
    </div>
  );
}

/** Approved: receipt options and a new sale. Not approved: the reason and other ways to pay. */
function ResultStage({ reference, onRetry, onNew }: { reference: string; onRetry: () => void; onNew: () => void }) {
  const { merchant } = useAppActor();
  const [sheet, setSheet] = useState<'sms' | 'whatsapp' | null>(null);
  const detail = useQuery(() => transactionDetail(merchant.id, reference), [merchant.id, reference]);
  if (!detail) return null;
  const t = detail.txn;
  if (t.status === 'successful') {
    return (
      <AppScreen
        footer={
          <button type="button" className="app-cta" onClick={onNew}>
            New payment
          </button>
        }
      >
        <div className="app-result" role="status">
          <span className="app-result-icon ok">
            <Icon name="check" size={44} strokeWidth={2.8} />
          </span>
          <span className="app-result-title">Payment received</span>
          <span className="app-collect-amount num">{cedis(t.amount)}</span>
          <span className="small muted">
            {t.payer_name} · {paidWith(detail.channelLabel, t.payer_contact)}
          </span>
          <Link to={`/app/payments/${t.reference}`} className="small">
            Ref {t.reference}
          </Link>
        </div>
        <div className="app-pad stack" style={{ gap: 10 }}>
          <span className="small strong" style={{ color: 'var(--slate-2)' }}>
            Send the customer a receipt
          </span>
          <div className="app-choice-row">
            <button type="button" className="btn app-btn" onClick={() => setSheet('sms')}>
              SMS
            </button>
            <button type="button" className="btn app-btn" onClick={() => setSheet('whatsapp')}>
              WhatsApp
            </button>
            <button type="button" className="btn app-btn" onClick={() => printHtml(receiptHtml(detail, merchant))}>
              Print
            </button>
          </div>
        </div>
        {sheet ? <ReceiptSheet detail={detail} initial={sheet} onClose={() => setSheet(null)} /> : null}
      </AppScreen>
    );
  }
  return (
    <AppScreen
      footer={
        <div className="stack" style={{ gap: 10 }}>
          <button type="button" className="app-cta" onClick={onRetry}>
            Try again · GH₵ {amountDigits(t.amount)}
          </button>
          <button type="button" className="btn app-btn" onClick={onNew}>
            Change the amount
          </button>
        </div>
      }
    >
      <div className="app-result" role="alert">
        <span className="app-result-icon warn">
          <Icon name="alert" size={40} strokeWidth={2.4} />
        </span>
        <span className="app-result-title">That didn't go through</span>
        <span className="app-result-text">{t.failure_reason ?? 'The payment partner declined the payment'}. Nothing was charged.</span>
      </div>
    </AppScreen>
  );
}
