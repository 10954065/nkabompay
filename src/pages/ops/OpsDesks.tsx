import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { PillTabs, useNow } from '../../components/listing';
import { useStaff } from '../../components/OpsShell';
import { Badge, Field, Modal, errorMessage, useToast } from '../../components/ui';
import type { Tone } from '../../components/ui';
import type { CaseStatus, ChannelCode } from '../../db/types';
import { useQuery } from '../../hooks/useDb';
import { ago, dayMonth, dayMonthTime, time24 } from '../../lib/dates';
import { cedis } from '../../lib/money';
import {
  DESK_STATUSES, ROOT_CAUSES, assignCase, caseDesk, caseThread, deskCounts, differenceDesk, incidentBoard, markFixed, openIncident, postIncidentUpdate, raiseDifference,
  resolveCase, resolveDifference, resolveIncident, setCaseStatus, staffReply, writeReview,
} from '../../services/opsDesk';
import type { DeskFilter, DifferenceItem, IncidentView } from '../../services/opsDesk';
import { listChannels } from '../../services/payments';
import { staffMembers } from '../../services/staff';

/** The work desks on the Settlement, Support and Incidents pages. */

function useAct(onDone?: () => void): [string | null, (run: () => unknown, message: string) => void] {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  return [
    error,
    (run, message) => {
      try {
        run();
        setError(null);
        toast.show(message);
        onDone?.();
      } catch (e) {
        setError(errorMessage(e));
      }
    },
  ];
}

function Problem({ error }: { error: string | null }) {
  return <div role="alert">{error ? <p className="notice notice-bad small">{error}</p> : null}</div>;
}

