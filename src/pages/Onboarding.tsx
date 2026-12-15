import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { all } from '../db/core';
import type { ChannelCode } from '../db/types';
import { Icon, Logo } from '../components/Icon';
import { Spinner, errorMessage, useToast } from '../components/ui';
import { useQuery } from '../hooks/useDb';
import { useSession } from '../hooks/useSession';
import { dayMonthTime } from '../lib/dates';
import { cedis } from '../lib/money';
import { APPLICATION_STEPS, CHANNEL_NAMES, DOCUMENT_LABEL, fastTrackApproval, getApplication, replaceReturnedDocument, submitApplication } from '../services/onboarding';
import type { Application, DocumentKind } from '../services/onboarding';
import { BusinessStep, ChannelsStep, OutletsStep, OwnersStep, SettlementStep, StepActions } from './OnboardingSteps';
import type { StepProps } from './OnboardingSteps';

const TITLES = [
  ['Tell us about your business', 'These details must match your registration documents.'],
  ['Who owns and runs the business?', 'List every owner with 25% or more, and every director. The PSP partner checks each person.'],
  ['Where do you take payments?', 'Add each shop, branch or stall where customers pay you.'],
  ['Where should your money be settled?', 'Settlements are paid by our partner bank into an account in your registered business name. Personal accounts are not accepted.'],
  ['How will customers pay you?', 'You can change this later, subject to partner approval.'],
  ['Check and submit', 'Once you submit, NkabomPay and its partners start their checks.'],
] as const;

