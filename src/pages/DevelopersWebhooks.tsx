import { useRef, useState } from 'react';
import type { FormEvent, RefObject } from 'react';
import { Icon } from '../components/Icon';
import { useNow } from '../components/listing';
import { Badge, Field, errorMessage, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import type { Mode } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { dayKey, time24, weekdayDayMonth } from '../lib/dates';
import { count, percent } from '../lib/money';
import type { DevActor } from '../services/developers';
import {
  STATE_LABEL, addEndpoint, endpointDeliveries, endpointErrors, endpointList, resendDelivery, revealSigningSecret, sendTestEvent, setEndpointPaused,
} from '../services/webhookEndpoints';
import type { EndpointErrors, EndpointState, EndpointView } from '../services/webhookEndpoints';
import { MAX_ATTEMPTS, REPLY_SECONDS, isDelivered } from '../services/webhooks';
import { DeleteEndpointDialog, DeliveryDialog, EditEndpointDialog, EventPicker, ResponseBadge } from './DevelopersDialogs';
import { SecretField } from './DevelopersKeys';

const STATE_TONE: Record<EndpointState, Tone> = { healthy: 'success', failing: 'failed', retrying: 'pending', paused: 'neutral', new: 'neutral' };
const DEFAULT_EVENTS = ['payment.succeeded', 'payment.failed', 'settlement.paid'];
const DELIVERY_PAGE = 8;
const PROBLEM_CLASS = { failed: 'notice-bad', pending: '', neutral: 'notice-info' } as const;

function ModeBadge({ mode }: { mode: Mode }) {
  return <Badge tone={mode === 'live' ? 'success' : 'pending'}>{mode === 'live' ? 'Live' : 'Test'}</Badge>;
}

function rateLabel(rate: number | null): string {
  if (rate === null) return 'No events yet';
  if (rate === 0 || rate === 1) return `${rate * 100}%`;
  return percent(rate);
}

/** "11:01" today, "Wed 2 Dec" before. */
function when(value: string, now: Date): string {
  return dayKey(value) === dayKey(now) ? time24(value) : weekdayDayMonth(value);
}

function EndpointTable({ endpoints, selectedId, onSelect }: { endpoints: EndpointView[]; selectedId: number | null; onSelect: (id: number) => void }) {
  return (
    <div className="table-wrap">
      <table className="table" style={{ minWidth: 760 }}>
        <thead>
          <tr>
            <th>Endpoint</th>
            <th>Events</th>
            <th>Delivered (7 days)</th>
            <th>Status</th>
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {endpoints.map((e) => {
            const on = e.id === selectedId;
            return (
              <tr key={e.id} className={`clickable${on ? ' selected' : ''}`} onClick={() => onSelect(e.id)}>
                <td className="mono small ellipsis" style={{ maxWidth: 340 }} title={e.url}>
                  {e.url}
                </td>
                <td className="small" style={{ color: 'var(--slate-2)' }}>
                  {e.allEvents ? 'All events' : e.events.join(', ')}
                </td>
                <td className="num small nowrap">{rateLabel(e.rate)}</td>
                <td>
                  <Badge tone={STATE_TONE[e.state]}>{STATE_LABEL[e.state]}</Badge>
                </td>
                <td className="right">
                  <button
                    type="button"
                    className="link-btn small"
                    aria-current={on ? 'true' : undefined}
                    aria-label={`${on ? 'Viewing' : 'View'} ${e.url}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onSelect(e.id);
                    }}
                  >
                    {on ? 'Viewing' : 'View'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type PanelProps = {
  merchantId: number;
  actor: DevActor;
  endpoint: EndpointView;
  onEdit: () => void;
  onDelete: () => void;
  onViewDelivery: (id: number) => void;
};

function Deliveries({ merchantId, actor, endpoint, onViewDelivery }: Omit<PanelProps, 'onEdit' | 'onDelete'>) {
  const now = useNow();
  const toast = useToast();
  const [limit, setLimit] = useState(DELIVERY_PAGE);
  const { rows, total } = useQuery(() => endpointDeliveries(merchantId, endpoint.id, actor, limit), [merchantId, endpoint.id, actor.userId, limit]);
  const resend = (id: number): void => {
    try {
      const { code, nextAttemptAt } = resendDelivery(merchantId, id, actor);
      if (isDelivered(code)) toast.show('Delivered on this try.');
      else if (nextAttemptAt) toast.show(`Your server answered ${code} again. The next automatic try is at ${time24(nextAttemptAt)}.`, 'error');
      else toast.show(`Your server answered ${code} again. No automatic tries are left; resend it once your server is fixed.`, 'error');
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  const listening = endpoint.allEvents ? 'Listening for all events' : `Listening for ${endpoint.events.length} ${endpoint.events.length === 1 ? 'event' : 'events'}`;
  return (
    <div className="wh-deliveries">
      <div className="spread wh-deliveries-head">
        <span className="small strong">Recent deliveries</span>
        <span className="small muted">{listening}</span>
      </div>
      {rows.length === 0 ? (
        <p className="small muted wh-empty">No deliveries yet. Send a test event to check your server is ready.</p>
      ) : (
        <div className="table-wrap">
          <table className="table table-compact" style={{ minWidth: 560 }}>
            <thead>
              <tr>
                <th>Event</th>
                <th>Reference</th>
                <th>Response</th>
                <th>Try</th>
                <th>Time</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className={d.is_test ? 'row-test' : undefined}>
                  <td className="mono tiny ellipsis" style={{ maxWidth: 150 }}>
                    {d.event_type}
                  </td>
                  <td className="mono tiny muted ellipsis" style={{ maxWidth: 140 }}>
                    {d.reference}
                  </td>
                  <td>
                    <ResponseBadge code={d.http_status} />
                  </td>
                  <td className="small muted nowrap" title={d.next_attempt_at ? `Next try at ${time24(d.next_attempt_at)}` : undefined}>
                    {d.tryLabel}
                  </td>
                  <td className="small muted nowrap">{when(d.created_at, now)}</td>
                  <td className="right nowrap">
                    <span className="row" style={{ gap: 12, justifyContent: 'flex-end' }}>
                      {!d.delivered && !d.is_test ? (
                        <button type="button" className="link-btn small" onClick={() => resend(d.id)}>
                          Resend
                        </button>
                      ) : null}
                      <button type="button" className="link-btn small" onClick={() => onViewDelivery(d.id)} aria-label={`View the ${d.event_type} delivery`}>
                        View
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > rows.length ? (
        <button type="button" className="link-btn small wh-more" onClick={() => setLimit((n) => n + DELIVERY_PAGE)}>
          Show more ({count(total - rows.length)} older)
        </button>
      ) : null}
    </div>
  );
}

function EndpointPanel(props: PanelProps) {
  const { merchantId, actor, endpoint, onEdit, onDelete } = props;
  const toast = useToast();
  const paused = endpoint.state === 'paused';
  const sendTest = (): void => {
    try {
      const code = sendTestEvent(merchantId, endpoint.id, actor);
      if (isDelivered(code)) toast.show('Test event delivered. Your server answered 200 OK.');
      else toast.show(`Test event failed: your server answered ${code}. Check the address and path.`, 'error');
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  const togglePause = (): void => {
    try {
      setEndpointPaused(merchantId, endpoint.id, actor, !paused);
      toast.show(paused ? 'Endpoint resumed. New events are sent to it again.' : 'Endpoint paused. Events that happen now are not sent to it.');
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  return (
    <div className="wh-detail">
      <div className="wh-info">
        <div className="stack" style={{ gap: 8, minWidth: 0 }}>
          <span className="tiny strong muted">Selected endpoint</span>
          <span className="mono strong" style={{ fontSize: 14, overflowWrap: 'anywhere' }}>
            {endpoint.url}
          </span>
          <span className="row" style={{ gap: 8 }}>
            <ModeBadge mode={endpoint.mode} />
            <Badge tone={STATE_TONE[endpoint.state]}>{STATE_LABEL[endpoint.state]}</Badge>
          </span>
        </div>
        <div className="row-wrap" style={{ gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={sendTest}>
            Send test event
          </button>
          <button type="button" className="btn btn-sm" onClick={togglePause}>
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button type="button" className="btn btn-sm" onClick={onEdit}>
            Edit
          </button>
          <button type="button" className="btn btn-sm btn-danger-quiet" onClick={onDelete}>
            Delete
          </button>
        </div>
        {endpoint.problem ? (
          <div className={`notice ${PROBLEM_CLASS[endpoint.problem.tone]} wh-problem`} role="status">
            <Icon name="alert" size={16} />
            <span>{endpoint.problem.text}</span>
          </div>
        ) : null}
        <div className="stack" style={{ gap: 6 }}>
          <SecretField
            key={endpoint.id}
            label="Signing secret"
            masked={endpoint.maskedSecret}
            reveal={(purpose) => revealSigningSecret(merchantId, endpoint.id, actor, purpose)}
          />
          <span className="tiny muted">
            Check the <code className="mono">X-Nkabom-Signature</code> header on every request with this secret, and reject anything that does not match.
          </span>
        </div>
        <p className="tiny muted" style={{ lineHeight: 1.6 }}>
          If your server does not reply with a 2xx status within {REPLY_SECONDS} seconds, we try again, {MAX_ATTEMPTS} tries in all over about 21 hours. After that the endpoint is
          paused and we email the developers on your team.
        </p>
      </div>
      <Deliveries {...props} />
    </div>
  );
}

type AddProps = { merchantId: number; actor: DevActor; mode: Mode; merchantLive: boolean; urlRef: RefObject<HTMLInputElement | null>; onAdded: (id: number, mode: Mode) => void };

function AddEndpointForm({ merchantId, actor, mode, merchantLive, urlRef, onAdded }: AddProps) {
  const [url, setUrl] = useState('');
  const [target, setTarget] = useState<Mode>(mode);
  const [events, setEvents] = useState<string[]>(DEFAULT_EVENTS);
  const [errors, setErrors] = useState<EndpointErrors>({});
  const clear = (): void => {
    setUrl('');
    setEvents(DEFAULT_EVENTS);
    setErrors({});
  };
  const save = (event: FormEvent): void => {
    event.preventDefault();
    const input = { url, mode: target, events };
    const found = endpointErrors(merchantId, actor, input);
    setErrors(found);
    if (Object.keys(found).length) {
      if (found.url) urlRef.current?.focus();
      return;
    }
    try {
      const id = addEndpoint(merchantId, actor, input);
      clear();
      onAdded(id, target);
    } catch (e) {
      setErrors({ url: errorMessage(e) });
    }
  };
  return (
    <form id="add-endpoint" className="wh-add" onSubmit={save} noValidate aria-labelledby="add-endpoint-title">
      <div className="stack" style={{ gap: 4 }}>
        <h3 id="add-endpoint-title" style={{ fontSize: 15, fontWeight: 600 }}>
          Add an endpoint
        </h3>
        <span className="small muted">Start with a test endpoint. Switch on a live one when your server handles every event correctly.</span>
      </div>
      <div className="wh-add-grid">
        <div className="stack" style={{ gap: 18, minWidth: 0 }}>
          <Field label="Endpoint URL" error={errors.url} hint={`HTTPS only. Your server must reply within ${REPLY_SECONDS} seconds.`}>
            {(id, describedBy) => (
              <input
                id={id}
                ref={urlRef}
                className="input mono"
                type="url"
                inputMode="url"
                placeholder="https://your-server.com/webhooks/nkabompay"
                value={url}
                aria-invalid={Boolean(errors.url)}
                aria-describedby={describedBy}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setErrors((prev) => ({ ...prev, url: undefined }));
                }}
              />
            )}
          </Field>
          <fieldset className="fieldset">
            <legend className="fieldset-label">Send events from</legend>
            <div className="radio-cards">
              {(['test', 'live'] as const).map((m) => (
                <label key={m} className={`radio-card${m === 'live' && !merchantLive ? ' is-disabled' : ''}`}>
                  <input
                    type="radio"
                    name="endpoint-mode"
                    value={m}
                    checked={target === m}
                    disabled={m === 'live' && !merchantLive}
                    onChange={() => {
                      setTarget(m);
                      setErrors((prev) => ({ ...prev, mode: undefined, url: undefined }));
                    }}
                  />
                  {m === 'test' ? 'Test keys' : 'Live keys'}
                </label>
              ))}
            </div>
            {errors.mode ? (
              <span className="field-error" role="alert">
                {errors.mode}
              </span>
            ) : !merchantLive ? (
              <span className="field-hint">Live endpoints open once NkabomPay approves your business.</span>
            ) : null}
          </fieldset>
          <div className="row" style={{ gap: 10 }}>
            <button type="submit" className="btn btn-primary">
              Save endpoint
            </button>
            <button type="button" className="btn" onClick={clear}>
              Clear
            </button>
          </div>
        </div>
        <EventPicker
          value={events}
          error={errors.events}
          onChange={(next) => {
            setEvents(next);
            setErrors((prev) => ({ ...prev, events: undefined }));
          }}
        />
      </div>
    </form>
  );
}

type Dialog = { kind: 'edit' | 'delete'; endpoint: EndpointView } | { kind: 'delivery'; id: number } | null;

type SectionProps = { merchantId: number; mode: Mode; actor: DevActor; merchantLive: boolean; onModeChange: (mode: Mode) => void };

/** The Webhooks card: endpoints in the current mode, the selected one's details and deliveries, and the add form. */
export function WebhooksSection({ merchantId, mode, actor, merchantLive, onModeChange }: SectionProps) {
  const now = useNow();
  const toast = useToast();
  const urlRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Record<Mode, number | null>>({ live: null, test: null });
  const [dialog, setDialog] = useState<Dialog>(null);
  const endpoints = useQuery(() => endpointList(merchantId, mode, actor, now), [merchantId, mode, actor.userId, actor.membership?.role, now]);
  const selected = endpoints.find((e) => e.id === picked[mode]) ?? endpoints[0] ?? null;
  const select = (id: number, inMode: Mode = mode): void => setPicked((prev) => ({ ...prev, [inMode]: id }));
  const focusAdd = (): void => {
    urlRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    urlRef.current?.focus({ preventScroll: true });
  };
  const added = (id: number, inMode: Mode): void => {
    select(id, inMode);
    if (inMode !== mode) {
      onModeChange(inMode);
      toast.show(`Endpoint added. Showing your ${inMode} endpoints. Send a test event to check it.`);
    } else {
      toast.show('Endpoint added. Send a test event to check your server is ready.');
    }
  };
  const close = (): void => setDialog(null);
  return (
    <section className="card wh-card" aria-labelledby="webhooks-title">
      <div className="spread wh-head">
        <div className="stack" style={{ gap: 4, maxWidth: 720 }}>
          <div className="row" style={{ gap: 10 }}>
            <h2 id="webhooks-title" className="card-title">
              Webhooks
            </h2>
            <span className="small muted">
              {count(endpoints.length)} {endpoints.length === 1 ? 'endpoint' : 'endpoints'} in {mode}
            </span>
          </div>
          <span className="small muted">
            We send an HTTPS POST to your server when a payment, refund, settlement or dispute changes. Every request is signed so your server can check it came from NkabomPay.
          </span>
        </div>
        <button type="button" className="btn btn-primary" onClick={focusAdd}>
          <Icon name="plus" size={16} strokeWidth={2.2} />
          Add endpoint
        </button>
      </div>
      {endpoints.length === 0 ? (
        <p className="small muted wh-none">No {mode} endpoints yet. Add one below to start receiving events.</p>
      ) : (
        <EndpointTable endpoints={endpoints} selectedId={selected?.id ?? null} onSelect={(id) => select(id)} />
      )}
      {selected ? (
        <EndpointPanel
          merchantId={merchantId}
          actor={actor}
          endpoint={selected}
          onEdit={() => setDialog({ kind: 'edit', endpoint: selected })}
          onDelete={() => setDialog({ kind: 'delete', endpoint: selected })}
          onViewDelivery={(id) => setDialog({ kind: 'delivery', id })}
        />
      ) : null}
      <AddEndpointForm key={mode} merchantId={merchantId} actor={actor} mode={mode} merchantLive={merchantLive} urlRef={urlRef} onAdded={added} />
      {dialog?.kind === 'edit' ? <EditEndpointDialog merchantId={merchantId} actor={actor} endpoint={dialog.endpoint} onClose={close} /> : null}
      {dialog?.kind === 'delete' ? <DeleteEndpointDialog merchantId={merchantId} actor={actor} endpoint={dialog.endpoint} onClose={close} /> : null}
      {dialog?.kind === 'delivery' ? <DeliveryDialog merchantId={merchantId} actor={actor} deliveryId={dialog.id} onClose={close} /> : null}
    </section>
  );
}
