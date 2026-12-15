import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Icon } from '../components/Icon';
import { FilterField, Pager, PillTabs, useNow } from '../components/listing';
import { Topbar } from '../components/Shell';
import { EmptyState, TxnBadge, useToast } from '../components/ui';
import { useQuery } from '../hooks/useDb';
import { useMerchant, useSession } from '../hooks/useSession';
import { addDays, dayKey, dayMonthTime } from '../lib/dates';
import { downloadCsv } from '../lib/files';
import { cedis, count, parseCedis } from '../lib/money';
import { allowed, outletScope } from '../services/permissions';
import {
  KIND_LABEL, PAGE_SIZE, RANGE_LABEL, STATUS_TABS, filtersFromParams, filtersToParams, isFiltered, listTransactions, merchantOutlets, transactionsCsv,
} from '../services/transactions';
import type { KindFilter, RangeFilter, Scope, TxnFilters } from '../services/transactions';

const SUBTITLE = 'Every payment received across your outlets and channels';

function toCedisText(pesewas: number | null): string {
  return pesewas === null ? '' : (pesewas / 100).toFixed(2);
}

type AmountRangeProps = { min: number | null; max: number | null; onApply: (min: number | null, max: number | null) => void };

/** Min and max amount boxes. Applied on Enter or when focus leaves a box. */
function AmountRange({ min, max, onApply }: AmountRangeProps) {
  const labelId = useId();
  const [low, setLow] = useState(toCedisText(min));
  const [high, setHigh] = useState(toCedisText(max));
  const lowValue = low.trim() ? parseCedis(low) : null;
  const highValue = high.trim() ? parseCedis(high) : null;
  const lowBad = low.trim() !== '' && lowValue === null;
  const highBad = high.trim() !== '' && highValue === null;
  const commit = (): void => {
    if (lowBad || highBad) return;
    const [a, b] = lowValue !== null && highValue !== null && lowValue > highValue ? [highValue, lowValue] : [lowValue, highValue];
    if (a !== min || b !== max) onApply(a, b);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    commit();
  };
  return (
    <div className="filter-field" role="group" aria-labelledby={labelId}>
      <span id={labelId}>Amount (GH₵)</span>
      <form className="row" style={{ gap: 6 }} onSubmit={submit}>
        <input className="input input-sm" inputMode="decimal" placeholder="Min" aria-label="Minimum amount in cedis" aria-invalid={lowBad} value={low} onChange={(e) => setLow(e.target.value)} onBlur={commit} />
        <input className="input input-sm" inputMode="decimal" placeholder="Max" aria-label="Maximum amount in cedis" aria-invalid={highBad} value={high} onChange={(e) => setHigh(e.target.value)} onBlur={commit} />
        <button type="submit" className="sr-only">
          Apply amount
        </button>
      </form>
    </div>
  );
}

function DeveloperLiveNotice() {
  const { setMode } = useSession();
  return (
    <section className="card">
      <EmptyState title="Live payments are not shown to developers">
        <p className="small">Developers work with test data. Switch to Test to see the payments your integration creates.</p>
        <button type="button" className="btn btn-primary" style={{ marginTop: 8 }} onClick={() => setMode('test')}>
          Switch to Test
        </button>
      </EmptyState>
    </section>
  );
}

