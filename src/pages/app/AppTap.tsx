import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Icon } from '../../components/Icon';
import { useNow } from '../../components/listing';
import { errorMessage, useToast } from '../../components/ui';
import { useQuery } from '../../hooks/useDb';
import { randomString } from '../../lib/crypto';
import { dayKey, payoutDayFor, time24, weekdayDayMonth } from '../../lib/dates';
import { printHtml } from '../../lib/files';
import { cedis } from '../../lib/money';
import { counterProblem } from '../../services/mobileApp';
import { cardScheme, maskContact } from '../../services/payments';
import { allowed } from '../../services/permissions';
import { receiptHtml } from '../../services/receipts';
import { acceptedCards, cancelTap, demoCard, deviceFor, finishTap, needsUnlock, startTap } from '../../services/tapToPay';
import type { TapCard, TapDevice } from '../../services/tapToPay';
import { transactionDetail } from '../../services/transactions';
import { AppHeader, AppScreen, useAppActor } from './AppShell';
import { ReceiptSheet } from './AppSheets';
import { AmountDisplay, Keypad, amountDigits } from './Keypad';
import { DeviceSheet, PinDots, PinPad, TapSetup, TapUnlock } from './TapSetup';

/** The phone's own id, kept on the phone. A different phone, or a cleared browser, is set up afresh. */
const PHONE_KEY = 'nkabompay.tapPhone';
const PHONE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
/** Reading the card and hearing back from the card's bank, as the design shows it. */
const BANK_MS = 1600;

function usePhoneKey(): string {
  const [key] = useState(() => {
    const saved = localStorage.getItem(PHONE_KEY);
    if (saved && /^[a-z0-9]{24}$/.test(saved)) return saved;
    const fresh = randomString(24, PHONE_ALPHABET);
    localStorage.setItem(PHONE_KEY, fresh);
    return fresh;
  });
  return key;
}

type Method = 'card' | 'qr' | 'momo';
type Screen =
  | { kind: 'amount' }
  | { kind: 'ready' }
  | { kind: 'pin'; reference: string; card: TapCard }
  | { kind: 'processing'; reference: string; card: TapCard; pin: string | null }
  | { kind: 'done'; reference: string }
  | { kind: 'misread' };

const METHODS: { value: Method; label: string }[] = [
  { value: 'card', label: 'Tap card' },
  { value: 'qr', label: 'QR code' },
  { value: 'momo', label: 'MoMo prompt' },
];

