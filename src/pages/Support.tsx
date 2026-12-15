import { useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { Pager, useNow } from '../components/listing';
import { Topbar } from '../components/Shell';
import { EmptyState, Field, errorMessage, useToast } from '../components/ui';
import type { CaseTopic } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant } from '../hooks/useSession';
import { duration, relativeDayTime } from '../lib/dates';
import { count } from '../lib/money';
import { CASE_ROUTES } from '../services/cases';
import { listCases, raiseCase, raiseCaseErrors, supportAccess, supportFigures } from '../services/support';
import type { CaseListItem, SupportActor } from '../services/support';
import { CaseDialog, CaseStatusBadge } from './SupportCase';

const SUBTITLE = 'Every case shows who is handling it and when to expect an answer';
const PAGE_SIZE = 10;
const TOPICS: CaseTopic[] = ['payment', 'settlement', 'dispute', 'tools', 'account'];

function Figures({ merchantId, actor, now }: { merchantId: number; actor: SupportActor; now: Date }) {
  const f = useQuery(() => supportFigures(merchantId, actor, now), [merchantId, actor.userId, actor.membership?.role, now]);
  return (
    <section aria-label="Key figures" className="kpis support-kpis">
      <div className="card kpi">
        <span className="kpi-label">Open cases</span>
        <span className="kpi-value">{count(f.open)}</span>
      </div>
      <div className="card kpi">
        <span className="kpi-label">Waiting on you</span>
        <span className="kpi-value" style={f.waiting ? { color: 'var(--warn-fg)' } : undefined}>
          {count(f.waiting)}
        </span>
      </div>
      <div className="card kpi">
        <span className="kpi-label">Resolved in {f.month}</span>
        <span className="kpi-value">{count(f.resolvedThisMonth)}</span>
      </div>
      <div className="card kpi">
        <span className="kpi-label">Median first reply</span>
        <span className="kpi-value">{f.medianFirstReplyMs === null ? 'No replies yet' : duration(f.medianFirstReplyMs)}</span>
      </div>
    </section>
  );
}

function CasesCard({ cases, seesAll, now, onOpen }: { cases: CaseListItem[]; seesAll: boolean; now: Date; onOpen: (reference: string) => void }) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(cases.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = cases.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  return (
    <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="cases-title">
      <div className="card-head">
        <h2 id="cases-title" className="card-title">
          {seesAll ? 'Your cases' : 'Cases you opened'}
        </h2>
      </div>
      {cases.length === 0 ? (
        <EmptyState title="No cases yet">
          <p className="small">When you open a case it shows here, with who is handling it and when to expect an answer.</p>
        </EmptyState>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table" style={{ minWidth: 640 }}>
              <thead>
                <tr>
                  <th>Case</th>
                  <th>Subject</th>
                  <th>Handled by</th>
                  <th>Status</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={c.id} className="clickable" onClick={() => onOpen(c.reference)}>
                    <td className="nowrap">
                      <button
                        type="button"
                        className="link-btn mono"
                        style={{ color: 'var(--ink)' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(c.reference);
                        }}
                      >
                        {c.reference}
                      </button>
                    </td>
                    <td>
                      <div className="cell-main">{c.subject}</div>
                      <div className="cell-sub">{c.kind}</div>
                    </td>
                    <td className="small">{c.owner_party}</td>
                    <td>
                      <CaseStatusBadge status={c.status} />
                    </td>
                    <td className="nowrap small">{relativeDayTime(c.updated_at, now)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 ? <Pager page={current} pages={pages} onPage={setPage} /> : null}
        </>
      )}
    </section>
  );
}

