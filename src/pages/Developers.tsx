import { useState } from 'react';
import { Link } from 'react-router';
import { Icon } from '../components/Icon';
import { useNow } from '../components/listing';
import { Topbar } from '../components/Shell';
import { Badge, EmptyState, errorMessage, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import type { Mode } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant, useSession } from '../hooks/useSession';
import { cedis, count } from '../lib/money';
import { TEST_PAYMENT_AMOUNT, recentRequests, requestsToday, simulateTestPayment } from '../services/apiRequests';
import { PROJECT_STAGES, canManageDevelopers, integrationProjects } from '../services/developers';
import type { DevActor } from '../services/developers';
import { FAILURE_REASONS, TEST_INSTRUMENTS } from '../services/payments';
import { RequestLogDialog, RequestTable } from './DevelopersDialogs';
import { KeyCards } from './DevelopersKeys';
import { WebhooksSection } from './DevelopersWebhooks';

const TITLE = 'Developers';
const SUBTITLE = 'Connect your point-of-sale, website or accounting software';
const RECENT_REQUESTS = 6;

const RESULT_TONE: Record<(typeof TEST_INSTRUMENTS)[number]['outcome'], Tone> = { approve: 'success', decline: 'failed', timeout: 'pending' };
const RESULT_NOTE: Record<string, string> = {
  '0550000001': 'Approved on the phone',
  '0500000002': FAILURE_REASONS.pin,
  '0270000003': 'No answer in 60 seconds',
  '4123450000000019': 'Approved by the bank',
  '5412750000000027': FAILURE_REASONS.card,
};

function ModeStrip({ mode }: { mode: Mode }) {
  const test = mode === 'test';
  return (
    <div className={`dev-strip${test ? ' is-test' : ''}`} role="status">
      <span className="dev-strip-text">
        <span className="dev-strip-dot" aria-hidden="true" />
        <span>
          <strong>{test ? 'You are in test mode.' : 'You are in live mode.'}</strong>{' '}
          {test
            ? 'Webhooks and requests on this page are test activity only. Test keys return sample data and never move real money. Switch to Live at the top when you are ready.'
            : 'Webhooks and requests on this page are real payments and settlements. Switch to Test at the top to try changes safely.'}
        </span>
      </span>
      <Link to="/developers/guide" className="btn btn-sm dev-strip-link">
        <Icon name="file" size={16} />
        API guide
      </Link>
    </div>
  );
}