function DeskCard({ id, title, hint, action, children }: { id: string; title: string; hint: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="card ops-card" aria-labelledby={id}>
      <div className="ops-card-head spread" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div className="stack" style={{ gap: 4 }}>
          <h2 id={id} className="card-title">
            {title}
          </h2>
          <span className="small muted">{hint}</span>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------------------ */
/* Settlement differences                                                   */
/* ------------------------------------------------------------------------ */

function DifferenceDialog({ item, mode, onClose }: { item: DifferenceItem; mode: 'raise' | 'clear'; onClose: () => void }) {
  const staff = useStaff();
  const [partner, setPartner] = useState<'bank' | 'psp'>('bank');
  const [text, setText] = useState('');
  const [error, act] = useAct(onClose);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (mode === 'raise') act(() => raiseDifference(item.id, partner, text, staff), `Raised with the ${partner === 'bank' ? 'bank' : 'PSP'} partner.`);
    else act(() => resolveDifference(item.id, text, staff), 'Difference cleared. The merchant has been told.');
  };
  return (
    <Modal title={mode === 'raise' ? 'Raise with the partner' : 'Mark the difference cleared'} description={`${item.batch} · ${item.merchant} · ${cedis(item.amount)}`} onClose={onClose} width={520}>
      <form className="stack" style={{ gap: 14 }} onSubmit={submit} noValidate>
        <p className="small muted">{item.description}</p>
        {mode === 'raise' ? (
          <div className="radio-cards" role="radiogroup" aria-label="Partner">
            {(['bank', 'psp'] as const).map((p) => (
              <label key={p} className="radio-card">
                <input type="radio" name="partner" checked={partner === p} onChange={() => setPartner(p)} />
                {p === 'bank' ? 'Bank partner' : 'PSP partner'}
              </label>
            ))}
          </div>
        ) : null}
        <Field label={mode === 'raise' ? 'Partner’s case number' : 'What was found and what changed'}>
          {(id) =>
            mode === 'raise' ? (
              <input id={id} className="input mono" value={text} onChange={(e) => setText(e.target.value)} placeholder="BNK-CASE-88213" />
            ) : (
              <textarea id={id} className="textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
            )
          }
        </Field>
        <Problem error={error} />
        <div className="row" style={{ gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {mode === 'raise' ? 'Log it' : 'Mark cleared'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function DifferencesDesk() {
  const staff = useStaff();
  const now = useNow();
  const items = useQuery(() => differenceDesk(staff), [staff.userId]);
  const [open, setOpen] = useState<{ item: DifferenceItem; mode: 'raise' | 'clear' } | null>(null);
  return (
    <DeskCard id="differences-title" title="Open differences" hint="Every payout that did not match. Raise each with the right partner, then mark it cleared with what was found.">
      {items.length === 0 ? (
        <p className="small muted ops-card-body">Every payout is matched.</p>
      ) : (
        <div className="table-wrap">
          <table className="table" style={{ minWidth: 980 }}>
            <thead>
              <tr>
                <th>Batch</th>
                <th>Merchant</th>
                <th className="right">Amount</th>
                <th>What does not match</th>
                <th>Raised with</th>
                <th>Open for</th>
                <th>Handled by</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((d) => {
                const days = Math.floor((now.getTime() - new Date(d.foundAt).getTime()) / 86_400_000);
                return (
                  <tr key={d.id}>
                    <td className="mono small">{d.batch}</td>
                    <td className="small">{d.merchant}</td>
                    <td className="small num right">{cedis(d.amount)}</td>
                    <td className="small">{d.description}</td>
                    <td className="small">{d.partnerReference ?? (d.raised ? 'Partner' : <span className="muted">Not yet</span>)}</td>
                    <td className={`small nowrap${days > 2 ? ' tone-bad strong' : ''}`}>{days < 1 ? 'Today' : `${days} ${days === 1 ? 'day' : 'days'}`}</td>
                    <td className="small">{d.owner ?? 'Not assigned'}</td>
                    <td className="right nowrap">
                      <span className="row" style={{ gap: 12, justifyContent: 'flex-end' }}>
                        {d.partnerReference ? null : (
                          <button type="button" className="link-btn small" onClick={() => setOpen({ item: d, mode: 'raise' })}>
                            Raise
                          </button>
                        )}
                        <button type="button" className="link-btn small" onClick={() => setOpen({ item: d, mode: 'clear' })}>
                          Mark cleared
                        </button>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open ? <DifferenceDialog item={open.item} mode={open.mode} onClose={() => setOpen(null)} /> : null}
    </DeskCard>
  );
}

/* ------------------------------------------------------------------------ */
/* Support desk                                                             */
/* ------------------------------------------------------------------------ */

const STATUS_LABEL: Record<CaseStatus, [string, Tone]> = {
  new: ['New', 'pending'],
  in_progress: ['In progress', 'neutral'],
  with_partner: ['With partner', 'pending'],
  waiting_on_merchant: ['Waiting on merchant', 'neutral'],
  resolved: ['Resolved', 'success'],
  closed: ['Closed', 'success'],
};

function CaseDialog({ reference, onClose }: { reference: string; onClose: () => void }) {
  const staff = useStaff();
  const thread = useQuery(() => caseThread(reference, staff), [reference, staff.userId]);
  const team = useQuery(() => staffMembers(staff), [staff.userId]);
  const [reply, setReply] = useState('');
  const [internal, setInternal] = useState(false);
  const [status, setStatus] = useState<CaseStatus>('in_progress');
  const [partnerRef, setPartnerRef] = useState('');
  const [cause, setCause] = useState<string>(ROOT_CAUSES[0]);
  const [explain, setExplain] = useState('');
  const [error, act] = useAct();
  if (!thread) {
    return (
      <Modal title={reference} onClose={onClose}>
        <p className="small muted">That case was not found.</p>
      </Modal>
    );
  }
  const c = thread.item;
  const closed = c.status === 'resolved' || c.status === 'closed';
  const [label, tone] = STATUS_LABEL[c.status];
  return (
    <Modal title={`${c.reference} · ${c.subject}`} description={`${c.merchant} · ${c.topic} · raised by ${c.raised_by} on ${dayMonth(c.created_at)}`} onClose={onClose} width={900}>
      <div className="stack" style={{ gap: 16 }}>
        <div className="row-wrap" style={{ gap: 10 }}>
          <Badge tone={tone}>{label}</Badge>
          {c.partner_reference ? <span className="small muted">Partner case {c.partner_reference}</span> : null}
          {c.incident_id ? <span className="small muted">Linked to {c.incident_id}</span> : null}
          {closed ? null : (
            <label className="row small" style={{ gap: 8, marginLeft: 'auto' }}>
              <span className="muted">Handled by</span>
              <select className="select select-sm" value={team.find((m) => m.name === c.assignee)?.userId ?? ''} onChange={(e) => act(() => assignCase(c.reference, Number(e.target.value), staff), 'Case assigned.')}>
                {c.assignee ? null : <option value="">Not assigned</option>}
                {team.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <Problem error={error} />
        <ol className="ops-thread">
          {thread.messages.map((m) => (
            <li key={m.id} className={`ops-msg${m.internal ? ' is-internal' : ''}`}>
              <span className="tiny muted">
                {m.author_name}
                {m.internal ? ' · internal note' : ''} · {dayMonthTime(m.created_at)}
              </span>
              <span className="small">{m.body}</span>
            </li>
          ))}
        </ol>
        {closed ? (
          <p className="small muted">
            Resolved {c.resolved_at ? dayMonth(c.resolved_at) : ''}. Root cause: {c.root_cause ?? 'not recorded'}.
          </p>
        ) : (
          <div className="ops-app">
            <div className="stack" style={{ gap: 10 }}>
              <Field label="Reply">{(id) => <textarea id={id} className="textarea" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} />}</Field>
              <label className="check">
                <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
                Internal note (the merchant does not see it)
              </label>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ alignSelf: 'flex-start' }}
                onClick={() =>
                  act(() => {
                    staffReply(c.reference, reply, internal, staff);
                    setReply('');
                  }, internal ? 'Note added.' : 'Reply sent to the merchant.')
                }
              >
                {internal ? 'Add note' : 'Send reply'}
              </button>
            </div>
            <div className="stack" style={{ gap: 14 }}>
              <div className="ops-action stack" style={{ gap: 8 }}>
                <b className="small">Move the case</b>
                <select className="select select-sm" aria-label="New status" value={status} onChange={(e) => setStatus(e.target.value as CaseStatus)}>
                  {DESK_STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
                {status === 'with_partner' ? (
                  <input className="input input-sm mono" aria-label="Partner case number" placeholder="Partner case number" value={partnerRef} onChange={(e) => setPartnerRef(e.target.value)} />
                ) : null}
                <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => act(() => setCaseStatus(c.reference, status, partnerRef, staff), 'Case updated.')}>
                  Update
                </button>
              </div>
              <div className="ops-action stack" style={{ gap: 8 }}>
                <b className="small">Resolve</b>
                <select className="select select-sm" aria-label="Root cause" value={cause} onChange={(e) => setCause(e.target.value)}>
                  {ROOT_CAUSES.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
                <textarea className="textarea" rows={2} aria-label="Explanation for the merchant" placeholder="What happened and what changes, in plain words" value={explain} onChange={(e) => setExplain(e.target.value)} />
                <button type="button" className="btn btn-sm btn-primary" style={{ alignSelf: 'flex-start' }} onClick={() => act(() => resolveCase(c.reference, cause, explain, staff), 'Case resolved. The merchant has been told.')}>
                  Resolve case
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

const TABS: { value: DeskFilter; label: string }[] = [
  { value: 'open', label: 'All open' },
  { value: 'new', label: 'New' },
  { value: 'with_partner', label: 'With partner' },
  { value: 'waiting_on_merchant', label: 'Waiting on merchant' },
  { value: 'resolved', label: 'Resolved' },
];

export function CaseDeskCard() {
  const staff = useStaff();
  const now = useNow();
  const [filter, setFilter] = useState<DeskFilter>('open');
  const [open, setOpen] = useState<string | null>(null);
  const counts = useQuery(() => deskCounts(staff), [staff.userId]);
  const cases = useQuery(() => caseDesk(staff, filter), [staff.userId, filter]);
  return (
    <DeskCard id="desk-title" title="Case desk" hint="Every merchant case, oldest first. Open one to reply, route it to a partner or resolve it.">
      <div className="ops-card-body">
        <PillTabs label="Case status" tabs={TABS.map((t) => ({ ...t, count: counts[t.value] }))} value={filter} onChange={setFilter} />
      </div>
      {cases.length === 0 ? (
        <p className="small muted ops-card-body">No cases here.</p>
      ) : (
        <div className="table-wrap">
          <table className="table" style={{ minWidth: 900 }}>
            <thead>
              <tr>
                <th>Case</th>
                <th>Merchant</th>
                <th>Type</th>
                <th>Subject</th>
                <th>Status</th>
                <th>Handled by</th>
                <th>Opened</th>
              </tr>
            </thead>
            <tbody>
              {cases.map((c) => (
                <tr key={c.id} className="clickable" onClick={() => setOpen(c.reference)}>
                  <td>
                    <button
                      type="button"
                      className="link-btn mono small"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(c.reference);
                      }}
                    >
                      {c.reference}
                    </button>
                  </td>
                  <td className="small">{c.merchant}</td>
                  <td className="small">{c.topic}</td>
                  <td className="small ellipsis" style={{ maxWidth: 280 }} title={c.subject}>
                    {c.subject}
                  </td>
                  <td>
                    <Badge tone={STATUS_LABEL[c.status][1]}>{STATUS_LABEL[c.status][0]}</Badge>
                  </td>
                  <td className="small">{c.assignee ?? <span className="muted">Not assigned</span>}</td>
                  <td className="small muted nowrap">{ago(c.created_at, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open ? <CaseDialog reference={open} onClose={() => setOpen(null)} /> : null}
    </DeskCard>
  );
}

/* ------------------------------------------------------------------------ */
/* Incident desk                                                            */
/* ------------------------------------------------------------------------ */

function OpenIncident({ incident }: { incident: IncidentView }) {
  const staff = useStaff();
  const [body, setBody] = useState('');
  const [source, setSource] = useState<'nkabompay' | 'partner'>('partner');
  const [notice, setNotice] = useState(`${incident.title} has been fixed. Payments are working normally again; you can offer every payment method.`);
  const [error, act] = useAct();
  return (
    <section className="card ops-card" aria-labelledby={`inc-${incident.id}`}>
      <div className="ops-card-head spread" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div className="stack" style={{ gap: 4 }}>
          <h2 id={`inc-${incident.id}`} className="card-title">
            {incident.id} · {incident.title}
          </h2>
          <span className="small muted">
            Level {incident.level} · opened {time24(incident.opened_at)} by {incident.owner} · {incident.affected_merchants} merchants affected
            {incident.partner_ticket ? ` · partner ticket ${incident.partner_ticket}` : ''}
          </span>
        </div>
        <span className={`health health-${incident.status === 'monitoring' ? 'ok' : 'slow'}`}>{incident.status === 'monitoring' ? 'Checking recovery' : 'Partner investigating'}</span>
      </div>
      <div className="ops-app ops-card-body">
        <ol className="ops-timeline">
          {incident.updates.map((u) => (
            <li key={u.id}>
              <span className="small">
                <b>{time24(u.created_at)}</b> {u.body}
              </span>
              <span className="tiny muted">{u.author}</span>
            </li>
          ))}
        </ol>
        <div className="stack" style={{ gap: 12 }}>
          <Problem error={error} />
          <div className="ops-action stack" style={{ gap: 8 }}>
            <b className="small">Log an update</b>
            <div className="radio-cards" role="radiogroup" aria-label="Update from">
              {(['partner', 'nkabompay'] as const).map((s) => (
                <label key={s} className="radio-card">
                  <input type="radio" name={`source-${incident.id}`} checked={source === s} onChange={() => setSource(s)} />
                  {s === 'partner' ? 'From the partner' : 'From us'}
                </label>
              ))}
            </div>
            <textarea className="textarea" rows={2} aria-label="Update" value={body} onChange={(e) => setBody(e.target.value)} />
            <button
              type="button"
              className="btn btn-sm"
              style={{ alignSelf: 'flex-start' }}
              onClick={() =>
                act(() => {
                  postIncidentUpdate(incident.id, body, source, staff);
                  setBody('');
                }, 'Update logged.')
              }
            >
              Log update
            </button>
          </div>
          <div className="ops-action stack" style={{ gap: 8 }}>
            <b className="small">Close it out</b>
            {incident.status === 'open' ? (
              <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => act(() => markFixed(incident.id, staff), 'Fix logged. Watch payments recover, then resolve.')}>
                Partner confirmed a fix
              </button>
            ) : null}
            <textarea className="textarea" rows={3} aria-label="Final notice to merchants" value={notice} onChange={(e) => setNotice(e.target.value)} />
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => act(() => resolveIncident(incident.id, notice, staff), 'Incident resolved. The final notice went to affected merchants.')}
            >
              Resolve and send the final notice
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function NewIncidentDialog({ onClose }: { onClose: () => void }) {
  const staff = useStaff();
  const channels = useQuery(() => listChannels(), []);
  const [title, setTitle] = useState('');
  const [channel, setChannel] = useState<ChannelCode | ''>('');
  const [level, setLevel] = useState<1 | 2 | 3>(2);
  const [notice, setNotice] = useState('');
  const [error, act] = useAct(onClose);
  return (
    <Modal title="Open an incident" description="Opening it warns every affected merchant at once." onClose={onClose} width={560}>
      <form
        className="stack"
        style={{ gap: 14 }}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          act(() => openIncident({ title, channel: channel || null, level, notice }, staff), 'Incident opened and merchants warned.');
        }}
      >
        <Field label="What is wrong">{(id) => <input id={id} className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="MTN mobile money prompts delayed" />}</Field>
        <div className="form-pair">
          <Field label="Payment method affected">
            {(id) => (
              <select id={id} className="select" value={channel} onChange={(e) => setChannel(e.target.value as ChannelCode | '')}>
                <option value="">All, or our own system</option>
                {channels.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Level">
            {(id) => (
              <select id={id} className="select" value={level} onChange={(e) => setLevel(Number(e.target.value) as 1 | 2 | 3)}>
                <option value={1}>1 · Payments stopped for everyone</option>
                <option value={2}>2 · One channel badly affected</option>
                <option value={3}>3 · Slower than normal</option>
              </select>
            )}
          </Field>
        </div>
        <Field label="Notice to merchants" hint="Say what is affected and which payment method still works.">
          {(id, describedBy) => <textarea id={id} className="textarea" rows={3} aria-describedby={describedBy} value={notice} onChange={(e) => setNotice(e.target.value)} />}
        </Field>
        <Problem error={error} />
        <div className="row" style={{ gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Open incident
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ReviewButton({ id }: { id: string }) {
  const staff = useStaff();
  const [open, setOpen] = useState(false);
  const [lesson, setLesson] = useState('');
  const [error, act] = useAct(() => setOpen(false));
  return (
    <>
      <button type="button" className="link-btn small" onClick={() => setOpen(true)}>
        Write review
      </button>
      {open ? (
        <Modal title={`Review for ${id}`} description="What happened, why, and what will change." onClose={() => setOpen(false)} width={520}>
          <div className="stack" style={{ gap: 12 }}>
            <textarea className="textarea" rows={4} aria-label="Lesson" value={lesson} onChange={(e) => setLesson(e.target.value)} />
            <Problem error={error} />
            <button type="button" className="btn btn-primary" style={{ alignSelf: 'flex-end' }} onClick={() => act(() => writeReview(id, lesson, staff), 'Review saved.')}>
              Save review
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export function IncidentDesk() {
  const staff = useStaff();
  const now = useNow();
  const board = useQuery(() => incidentBoard(staff, now), [staff.userId, now]);
  const [opening, setOpening] = useState(false);
  return (
    <>
      {board.open.map((i) => (
        <OpenIncident key={i.id} incident={i} />
      ))}
      <DeskCard
        id="history-title"
        title="Recent incidents"
        hint="Every incident in the last four months, how long it took to fix and what we learned."
        action={
          <button type="button" className="btn btn-sm" onClick={() => setOpening(true)}>
            Open an incident
          </button>
        }
      >
        <div className="table-wrap">
          <table className="table" style={{ minWidth: 860 }}>
            <thead>
              <tr>
                <th>Incident</th>
                <th>Date</th>
                <th>What happened</th>
                <th className="center">Level</th>
                <th>Time to fix</th>
                <th>Lesson</th>
              </tr>
            </thead>
            <tbody>
              {board.history.map((i) => {
                const minutes = i.resolved_at ? Math.round((new Date(i.resolved_at).getTime() - new Date(i.opened_at).getTime()) / 60_000) : 0;
                return (
                  <tr key={i.id}>
                    <td className="mono small">{i.id}</td>
                    <td className="small nowrap">{dayMonth(i.opened_at)}</td>
                    <td className="small">{i.title}</td>
                    <td className="center small">{i.level}</td>
                    <td className={`small nowrap${minutes > 240 ? ' tone-bad' : ''}`}>{minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`}</td>
                    <td className="small">{i.lesson ?? <ReviewButton id={i.id} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </DeskCard>
      {opening ? <NewIncidentDialog onClose={() => setOpening(false)} /> : null}
    </>
  );
}