export function AppTap() {
  const { actor, merchant, membership, mode } = useAppActor();
  const toast = useToast();
  const navigate = useNavigate();
  const phoneKey = usePhoneKey();
  const at = useNow();
  const device = useQuery(() => deviceFor(actor, phoneKey), [actor.userId, phoneKey, merchant.id]);
  const [screen, setScreen] = useState<Screen>({ kind: 'amount' });
  const [amount, setAmount] = useState(0);
  const [note, setNote] = useState('');
  const done = useCallback((reference: string) => setScreen({ kind: 'done', reference }), []);

  if (!allowed(membership, 'take_payments', mode)) {
    return (
      <AppScreen>
        <AppHeader title="Tap to Pay" back="close" />
        <div className="app-pad stack" style={{ gap: 8 }}>
          <p className="strong">Your role cannot take payments</p>
          <p className="small muted">Ask an Owner if you need to take card payments at the counter.</p>
        </div>
      </AppScreen>
    );
  }
  if (!device || device.status === 'locked') return <TapSetup phoneKey={phoneKey} locked={device?.status === 'locked'} />;
  if (screen.kind === 'amount' && needsUnlock(device, at)) return <TapUnlock device={device} phoneKey={phoneKey} />;

  /** QR codes and prompts are taken on the Receive screen, for the same amount at this phone's counter. */
  const otherWay = (method: 'qr' | 'momo'): void => {
    const params = new URLSearchParams({ amount: String(amount), counter: String(device.counter_id), go: '1', note });
    if (method === 'momo') params.set('focus', 'phone');
    navigate(`/app/receive?${params.toString()}`);
  };
  const tap = (): void => {
    try {
      const card = demoCard(actor, mode);
      const { txn, needsPin } = startTap(actor, mode, phoneKey, { amount, note, card });
      setScreen(needsPin ? { kind: 'pin', reference: txn.reference, card } : { kind: 'processing', reference: txn.reference, card, pin: null });
    } catch (err) {
      toast.show(errorMessage(err), 'error');
      setScreen({ kind: 'amount' });
    }
  };
  const newSale = (): void => {
    setAmount(0);
    setNote('');
    setScreen({ kind: 'amount' });
  };

  switch (screen.kind) {
    case 'ready':
      return <TapReady amount={amount} onTap={tap} onMisread={() => setScreen({ kind: 'misread' })} onCancel={() => setScreen({ kind: 'amount' })} />;
    case 'pin':
      return (
        <TapPin
          amount={amount}
          card={screen.card}
          onConfirm={(pin) => setScreen({ kind: 'processing', reference: screen.reference, card: screen.card, pin })}
          onCancel={() => {
            try {
              cancelTap(actor, screen.reference, screen.card.number);
            } catch (err) {
              toast.show(errorMessage(err), 'error');
            }
            done(screen.reference);
          }}
        />
      );
    case 'processing':
      return <TapProcessing reference={screen.reference} card={screen.card} pin={screen.pin} onDone={done} />;
    case 'done':
      return <TapResult reference={screen.reference} onNew={newSale} onRetry={() => setScreen({ kind: 'ready' })} onOtherWay={otherWay} />;
    case 'misread':
      return (
        <TapDeclined amount={amount} text="The card moved away too soon. Nothing was charged. Ask the customer to hold it still for 2 seconds." onRetry={() => setScreen({ kind: 'ready' })} onOtherWay={otherWay} />
      );
    default:
      return <TapAmount device={device} phoneKey={phoneKey} amount={amount} setAmount={setAmount} note={note} setNote={setNote} onCard={() => setScreen({ kind: 'ready' })} onOtherWay={otherWay} />;
  }
}

type AmountProps = {
  device: TapDevice;
  phoneKey: string;
  amount: number;
  setAmount: (n: number) => void;
  note: string;
  setNote: (s: string) => void;
  onCard: () => void;
  onOtherWay: (method: 'qr' | 'momo') => void;
};

/** Step 2 of the design: type the amount, and choose how the customer pays. */
function TapAmount({ device, phoneKey, amount, setAmount, note, setNote, onCard, onOtherWay }: AmountProps) {
  const { actor, mode } = useAppActor();
  const [method, setMethod] = useState<Method>('card');
  const [sheet, setSheet] = useState(false);
  const problem = useQuery(() => (amount >= 100 ? counterProblem(actor, mode, device.counter_id, amount) : null), [amount, device.counter_id, mode, actor.userId]);
  const label =
    amount < 100 ? 'Enter an amount' : method === 'card' ? `Charge ${cedis(amount)}` : method === 'qr' ? `Show QR code · ${cedis(amount)}` : `Send a prompt · ${cedis(amount)}`;
  const go = (): void => (method === 'card' ? onCard() : onOtherWay(method));
  const chip = (
    <button type="button" className="app-chip" onClick={() => setSheet(true)} aria-label={`This phone: ${device.label}, ${device.outlet_name}. Details`}>
      {actor.name.split(' ')[0]} · {device.outlet_name}
    </button>
  );
  return (
    <AppScreen
      footer={
        <button type="button" className="app-cta" disabled={amount < 100 || problem !== null} onClick={go}>
          {label}
        </button>
      }
    >
      <AppHeader title="Tap to pay" back="close" right={chip} />
      <div role="tablist" aria-label="How the customer pays" className="tap-methods">
        {METHODS.map((m) => (
          <button key={m.value} type="button" role="tab" aria-selected={method === m.value} onClick={() => setMethod(m.value)}>
            {m.label}
          </button>
        ))}
      </div>
      <div className="app-amount-stage">
        <AmountDisplay amount={amount} />
        <label className="sr-only" htmlFor="tap-note">
          What is it for
        </label>
        <input id="tap-note" className="input app-note" placeholder="What's it for? (optional)" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
        {problem ? (
          <p className="small app-problem" role="alert">
            {problem}
          </p>
        ) : null}
      </div>
      <Keypad amount={amount} onChange={setAmount} />
      {sheet ? <DeviceSheet device={device} phoneKey={phoneKey} onClose={() => setSheet(false)} /> : null}
    </AppScreen>
  );
}