function TestNumbers({ merchantId, mode, actor, onSwitch }: { merchantId: number; mode: Mode; actor: DevActor; onSwitch: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const test = mode === 'test';
  const tryIt = (number: string): void => {
    setBusy(number);
    try {
      const { txn, deliveries } = simulateTestPayment(merchantId, actor, number);
      const sent = deliveries ? ` ${count(deliveries)} webhook ${deliveries === 1 ? 'event' : 'events'} sent.` : ' No test endpoint listens for it.';
      if (txn.status === 'successful') toast.show(`Test payment ${txn.reference} approved.${sent}`);
      else toast.show(`Test payment ${txn.reference} failed: ${txn.failure_reason ?? 'declined'}.${sent}`, 'error');
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="card dev-test-numbers" aria-labelledby="test-numbers-title">
      <div className="card-head stack" style={{ gap: 4 }}>
        <h2 id="test-numbers-title" className="card-title">
          Test numbers and cards
        </h2>
        <span className="small muted">
          Use these with your test keys to trigger each result. They do not work with live keys.
          {test ? ` Try it makes a ${cedis(TEST_PAYMENT_AMOUNT)} test payment, as your server would.` : ''}
        </span>
      </div>
      <div className="table-wrap">
        <table className="table table-compact" style={{ minWidth: 560 }}>
          <thead>
            <tr>
              <th>Channel</th>
              <th>Number</th>
              <th>What happens</th>
              {test ? (
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {TEST_INSTRUMENTS.map((t) => (
              <tr key={t.number}>
                <td className="small nowrap" style={{ color: 'var(--slate-2)' }}>
                  {t.label}
                </td>
                <td className="mono small nowrap">{t.display}</td>
                <td>
                  <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                    <Badge tone={RESULT_TONE[t.outcome]}>{t.result}</Badge>
                    <span className="small muted nowrap">{RESULT_NOTE[t.number]}</span>
                  </span>
                </td>
                {test ? (
                  <td className="right">
                    <button type="button" className="link-btn small nowrap" onClick={() => tryIt(t.number)} disabled={busy !== null} aria-label={`Try it: ${t.label}, ${t.display}`}>
                      Try it
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="dev-card-foot tiny muted">
        Cards: any future expiry date and any 3 digit CVV. Bank: any 10 digit account number approves.
        {test ? null : (
          <>
            {' '}
            <button type="button" className="link-btn tiny" onClick={onSwitch}>
              Switch to Test to try them
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function Projects({ merchantId, actor }: { merchantId: number; actor: DevActor }) {
  const projects = useQuery(() => integrationProjects(merchantId, actor), [merchantId, actor.userId, actor.membership?.role]);
  return (
    <section className="card card-pad stack dev-projects" style={{ gap: 14 }} aria-labelledby="projects-title">
      <div className="stack" style={{ gap: 4 }}>
        <h2 id="projects-title" className="card-title">
          Integration projects
        </h2>
        <span className="small muted">Delivered with our integration partners.</span>
      </div>
      {projects.length === 0 ? (
        <p className="small muted">No projects yet. Open a support case to plan one with an integration partner.</p>
      ) : (
        projects.map((p) => (
          <article key={p.id} className="project">
            <div className="spread" style={{ gap: 8 }}>
              <span className="small strong">{p.name}</span>
              <span className={`tiny strong nowrap ${p.isLive ? 'code-ok' : 'code-warn'}`}>{p.stageLabel}</span>
            </div>
            <div className="project-steps" role="img" aria-label={`${p.stage} of ${PROJECT_STAGES.length} stages complete: ${PROJECT_STAGES.slice(0, p.stage).join(', ')}`}>
              {PROJECT_STAGES.map((stage, i) => (
                <span key={stage} className={`project-step${i < p.stage ? ' done' : ''}`} title={stage} />
              ))}
            </div>
            <span className="tiny muted">{p.note}</span>
          </article>
        ))
      )}
    </section>
  );
}

function ApiRequests({ merchantId, mode, actor }: { merchantId: number; mode: Mode; actor: DevActor }) {
  const now = useNow();
  const [open, setOpen] = useState(false);
  const deps = [merchantId, mode, actor.userId, actor.membership?.role];
  const rows = useQuery(() => recentRequests(merchantId, mode, actor, RECENT_REQUESTS), deps);
  const today = useQuery(() => requestsToday(merchantId, mode, actor, now), [...deps, now]);
  return (
    <section className="card" aria-labelledby="requests-title" style={{ overflow: 'hidden' }}>
      <div className="spread card-head">
        <div className="row" style={{ gap: 10 }}>
          <h2 id="requests-title" className="card-title">
            API requests
          </h2>
          <span className="small muted">
            {count(today)} {mode} {today === 1 ? 'request' : 'requests'} today
          </span>
        </div>
        <button type="button" className="link-btn small" onClick={() => setOpen(true)}>
          View all requests
        </button>
      </div>
      {rows.length === 0 ? (
        <EmptyState title={`No ${mode} requests yet`}>
          <p className="small">Calls made with your {mode} keys appear here within a second.</p>
        </EmptyState>
      ) : (
        <RequestTable rows={rows} now={now} />
      )}
      {open ? <RequestLogDialog merchantId={merchantId} mode={mode} actor={actor} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

function NoAccess() {
  return (
    <>
      <Topbar title={TITLE} subtitle={SUBTITLE} />
      <main className="page">
        <section className="card">
          <EmptyState title="Developers is for owners and developers">
            <p className="small">API keys and webhooks can stop your integrations if they change, so only those roles manage them. Ask an owner if you need access.</p>
          </EmptyState>
        </section>
      </main>
    </>
  );
}

/** API keys, webhooks, test payments, integration projects and the request log, as in the Developers design. */
export function Developers() {
  const { merchant, membership, user, mode } = useMerchant();
  const { setMode } = useSession();
  const actor: DevActor = { userId: user.id, name: `${user.first_name} ${user.last_name}`, membership };
  if (!canManageDevelopers(actor, merchant.id)) return <NoAccess />;
  return (
    <>
      <Topbar title={TITLE} subtitle={SUBTITLE} ownModeNotice />
      <main className="page" style={{ gap: 20 }}>
        <ModeStrip mode={mode} />
        <KeyCards merchantId={merchant.id} actor={actor} />
        <WebhooksSection merchantId={merchant.id} mode={mode} actor={actor} merchantLive={merchant.status === 'live'} onModeChange={setMode} />
        <div className="dev-bottom">
          <TestNumbers merchantId={merchant.id} mode={mode} actor={actor} onSwitch={() => setMode('test')} />
          <Projects merchantId={merchant.id} actor={actor} />
        </div>
        <ApiRequests merchantId={merchant.id} mode={mode} actor={actor} />
      </main>
    </>
  );
}