function SetupHeader({ onExit, exitLabel }: { onExit: () => void; exitLabel: string }) {
  return (
    <header className="spread" style={{ background: 'var(--panel)', borderBottom: '1px solid var(--line)', padding: '16px 32px' }}>
      <div className="row" style={{ gap: 10 }}>
        <Logo />
        <span style={{ fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>NkabomPay</span>
        <span className="small muted" style={{ borderLeft: '1px solid var(--line)', paddingLeft: 10 }}>
          Merchant account setup
        </span>
      </div>
      <button type="button" className="link-btn" onClick={onExit}>
        {exitLabel}
      </button>
    </header>
  );
}

function ReviewStep({ app, actor, onBack, onEdit }: StepProps & { onEdit: (step: number) => void }) {
  const toast = useToast();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const m = app.merchant;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!confirmed) {
      setError('Confirm that the details are correct before you submit.');
      return;
    }
    try {
      submitApplication(m.id, actor);
      toast.show('Application submitted');
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const rows: [string, number, string[]][] = [
    ['Business details', 0, [m.legal_name, `${m.industry} · ${m.city}, ${m.region}`, `TIN ${m.tin ?? 'missing'} · Expected ${m.expected_monthly_sales ? cedis(m.expected_monthly_sales) : 'not set'} a month`]],
    ['Owners & directors', 1, app.owners.map((o) => `${o.full_name} · ${o.ghana_card}${o.ownership_pct ? ` · ${o.ownership_pct}%` : ''}`)],
    ['Outlets', 2, app.outlets.map((o) => `${o.name} · ${o.address}, ${o.city}`)],
    ['Settlement account', 3, app.account ? [`${app.account.provider}${app.account.branch ? `, ${app.account.branch}` : ''}`, `${app.account.account_name} · ••••${app.account.account_number.slice(-4)}`] : ['Not added yet']],
    ['Payment channels', 4, [(m.requested_channels ?? '').split(',').filter(Boolean).map((c) => CHANNEL_NAMES[c as ChannelCode] ?? c).join(', ') || 'None chosen']],
    ['Documents', 1, [`${app.documents.size} of 5 uploaded`]],
  ];
  return (
    <form className="stack" style={{ gap: 18 }} onSubmit={submit} noValidate>
      {error ? (
        <div className="notice notice-bad" role="alert">
          {error}
        </div>
      ) : null}
      {rows.map(([title, step, lines]) => (
        <div key={title} className="spread" style={{ alignItems: 'flex-start', paddingBottom: 14, borderBottom: '1px solid var(--line)' }}>
          <div className="stack" style={{ gap: 4 }}>
            <span className="row strong" style={{ gap: 8 }}>
              <span style={{ color: app.complete[step] ? 'var(--green)' : 'var(--warn-dot)' }}>
                <Icon name={app.complete[step] ? 'check' : 'alert'} size={16} strokeWidth={2.2} />
              </span>
              {title}
            </span>
            {lines.map((line) => (
              <span key={line} className="small muted">
                {line}
              </span>
            ))}
          </div>
          <button type="button" className="link-btn small" onClick={() => onEdit(step)}>
            Edit
          </button>
        </div>
      ))}
      <label className="check">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        <span>The details are correct, and I agree that NkabomPay may share them with its licensed PSP partner and bank partner for verification.</span>
      </label>
      <StepActions onBack={onBack} saveLabel="Submit application" />
    </form>
  );
}

const STATUS_STEPS = [
  [1, 'Application sent'],
  [3, 'NkabomPay checks your documents'],
  [4, 'Risk review'],
  [5, 'Bank partner confirms your account'],
  [6, 'PSP partner checks your business'],
  [7, 'Merchant ID and limits set'],
  [8, 'Dashboard and QR codes set up'],
  [9, 'Training call and test payment'],
] as const;

/** Documents NkabomPay returned (or never received), each with an upload button. */
function ReturnedDocuments({ app, by }: { app: Application; by: { userId: number; name: string } }) {
  const toast = useToast();
  const inputs = useRef<Partial<Record<DocumentKind, HTMLInputElement | null>>>({});
  const needed = (Object.keys(DOCUMENT_LABEL) as DocumentKind[]).filter((k) => {
    const doc = app.documents.get(k);
    return !doc || doc.status === 'rejected';
  });
  if (needed.length === 0) return null;
  const pick = (kind: DocumentKind, file: File | undefined): void => {
    if (!file) return;
    try {
      const { backWithUs } = replaceReturnedDocument(app.merchant.id, kind, { name: file.name, size: file.size }, by);
      toast.show(backWithUs ? 'Thank you. Your documents are back with our onboarding team.' : `${DOCUMENT_LABEL[kind]} uploaded.`);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  return (
    <section className="notice stack" style={{ alignItems: 'stretch', gap: 12 }} aria-labelledby="returned-title">
      <h2 id="returned-title" className="card-title" style={{ color: 'inherit' }}>
        Please upload {needed.length === 1 ? 'this document' : 'these documents'} again
      </h2>
      {needed.map((kind) => {
        const note = app.documents.get(kind)?.review_note;
        return (
          <div key={kind} className="spread" style={{ gap: 12, flexWrap: 'wrap' }}>
            <span className="stack" style={{ gap: 2 }}>
              <b className="small">{DOCUMENT_LABEL[kind]}</b>
              <span className="tiny">{note ?? 'We have not received this yet.'}</span>
            </span>
            <button type="button" className="btn btn-sm" onClick={() => inputs.current[kind]?.click()}>
              Upload
            </button>
            <input
              ref={(el) => {
                inputs.current[kind] = el;
              }}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.heic"
              hidden
              aria-label={`Upload ${DOCUMENT_LABEL[kind]}`}
              onChange={(e) => pick(kind, e.target.files?.[0])}
            />
          </div>
        );
      })}
    </section>
  );
}

function ApplicationStatus({ app, by }: { app: Application; by: { userId: number; name: string } }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { setMode } = useSession();
  const [busy, setBusy] = useState(false);
  const m = app.merchant;
  const events = useQuery(
    () => all<{ id: number; action: string; actor: string; note: string | null; created_at: string }>('SELECT * FROM onboarding_events WHERE merchant_id = ? ORDER BY created_at DESC, id DESC LIMIT 8', [m.id]),
    [m.id],
  );
  const approve = (): void => {
    setBusy(true);
    try {
      fastTrackApproval(m.id);
      setMode('live');
      toast.show(`${m.trading_name} is live`);
      navigate('/', { replace: true });
    } catch (e) {
      toast.show(errorMessage(e), 'error');
      setBusy(false);
    }
  };
  return (
    <div className="cols" style={{ alignItems: 'flex-start' }}>
      <section className="card card-pad col-main stack" style={{ gap: 22 }}>
        <div className="stack">
          <span className="small strong" style={{ color: 'var(--green)' }}>
            Application APP-{m.id}
          </span>
          <h1 style={{ fontSize: 24, fontWeight: 600, letterSpacing: '-0.02em' }}>
            {m.status === 'closed' ? 'We could not approve your application' : m.onboarding_step === 2 ? 'We need some documents again' : 'Your application is with us'}
          </h1>
          <p className="muted">
            {m.status === 'closed' ? (
              <>The PSP partner could not approve your business. We emailed you the reason, and our Risk & Compliance team will call you about your options.</>
            ) : (
              <>
                Waiting on: <b style={{ color: 'var(--ink)' }}>{m.waiting_on ?? 'NkabomPay'}</b>. We email and text you at every step. Most merchants are live within 5 working days.
              </>
            )}
          </p>
        </div>
        {m.status === 'onboarding' && m.onboarding_step === 2 ? <ReturnedDocuments app={app} by={by} /> : null}
        {m.status === 'closed' ? null : (
        <ol className="steps">
          {STATUS_STEPS.map(([step, label]) => {
            const done = m.onboarding_step > step;
            const current = !done && (m.onboarding_step === step || (step === 1 && m.onboarding_step <= 2));
            return (
              <li key={step} className={`step${done ? ' done' : ''}${current ? ' current' : ''}`} aria-current={current ? 'step' : undefined}>
                <span className="step-dot">{done ? <Icon name="check" size={14} strokeWidth={2.6} /> : STATUS_STEPS.findIndex(([s]) => s === step) + 1}</span>
                <span className="stack" style={{ gap: 0, justifyContent: 'center' }}>
                  <span style={{ fontWeight: current ? 600 : 500, color: done || current ? 'var(--ink)' : 'var(--slate)' }}>{label}</span>
                  {current ? <span className="tiny muted">In progress</span> : null}
                </span>
              </li>
            );
          })}
        </ol>
        )}
        <div className="stack" style={{ gap: 10 }}>
          <h2 className="card-title">Activity</h2>
          {events.map((e) => (
            <div key={e.id} className="spread small" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
              <span>
                <span className="strong">{e.action}</span>
                <span className="muted">
                  {' '}
                  · {e.actor}
                  {e.note ? ` · ${e.note}` : ''}
                </span>
              </span>
              <span className="tiny muted">{dayMonthTime(e.created_at)}</span>
            </div>
          ))}
        </div>
      </section>
      <aside className="col-side stack" style={{ gap: 16 }}>
        <div className="card card-pad stack" style={{ gap: 12, borderColor: 'var(--notice-line)', background: 'var(--notice-bg)' }}>
          <h2 className="card-title" style={{ color: 'var(--notice-fg)' }}>
            Skip the wait in this demo
          </h2>
          <p className="small" style={{ color: 'var(--notice-fg)' }}>
            In the live service, partner checks take a few working days. Here you can run them all now and open your live dashboard. Payments will start arriving as if customers were paying you.
          </p>
          <button type="button" className="btn btn-primary" onClick={approve} disabled={busy}>
            {busy ? <Spinner /> : 'Approve my application now'}
          </button>
        </div>
        <div className="card card-pad stack" style={{ gap: 10 }}>
          <h2 className="card-title">While you wait</h2>
          <p className="small muted">You can explore your dashboard in test mode and try payments with test numbers. Nothing in test mode moves real money.</p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setMode('test');
              navigate('/');
            }}
          >
            Open test dashboard
          </button>
        </div>
      </aside>
    </div>
  );
}

export function Onboarding() {
  const { current } = useSession();
  const navigate = useNavigate();
  const merchantId = current?.merchant?.id ?? 0;
  const app = useQuery(() => (merchantId ? getApplication(merchantId) : null), [merchantId]);
  const firstOpen = app ? Math.max(0, app.complete.findIndex((done) => !done)) : 0;
  const [step, setStep] = useState(firstOpen);

  if (!current) return <Navigate to="/signin" replace />;
  if (current.user.kind === 'staff') return <Navigate to="/ops" replace />;
  if (!app || app.merchant.status === 'live') return <Navigate to="/" replace />;

  const actor = `${current.user.first_name} ${current.user.last_name}`;
  const submitted = app.merchant.submitted_at !== null;
  const exit = (): void => {
    navigate('/signout');
  };
  const go = (next: number): void => {
    setStep(next);
    window.scrollTo({ top: 0 });
  };
  const props: StepProps = {
    app,
    actor,
    userId: current.user.id,
    phone: current.user.phone ?? '',
    onDone: () => go(Math.min(step + 1, APPLICATION_STEPS.length - 1)),
    onBack: step > 0 ? () => go(step - 1) : undefined,
  };
  const forms = [
    <BusinessStep key="b" {...props} />,
    <OwnersStep key="o" {...props} />,
    <OutletsStep key="t" {...props} />,
    <SettlementStep key="s" {...props} />,
    <ChannelsStep key="c" {...props} />,
    <ReviewStep key="r" {...props} onEdit={go} />,
  ];

  return (
    <div style={{ minHeight: '100vh', background: 'var(--ground)' }}>
      <SetupHeader onExit={exit} exitLabel={submitted ? 'Sign out' : 'Save and exit'} />
      <div className="row-wrap" style={{ padding: '28px 32px 64px', gap: 28, alignItems: 'flex-start', maxWidth: 1280, margin: '0 auto' }}>
        {submitted ? (
          <div style={{ flex: 1, minWidth: 0 }}>
            <ApplicationStatus app={app} by={{ userId: current.user.id, name: actor }} />
          </div>
        ) : (
          <>
            <nav aria-label="Setup steps" style={{ flex: '1 1 240px', maxWidth: 280 }}>
              <ol className="steps" style={{ gap: 4 }}>
                {APPLICATION_STEPS.map((label, i) => {
                  const active = i === step;
                  const done = app.complete[i];
                  return (
                    <li key={label}>
                      <button
                        type="button"
                        onClick={() => go(i)}
                        aria-current={active ? 'step' : undefined}
                        className="row"
                        style={{
                          width: '100%', minHeight: 48, padding: '0 12px', borderRadius: 8, cursor: 'pointer', textAlign: 'left',
                          border: active ? '1px solid var(--line)' : '1px solid transparent', background: active ? 'var(--panel)' : 'transparent',
                          fontWeight: active ? 600 : 400, color: active || done ? 'var(--ink)' : 'var(--slate)', gap: 12,
                        }}
                      >
                        <span
                          className="step-dot"
                          style={{
                            width: 26, height: 26,
                            background: done ? 'var(--green)' : 'var(--panel)',
                            borderColor: done || active ? 'var(--green)' : 'var(--input)',
                            color: done ? '#fff' : active ? 'var(--green)' : 'var(--slate)',
                          }}
                        >
                          {done ? <Icon name="check" size={14} strokeWidth={2.6} /> : i + 1}
                        </span>
                        {label}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </nav>
            <main className="row-wrap" style={{ flex: '999 1 520px', minWidth: 0, gap: 24, alignItems: 'flex-start' }}>
              <section className="card stack" style={{ flex: '3 1 480px', padding: 32, gap: 22, minWidth: 0 }}>
                <div className="stack">
                  <span className="small strong" style={{ color: 'var(--green)' }}>
                    Step {step + 1} of {APPLICATION_STEPS.length}
                  </span>
                  <h1 style={{ fontSize: 24, fontWeight: 600, letterSpacing: '-0.02em' }}>{TITLES[step][0]}</h1>
                  <p className="muted">{TITLES[step][1]}</p>
                </div>
                {forms[step]}
              </section>
              <aside className="stack" style={{ flex: '1 1 260px', gap: 16 }}>
                <div className="card card-pad stack" style={{ gap: 14 }}>
                  <h2 className="card-title">Who checks what</h2>
                  {[
                    ['NkabomPay', 'Reviews your documents for completeness and sets up your dashboard.'],
                    ['Licensed PSP partner', 'Performs KYB checks and approves which payment channels you can accept.'],
                    ['Your bank', 'Confirms the account name before the first settlement.'],
                  ].map(([who, what]) => (
                    <div key={who} className="stack" style={{ gap: 2 }}>
                      <span className="small strong">{who}</span>
                      <span className="small muted">{what}</span>
                    </div>
                  ))}
                </div>
                <div className="card card-pad stack" style={{ gap: 8 }}>
                  <h2 className="card-title">Need help?</h2>
                  <p className="small muted">Our onboarding team in Accra and Kumasi can walk you through this step. Your progress is saved as you go.</p>
                </div>
              </aside>
            </main>
          </>
        )}
      </div>
    </div>
  );
}
