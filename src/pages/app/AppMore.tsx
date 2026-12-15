import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Icon } from '../../components/Icon';
import { useNow } from '../../components/listing';
import { QrCode } from '../../components/QrCode';
import { Field, Modal, errorMessage, useToast } from '../../components/ui';
import type { CaseTopic } from '../../db/types';
import { useQuery } from '../../hooks/useDb';
import { ago } from '../../lib/dates';
import { copyText } from '../../lib/files';
import { cedis } from '../../lib/money';
import { CASE_ROUTES } from '../../services/cases';
import { absoluteUrl, linkPath, listLinks } from '../../services/links';
import { appLinkFor, appNotifications } from '../../services/mobileApp';
import { markNotificationsRead } from '../../services/notify';
import { allowed, outletScope } from '../../services/permissions';
import { listCases, raiseCase, raiseCaseErrors, supportAccess } from '../../services/support';
import { CaseDialog, CaseStatusBadge } from '../SupportCase';
import { AppHeader, AppScreen, useAppActor } from './AppShell';

/** Active payment links, ready to send to a customer from the phone. */
export function AppLinks() {
  const { merchant, membership, mode } = useAppActor();
  const toast = useToast();
  const [qrFor, setQrFor] = useState<number | null>(null);
  const can = allowed(membership, 'create_links', mode);
  const scope = outletScope(membership, 'create_links', mode);
  const links = useQuery(() => (can ? listLinks(merchant.id, mode, scope).filter((l) => l.status === 'active') : []), [merchant.id, mode, scope, can]);

  const share = async (name: string, slug: string): Promise<void> => {
    const url = absoluteUrl(linkPath(slug));
    if (navigator.share) {
      try {
        await navigator.share({ title: name, text: `${merchant.trading_name}: ${name}`, url });
      } catch {
        // The person closed the share sheet.
      }
      return;
    }
    toast.show((await copyText(url)) ? 'Link copied. Paste it into a chat with the customer.' : url);
  };

  return (
    <AppScreen>
      <AppHeader title="Share a payment link" back="/app" />
      <section className="app-section" aria-label="Payment links">
        {!can ? <p className="small muted app-empty">Your role cannot share payment links.</p> : null}
        {can && links.length === 0 ? (
          <p className="small muted app-empty">
            No active payment links. <Link to="/payments">Create one on the dashboard</Link>.
          </p>
        ) : null}
        {links.map((l) => (
          <article key={l.id} className="app-link-row">
            <div className="spread" style={{ gap: 12 }}>
              <span className="app-row-main">
                <span className="app-row-title">{l.name}</span>
                <span className="app-row-meta">
                  {l.amount ? cedis(l.amount) : 'Customer enters the amount'} · {l.outlet ?? 'Online'}
                </span>
              </span>
              <span className="row" style={{ gap: 8 }}>
                <button type="button" className="btn btn-sm" aria-expanded={qrFor === l.id} onClick={() => setQrFor(qrFor === l.id ? null : l.id)}>
                  QR
                </button>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => void share(l.name, l.slug)}>
                  <Icon name="share" size={16} />
                  Share
                </button>
              </span>
            </div>
            {qrFor === l.id ? (
              <div className="app-qr" style={{ alignSelf: 'center' }}>
                <QrCode value={absoluteUrl(linkPath(l.slug))} label={`QR code for ${l.name}`} size={180} />
              </div>
            ) : null}
          </article>
        ))}
      </section>
    </AppScreen>
  );
}

