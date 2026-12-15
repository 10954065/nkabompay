import { useState } from 'react';
import type { ReactNode } from 'react';
import { useStaff } from '../../components/OpsShell';
import { Badge, Field, Modal, errorMessage, useToast } from '../../components/ui';
import type { Tone } from '../../components/ui';
import type { ChannelCode } from '../../db/types';
import { useQuery } from '../../hooks/useDb';
import { dayMonthTime } from '../../lib/dates';
import { cedis, parseCedis } from '../../lib/money';
import { CHANNEL_NAMES } from '../../services/onboarding';
import {
  RISK_LEVELS, applicationView, chasePartner, completeTraining, finishDocumentCheck, recordBankResult, recordKybResult, recordMerchantId, reassignApplication,
  remindMerchant, reviewDocument, setRiskLevel, setUpDashboard, stepTitle,
} from '../../services/opsOnboarding';
import type { ApplicationView, DocumentView, RiskLevel } from '../../services/opsOnboarding';
import { staffMembers } from '../../services/staff';

const DOC_TONE: Record<DocumentView['status'], Tone> = { accepted: 'success', uploaded: 'pending', rejected: 'failed', missing: 'neutral' };
const DOC_LABEL: Record<DocumentView['status'], string> = { accepted: 'Accepted', uploaded: 'To check', rejected: 'Returned', missing: 'Missing' };
const DEFAULT_LIMIT = 2_000_000;

type Run = (action: () => unknown, message: string) => void;

