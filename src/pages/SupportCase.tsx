import { useId, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Link } from 'react-router';
import { Icon } from '../components/Icon';
import { Badge, Field, Modal, errorMessage, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import type { CaseAttachmentRow, CaseStatus, DisputeRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { dayMonthTime, relativeDayTime, time24, weekdayDayMonth } from '../lib/dates';
import { cedis } from '../lib/money';
import { FILE_ACCEPT, MAX_REPLY, OPEN_STATUSES, caseDetail, filesError, markCaseSolved, rateCase, replyToCase, sendDisputeEvidence } from '../services/support';
import type { CaseDetail, FileInfo, SupportActor } from '../services/support';

export const CASE_STATUS: Record<CaseStatus, { label: string; tone: Tone }> = {
  new: { label: 'Received', tone: 'neutral' },
  in_progress: { label: 'In progress', tone: 'neutral' },
  with_partner: { label: 'With partner', tone: 'neutral' },
  waiting_on_merchant: { label: 'Waiting on you', tone: 'pending' },
  resolved: { label: 'Resolved', tone: 'success' },
  closed: { label: 'Closed', tone: 'success' },
};

export function CaseStatusBadge({ status }: { status: CaseStatus }) {
  return (
    <Badge tone={CASE_STATUS[status].tone} plain>
      {CASE_STATUS[status].label}
    </Badge>
  );
}

const AUTHOR_ROLE: Record<string, string> = { merchant: 'Your team', staff: 'NkabomPay', partner: 'Partner', system: '' };

function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const info = (file: File): FileInfo => ({ name: file.name, size: file.size });

function AttachmentList({ files }: { files: readonly Pick<CaseAttachmentRow, 'id' | 'file_name' | 'file_size'>[] }) {
  return (
    <ul className="file-list">
      {files.map((f) => (
        <li key={f.id} className="file-item">
          <Icon name="file" size={14} />
          <span className="file-name">{f.file_name}</span>
          <span className="tiny muted">{fileSize(f.file_size)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Choose files to send. The demo keeps each file's name and size with the case. */
function FilePicker({ files, onChange, label }: { files: File[]; onChange: (files: File[]) => void; label: string }) {
  const id = useId();
  const add = (event: ChangeEvent<HTMLInputElement>): void => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (picked.length) onChange([...files, ...picked]);
  };
  return (
    <div className="file-picker">
      <input id={id} type="file" multiple accept={FILE_ACCEPT} className="sr-only file-input" onChange={add} />
      <label htmlFor={id} className="btn btn-sm">
        <Icon name="upload" size={14} />
        {label}
      </label>
      {files.length ? (
        <ul className="file-list">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="file-item">
              <Icon name="file" size={14} />
              <span className="file-name">{f.name}</span>
              <span className="tiny muted">{fileSize(f.size)}</span>
              <button type="button" className="btn btn-ghost icon-btn file-remove" aria-label={`Remove ${f.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))}>
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Facts({ detail, open }: { detail: CaseDetail; open: boolean }) {
  const c = detail.case;
  const waiting = c.status === 'waiting_on_merchant';
  return (
    <dl className="dl-grid">
      <div className="dl-item">
        <dt>Status</dt>
        <dd>
          <CaseStatusBadge status={c.status} />
        </dd>
      </div>
      <div className="dl-item">
        <dt>Handled by</dt>
        <dd>{c.owner_party}</dd>
      </div>
      <div className="dl-item">
        <dt>Looked after by</dt>
        <dd>{c.assignee ?? 'Being assigned'}</dd>
      </div>
      {open && c.due_at ? (
        <div className="dl-item">
          <dt>{waiting ? 'Your answer needed by' : 'Next update by'}</dt>
          <dd>
            {weekdayDayMonth(c.due_at)}, {time24(c.due_at)}
          </dd>
        </div>
      ) : c.resolved_at ? (
        <div className="dl-item">
          <dt>Resolved</dt>
          <dd>{dayMonthTime(c.resolved_at)}</dd>
        </div>
      ) : null}
      {detail.payment ? (
        <div className="dl-item">
          <dt>Payment</dt>
          <dd>
            <Link to={`/transactions/${detail.payment.reference}`} className="mono">
              {detail.payment.reference}
            </Link>{' '}
            · {cedis(detail.payment.amount)} from {detail.payment.payer_name}
          </dd>
        </div>
      ) : null}
      {detail.batch ? (
        <div className="dl-item">
          <dt>Settlement batch</dt>
          <dd>
            <Link to={`/settlements?batch=${detail.batch.reference}`} className="mono">
              {detail.batch.reference}
            </Link>
          </dd>
        </div>
      ) : null}
      {c.partner_reference ? (
        <div className="dl-item">
          <dt>Partner reference</dt>
          <dd className="mono">{c.partner_reference}</dd>
        </div>
      ) : null}
    </dl>
  );
}

function DisputeSummary({ dispute }: { dispute: DisputeRow }) {
  const deadline = `${weekdayDayMonth(dispute.respond_by)}, ${time24(dispute.respond_by)}`;
  const lines: Record<DisputeRow['status'], { tone: string; text: string }> = {
    evidence_needed: { tone: 'notice', text: `Send your evidence by ${deadline}. Without it the PSP partner usually refunds the cardholder.` },
    with_partner: { tone: 'notice notice-info', text: `Evidence sent ${dispute.evidence_at ? dayMonthTime(dispute.evidence_at) : ''}. The PSP partner is reviewing it.` },
    won: { tone: 'notice notice-ok', text: `Decided in your favour${dispute.decided_at ? ` on ${dayMonthTime(dispute.decided_at)}` : ''}. You keep the money.` },
    lost: { tone: 'notice notice-bad', text: 'The PSP partner refunded the cardholder.' },
    accepted: { tone: 'notice notice-info', text: 'You accepted the dispute and the cardholder was refunded.' },
  };
  const line = lines[dispute.status];
  return (
    <div className={line.tone} role="note">
      <span className="stack" style={{ gap: 2 }}>
        <span className="strong">{dispute.reason}.</span>
        <span>{line.text}</span>
      </span>
    </div>
  );
}

function Thread({ detail, now }: { detail: CaseDetail; now: Date }) {
  return (
    <ol className="thread" aria-label="Conversation">
      {detail.messages.map((m) => (
        <li key={m.id} className={`thread-item thread-${m.author_kind}`}>
          <div className="thread-meta">
            <span className="small strong">{m.author_name}</span>
            {AUTHOR_ROLE[m.author_kind] && m.author_name !== AUTHOR_ROLE[m.author_kind] ? <span className="tiny muted">{AUTHOR_ROLE[m.author_kind]}</span> : null}
            <time className="tiny muted" dateTime={m.created_at}>
              {relativeDayTime(m.created_at, now)}
            </time>
          </div>
          <p className="thread-body">{m.body}</p>
          {m.attachments.length ? <AttachmentList files={m.attachments} /> : null}
        </li>
      ))}
    </ol>
  );
}

type ActionProps = { reference: string; merchantId: number; actor: SupportActor };

function ReplyForm({ reference, merchantId, actor, canSolve }: ActionProps & { canSolve: boolean }) {
  const toast = useToast();
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const fileProblem = filesError(files.map(info));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    try {
      replyToCase(reference, merchantId, actor, body, files.map(info));
      setBody('');
      setFiles([]);
      setError(null);
      toast.show('Reply sent.');
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const solve = (): void => {
    try {
      markCaseSolved(reference, merchantId, actor);
      toast.show(`Case ${reference} marked as solved.`);
    } catch (e) {
      setError(errorMessage(e));
      setConfirming(false);
    }
  };
  return (
    <form className="stack reply-form" style={{ gap: 12 }} onSubmit={submit} noValidate>
      <Field label="Reply" error={error ?? fileProblem ?? undefined}>
        {(id, describedBy) => (
          <textarea
            id={id}
            className="textarea"
            rows={3}
            maxLength={MAX_REPLY}
            placeholder="Add details or answer a question from NkabomPay"
            value={body}
            aria-describedby={describedBy}
            aria-invalid={Boolean(error)}
            onChange={(e) => {
              setBody(e.target.value);
              setError(null);
            }}
          />
        )}
      </Field>
      <FilePicker
        files={files}
        onChange={(next) => {
          setFiles(next);
          setError(null);
        }}
        label="Attach files"
      />
      {confirming ? (
        <div className="confirm-row" role="group" aria-label="Close this case">
          <span className="small">Close this case? You can still open a new one later.</span>
          <span className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => setConfirming(false)}>
              Keep it open
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={solve}>
              Yes, it is solved
            </button>
          </span>
        </div>
      ) : (
        <div className="spread">
          {canSolve ? (
            <button type="button" className="btn" onClick={() => setConfirming(true)}>
              Mark as solved
            </button>
          ) : (
            <span />
          )}
          <button type="submit" className="btn btn-primary" disabled={Boolean(fileProblem)}>
            Send reply
          </button>
        </div>
      )}
    </form>
  );
}

function EvidenceForm({ reference, merchantId, actor }: ActionProps) {
  const toast = useToast();
  const [explanation, setExplanation] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const fileProblem = filesError(files.map(info));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    try {
      sendDisputeEvidence(reference, merchantId, actor, explanation, files.map(info));
      toast.show('Evidence sent to the PSP partner.');
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <form className="stack evidence-form" style={{ gap: 12 }} onSubmit={submit} noValidate>
      <h3 className="small strong">Send your evidence</h3>
      <Field label="What happened?" error={error ?? undefined} hint="For example: our rider delivered the order at 19:40 and the customer signed the delivery note.">
        {(id, describedBy) => (
          <textarea
            id={id}
            className="textarea"
            rows={3}
            maxLength={1500}
            value={explanation}
            aria-describedby={describedBy}
            aria-invalid={Boolean(error)}
            onChange={(e) => {
              setExplanation(e.target.value);
              setError(null);
            }}
          />
        )}
      </Field>
      <div className="stack" style={{ gap: 6 }}>
        <FilePicker
          files={files}
          onChange={(next) => {
            setFiles(next);
            setError(null);
          }}
          label="Attach evidence"
        />
        <span className={fileProblem ? 'field-error' : 'field-hint'} role={fileProblem ? 'alert' : undefined}>
          {fileProblem ?? 'Delivery notes, receipts, photos or chat messages. PDF, JPG or PNG, up to 10 MB each.'}
        </span>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="submit" className="btn btn-primary" disabled={Boolean(fileProblem)}>
          Send to the PSP partner
        </button>
      </div>
    </form>
  );
}

function RateCase({ reference, merchantId, actor, rating }: ActionProps & { rating: number | null }) {
  const toast = useToast();
  const [choice, setChoice] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (rating !== null) return <p className="small muted">This case was rated {rating} out of 5. Thank you.</p>;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (choice === null) {
      setError('Choose a number from 1 to 5.');
      return;
    }
    try {
      rateCase(reference, merchantId, actor, choice);
      toast.show('Thanks for rating this case.');
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <form className="stack" style={{ gap: 10 }} onSubmit={submit} noValidate>
      <fieldset className="fieldset">
        <legend className="fieldset-label">How did we do?</legend>
        <div className="rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n} className={`rating-btn${choice === n ? ' is-on' : ''}`}>
              <input
                type="radio"
                name="rating"
                value={n}
                className="sr-only"
                checked={choice === n}
                aria-label={`${n} out of 5`}
                onChange={() => {
                  setChoice(n);
                  setError(null);
                }}
              />
              {n}
            </label>
          ))}
        </div>
        <div className="spread tiny muted" style={{ marginTop: 6 }} aria-hidden="true">
          <span>Poor</span>
          <span>Excellent</span>
        </div>
        {error ? (
          <span className="field-error" role="alert">
            {error}
          </span>
        ) : null}
      </fieldset>
      <div>
        <button type="submit" className="btn btn-sm btn-primary">
          Send rating
        </button>
      </div>
    </form>
  );
}

type CaseDialogProps = { reference: string; merchantId: number; actor: SupportActor; canAct: boolean; now: Date; onClose: () => void };

/** One case: what it is about, who has it, the conversation and what the business can do next. */
export function CaseDialog({ reference, merchantId, actor, canAct, now, onClose }: CaseDialogProps) {
  const detail = useQuery(() => caseDetail(reference, merchantId, actor), [reference, merchantId, actor.userId, actor.membership?.role]);
  if (!detail) {
    return (
      <Modal title="Case not found" onClose={onClose}>
        <p className="small">{reference} is not one of the cases you can see. Check the reference, or ask an owner.</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </Modal>
    );
  }
  const c = detail.case;
  const open = OPEN_STATUSES.includes(c.status);
  const awaitingEvidence = detail.dispute?.status === 'evidence_needed';
  const disputeOpen = detail.dispute?.status === 'evidence_needed' || detail.dispute?.status === 'with_partner';
  const props: ActionProps = { reference: c.reference, merchantId, actor };
  return (
    <Modal title={c.subject} description={`${c.reference} · opened ${dayMonthTime(c.created_at)} by ${c.raised_by}`} onClose={onClose} width={680}>
      <Facts detail={detail} open={open} />
      {detail.dispute ? <DisputeSummary dispute={detail.dispute} /> : null}
      <Thread detail={detail} now={now} />
      {!canAct ? (
        <p className="small muted">You can read this case. Owners, finance and the person who opened it can answer.</p>
      ) : open && awaitingEvidence ? (
        <>
          <EvidenceForm {...props} />
          <details className="more-details">
            <summary className="small">Ask a question instead</summary>
            <ReplyForm {...props} canSolve={false} />
          </details>
        </>
      ) : open ? (
        <ReplyForm {...props} canSolve={!disputeOpen} />
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          <p className="small muted">This case is closed. Open a new case if you need more help.</p>
          <RateCase {...props} rating={c.rating} />
        </div>
      )}
    </Modal>
  );
}
