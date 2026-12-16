import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Modal, errorMessage, useToast } from '../../components/ui';
import { useQuery } from '../../hooks/useDb';
import { shortDate } from '../../lib/dates';
import { outletScope } from '../../services/permissions';
import { MAX_PIN_TRIES, phoneInUseBy, pinProblem, setUpDevice, tapChecks, turnOffDevice, unlockDevice } from '../../services/tapToPay';
import type { TapDevice } from '../../services/tapToPay';
import { merchantOutlets } from '../../services/transactions';
import { AppHeader, AppScreen, useAppActor } from './AppShell';

const PIN_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back'] as const;
/** How long each simulated phone check takes to tick, so the person sees them run. */
const CHECK_STEP_MS = 350;

/** Digits for a PIN: no "00" key, and a gap where a card machine has one. */
export function PinPad({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <div className="app-keypad">
      {PIN_KEYS.map((key, i) =>
        key === '' ? (
          <span key={`gap-${i}`} aria-hidden="true" />
        ) : (
          <button
            key={key}
            type="button"
            className="app-key"
            aria-label={key === 'back' ? 'Delete last digit' : key}
            onClick={() => onChange(key === 'back' ? value.slice(0, -1) : (value + key).slice(0, 4))}
          >
            {key === 'back' ? '⌫' : key}
          </button>
        ),
      )}
    </div>
  );
}

export function PinDots({ value, label }: { value: string; label: string }) {
  return (
    <div className="pin-dots" role="img" aria-label={`${label}: ${value.length} of 4 digits entered`}>
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className={i < value.length ? 'on' : undefined} />
      ))}
    </div>
  );
}

function PinField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="stack" style={{ gap: 6, flex: 1 }} htmlFor={id}>
      <span className="small strong">{label}</span>
      <input
        id={id}
        className="input app-input mono"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={4}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
      />
    </label>
  );
}