function useRunner(): [string | null, Run] {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const run: Run = (action, message) => {
    try {
      action();
      setError(null);
      toast.show(message);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return [error, run];
}

function Documents({ app, canReview, run }: { app: ApplicationView; canReview: boolean; run: Run }) {
  const staff = useStaff();
  const [notes, setNotes] = useState<Record<string, string>>({});
  return (
    <ul className="ops-docs">
      {app.documents.map((d) => (
        <li key={d.kind}>
          <div className="spread" style={{ gap: 10, flexWrap: 'wrap' }}>
            <span className="stack" style={{ gap: 2, minWidth: 0 }}>
              <span className="small strong">{d.label}</span>
              <span className="tiny muted">{d.fileName ?? 'Not uploaded'}</span>
            </span>
            <Badge tone={DOC_TONE[d.status]}>{DOC_LABEL[d.status]}</Badge>
          </div>
          {d.note ? <span className="tiny tone-bad">Returned: {d.note}</span> : null}
          {canReview && d.status !== 'missing' ? (
            <div className="row-wrap" style={{ gap: 8 }}>
              <label className="sr-only" htmlFor={`note-${d.kind}`}>
                What is wrong with {d.label}
              </label>
              <input
                id={`note-${d.kind}`}
                className="input input-sm"
                style={{ flex: '1 1 200px' }}
                placeholder="If returning, say what is wrong"
                value={notes[d.kind] ?? ''}
                onChange={(e) => setNotes((n) => ({ ...n, [d.kind]: e.target.value }))}
              />
              <button
                type="button"
                className="btn btn-sm"
                aria-label={`Accept ${d.label}`}
                onClick={() => run(() => reviewDocument(app.merchant.id, d.kind, 'accept', '', staff), `${d.label} accepted.`)}
              >
                Accept
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger-quiet"
                aria-label={`Return ${d.label}`}
                onClick={() => run(() => reviewDocument(app.merchant.id, d.kind, 'return', notes[d.kind] ?? '', staff), `${d.label} marked to return.`)}
              >
                Return
              </button>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Panel({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="ops-action stack" style={{ gap: 12 }}>
      <div className="stack" style={{ gap: 2 }}>
        <b>{title}</b>
        <span className="small muted">{hint}</span>
      </div>
      {children}
    </div>
  );
}

function StepAction({ app, run }: { app: ApplicationView; run: Run }) {
  const staff = useStaff();
  const id = app.merchant.id;
  const [risk, setRisk] = useState<RiskLevel>('low');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [kyb, setKyb] = useState<'approved' | 'more_info' | 'declined'>('approved');
  const [channels, setChannels] = useState<ChannelCode[]>(app.requested);
  const [ref, setRef] = useState(`PSP-M-${id}`);
  const [limit, setLimit] = useState(cedis(DEFAULT_LIMIT).replace('GH₵ ', ''));
  const [trained, setTrained] = useState(false);
  const chase = (
    <button type="button" className="btn btn-sm" onClick={() => run(() => chasePartner(id, staff), 'Chase logged. The partner has been reminded.')}>
      Chase the partner
    </button>
  );
  switch (app.merchant.onboarding_step) {
    case 2:
      return (
        <Panel title="Waiting on the merchant" hint="The merchant uploads the documents from their application page. The application comes back to the document check by itself.">
          <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => remindMerchant(id, staff), 'Reminder sent by email and WhatsApp.')}>
            Send a reminder
          </button>
        </Panel>
      );
    case 3:
      return (
        <Panel title="Check the documents" hint="Accept each readable, in-date document, or return it with a note. Then finish the check.">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => run(() => finishDocumentCheck(id, staff), 'Document check finished.')}
          >
            Finish document check
          </button>
        </Panel>
      );
    case 4:
      return (
        <Panel title="Set the risk level" hint="Look at the type of business and expected sales.">
          <div className="radio-cards" role="radiogroup" aria-label="Risk level" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            {RISK_LEVELS.map((l) => (
              <label key={l} className="radio-card">
                <input type="radio" name="risk" checked={risk === l} onChange={() => setRisk(l)} />
                {l[0].toUpperCase() + l.slice(1)}
              </label>
            ))}
          </div>
          <Field label="Reason">
            {(fid) => <textarea id={fid} className="textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => setRiskLevel(id, risk, reason, staff), `Risk level set to ${risk}.`)}>
            Save risk level
          </button>
        </Panel>
      );
    case 5:
      return (
        <Panel title="Log the bank partner’s answer" hint="The bank partner confirms the account name and number. Log its answer when it arrives.">
          <Field label="Note if the name does not match">
            {(fid) => <input id={fid} className="input" value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="row-wrap" style={{ gap: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => run(() => recordBankResult(id, 'confirmed', '', staff), 'Account confirmed. Sent to the PSP partner for KYB.')}>
              Account confirmed
            </button>
            <button type="button" className="btn btn-sm btn-danger-quiet" onClick={() => run(() => recordBankResult(id, 'mismatch', note, staff), 'Returned to the merchant for a new bank letter.')}>
              Name does not match
            </button>
            {chase}
          </div>
        </Panel>
      );
    case 6:
      return (
        <Panel title="Log the PSP partner’s background check" hint="Log the KYB result and the payment channels the partner approved.">
          <div className="radio-cards" role="radiogroup" aria-label="Background check result" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            {(
              [
                ['approved', 'Approved'],
                ['more_info', 'Needs more'],
                ['declined', 'Declined'],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="radio-card">
                <input type="radio" name="kyb" checked={kyb === value} onChange={() => setKyb(value)} />
                {label}
              </label>
            ))}
          </div>
          {kyb === 'approved' ? (
            <fieldset className="fieldset">
              <legend className="fieldset-label">Channels approved</legend>
              <div className="row-wrap" style={{ gap: 12 }}>
                {app.requested.map((c) => (
                  <label key={c} className="check">
                    <input type="checkbox" checked={channels.includes(c)} onChange={(e) => setChannels((list) => (e.target.checked ? [...list, c] : list.filter((x) => x !== c)))} />
                    {CHANNEL_NAMES[c]}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <Field label="What the partner said">
              {(fid) => <textarea id={fid} className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          )}
          <div className="row-wrap" style={{ gap: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => run(() => recordKybResult(id, kyb, channels, note, staff), 'Partner result logged.')}>
              Log the result
            </button>
            {chase}
          </div>
        </Panel>
      );
    case 7:
      return (
        <Panel title="Log the merchant ID" hint="The PSP partner registers the business and sets its daily limit.">
          <div className="form-pair">
            <Field label="Merchant ID from the partner">
              {(fid) => <input id={fid} className="input mono" value={ref} onChange={(e) => setRef(e.target.value)} />}
            </Field>
            <Field label="Daily limit (GH₵)">
              {(fid) => <input id={fid} className="input" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />}
            </Field>
          </div>
          <div className="row-wrap" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => run(() => recordMerchantId(id, ref, parseCedis(limit) ?? 0, staff), 'Merchant ID logged. Ready to set up the dashboard.')}
            >
              Log merchant ID
            </button>
            {chase}
          </div>
        </Panel>
      );
    case 8:
      return (
        <Panel title="Set up the dashboard" hint={`Turns on ${app.outlets.length} ${app.outlets.length === 1 ? 'outlet' : 'outlets'}, gives each a counter QR code and issues live API keys.`}>
          <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => setUpDashboard(id, staff), 'Dashboard and QR codes set up.')}>
            Set up dashboard and QR codes
          </button>
        </Panel>
      );
    case 9:
      return (
        <Panel title="Training and go-live check" hint="A 30-minute call to show the dashboard, then a test payment made and reversed.">
          <label className="check">
            <input type="checkbox" checked={trained} onChange={(e) => setTrained(e.target.checked)} />
            Training call done, and a test payment made and reversed
          </label>
          <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => completeTraining(id, trained, staff), `${app.merchant.trading_name} is live.`)}>
            Take the business live
          </button>
        </Panel>
      );
    default:
      return (
        <Panel title={app.merchant.status === 'live' ? 'Live' : 'Closed'} hint={app.merchant.waiting_on ?? 'Nothing to do here.'}>
          <span />
        </Panel>
      );
  }
}

function Reassign({ app, run }: { app: ApplicationView; run: Run }) {
  const staff = useStaff();
  const team = useQuery(() => staffMembers(staff), [staff.userId]);
  if (app.merchant.status !== 'onboarding') return null;
  return (
    <label className="row small" style={{ gap: 8 }}>
      <span className="muted">Handled by</span>
      <select
        className="select select-sm"
        value={app.handler?.userId ?? ''}
        onChange={(e) => run(() => reassignApplication(app.merchant.id, Number(e.target.value), staff), 'Application handed over.')}
      >
        {app.handler ? null : <option value="">Not assigned</option>}
        {team.map((m) => (
          <option key={m.userId} value={m.userId}>
            {m.name}, {m.team}
          </option>
        ))}
      </select>
    </label>
  );
}

export function ApplicationDialog({ merchantId, onClose }: { merchantId: number; onClose: () => void }) {
  const staff = useStaff();
  const app = useQuery(() => {
    try {
      return applicationView(merchantId, staff);
    } catch {
      return null;
    }
  }, [merchantId, staff.userId]);
  const [error, run] = useRunner();
  if (!app) {
    return (
      <Modal title="Application" onClose={onClose}>
        <p className="small muted">That application was not found.</p>
      </Modal>
    );
  }
  const m = app.merchant;
  const step = m.onboarding_step;
  return (
    <Modal title={m.trading_name} description={`APP-${m.id} · ${m.industry} · ${m.city}`} onClose={onClose} width={1000}>
      <div className="stack" style={{ gap: 18 }}>
        <div className="spread" style={{ gap: 12, flexWrap: 'wrap' }}>
          <span className="row-wrap" style={{ gap: 8 }}>
            <Badge tone={m.status === 'live' ? 'success' : m.status === 'closed' ? 'failed' : 'pending'}>{step <= 11 ? `Step ${step} · ${stepTitle(step)}` : m.status === 'live' ? 'Complete' : 'Closed'}</Badge>
            {m.waiting_on ? <span className="small muted">Waiting on: {m.waiting_on}</span> : null}
          </span>
          <Reassign app={app} run={run} />
        </div>
        <div role="alert" aria-live="assertive">
          {error ? <p className="notice notice-bad small">{error}</p> : null}
        </div>
        <div className="ops-app">
          <div className="stack" style={{ gap: 16, minWidth: 0 }}>
            <StepAction key={step} app={app} run={run} />
            <section className="stack" style={{ gap: 8 }} aria-label="Documents">
              <b className="small">Documents</b>
              <Documents app={app} canReview={step === 3 && m.status === 'onboarding'} run={run} />
            </section>
          </div>
          <div className="stack" style={{ gap: 16, minWidth: 0 }}>
            <dl className="dl-pairs small">
              <dt>Registered name</dt>
              <dd>{m.legal_name}</dd>
              <dt>Registration</dt>
              <dd>{m.registration_number ?? 'Not given'}</dd>
              <dt>TIN</dt>
              <dd>{m.tin ?? 'Not given'}</dd>
              <dt>Expected sales</dt>
              <dd>{m.expected_monthly_sales ? `${cedis(m.expected_monthly_sales)} a month` : 'Not given'}</dd>
              <dt>Risk level</dt>
              <dd>{m.risk_level ? `${m.risk_level}${m.risk_reason ? `: ${m.risk_reason}` : ''}` : 'Not set yet'}</dd>
              <dt>Owners</dt>
              <dd>{app.owners.length ? app.owners.map((o) => `${o.full_name} (${o.ownership_pct}%)`).join(', ') : 'Not given'}</dd>
              <dt>Settlement account</dt>
              <dd>{app.account ? `${app.account.provider}, ${app.account.account_name}, ••${app.account.account_number.slice(-4)} (${app.account.status})` : 'Not given'}</dd>
              <dt>Channels asked for</dt>
              <dd>{app.requested.length ? app.requested.map((c) => CHANNEL_NAMES[c]).join(', ') : 'Not given'}</dd>
              <dt>Outlets</dt>
              <dd>{app.outlets.map((o) => o.name).join(', ') || 'None'}</dd>
            </dl>
            <section className="stack" style={{ gap: 8 }} aria-label="Activity">
              <b className="small">Activity</b>
              <ol className="ops-timeline">
                {app.events.slice(0, 12).map((e) => (
                  <li key={e.id}>
                    <span className="small">
                      <b>{e.action}</b>
                      {e.note ? <span className="muted"> · {e.note}</span> : null}
                    </span>
                    <span className="tiny muted">
                      {e.actor} · {dayMonthTime(e.created_at)}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </div>
      </div>
    </Modal>
  );
}
