import { useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { Icon } from '../components/Icon';
import { useNow } from '../components/listing';
import { QrCode, qrPng } from '../components/QrCode';
import { Topbar } from '../components/Shell';
import { Badge, EmptyState, Field, Modal, errorMessage, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import type { PaymentLinkRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant, useSession } from '../hooks/useSession';
import { shortDate } from '../lib/dates';
import { copyText, downloadDataUrl, printHtml } from '../lib/files';
import { cedis, count } from '../lib/money';
import { CASE_ROUTES, openCase, validateCase } from '../services/cases';
import { absoluteUrl, counterPath, counterQrs, linkPath, listLinks, setLinkStatus, slugBase } from '../services/links';
import type { CounterQr, LinkActor, LinkSummary } from '../services/links';
import { allowed, outletScope } from '../services/permissions';
import { escapeHtml } from '../services/receipts';
import { merchantOutlets } from '../services/transactions';
import { PaymentLinkForm } from './PaymentLinkForm';

const STATUS: Record<PaymentLinkRow['status'], { tone: Tone; label: string }> = {
  active: { tone: 'success', label: 'Active' },
  paused: { tone: 'pending', label: 'Paused' },
  expired: { tone: 'neutral', label: 'Expired' },
};
const MAX_STANDS = 20;

function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, '');
}