function NewCasePanel({ merchantId, actor, onOpened }: { merchantId: number; actor: SupportActor; onOpened: (reference: string) => void }) {
  const toast = useToast();
  const [topic, setTopic] = useState<CaseTopic>('payment');
  const [reference, setReference] = useState('');
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const route = CASE_ROUTES[topic];
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = raiseCaseErrors({ description });
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      const opened = raiseCase({ merchantId, topic, description, reference }, actor);
      setReference('');
      setDescription('');
      toast.show(`Case ${opened} opened. ${route.owner} will answer within ${route.sla}.`);
      onOpened(opened);
    } catch (e) {
      const message = errorMessage(e);
      setErrors(message.startsWith('No payment') ? { reference: message } : { description: message });
    }
  };
  return (
    <section className="card card-pad new-case" aria-labelledby="new-case-title">
      <div className="stack" style={{ gap: 4 }}>
        <h2 id="new-case-title" className="card-title" style={{ fontSize: 18 }}>
          Open a new case
        </h2>
        <p className="small muted">Tell us what happened. We will route it to the right party.</p>
      </div>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <fieldset className="fieldset">
          <legend className="fieldset-label">What do you need help with?</legend>
          <div className="topic-options">
            {TOPICS.map((t) => (
              <label key={t} className={`topic-option${t === topic ? ' is-on' : ''}`}>
                <input type="radio" name="topic" value={t} checked={t === topic} onChange={() => setTopic(t)} />
                {CASE_ROUTES[t].label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="who-handles" aria-live="polite">
          <span className="who-label">Who handles this</span>
          <span className="strong">{route.owner}</span>
          <p className="small muted">{route.note}</p>
          <p className="small muted">
            Expected first reply:{' '}
            <span className="strong" style={{ color: 'var(--ink)' }}>
              {route.sla}
            </span>
          </p>
        </div>
        <Field label="Transaction reference (optional)" error={errors.reference} hint="A payment (NKP-...) or settlement batch (STL-...) reference.">
          {(id, describedBy) => (
            <input
              id={id}
              className="input mono"
              placeholder="NKP-2412-8F3G1"
              maxLength={32}
              autoComplete="off"
              spellCheck={false}
              value={reference}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.reference)}
              onChange={(e) => setReference(e.target.value)}
            />
          )}
        </Field>
        <Field label="Describe the issue" error={errors.description}>
          {(id, describedBy) => (
            <textarea
              id={id}
              className="textarea"
              rows={4}
              maxLength={1500}
              placeholder="Customer says GH₵ 312 left her wallet but the payment shows as failed."
              value={description}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.description)}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
        <button type="submit" className="btn btn-primary btn-block btn-lg">
          Submit case
        </button>
        <p className="tiny muted">Prefer to talk? Call the merchant line 8am to 8pm, Monday to Saturday.</p>
      </form>
    </section>
  );
}

function ReadOnlyPanel() {
  return (
    <section className="card card-pad new-case stack" style={{ gap: 8 }}>
      <h2 className="card-title" style={{ fontSize: 18 }}>
        Following cases
      </h2>
      <p className="small muted">As the accountant you can read every case and its conversation. Owners and finance open new cases and answer them.</p>
    </section>
  );
}

export function Support() {
  const { merchant, membership, user } = useMerchant();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const actor: SupportActor = { userId: user.id, name: `${user.first_name} ${user.last_name}`, membership };
  const rights = supportAccess(membership);
  const cases = useQuery(() => listCases(merchant.id, actor), [merchant.id, user.id, membership?.role]);
  const openReference = params.get('case');

  const showCase = (reference: string | null): void => {
    const next = new URLSearchParams(params);
    if (reference) next.set('case', reference);
    else next.delete('case');
    setParams(next, { replace: true });
  };

  return (
    <>
      <Topbar title="Support & disputes" subtitle={SUBTITLE} />
      <main className="page">
        <div className="support-layout">
          <div className="stack" style={{ gap: 20, minWidth: 0 }}>
            <Figures merchantId={merchant.id} actor={actor} now={now} />
            <CasesCard cases={cases} seesAll={rights.seesAll} now={now} onOpen={showCase} />
          </div>
          {rights.canAct ? <NewCasePanel merchantId={merchant.id} actor={actor} onOpened={showCase} /> : <ReadOnlyPanel />}
        </div>
      </main>
      {openReference ? (
        <CaseDialog reference={openReference} merchantId={merchant.id} actor={actor} canAct={rights.canAct} now={now} onClose={() => showCase(null)} />
      ) : null}
    </>
  );
}