export function AppNotifications() {
  const { merchant } = useAppActor();
  const items = useQuery(() => appNotifications(merchant.id), [merchant.id]);
  // Remember which were new when the screen opened, then mark them read.
  const [fresh] = useState(() => new Set(items.filter((n) => !n.read_at).map((n) => n.id)));
  useEffect(() => {
    markNotificationsRead(merchant.id);
  }, [merchant.id]);
  return (
    <AppScreen>
      <AppHeader title="Notifications" back="/app" />
      <section className="app-section" aria-label="Notifications">
        {items.length === 0 ? <p className="small muted app-empty">You are all caught up.</p> : null}
        {items.map((n) => {
          const to = appLinkFor(n.link) ?? n.link;
          const body = (
            <>
              <span className="app-row-title">{n.title}</span>
              {n.body ? <span className="small muted">{n.body}</span> : null}
              <span className="tiny muted">{ago(n.created_at)}</span>
            </>
          );
          const className = `app-note-row${fresh.has(n.id) ? ' unread' : ''}`;
          return to ? (
            <Link key={n.id} to={to} className={className}>
              {body}
            </Link>
          ) : (
            <div key={n.id} className={className}>
              {body}
            </div>
          );
        })}
      </section>
    </AppScreen>
  );
}

function NewCaseSheet({ onClose, onOpened }: { onClose: () => void; onOpened: (reference: string) => void }) {
  const { actor, merchant } = useAppActor();
  const [topic, setTopic] = useState<CaseTopic>('payment');
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const problem = raiseCaseErrors({ description }).description;
    if (problem) {
      setError(problem);
      return;
    }
    try {
      onOpened(raiseCase({ merchantId: merchant.id, topic, description, reference }, actor));
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Modal title="Raise a concern" description={`We reply within ${CASE_ROUTES[topic].sla}.`} onClose={onClose}>
      <form className="stack" style={{ gap: 14 }} onSubmit={submit} noValidate>
        <Field label="What is it about?">
          {(id) => (
            <select id={id} className="select" value={topic} onChange={(e) => setTopic(e.target.value as CaseTopic)}>
              {(Object.keys(CASE_ROUTES) as CaseTopic[]).map((t) => (
                <option key={t} value={t}>
                  {CASE_ROUTES[t].label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="What happened?" error={error ?? undefined}>
          {(id, describedBy) => <textarea id={id} aria-describedby={describedBy} className="textarea" rows={4} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <Field label="Payment or batch reference (optional)">
          {(id) => <input id={id} className="input mono" placeholder="NKP-1412-8F3K2" value={reference} onChange={(e) => setReference(e.target.value)} />}
        </Field>
        <button type="submit" className="btn btn-primary app-btn">
          Open a case
        </button>
      </form>
    </Modal>
  );
}

export function AppSupport() {
  const { actor, merchant, membership } = useAppActor();
  const toast = useToast();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const [raising, setRaising] = useState(false);
  const rights = supportAccess(membership);
  const cases = useQuery(() => (rights.canView ? listCases(merchant.id, actor) : []), [merchant.id, actor.userId, membership?.role, rights.canView]);
  const open = params.get('case');
  const opened = (reference: string): void => {
    setRaising(false);
    toast.show(`Case ${reference} opened.`);
    setParams({ case: reference });
  };
  return (
    <AppScreen tabs>
      <AppHeader
        title="Support"
        right={
          rights.canAct ? (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setRaising(true)}>
              Raise a concern
            </button>
          ) : null
        }
      />
      <section className="app-section" aria-label="Your cases">
        {cases.length === 0 ? <p className="small muted app-empty">No cases yet. If something looks wrong with a payment or payout, raise a concern and we will look into it.</p> : null}
        {cases.map((c) => (
          <button key={c.id} type="button" className="app-row app-row-button" onClick={() => setParams({ case: c.reference })}>
            <span className="app-row-main">
              <span className="app-row-title">{c.subject}</span>
              <span className="app-row-meta">
                {c.reference} · {c.kind} · {ago(c.updated_at, now)}
              </span>
            </span>
            <CaseStatusBadge status={c.status} />
          </button>
        ))}
      </section>
      {open ? <CaseDialog reference={open} merchantId={merchant.id} actor={actor} canAct={rights.canAct} now={now} onClose={() => setParams({})} /> : null}
      {raising ? <NewCaseSheet onClose={() => setRaising(false)} onOpened={opened} /> : null}
    </AppScreen>
  );
}