/** Step 1 of the design: the phone checks, then a staff PIN. Done once per person per phone. */
export function TapSetup({ phoneKey, locked }: { phoneKey: string; locked: boolean }) {
  const { actor, merchant, membership, mode } = useAppActor();
  const toast = useToast();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(0);
  const scope = outletScope(membership, 'take_payments', mode);
  const outlets = useQuery(() => merchantOutlets(merchant.id).filter((o) => scope === null || o.id === scope), [merchant.id, scope]);
  const [outletId, setOutletId] = useState<number | null>(null);
  const outlet = outlets.find((o) => o.id === outletId) ?? outlets[0] ?? null;
  const pinOk = pinProblem(pin) === null && pin === again;
  const checks = useQuery(() => tapChecks(actor, mode, pinOk), [actor.userId, mode, pinOk, merchant.id]);
  const otherPerson = useQuery(() => phoneInUseBy(actor, phoneKey), [actor.userId, phoneKey]);
  const phoneChecks = checks.length - 1;

  useEffect(() => {
    if (shown >= phoneChecks) return undefined;
    const id = setTimeout(() => setShown((n) => n + 1), CHECK_STEP_MS);
    return () => clearTimeout(id);
  }, [shown, phoneChecks]);

  const ready = shown >= phoneChecks && checks.every((c) => c.ok) && outlet !== null && password.length > 0;
  const typed = (set: (v: string) => void) => (value: string) => {
    set(value);
    setError(null);
  };
  const start = async (): Promise<void> => {
    if (!outlet) return;
    const problem = pinProblem(pin) ?? (pin === again ? null : 'The two PINs are not the same.');
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      await setUpDevice(actor, mode, { deviceKey: phoneKey, outletId: outlet.id, pin, password });
      toast.show('Tap to Pay is on. Each sale is tagged to you.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppScreen
      footer={
        <button type="button" className="app-cta" disabled={!ready || busy} onClick={() => void start()}>
          {busy ? 'Turning on' : 'Start taking payments'}
        </button>
      }
    >
      <AppHeader title="Tap to Pay" back="close" />
      <div className="tap-setup">
        <div className="stack" style={{ gap: 6 }}>
          <h2 className="tap-setup-title">Turn on Tap to Pay</h2>
          <p className="small muted">Accept cards and phone wallets on this phone. We check it is safe first.</p>
          {locked ? (
            <p className="small" role="alert" style={{ color: 'var(--bad-fg)' }}>
              Tap to Pay was locked after {MAX_PIN_TRIES} wrong staff PINs. Set it up again to carry on.
            </p>
          ) : null}
        </div>
        <span className="tap-setup-icon" aria-hidden="true">
          <Icon name="contactless" size={56} />
        </span>
        <ul className="tap-checks" aria-live="polite">
          {checks.map((c, i) => {
            const done = c.key === 'pin' ? c.ok : i < shown && c.ok;
            const failed = c.key !== 'pin' && i < shown && !c.ok;
            return (
              <li key={c.key} className={done ? 'done' : failed ? 'failed' : undefined}>
                <span className="tap-check-mark" aria-hidden="true">
                  {done ? <Icon name="check" size={14} strokeWidth={3} /> : failed ? <Icon name="close" size={14} strokeWidth={3} /> : null}
                </span>
                <span className="stack" style={{ gap: 2 }}>
                  <span className="small strong">{c.title}</span>
                  <span className="tiny muted">{c.note}</span>
                </span>
                <span className="sr-only">{done ? 'Passed' : failed ? 'Not passed' : c.key === 'pin' ? 'Not set yet' : 'Checking'}</span>
              </li>
            );
          })}
        </ul>
        {outlets.length > 1 ? (
          <label className="stack" style={{ gap: 6 }} htmlFor="tap-outlet">
            <span className="small strong">Outlet this phone works at</span>
            <select id="tap-outlet" className="select" value={outlet?.id ?? ''} onChange={(e) => setOutletId(Number(e.target.value))}>
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="stack" style={{ gap: 6 }}>
          <div className="row" style={{ gap: 10 }}>
            <PinField id="tap-pin" label="Choose a staff PIN" value={pin} onChange={typed(setPin)} />
            <PinField id="tap-pin-again" label="Type it again" value={again} onChange={typed(setAgain)} />
          </div>
          <span className="tiny muted">4 digits. You type it when you come back to the phone after a break.</span>
          <label className="stack" style={{ gap: 6, marginTop: 6 }} htmlFor="tap-password">
            <span className="small strong">Your NkabomPay password</span>
            <input
              id="tap-password"
              className="input app-input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => typed(setPassword)(e.target.value)}
            />
          </label>
          <span className="tiny muted">Confirms it is you. A phone locked after wrong PINs needs it to be set up again.</span>
          {error ? (
            <span className="small" role="alert" style={{ color: 'var(--bad-fg)' }}>
              {error}
            </span>
          ) : null}
        </div>
        {otherPerson ? <p className="tiny muted">This phone is set up for {otherPerson}. Setting it up for you turns Tap to Pay off for them here.</p> : null}
        <p className="tiny muted">Demo: the phone checks are simulated. Card acceptance is read from your business's approval.</p>
      </div>
    </AppScreen>
  );
}

/** The staff PIN after a break, so sales are always tagged to the right person. */
export function TapUnlock({ device, phoneKey }: { device: TapDevice; phoneKey: string }) {
  const { actor } = useAppActor();
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const press = (next: string): void => {
    if (busy) return;
    setPin(next);
    if (next.length < 4) return;
    setBusy(true);
    unlockDevice(actor, phoneKey, next)
      .then((result) => {
        if (!result.ok && result.triesLeft > 0) setMessage(`That PIN is not right. ${result.triesLeft} ${result.triesLeft === 1 ? 'try' : 'tries'} left.`);
      })
      .catch((err: unknown) => setMessage(errorMessage(err)))
      .finally(() => {
        setPin('');
        setBusy(false);
      });
  };

  return (
    <AppScreen>
      <AppHeader title="Tap to Pay" back="close" />
      <div className="tap-unlock">
        <span className="small muted">
          {device.label} · {device.outlet_name}
        </span>
        <h2 className="tap-setup-title">Enter your staff PIN</h2>
        <span className="small muted" style={{ textAlign: 'center' }}>
          The phone was left alone for a while. Sales are tagged to {actor.name}.
        </span>
        <PinDots value={pin} label="Staff PIN" />
        {message ? (
          <span className="small" role="alert" style={{ color: 'var(--bad-fg)' }}>
            {message}
          </span>
        ) : null}
      </div>
      <PinPad value={pin} onChange={press} />
    </AppScreen>
  );
}

/** Which phone and counter this is, and the way to turn Tap to Pay off here. */
export function DeviceSheet({ device, phoneKey, onClose }: { device: TapDevice; phoneKey: string; onClose: () => void }) {
  const { actor } = useAppActor();
  const toast = useToast();
  return (
    <Modal title={device.label} description={`${device.outlet_name} · ${device.counter_name}`} onClose={onClose}>
      <div className="stack" style={{ gap: 14 }}>
        <p className="small muted">
          Turned on {shortDate(device.enabled_at)}. Sales on this phone are tagged to {actor.name} at {device.outlet_name}.
        </p>
        <button
          type="button"
          className="btn app-btn"
          onClick={() => {
            turnOffDevice(actor, phoneKey);
            toast.show('Tap to Pay is off on this phone.');
            onClose();
          }}
        >
          Turn off Tap to Pay on this phone
        </button>
      </div>
    </Modal>
  );
}