function schemesText(codes: readonly string[]): string {
  const names = [codes.includes('card_visa') ? 'Visa' : null, codes.includes('card_mastercard') ? 'Mastercard' : null].filter(Boolean);
  return [...names, 'phone wallets'].join(' · ');
}

/** Step 3: the phone shows the customer where to tap. The demo stands in for the card. */
function TapReady({ amount, onTap, onMisread, onCancel }: { amount: number; onTap: () => void; onMisread: () => void; onCancel: () => void }) {
  const { actor, merchant, mode } = useAppActor();
  const schemes = useQuery(() => schemesText(acceptedCards(actor, mode)), [actor.userId, mode]);
  return (
    <AppScreen className="tap-dark">
      <div className="tap-ready">
        <span className="tap-here">
          <Icon name="chevronRight" size={22} strokeWidth={2.5} className="tap-here-arrow" />
          Tap here
        </span>
        <div className="stack" style={{ gap: 4, alignItems: 'center' }}>
          <span className="small" style={{ color: 'var(--side-text)' }}>
            {merchant.trading_name}
          </span>
          <span className="tap-amount num">GH₵ {amountDigits(amount)}</span>
        </div>
        <div className="tap-rings" aria-hidden="true">
          <span className="tap-ring" />
          <span className="tap-ring late" />
          <span className="tap-core">
            <Icon name="contactless" size={54} />
          </span>
        </div>
        <p className="tap-instruction" role="status">
          Hold the card or phone near the top of this phone
        </p>
        <span className="small" style={{ color: 'var(--side-text)' }}>
          {schemes}
        </span>
        <div className="tap-ready-foot">
          <div className="tap-demo">
            <span className="tap-demo-label">Demo only</span>
            <button type="button" className="tap-demo-main" onClick={onTap}>
              Simulate a card tap
            </button>
            <button type="button" className="tap-demo-alt" onClick={onMisread}>
              Simulate a failed tap
            </button>
          </div>
          <button type="button" className="tap-cancel" onClick={onCancel}>
            Cancel
          </button>
          <span className="tiny" style={{ color: 'var(--side-label)', textAlign: 'center' }}>
            Processed securely by our licensed PSP partner
          </span>
        </div>
      </div>
    </AppScreen>
  );
}

/** Step 4: above the contactless limit the customer types their card PIN. Staff look away. */
function TapPin({ amount, card, onConfirm, onCancel }: { amount: number; card: TapCard; onConfirm: (pin: string) => void; onCancel: () => void }) {
  const [pin, setPin] = useState('');
  const scheme = cardScheme(card.number);
  return (
    <AppScreen
      footer={
        <div className="stack" style={{ gap: 8 }}>
          <button type="button" className="app-cta" disabled={pin.length < 4} onClick={() => onConfirm(pin)}>
            Confirm PIN
          </button>
          <span className="tiny muted" style={{ textAlign: 'center' }}>
            The PIN goes straight to the card's bank. Nobody at NkabomPay or the shop can see it.
          </span>
        </div>
      }
    >
      <div className="tap-pin">
        <span className="tap-handover">Staff: hand the phone over and look away</span>
        <span className="small muted" style={{ marginTop: 12 }}>
          {scheme ? maskContact(scheme, card.number) : 'Card'}
        </span>
        <span className="app-collect-amount num">{cedis(amount)}</span>
        <span className="tap-pin-ask">Customer: enter your card PIN</span>
        <PinDots value={pin} label="Card PIN" />
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancel the sale
        </button>
      </div>
      <PinPad value={pin} onChange={setPin} />
    </AppScreen>
  );
}