export function Transactions() {
  const { merchant, membership, mode } = useMerchant();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const now = useNow();
  const filters = filtersFromParams(params);
  const requestedPage = Number(params.get('page')) || 1;
  const canView = allowed(membership, 'view_transactions', mode);
  const canExport = allowed(membership, 'export', mode);
  const ownOutlet = outletScope(membership, 'view_transactions', mode);
  const outlets = useQuery(() => merchantOutlets(merchant.id), [merchant.id]);
  const ownOutletName = outlets.find((o) => o.id === ownOutlet)?.name ?? 'your outlet';
  const scope: Scope = { merchantId: merchant.id, mode, outletId: ownOutlet, at: now };
  const paramKey = params.toString();
  const data = useQuery(() => (canView ? listTransactions(scope, filters, requestedPage) : null), [merchant.id, mode, ownOutlet, now, paramKey, canView]);

  const apply = (patch: Partial<TxnFilters>): void => setParams(filtersToParams({ ...filters, ...patch }, 1));
  const goTo = (page: number): void => {
    setParams(filtersToParams(filters, page));
    window.scrollTo({ top: 0 });
  };
  const pickRange = (range: RangeFilter): void => {
    if (range !== 'custom') return apply({ range, from: null, to: null });
    apply({ range, from: filters.from ?? dayKey(addDays(now, -6)), to: filters.to ?? dayKey(now) });
  };
  const clearFilters = (): void =>
    setParams(filtersToParams({ ...filters, range: filters.q ? 'all' : '7d', from: null, to: null, channel: 'all', outlet: 'all', min: null, max: null, batch: null }, 1));
  const clearSearch = (): void => apply({ q: '', range: params.has('range') ? filters.range : '7d' });
  const exportCsv = (): void => {
    const { csv, count: rows } = transactionsCsv(scope, filters);
    if (rows === 0) {
      toast.show('There are no payments to export with these filters.', 'error');
      return;
    }
    downloadCsv(`nkabompay-${mode === 'test' ? 'test-' : ''}transactions-${dayKey(now)}.csv`, csv);
    toast.show(`Exported ${count(rows)} ${rows === 1 ? 'payment' : 'payments'}.`);
  };

  const subtitle = ownOutlet !== null ? `Payments taken at ${ownOutletName}` : SUBTITLE;
  if (!data) {
    return (
      <>
        <Topbar title="Transactions" subtitle={subtitle} />
        <main className="page">
          <DeveloperLiveNotice />
        </main>
      </>
    );
  }

  const first = data.total === 0 ? 0 : (data.page - 1) * PAGE_SIZE + 1;
  const last = Math.min(data.page * PAGE_SIZE, data.total);
  const filtered = isFiltered(filters) || filters.q !== '';
  const today = dayKey(now);

  return (
    <>
      <Topbar title="Transactions" subtitle={subtitle} />
      <main className="page" style={{ gap: 20 }}>
        <div className="spread">
          <PillTabs
            label="Filter by status"
            tabs={STATUS_TABS.map((t) => ({ ...t, count: data.counts[t.value] }))}
            value={filters.status}
            onChange={(status) => apply({ status })}
          />
          {canExport ? (
            <button type="button" className="btn" onClick={exportCsv}>
              <Icon name="download" size={16} strokeWidth={2} />
              Export CSV
            </button>
          ) : null}
        </div>

        {filters.q ? (
          <div className="notice notice-info" role="status">
            <span className="row">
              <Icon name="search" size={16} />
              <span>
                Results for <strong>{filters.q}</strong> across {RANGE_LABEL[filters.range].toLowerCase()}
              </span>
            </span>
            <button type="button" className="link-btn" onClick={clearSearch}>
              Clear search
            </button>
          </div>
        ) : null}

        {filters.batch ? (
          <div className="notice notice-info" role="status">
            <span className="row">
              <Icon name="bank" size={16} />
              <span>
                Payments paid out in batch <strong className="mono">{filters.batch}</strong>
              </span>
            </span>
            <span className="row" style={{ gap: 16 }}>
              <Link className="link-btn" to="/settlements">
                Back to Settlements
              </Link>
              <button type="button" className="link-btn" onClick={() => apply({ batch: null, range: '7d' })}>
                Show all payments
              </button>
            </span>
          </div>
        ) : null}

        <section aria-label="Filters" className="card filter-bar">
          <FilterField label="Date range">
            <select className="select select-sm" value={filters.range} onChange={(e) => pickRange(e.target.value as RangeFilter)}>
              {(Object.keys(RANGE_LABEL) as RangeFilter[]).map((r) => (
                <option key={r} value={r}>
                  {RANGE_LABEL[r]}
                </option>
              ))}
            </select>
          </FilterField>
          {filters.range === 'custom' ? (
            <>
              <FilterField label="From">
                <input type="date" className="input input-sm" max={filters.to ?? today} value={filters.from ?? ''} onChange={(e) => e.target.value && apply({ from: e.target.value })} />
              </FilterField>
              <FilterField label="To">
                <input type="date" className="input input-sm" min={filters.from ?? undefined} max={today} value={filters.to ?? ''} onChange={(e) => e.target.value && apply({ to: e.target.value })} />
              </FilterField>
            </>
          ) : null}
          <FilterField label="Channel">
            <select className="select select-sm" value={filters.channel} onChange={(e) => apply({ channel: e.target.value as KindFilter })}>
              <option value="all">All channels</option>
              {(Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </FilterField>
          {ownOutlet === null ? (
            <FilterField label="Outlet">
              <select className="select select-sm" value={filters.outlet} onChange={(e) => apply({ outlet: e.target.value })}>
                <option value="all">All outlets</option>
                {outlets.map((o) => (
                  <option key={o.id} value={String(o.id)}>
                    {o.name}
                  </option>
                ))}
                <option value="online">Online (links and API)</option>
              </select>
            </FilterField>
          ) : null}
          <AmountRange key={`${filters.min}-${filters.max}`} min={filters.min} max={filters.max} onApply={(min, max) => apply({ min, max })} />
          <button type="button" className="btn btn-ghost filter-clear" disabled={!isFiltered(filters)} onClick={clearFilters}>
            Clear filters
          </button>
        </section>

        <div className="summary-line">
          <span>
            Showing <strong>{data.total === 0 ? '0' : `${count(first)} to ${count(last)}`}</strong> of {count(data.total)} {data.total === 1 ? 'transaction' : 'transactions'}
          </span>
          <span>
            Gross <strong className="num">{cedis(data.gross)}</strong>
          </span>
          <span>
            Partner fees <strong className="num">{cedis(data.fees)}</strong>
          </span>
          <span>
            Net <strong className="num">{cedis(data.net)}</strong>
          </span>
        </div>

        <section className="card" style={{ overflow: 'hidden' }}>
          {data.rows.length === 0 ? (
            <EmptyState title={filtered || filters.status !== 'all' ? 'No payments match' : mode === 'test' ? 'No test payments yet' : 'No payments yet'}>
              {filtered || filters.status !== 'all' ? (
                <>
                  <p className="small">Try a wider date range or clear the filters.</p>
                  <button type="button" className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => setParams(new URLSearchParams())}>
                    Show all recent payments
                  </button>
                </>
              ) : (
                <p className="small">{mode === 'test' ? 'Use a test number on a payment link or the Developers page.' : 'Payments appear here the moment a customer pays.'}</p>
              )}
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="table table-compact" style={{ minWidth: 900 }}>
                <thead>
                  <tr>
                    <th>Reference</th>
                    <th>Payer</th>
                    <th>Channel</th>
                    <th>Outlet</th>
                    <th className="right">Amount</th>
                    <th className="right">Fee</th>
                    <th>Status</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((t) => (
                    <tr key={t.id} className="clickable" onClick={() => navigate(`/transactions/${t.reference}`)}>
                      <td>
                        <Link to={`/transactions/${t.reference}`} className="mono" style={{ color: 'var(--ink)' }} onClick={(e) => e.stopPropagation()}>
                          {t.reference}
                        </Link>
                      </td>
                      <td>
                        <div className="cell-main">{t.payer_name}</div>
                        <div className="cell-sub">{t.payer_contact}</div>
                      </td>
                      <td style={{ color: 'var(--slate-2)' }}>{t.channel_label}</td>
                      <td style={{ color: 'var(--slate-2)' }}>{t.outlet ?? 'Online'}</td>
                      <td className="right num">
                        <div style={{ fontWeight: 500 }}>{cedis(t.amount)}</div>
                        {t.refunded > 0 ? <div className="cell-sub">Refunded {cedis(t.refunded)}</div> : null}
                      </td>
                      <td className="right num muted">{t.status === 'successful' ? cedis(t.fee) : 'None'}</td>
                      <td>
                        <TxnBadge status={t.status} />
                      </td>
                      <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                        {dayMonthTime(t.created_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.pages > 1 ? <Pager page={data.page} pages={data.pages} onPage={goTo} /> : null}
        </section>
      </main>
    </>
  );
}