function qrSheet(tradingName: string, qr: CounterQr, png: string, test: boolean): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(qr.name)}</title>
<style>body{font-family:Inter,system-ui,sans-serif;color:#0e1726;text-align:center;margin:48px}img{width:320px;height:320px}h1{font-size:26px;margin:24px 0 6px}p{margin:4px 0;color:#586174;font-size:15px}</style>
</head><body><img src="${png}" alt=""><h1>${escapeHtml(tradingName)}</h1><p>${escapeHtml(qr.outlet)} · ${escapeHtml(qr.name)}</p>
<p>Scan with your phone camera to pay by mobile money or card.</p>${test ? '<p><strong>TEST CODE. No real money moves.</strong></p>' : ''}</body></html>`;
}

type LinksTableProps = { links: LinkSummary[]; canManage: boolean; onCopy: (url: string) => void; onStatus: (link: LinkSummary, status: 'active' | 'paused') => void };

function LinksTable({ links, canManage, onCopy, onStatus }: LinksTableProps) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = links.filter((l) => !q || l.name.toLowerCase().includes(q) || l.slug.includes(q));
  return (
    <section className="card" style={{ overflow: 'hidden' }}>
      <div className="spread" style={{ padding: '18px 20px' }}>
        <div className="stack" style={{ gap: 2 }}>
          <h2 className="card-title">Payment links</h2>
          <span className="small muted">Share by WhatsApp, SMS or email. Customers pay by MoMo, card or bank.</span>
        </div>
        <form role="search" className="search search-sm" onSubmit={(e) => e.preventDefault()}>
          <Icon name="search" size={16} strokeWidth={2} />
          <input type="search" placeholder="Search links" aria-label="Search links" value={query} onChange={(e) => setQuery(e.target.value)} />
        </form>
      </div>
      {shown.length === 0 ? (
        <EmptyState title={q ? 'No links match' : 'No payment links yet'}>
          <p className="small">{q ? 'Try another name.' : 'Create one with the form and share it with your customers.'}</p>
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table table-compact" style={{ minWidth: 520 }}>
            <thead>
              <tr>
                <th>Link</th>
                <th className="right">Amount</th>
                <th className="right">Collected</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((l) => {
                const url = absoluteUrl(linkPath(l.slug));
                return (
                  <tr key={l.id}>
                    <td>
                      <div className="cell-main">{l.name}</div>
                      <div className="cell-sub ellipsis" style={{ maxWidth: 240 }} title={url}>
                        {shortUrl(url)}
                        {l.expires_at ? ` · ${l.status === 'expired' ? 'Expired' : 'Until'} ${shortDate(l.expires_at)}` : ''}
                      </div>
                      <div className="link-actions">
                        <button type="button" className="link-btn" onClick={() => onCopy(url)} aria-label={`Copy link for ${l.name}`}>
                          Copy link
                        </button>
                        <a className="link-btn" href={linkPath(l.slug)} target="_blank" rel="noopener noreferrer" aria-label={`Open checkout for ${l.name}`}>
                          Open
                        </a>
                        {canManage && l.status !== 'expired' ? (
                          <button type="button" className="link-btn" onClick={() => onStatus(l, l.status === 'active' ? 'paused' : 'active')}>
                            {l.status === 'active' ? 'Pause' : 'Resume'}
                          </button>
                        ) : null}
                      </div>
                    </td>
                    <td className="right num nowrap">{l.amount ? cedis(l.amount) : <span className="muted">Customer enters</span>}</td>
                    <td className="right num nowrap">
                      <div style={{ fontWeight: 500 }}>{cedis(l.collected)}</div>
                      <div className="cell-sub">{l.payments === 1 ? '1 payment' : `${count(l.payments)} payments`}</div>
                    </td>
                    <td>
                      <Badge tone={STATUS[l.status].tone} plain>
                        {STATUS[l.status].label}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

type StandsProps = { merchantId: number; outlets: { id: number; name: string }[]; raisedBy: string; onClose: () => void; onDone: (reference: string) => void };

function OrderStandsDialog({ merchantId, outlets, raisedBy, onClose, onDone }: StandsProps) {
  const [outletId, setOutletId] = useState(outlets[0]?.id ?? 0);
  const [quantity, setQuantity] = useState(2);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const outlet = outlets.find((o) => o.id === outletId)?.name ?? 'our outlet';
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const subject = `Printed QR stands for ${outlet}`;
    const description = `Please send ${quantity} printed QR ${quantity === 1 ? 'stand' : 'stands'} to ${outlet}.${note.trim() ? ` ${note.trim()}` : ''}`;
    const errors = validateCase({ subject, description });
    if (Object.keys(errors).length) return setError(Object.values(errors)[0]);
    try {
      onDone(openCase({ merchantId, topic: 'tools', subject, description, raisedBy }));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title="Order printed QR stands" description="Table stands with your counter codes, delivered to the outlet." onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit}>
        <div className="form-pair">
          <Field label="Deliver to">
            {(id) => (
              <select id={id} className="select" value={outletId} onChange={(e) => setOutletId(Number(e.target.value))}>
                {outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="How many">
            {(id) => (
              <select id={id} className="select" value={quantity} onChange={(e) => setQuantity(Number(e.target.value))}>
                {Array.from({ length: MAX_STANDS }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Anything else (optional)" error={error ?? undefined}>
          {(id) => <textarea id={id} className="textarea" maxLength={400} placeholder="Which counters, delivery times" value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        <p className="small muted">
          Handled by {CASE_ROUTES.tools.owner}. First reply within {CASE_ROUTES.tools.sla}.
        </p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Place order
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function Payments() {
  const { merchant, membership, user, mode } = useMerchant();
  const { setMode } = useSession();
  const [params] = useSearchParams();
  const toast = useToast();
  const now = useNow();
  const [ordering, setOrdering] = useState(false);
  const canView = allowed(membership, 'view_transactions', mode);
  const canManage = allowed(membership, 'create_links', mode);
  // Links and codes show what each took, so they follow the same outlet limit as payments.
  const scope = outletScope(membership, 'view_transactions', mode);
  const name = `${user.first_name} ${user.last_name}`;
  const actor: LinkActor = { userId: user.id, name, membership };
  const outlets = useQuery(() => merchantOutlets(merchant.id), [merchant.id]);
  const links = useQuery(() => (canView ? listLinks(merchant.id, mode, scope) : []), [merchant.id, mode, scope, canView]);
  const qrs = useQuery(() => (canView ? counterQrs(merchant.id, mode, now, scope) : []), [merchant.id, mode, now, scope, canView]);

  const copy = async (url: string): Promise<void> => {
    const copied = await copyText(url);
    toast.show(copied ? 'Link copied.' : 'Could not copy. Select the address and copy it.', copied ? 'info' : 'error');
  };
  const changeStatus = (link: LinkSummary, status: 'active' | 'paused'): void => {
    try {
      setLinkStatus(link.id, merchant.id, status, actor);
      toast.show(status === 'paused' ? `${link.name} is paused. Customers cannot pay it until you resume it.` : `${link.name} is taking payments again.`);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  const downloadQr = async (qr: CounterQr): Promise<void> => {
    const png = await qrPng(absoluteUrl(counterPath(qr.qr_code, mode)));
    await downloadDataUrl(`qr-${slugBase(`${qr.outlet} ${qr.name}`)}${mode === 'test' ? '-test' : ''}.png`, png);
  };
  const printQr = async (qr: CounterQr): Promise<void> => {
    const png = await qrPng(absoluteUrl(counterPath(qr.qr_code, mode)));
    printHtml(qrSheet(merchant.trading_name, qr, png, mode === 'test'));
  };
  const failed = (error: unknown): void => toast.show(errorMessage(error), 'error');

  const subtitle = 'Collect payments through your partner-approved channels';
  if (!canView) {
    return (
      <>
        <Topbar title="Payment links & QR" subtitle={subtitle} />
        <main className="page">
          <section className="card">
            <EmptyState title="Live links and codes are not shown to developers">
              <p className="small">Switch to Test to try the checkout with the test numbers.</p>
              <button type="button" className="btn btn-primary" style={{ marginTop: 8 }} onClick={() => setMode('test')}>
                Switch to Test
              </button>
            </EmptyState>
          </section>
        </main>
      </>
    );
  }

  return (
    <>
      <Topbar title="Payment links & QR" subtitle={subtitle} />
      <main className="page payments-layout">
        <div className="stack payments-main" style={{ gap: 20 }}>
          <LinksTable links={links} canManage={canManage} onCopy={(url) => void copy(url)} onStatus={changeStatus} />

          <section className="card card-pad stack" style={{ gap: 16 }}>
            <div className="spread">
              <div className="stack" style={{ gap: 2 }}>
                <h2 className="card-title">Counter QR codes</h2>
                <span className="small muted">One static code per till. Payments are tagged to the outlet automatically.</span>
              </div>
              {canManage && mode === 'live' && outlets.length ? (
                <button type="button" className="btn" onClick={() => setOrdering(true)}>
                  Order printed stands
                </button>
              ) : null}
            </div>
            {qrs.length === 0 ? (
              <EmptyState title="No counter codes yet">
                <p className="small">Counters with a QR code appear here once your outlets are set up.</p>
              </EmptyState>
            ) : (
              <div className="qr-grid">
                {qrs.map((q) => {
                  const url = absoluteUrl(counterPath(q.qr_code, mode));
                  return (
                    <div key={q.id} className="qr-card">
                      <a href={counterPath(q.qr_code, mode)} target="_blank" rel="noopener noreferrer" title="Open the checkout this code leads to">
                        <QrCode value={url} label={`QR code for ${q.outlet}, ${q.name}`} />
                      </a>
                      <span className="stack" style={{ gap: 2, alignItems: 'center', textAlign: 'center' }}>
                        <span style={{ fontWeight: 600, fontSize: 14 }}>{q.name}</span>
                        <span className="tiny muted">
                          {q.outlet} · {cedis(q.today)} today
                        </span>
                      </span>
                      <span className="row" style={{ gap: 8 }}>
                        <button type="button" className="btn btn-sm" onClick={() => downloadQr(q).catch(failed)}>
                          Download
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--green)' }} onClick={() => printQr(q).catch(failed)}>
                          Print
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <div className="payments-side">
          {canManage ? (
            <PaymentLinkForm merchant={merchant} mode={mode} actor={actor} outlets={outlets} fixedOutlet={scope} autoFocus={params.has('new')} />
          ) : (
            <section className="card card-pad stack" style={{ gap: 8 }}>
              <h2 className="card-title">Create a payment link</h2>
              <p className="small muted">Your role can see links but not create them. Ask an Owner, Finance or your outlet manager.</p>
            </section>
          )}
        </div>
      </main>

      {ordering ? (
        <OrderStandsDialog
          merchantId={merchant.id}
          outlets={scope === null ? outlets : outlets.filter((o) => o.id === scope)}
          raisedBy={name}
          onClose={() => setOrdering(false)}
          onDone={(reference) => {
            setOrdering(false);
            toast.show(`Order placed as case ${reference}. NkabomPay will confirm delivery.`);
          }}
        />
      ) : null}
    </>
  );
}