/** The card's bank answers while the phone shows the customer to keep still. */
function TapProcessing({ reference, card, pin, onDone }: { reference: string; card: TapCard; pin: string | null; onDone: (reference: string) => void }) {
  const { actor } = useAppActor();
  const toast = useToast();
  const latest = useRef({ actor, toast });
  useEffect(() => {
    latest.current = { actor, toast };
  }, [actor, toast]);
  useEffect(() => {
    const id = setTimeout(() => {
      try {
        finishTap(latest.current.actor, reference, card.number, pin);
      } catch (err) {
        latest.current.toast.show(errorMessage(err), 'error');
        try {
          cancelTap(latest.current.actor, reference, card.number);
        } catch {
          // Already closed; the result screen shows how it ended.
        }
      }
      onDone(reference);
    }, BANK_MS);
    return () => clearTimeout(id);
  }, [reference, card.number, pin, onDone]);
  return (
    <AppScreen className="tap-dark">
      <div className="tap-processing" role="status">
        <span className="tap-spinner" aria-hidden="true" />
        <span className="tap-processing-title">Card read · keep it still</span>
        <span className="small" style={{ color: 'var(--side-text)' }}>
          Checking with the card's bank…
        </span>
      </div>
    </AppScreen>
  );
}

type ResultProps = { reference: string; onNew: () => void; onRetry: () => void; onOtherWay: (method: 'qr' | 'momo') => void };

/** Step 5 or 6: approved with a receipt, or the reason in plain words and other ways to pay. */
function TapResult({ reference, onNew, onRetry, onOtherWay }: ResultProps) {
  const { merchant } = useAppActor();
  const [sheet, setSheet] = useState<'sms' | 'whatsapp' | null>(null);
  const detail = useQuery(() => transactionDetail(merchant.id, reference), [merchant.id, reference]);
  if (!detail) return null;
  const t = detail.txn;
  if (t.status !== 'successful') {
    const reason = t.status === 'pending' ? 'The card’s bank has not answered yet' : (t.failure_reason ?? 'The card’s bank declined the payment');
    return <TapDeclined amount={t.amount} text={`${reason}. Nothing was charged.`} onRetry={onRetry} onOtherWay={onOtherWay} />;
  }
  const settles = t.mode === 'test' ? 'test payment, not paid out' : `settles ${weekdayDayMonth(payoutDayFor(dayKey(t.created_at)))}`;
  return (
    <AppScreen
      footer={
        <button type="button" className="app-cta" onClick={onNew}>
          New sale
        </button>
      }
    >
      <div className="app-result" role="status">
        <span className="app-result-icon ok">
          <Icon name="check" size={44} strokeWidth={2.8} />
        </span>
        <span className="app-result-title">Payment approved</span>
        <span className="app-collect-amount num">{cedis(t.amount)}</span>
        <span className="small muted">
          {t.payer_contact} · contactless · {time24(t.completed_at ?? t.created_at)}
        </span>
        <span className="small muted">
          Ref {t.reference} · {settles}
        </span>
      </div>
      <div className="app-pad stack" style={{ gap: 10, background: 'var(--panel)' }}>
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

function TapDeclined({ amount, text, onRetry, onOtherWay }: { amount: number; text: string; onRetry: () => void; onOtherWay: (method: 'qr' | 'momo') => void }) {
  return (
    <AppScreen
      footer={
        <div className="stack" style={{ gap: 10 }}>
          <button type="button" className="app-cta" onClick={onRetry}>
            Try again · GH₵ {amountDigits(amount)}
          </button>
          <button type="button" className="btn app-btn" onClick={() => onOtherWay('qr')}>
            Show QR code instead
          </button>
          <button type="button" className="btn app-btn" onClick={() => onOtherWay('momo')}>
            Send a mobile money prompt
          </button>
        </div>
      }
    >
      <div className="app-result" role="alert">
        <span className="app-result-icon warn">
          <Icon name="alert" size={40} strokeWidth={2.4} />
        </span>
        <span className="app-result-title">That didn't go through</span>
        <span className="app-result-text">{text}</span>
      </div>
    </AppScreen>
  );
}
