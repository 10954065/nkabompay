import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Icon } from '../components/Icon';
import { Pager, PillTabs, useNow } from '../components/listing';
import { Topbar } from '../components/Shell';
import { Badge, EmptyState, initials, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import { useQuery } from '../hooks/useDb';
import { useMerchant, useSession } from '../hooks/useSession';
import { dayKey, relativeDayTime, shortDate } from '../lib/dates';
import { downloadCsv } from '../lib/files';
import { cedis, count, percent } from '../lib/money';
import {
  CUSTOMER_PAGE_SIZE, SEGMENT_LABEL, SEGMENT_TABS, allCustomers, contactFor, customerProfile, customerStats, customersCsv, matchesSearch, matchesSegment, paymentPlace,
} from '../services/customers';
import type { CustomerActor, CustomerSummary, Segment, SegmentFilter } from '../services/customers';
import { allowed, outletScope } from '../services/permissions';
import { AddCustomerDialog, CustomerNoteDialog, SendLinkDialog } from './CustomerDialogs';

const SEGMENT_TONE: Record<Segment, Tone> = { regular: 'success', new: 'neutral', lapsed: 'pending', occasional: 'neutral', not_paid: 'neutral' };
const AVATAR = [
  { bg: 'var(--ok-bg)', fg: 'var(--ok-fg)' },
  { bg: 'var(--warn-bg)', fg: 'var(--warn-fg)' },
  { bg: 'var(--neutral-bg)', fg: 'var(--neutral-fg)' },
];
const STATUS_COLOR = { successful: 'var(--ok-fg)', pending: 'var(--warn-fg)', failed: 'var(--bad-fg)', reversed: 'var(--neutral-fg)' } as const;
const STATUS_WORD = { successful: 'Successful', pending: 'Pending', failed: 'Failed', reversed: 'Reversed' } as const;

function Avatar({ c, size = 34 }: { c: Pick<CustomerSummary, 'id' | 'name'>; size?: number }) {
  const tone = AVATAR[c.id % AVATAR.length];
  return (
    <span className="avatar" aria-hidden="true" style={{ width: size, height: size, background: tone.bg, color: tone.fg, fontSize: size > 40 ? 16 : 12 }}>
      {initials(c.name)}
    </span>
  );
}

type ProfileProps = {
  c: CustomerSummary;
  merchantId: number;
  mode: 'live' | 'test';
  outletId: number | null;
  contact: string;
  canManage: boolean;
  onSendLink: () => void;
  onNote: () => void;
};

function Profile({ c, merchantId, mode, outletId, contact, canManage, onSendLink, onNote }: ProfileProps) {
  const profile = useQuery(() => customerProfile(merchantId, c.id, mode, outletId), [merchantId, c.id, mode, outletId]);
  const average = c.payments > 0 ? Math.round(c.total / c.payments) : 0;
  return (
    <section className="card stack" style={{ padding: 22, gap: 16 }}>
      <div className="row" style={{ gap: 14 }}>
        <Avatar c={c} size={48} />
        <span className="stack" style={{ gap: 4 }}>
          <span style={{ fontSize: 17, fontWeight: 600 }}>{c.name}</span>
          <Badge tone={SEGMENT_TONE[c.segment]} plain>
            {SEGMENT_LABEL[c.segment]}
          </Badge>
        </span>
      </div>
      <dl className="dl-pairs">
        <dt>{c.contact_key.startsWith('tel:') ? 'Phone' : 'Contact'}</dt>
        <dd>{contact}</dd>
        <dt>Email</dt>
        <dd style={{ overflowWrap: 'anywhere' }}>{c.email ?? 'Not shared'}</dd>
        <dt>{c.payments > 0 ? 'First paid' : 'Added'}</dt>
        <dd>{shortDate(c.first_paid)}</dd>
        <dt>Favourite outlet</dt>
        <dd>{profile.favouriteOutlet ?? c.outlet ?? 'Online'}</dd>
      </dl>
      <div className="profile-figures">
        <span className="stack" style={{ gap: 2 }}>
          <span className="tiny muted">Total spent</span>
          <span className="num strong" style={{ fontSize: 15 }}>
            {cedis(c.total)}
          </span>
        </span>
        <span className="stack" style={{ gap: 2 }}>
          <span className="tiny muted">Payments</span>
          <span className="strong" style={{ fontSize: 15 }}>
            {count(c.payments)}
          </span>
        </span>
        <span className="stack" style={{ gap: 2 }}>
          <span className="tiny muted">Average</span>
          <span className="num strong" style={{ fontSize: 15 }}>
            {c.payments ? cedis(average) : 'None'}
          </span>
        </span>
      </div>
      <div className="stack" style={{ gap: 0 }}>
        <span className="small strong" style={{ marginBottom: 6 }}>
          Recent payments
        </span>
        {profile.recent.length === 0 ? <p className="small muted">No payments yet.</p> : null}
        {profile.recent.map((p) => (
          <Link key={p.reference} to={`/transactions/${p.reference}`} className="history-row">
            <span className="stack" style={{ gap: 2 }}>
              <span>{shortDate(p.created_at)}</span>
              <span className="muted">{paymentPlace(p)}</span>
            </span>
            <span className="stack" style={{ gap: 2, alignItems: 'flex-end' }}>
              <span className="num strong">{cedis(p.amount)}</span>
              <span className="strong" style={{ color: STATUS_COLOR[p.status] }}>
                {STATUS_WORD[p.status]}
              </span>
            </span>
          </Link>
        ))}
      </div>
      {c.note ? (
        <div className="notice notice-info small" style={{ display: 'block' }}>
          <strong>Note.</strong> {c.note}
        </div>
      ) : null}
      {canManage ? (
        <div className="profile-actions">
          <button type="button" className="btn btn-primary" onClick={onSendLink}>
            Send payment link
          </button>
          <button type="button" className="btn" onClick={onNote}>
            {c.note ? 'Edit note' : 'Add note'}
          </button>
        </div>
      ) : null}
    </section>
  );
}

type Dialog = 'add' | 'note' | 'send' | null;

export function Customers() {
  const { merchant, membership, user, mode } = useMerchant();
  const { setMode } = useSession();
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const now = useNow();
  const profileRef = useRef<HTMLElement>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const canView = allowed(membership, 'view_transactions', mode);
  const canExport = allowed(membership, 'export', mode);
  const canManage = allowed(membership, 'create_links', mode);
  const linkScope = outletScope(membership, 'create_links', mode);
  const viewScope = outletScope(membership, 'view_transactions', mode);
  const role = membership?.role ?? null;
  const actor: CustomerActor = { name: `${user.first_name} ${user.last_name}`, membership };

  const list = useQuery(() => (canView ? allCustomers(merchant.id, mode, now, viewScope) : []), [merchant.id, mode, now, canView, viewScope]);
  const stats = useQuery(() => customerStats(merchant.id, mode, list, now, viewScope), [merchant.id, mode, list, now, viewScope]);
  const segment = (SEGMENT_TABS.find((t) => t.value === params.get('segment'))?.value ?? 'all') as SegmentFilter;
  const query = params.get('q') ?? '';
  const filtered = list.filter((c) => matchesSegment(c, segment) && matchesSearch(c, query, role));
  const pages = Math.max(1, Math.ceil(filtered.length / CUSTOMER_PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(params.get('page')) || 1), pages);
  const rows = filtered.slice((page - 1) * CUSTOMER_PAGE_SIZE, page * CUSTOMER_PAGE_SIZE);
  const selectedId = Number(params.get('customer')) || null;
  // A customer asked for by link (from a payment) may not be in this mode's list: say so rather than show someone else.
  const selected = selectedId === null ? rows[0] ?? null : list.find((c) => c.id === selectedId) ?? null;

  const update = (patch: Record<string, string | null>, replace = false): void => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === '') next.delete(key);
      else next.set(key, value);
    }
    setParams(next, { replace });
  };
  const choose = (c: CustomerSummary): void => {
    update({ customer: String(c.id) }, true);
    if (window.matchMedia('(max-width: 960px)').matches) profileRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const exportCsv = (): void => {
    if (filtered.length === 0) {
      toast.show('There are no customers to export.', 'error');
      return;
    }
    downloadCsv(`nkabompay-${mode === 'test' ? 'test-' : ''}customers-${dayKey(now)}.csv`, customersCsv(filtered, role));
    toast.show(`Exported ${count(filtered.length)} ${filtered.length === 1 ? 'customer' : 'customers'}.`);
  };

  const subtitle = 'People who have paid your business, built from their payments';
  if (!canView) {
    return (
      <>
        <Topbar title="Customers" subtitle={subtitle} />
        <main className="page">
          <section className="card">
            <EmptyState title="Live customers are not shown to developers">
              <p className="small">Switch to Test to see the payers your integration creates.</p>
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
      <Topbar title="Customers" subtitle={subtitle} />
      <main className="page" style={{ gap: 20 }}>
        <section aria-label="Customer figures" className="kpis">
          <div className="card kpi">
            <span className="kpi-label">Customers</span>
            <span className="kpi-value">{count(stats.customers)}</span>
            <span className="small muted">Paid at least once</span>
          </div>
          <div className="card kpi">
            <span className="kpi-label">New this month</span>
            <span className="kpi-value">{count(stats.newThisMonth)}</span>
            {stats.newChange === null ? (
              <span className="small muted">Nothing last month to compare</span>
            ) : (
              <span className={`small ${stats.newChange >= 0 ? 'up' : 'down'}`}>
                {stats.newChange >= 0 ? '+' : '-'}
                {percent(Math.abs(stats.newChange), 0)} vs the same days last month
              </span>
            )}
          </div>
          <div className="card kpi">
            <span className="kpi-label">Returning customers</span>
            <span className="kpi-value">{stats.returningShare === null ? 'No data' : percent(stats.returningShare, 0)}</span>
            <span className="small muted">Paid 2+ times in 30 days</span>
          </div>
          <div className="card kpi">
            <span className="kpi-label">Average spend</span>
            <span className="kpi-value">{stats.averageSpend === null ? 'No data' : cedis(stats.averageSpend)}</span>
            <span className="small muted">Per payment, last 30 days</span>
          </div>
        </section>

        <div className="spread">
          <PillTabs
            label="Customer segments"
            tabs={SEGMENT_TABS.map((t) => ({ ...t, count: list.filter((c) => matchesSegment(c, t.value)).length }))}
            value={segment}
            onChange={(value) => update({ segment: value === 'all' ? null : value, page: null, customer: null })}
          />
          <div className="row-wrap">
            <form role="search" className="search search-sm" onSubmit={(e) => e.preventDefault()}>
              <Icon name="search" size={16} strokeWidth={2} />
              <input type="search" placeholder="Name or phone" aria-label="Search customers" value={query} onChange={(e) => update({ q: e.target.value, page: null }, true)} />
            </form>
            {canExport ? (
              <button type="button" className="btn" onClick={exportCsv}>
                Export
              </button>
            ) : null}
            {canManage && mode === 'live' ? (
              <button type="button" className="btn btn-primary" onClick={() => setDialog('add')}>
                <Icon name="plus" size={16} strokeWidth={2.2} />
                Add customer
              </button>
            ) : null}
          </div>
        </div>

        <div className="cols" style={{ gap: 20, alignItems: 'flex-start' }}>
          <section className="card col-main" style={{ overflow: 'hidden', flexBasis: 580 }}>
            {rows.length === 0 ? (
              <EmptyState title={query || segment !== 'all' ? 'No customers match' : mode === 'test' ? 'No test payers yet' : 'No customers yet'}>
                <p className="small">
                  {query || segment !== 'all' ? 'Try another name, number or segment.' : 'Customers appear here after their first payment.'}
                </p>
              </EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="table table-compact" style={{ minWidth: 560 }}>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Pays by</th>
                      <th>Outlet</th>
                      <th className="right">Total spent</th>
                      <th>Last paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((c) => (
                      <tr key={c.id} className={`clickable${selected?.id === c.id ? ' selected' : ''}`} onClick={() => choose(c)}>
                        <td>
                          <button type="button" className="row-button" aria-pressed={selected?.id === c.id} onClick={(e) => {
                              e.stopPropagation();
                              choose(c);
                            }}
                          >
                            <Avatar c={c} />
                            <span className="stack" style={{ gap: 2, minWidth: 0 }}>
                              <span className="cell-main">{c.name}</span>
                              <span className="cell-sub">{contactFor(c, role)}</span>
                            </span>
                          </button>
                        </td>
                        <td style={{ color: 'var(--slate-2)' }}>{c.channel_label ?? 'Not yet known'}</td>
                        <td style={{ color: 'var(--slate-2)' }}>{c.outlet ?? 'Online'}</td>
                        <td className="right num nowrap">
                          <div style={{ fontWeight: 500 }}>{cedis(c.total)}</div>
                          <div className="cell-sub">{c.payments === 1 ? '1 payment' : `${count(c.payments)} payments`}</div>
                        </td>
                        <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                          {c.last_paid ? relativeDayTime(c.last_paid, now) : 'Not paid yet'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Pager page={page} pages={pages} onPage={(p) => update({ page: p > 1 ? String(p) : null })}>
              Showing {count(rows.length)} of {count(filtered.length)}
            </Pager>
          </section>

          <aside aria-label="Customer profile" ref={profileRef} className="col-side stack" style={{ gap: 16, flexBasis: 320 }}>
            {selected ? (
              <Profile
                c={selected}
                merchantId={merchant.id}
                mode={mode}
                outletId={viewScope}
                contact={contactFor(selected, role)}
                canManage={canManage}
                onSendLink={() => setDialog('send')}
                onNote={() => setDialog('note')}
              />
            ) : (
              <section className="card">
                {selectedId === null ? (
                  <EmptyState title="No customer selected" />
                ) : (
                  <EmptyState title={`This customer has no ${mode === 'test' ? 'test' : 'live'} payments you can see`}>
                    <p className="small">Choose someone from the list{mode === 'live' ? ', or switch to Test if they paid with a test number' : ''}.</p>
                  </EmptyState>
                )}
              </section>
            )}
            <p className="card small muted" style={{ padding: '14px 16px', fontSize: 12, lineHeight: 1.55 }}>
              Customer details come only from what payers shared when paying. Full phone numbers are visible to Owners. Other roles see masked details. Customers can ask for their data to be removed through Support.
            </p>
          </aside>
        </div>
      </main>

      {dialog === 'add' ? (
        <AddCustomerDialog
          merchantId={merchant.id}
          actor={actor}
          onClose={() => setDialog(null)}
          onDone={(id) => {
            setDialog(null);
            update({ customer: String(id), segment: null, q: null, page: null });
            toast.show('Customer saved. You can now send them a payment link.');
          }}
        />
      ) : null}
      {dialog === 'note' && selected ? (
        <CustomerNoteDialog
          merchantId={merchant.id}
          customer={selected}
          actor={actor}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            toast.show('Note saved.');
          }}
        />
      ) : null}
      {dialog === 'send' && selected ? (
        <SendLinkDialog
          merchantId={merchant.id}
          mode={mode}
          outletScope={linkScope}
          customer={selected}
          actor={actor}
          onClose={() => setDialog(null)}
          onDone={(sent) => {
            setDialog(null);
            toast.show(`Payment link sent by ${sent.channel === 'sms' ? 'SMS' : 'email'} to ${selected.name}.`);
          }}
        />
      ) : null}
    </>
  );
}
