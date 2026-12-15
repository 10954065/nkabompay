import { useEffect, useRef, useState } from 'react';
import { useNow } from '../components/listing';
import { Badge, Modal, errorMessage, useToast } from '../components/ui';
import type { Mode } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { dayMonth, relativeDayTime } from '../lib/dates';
import { copyText } from '../lib/files';
import { keySet, requestLiveRoll, revealSecret, rollTestKeys } from '../services/apiKeys';
import type { KeySet } from '../services/apiKeys';
import { cancelApproval, decideApproval } from '../services/approvalDecisions';
import { ownerNames } from '../services/approvals';
import type { DevActor } from '../services/developers';

const COPIED_MS = 1600;
/** A revealed secret hides itself after this long, so it is not left on screen. */
const REVEAL_MS = 60_000;

/** "Copied" feedback on a button for a moment after copying. */
function useCopiedFlag(): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  const flash = (): void => {
    setCopied(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
  };
  return [copied, flash];
}

type CopyFieldProps = { label: string; hint: string; value: string };

/** A value that is safe to show, with a Copy button. */
export function CopyField({ label, hint, value }: CopyFieldProps) {
  const toast = useToast();
  const [copied, flash] = useCopiedFlag();
  const copy = async (): Promise<void> => {
    if (await copyText(value)) flash();
    else toast.show('Could not copy. Select the key and copy it.', 'error');
  };
  return (
    <div className="key-field">
      <div className="spread small">
        <span className="strong">{label}</span>
        <span className="muted">{hint}</span>
      </div>
      <div className="key-row">
        <code className="key-value">{value}</code>
        <button type="button" className={`btn key-btn${copied ? ' is-copied' : ''}`} onClick={copy} aria-label={`Copy ${label.toLowerCase()}`}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

type SecretFieldProps = {
  label: string;
  hint?: string;
  masked: string;
  /** Hands over the full secret; the service logs it when it is live. */
  reveal: (purpose: 'reveal' | 'copy') => string;
};

/** A secret shown masked, with Reveal and Copy. Remount it (with a key) when the secret changes. */
export function SecretField({ label, hint, masked, reveal }: SecretFieldProps) {
  const toast = useToast();
  const [shown, setShown] = useState<string | null>(null);
  const [copied, flash] = useCopiedFlag();
  useEffect(() => {
    if (!shown) return undefined;
    const timer = window.setTimeout(() => setShown(null), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  const toggle = (): void => {
    if (shown) {
      setShown(null);
      return;
    }
    try {
      setShown(reveal('reveal'));
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  const copy = async (): Promise<void> => {
    try {
      // Always asked of the service, so every copy of a live secret is logged.
      if (await copyText(reveal('copy'))) flash();
      else toast.show('Could not copy. Reveal the secret and copy it.', 'error');
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  const name = label.toLowerCase();
  return (
    <div className="key-field">
      <div className="spread small">
        <span className="strong">{label}</span>
        {hint ? <span className="muted">{hint}</span> : null}
      </div>
      <div className="key-row">
        <code className="key-value">{shown ?? masked}</code>
        <button type="button" className="btn key-btn" onClick={toggle} aria-label={`${shown ? 'Hide' : 'Reveal'} ${name}`} aria-pressed={shown !== null}>
          {shown ? 'Hide' : 'Reveal'}
        </button>
        <button type="button" className={`btn key-btn${copied ? ' is-copied' : ''}`} onClick={copy} aria-label={`Copy ${name}`}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

type CardProps = { merchantId: number; keyMode: Mode; actor: DevActor; onRoll: () => void };

function PendingRoll({ merchantId, actor, set }: { merchantId: number; actor: DevActor; set: KeySet }) {
  const toast = useToast();
  const request = set.pendingRoll;
  if (!request) return null;
  const mine = request.requested_by === actor.userId;
  const isOwner = actor.membership?.role === 'owner';
  const act = (run: () => void, message: string): void => {
    try {
      run();
      toast.show(message);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  return (
    <div className="key-pending" role="status">
      <span className="small">
        <strong>{mine ? 'You asked' : `${request.requested_by_name} asked`} to roll these keys</strong> on {dayMonth(request.created_at)}.{' '}
        {mine || !isOwner ? 'An owner must approve before new keys are issued.' : 'Approving issues new keys at once.'}
      </span>
      <span className="row" style={{ gap: 8 }}>
        {mine ? (
          <button type="button" className="btn btn-sm" onClick={() => act(() => cancelApproval(request.id, merchantId, actor), 'Request withdrawn. The live keys stay as they are.')}>
            Withdraw
          </button>
        ) : isOwner ? (
          <>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => act(() => decideApproval(request.id, merchantId, 'approve', actor), 'Live keys rolled. Copy the new secret key to your server.')}
            >
              Approve
            </button>
            <button type="button" className="btn btn-sm" onClick={() => act(() => decideApproval(request.id, merchantId, 'decline', actor), 'Declined. The live keys stay as they are.')}>
              Decline
            </button>
          </>
        ) : null}
      </span>
    </div>
  );
}

function KeyCard({ merchantId, keyMode, actor, onRoll }: CardProps) {
  const now = useNow();
  const set = useQuery(() => keySet(merchantId, keyMode, actor), [merchantId, keyMode, actor.userId, actor.membership?.role]);
  const isLive = keyMode === 'live';
  const titleId = `keys-${keyMode}`;
  const head = (
    <div className="spread" style={{ alignItems: 'flex-start', gap: 12 }}>
      <div className="stack" style={{ gap: 4 }}>
        <div className="row" style={{ gap: 10 }}>
          <h2 id={titleId} className="card-title">
            {isLive ? 'Live keys' : 'Test keys'}
          </h2>
          <Badge tone={isLive ? 'success' : 'pending'}>{isLive ? 'Live' : 'Test'}</Badge>
        </div>
        <span className="small muted">{isLive ? 'Real payments and settlements. Read-only reporting API.' : 'Sample data only. Simulate payments to try webhooks.'}</span>
      </div>
      {set ? (
        <button type="button" className={`btn btn-sm${isLive ? ' btn-danger-quiet' : ''}`} onClick={onRoll} disabled={Boolean(set.pendingRoll)}>
          {isLive ? 'Roll live keys' : 'Roll test keys'}
        </button>
      ) : null}
    </div>
  );
  if (!set) {
    return (
      <section className="card card-pad key-card" aria-labelledby={titleId}>
        {head}
        <p className="small muted">Live keys are issued when NkabomPay approves your business. Until then, build and test with your test keys.</p>
      </section>
    );
  }
  const used = set.lastUsedAt ? `Last used ${relativeDayTime(set.lastUsedAt, now).toLowerCase()}.` : 'Not used yet.';
  const rule = isLive ? 'Rolling live keys needs an owner to approve, and every reveal is logged.' : 'Owners and developers can roll test keys.';
  return (
    <section className="card card-pad key-card" aria-labelledby={titleId}>
      {head}
      <PendingRoll merchantId={merchantId} actor={actor} set={set} />
      <CopyField label="Public key" hint="Safe to use in your app or website" value={set.publicKey} />
      <SecretField key={set.id} label="Secret key" hint="Keep on your server only" masked={set.maskedSecret} reveal={(purpose) => revealSecret(merchantId, keyMode, actor, purpose)} />
      <p className="tiny muted key-meta">
        Created by {set.createdBy} on {dayMonth(set.createdAt)}. {used} {rule}
      </p>
    </section>
  );
}

function RollDialog({ merchantId, keyMode, actor, onClose }: { merchantId: number; keyMode: Mode; actor: DevActor; onClose: () => void }) {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const owners = useQuery(() => ownerNames(merchantId), [merchantId]);
  const isOwner = actor.membership?.role === 'owner';
  const live = keyMode === 'live';
  const immediate = !live || (isOwner && owners.length <= 1);
  const approvers = owners.filter((n) => n !== actor.name);
  const confirm = (): void => {
    try {
      if (!live) {
        rollTestKeys(merchantId, actor);
        toast.show('New test keys issued. Copy the new secret key to your test server.');
      } else if (requestLiveRoll(merchantId, actor).needsApproval) {
        toast.show('Request sent. The live keys roll when an owner approves.');
      } else {
        toast.show('New live keys issued. Copy the new secret key to your server.');
      }
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={live ? 'Roll live keys?' : 'Roll test keys?'} onClose={onClose} width={480}>
      <div className="stack" style={{ gap: 14 }}>
        <p className="small">
          {live
            ? 'New live keys replace the current ones, and the current secret key stops working at once. Your point-of-sale and other integrations need the new secret key straight away.'
            : 'New test keys replace the current ones, and the current test secret key stops working at once. Put the new keys on your test server before you run more tests.'}
        </p>
        {live ? (
          <p className="small muted">
            {immediate ? 'You are the only owner, so the keys roll as soon as you confirm.' : `An owner (${approvers.join(' or ')}) must approve first. They get an email now.`}
          </p>
        ) : null}
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="row" style={{ gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-danger" onClick={confirm}>
            {immediate ? (live ? 'Roll live keys' : 'Roll test keys') : 'Ask an owner to approve'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** The two key cards from the design, test first. */
export function KeyCards({ merchantId, actor }: { merchantId: number; actor: DevActor }) {
  const [rolling, setRolling] = useState<Mode | null>(null);
  return (
    <div className="dev-keys">
      <KeyCard merchantId={merchantId} keyMode="test" actor={actor} onRoll={() => setRolling('test')} />
      <KeyCard merchantId={merchantId} keyMode="live" actor={actor} onRoll={() => setRolling('live')} />
      {rolling ? <RollDialog merchantId={merchantId} keyMode={rolling} actor={actor} onClose={() => setRolling(null)} /> : null}
    </div>
  );
}
