import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Pager, PillTabs, useNow } from '../components/listing';
import { Badge, EmptyState, Field, Modal, Spinner, errorMessage, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import type { Mode } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { dayMonthTime, relativeDayTime } from '../lib/dates';
import { copyText } from '../lib/files';
import { count } from '../lib/money';
import { requestLog } from '../services/apiRequests';
import type { RequestResult } from '../services/apiRequests';
import type { DevActor } from '../services/developers';
import { deleteEndpoint, endpointErrors, httpLabel, updateEndpoint } from '../services/webhookEndpoints';
import type { EndpointErrors, EndpointView } from '../services/webhookEndpoints';
import { SIGNATURE_HEADER, deliveryDetail, signedHeaders } from '../services/webhookPayload';
import { MAX_ATTEMPTS, WEBHOOK_EVENTS, isDelivered } from '../services/webhooks';

/** The HTTP answer as a badge: green when delivered, amber when the server was busy or slow, red otherwise. */
export function ResponseBadge({ code }: { code: number }) {
  const tone: Tone = isDelivered(code) ? 'success' : code === 503 || code === 429 ? 'pending' : 'failed';
  return <Badge tone={tone}>{httpLabel(code)}</Badge>;
}

const GROUPS = ['Payments', 'Settlements', 'Disputes'] as const;

type PickerProps = { value: string[]; onChange: (events: string[]) => void; error?: string };

/** The events a webhook endpoint listens for, grouped as in the design. */
export function EventPicker({ value, onChange, error }: PickerProps) {
  const toggle = (type: string, on: boolean): void => onChange(on ? [...value, type] : value.filter((t) => t !== type));
  return (
    <fieldset className="fieldset" aria-describedby={error ? 'event-picker-error' : undefined}>
      <legend className="fieldset-label">Events to send</legend>
      <div className="event-groups">
        {GROUPS.map((group) => (
          <div key={group} className="event-group">
            <span className="event-group-name">{group}</span>
            {WEBHOOK_EVENTS.filter((e) => e.group === group).map((e) => (
              <label key={e.type} className="event-option">
                <input type="checkbox" checked={value.includes(e.type)} onChange={(ev) => toggle(e.type, ev.target.checked)} />
                <span className="stack" style={{ gap: 2 }}>
                  <span className="mono small">{e.type}</span>
                  <span className="tiny muted">{e.description}</span>
                </span>
              </label>
            ))}
          </div>
        ))}
      </div>
      {error ? (
        <span id="event-picker-error" className="field-error" role="alert">
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}

type EndpointDialogProps = { merchantId: number; actor: DevActor; endpoint: EndpointView; onClose: () => void };

export function EditEndpointDialog({ merchantId, actor, endpoint, onClose }: EndpointDialogProps) {
  const toast = useToast();
  const [url, setUrl] = useState(endpoint.url);
  const [events, setEvents] = useState<string[]>(endpoint.events);
  const [errors, setErrors] = useState<EndpointErrors>({});
  const save = (event: FormEvent): void => {
    event.preventDefault();
    const found = endpointErrors(merchantId, actor, { url, mode: endpoint.mode, events }, endpoint.id);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      updateEndpoint(merchantId, endpoint.id, actor, { url, events });
      toast.show(url.trim() === endpoint.url ? 'Endpoint saved.' : 'Endpoint saved. Send a test event to check the new address.');
      onClose();
    } catch (e) {
      setErrors({ url: errorMessage(e) });
    }
  };
  return (
    <Modal title="Edit endpoint" description="A new address starts fresh: we send to it from the next event." onClose={onClose} width={720}>
      <form className="stack" style={{ gap: 18 }} onSubmit={save} noValidate>
        <Field label="Endpoint URL" error={errors.url} hint="HTTPS only. Your server must reply within 10 seconds.">
          {(id, describedBy) => (
            <input
              id={id}
              className="input mono"
              type="url"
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
        <EventPicker
          value={events}
          error={errors.events}
          onChange={(next) => {
            setEvents(next);
            setErrors((prev) => ({ ...prev, events: undefined }));
          }}
        />
        <div className="row" style={{ gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Save endpoint
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function DeleteEndpointDialog({ merchantId, actor, endpoint, onClose }: EndpointDialogProps) {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const confirm = (): void => {
    try {
      deleteEndpoint(merchantId, endpoint.id, actor);
      toast.show('Endpoint deleted. No more events are sent to it.');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title="Delete this endpoint?" onClose={onClose} width={480}>
      <div className="stack" style={{ gap: 14 }}>
        <p className="small">
          We stop sending events to <span className="mono">{endpoint.url}</span> and delete its delivery history. To stop for a while instead, pause it.
        </p>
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
            Delete endpoint
          </button>
        </div>
      </div>
    </Modal>
  );
}

type DeliveryDialogProps = { merchantId: number; actor: DevActor; deliveryId: number; onClose: () => void };

/** The exact request we sent: headers with the signature, and the JSON body. */
export function DeliveryDialog({ merchantId, actor, deliveryId, onClose }: DeliveryDialogProps) {
  const toast = useToast();
  const detail = useQuery(() => {
    try {
      return deliveryDetail(merchantId, deliveryId, actor);
    } catch {
      return null;
    }
  }, [merchantId, deliveryId, actor.userId]);
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    let live = true;
    signedHeaders(merchantId, deliveryId, actor)
      .then((h) => live && setHeaders(h))
      .catch(() => live && setHeaders({}));
    return () => {
      live = false;
    };
    // Keyed on the user rather than the actor object, which is rebuilt on every render.
  }, [merchantId, deliveryId, actor.userId]);
  if (!detail) {
    return (
      <Modal title="Delivery" onClose={onClose}>
        <p className="small muted">This delivery is no longer available.</p>
      </Modal>
    );
  }
  const d = detail.delivery;
  const copyBody = async (): Promise<void> => {
    toast.show((await copyText(detail.body)) ? 'Body copied.' : 'Could not copy the body.', 'info');
  };
  return (
    <Modal title={d.event_type} description={`${detail.eventId} · ${d.is_test ? 'Test event' : d.reference}`} onClose={onClose} width={760}>
      <div className="stack" style={{ gap: 18 }}>
        <dl className="dl-grid delivery-facts">
          <div className="dl-item">
            <dt>Sent to</dt>
            <dd className="mono small" style={{ overflowWrap: 'anywhere' }}>
              {detail.url}
            </dd>
          </div>
          <div className="dl-item">
            <dt>Response</dt>
            <dd>
              <ResponseBadge code={d.http_status} />
            </dd>
          </div>
          <div className="dl-item">
            <dt>Tries</dt>
            <dd className="small">{d.is_test ? 'Test events are sent once' : `${d.attempt} of ${MAX_ATTEMPTS}`}</dd>
          </div>
          <div className="dl-item">
            <dt>Latest try</dt>
            <dd className="small">{dayMonthTime(d.attempted_at ?? d.created_at)}</dd>
          </div>
          {d.next_attempt_at ? (
            <div className="dl-item">
              <dt>Next try</dt>
              <dd className="small">{dayMonthTime(d.next_attempt_at)}</dd>
            </div>
          ) : null}
        </dl>
        <div className="stack" style={{ gap: 6 }}>
          <span className="small strong">Request headers</span>
          {headers ? (
            <pre className="code-block">{Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n')}</pre>
          ) : (
            <Spinner dark />
          )}
          <span className="tiny muted">
            Check <span className="mono">{SIGNATURE_HEADER}</span>: an HMAC-SHA256 of the timestamp, a full stop and the raw body, made with this endpoint&apos;s signing secret.
          </span>
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <div className="spread">
            <span className="small strong">Request body</span>
            <button type="button" className="link-btn small" onClick={copyBody}>
              Copy body
            </button>
          </div>
          <pre className="code-block">{detail.body}</pre>
        </div>
      </div>
    </Modal>
  );
}

const LOG_PAGE = 20;
const RESULT_TABS: { value: RequestResult; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'ok', label: 'Succeeded' },
  { value: 'errors', label: 'Failed' },
];

type LogProps = { merchantId: number; mode: Mode; actor: DevActor; onClose: () => void };

export function RequestLogDialog({ merchantId, mode, actor, onClose }: LogProps) {
  const now = useNow();
  const [result, setResult] = useState<RequestResult>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const log = useQuery(
    () => requestLog(merchantId, mode, actor, { result, search }, LOG_PAGE, (page - 1) * LOG_PAGE),
    [merchantId, mode, actor.userId, actor.membership?.role, result, search, page],
  );
  const pages = Math.max(1, Math.ceil(log.total / LOG_PAGE));
  return (
    <Modal title={mode === 'live' ? 'Live API requests' : 'Test API requests'} description="Every call made with your keys, newest first." onClose={onClose} width={980}>
      <div className="stack" style={{ gap: 0 }}>
        <div className="spread audit-tools">
          <PillTabs
            label="Result"
            tabs={RESULT_TABS}
            value={result}
            onChange={(value) => {
              setResult(value);
              setPage(1);
            }}
          />
          <label className="sr-only" htmlFor="request-search">
            Search requests
          </label>
          <input
            id="request-search"
            className="input"
            type="search"
            placeholder="Search path, result or status code"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        {log.rows.length === 0 ? (
          <EmptyState title={search || result !== 'all' ? 'No requests match' : 'No requests yet'}>
            <p className="small">Calls made with your {mode} keys appear here within a second.</p>
          </EmptyState>
        ) : (
          <RequestTable rows={log.rows} now={now} />
        )}
        {pages > 1 ? (
          <Pager page={page} pages={pages} onPage={setPage}>
            {count(log.total)} requests · page {count(page)} of {count(pages)}
          </Pager>
        ) : null}
      </div>
    </Modal>
  );
}

const codeTone = (code: number): string => (isDelivered(code) ? 'code-ok' : code === 429 ? 'code-warn' : 'code-bad');

/** The request rows used on the page and in the full log. */
export function RequestTable({ rows, now }: { rows: { id: number; status_code: number; method: string; path: string; summary: string; duration_ms: number; created_at: string }[]; now: Date }) {
  return (
    <div className="table-wrap">
      <table className="table table-compact request-table" style={{ minWidth: 760 }}>
        <thead>
          <tr>
            <th>Status</th>
            <th>Method</th>
            <th>Path</th>
            <th>Result</th>
            <th className="right">Time taken</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className={`mono small strong ${codeTone(r.status_code)}`}>{r.status_code}</td>
              <td className="mono small">{r.method}</td>
              <td className="mono small ellipsis" style={{ maxWidth: 360 }} title={r.path}>
                {r.path}
              </td>
              <td className="small">{r.summary}</td>
              <td className="mono small muted right nowrap">{r.duration_ms} ms</td>
              <td className="small muted nowrap">{relativeDayTime(r.created_at, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
