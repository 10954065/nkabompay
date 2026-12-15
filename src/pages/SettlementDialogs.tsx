import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { Badge, Field, Modal, errorMessage } from '../components/ui';
import type { Tone } from '../components/ui';
import type { SettlementRow } from '../db/types';
import { dayMonthTime, periodLabel, weekdayDayMonth } from '../lib/dates';
import { downloadCsv } from '../lib/files';
import { cedis, count } from '../lib/money';
import { maskedAccount, requestAccountChange, validateAccountChange } from '../services/accountChange';
import type { AccountActor, AccountChangeInput } from '../services/accountChange';
import { MOMO_WALLETS, SETTLEMENT_BANKS } from '../services/onboarding';
import { DIFFERENCE_TITLE, batchDetail } from '../services/payouts';
import { filtersFromParams, transactionsCsv } from '../services/transactions';

export const BATCH_STATUS: Record<SettlementRow['status'], { tone: Tone; label: string }> = {
  scheduled: { tone: 'neutral', label: 'Scheduled' },
  paid: { tone: 'success', label: 'Paid' },
  under_review: { tone: 'pending', label: 'Under review' },
  bounced: { tone: 'failed', label: 'Returned' },
};

/** "Due Fri 4 Dec" or "Paid Thu 3 Dec, 09:12". */
export function batchWhen(batch: Pick<SettlementRow, 'status' | 'due_at' | 'paid_at'>): string {
  if (batch.paid_at) return `${batch.status === 'bounced' ? 'Returned' : 'Paid'} ${weekdayDayMonth(batch.paid_at)}, ${batch.paid_at.slice(11, 16)}`;
  return `Due ${weekdayDayMonth(batch.due_at)}`;
}

type AccountProps = { merchantId: number; actor: AccountActor; current: { provider: string; account_number: string } | undefined; onClose: () => void; onDone: () => void };

export function AccountChangeDialog({ merchantId, actor, current, onClose, onDone }: AccountProps) {
  const [form, setForm] = useState<AccountChangeInput>({ kind: 'bank', provider: '', branch: '', accountNumber: '', proof: null });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const set = <K extends keyof AccountChangeInput>(key: K, value: AccountChangeInput[K]): void => setForm((f) => ({ ...f, [key]: value }));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validateAccountChange(form, current);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      requestAccountChange(merchantId, form, actor);
      onDone();
    } catch (e) {
      setFailure(errorMessage(e));
    }
  };
  const options = form.kind === 'bank' ? SETTLEMENT_BANKS : MOMO_WALLETS;
  return (
    <Modal title="Request account change" description="The account must be in your business's registered name. A second owner approves the change." onClose={onClose} width={520}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <div className="form-pair">
          {(['bank', 'momo'] as const).map((kind) => (
            <button key={kind} type="button" className="choice" aria-pressed={form.kind === kind} onClick={() => setForm((f) => ({ ...f, kind, provider: '', branch: '' }))}>
              <span className="stack" style={{ gap: 2 }}>
                <span className="strong small">{kind === 'bank' ? 'Bank account' : 'Mobile money wallet'}</span>
                <span className="tiny muted">{kind === 'bank' ? 'Paid by the settlement bank partner' : 'A merchant wallet in the business name'}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="form-pair">
          <Field label={form.kind === 'bank' ? 'Bank' : 'Wallet'} error={errors.provider}>
            {(id, describedBy) => (
              <select id={id} className="select" aria-describedby={describedBy} value={form.provider} onChange={(e) => set('provider', e.target.value)}>
                <option value="">{form.kind === 'bank' ? 'Select your bank' : 'Select the wallet'}</option>
                {options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {form.kind === 'bank' ? (
            <Field label="Branch" error={errors.branch}>
              {(id, describedBy) => <input id={id} className="input" aria-describedby={describedBy} maxLength={60} value={form.branch} onChange={(e) => set('branch', e.target.value)} />}
            </Field>
          ) : null}
        </div>
        <Field label={form.kind === 'bank' ? 'Account number' : 'Wallet number'} error={errors.accountNumber}>
          {(id, describedBy) => (
            <input id={id} className="input" inputMode="numeric" autoComplete="off" aria-describedby={describedBy} maxLength={20} value={form.accountNumber} onChange={(e) => set('accountNumber', e.target.value)} />
          )}
        </Field>
        <Field label="Proof of account" error={errors.proof} hint="A bank letter or statement showing the account name and number. PDF, JPG or PNG, up to 10 MB.">
          {(id, describedBy) => (
            <input
              id={id}
              type="file"
              className="input"
              accept=".pdf,.jpg,.jpeg,.png,.heic"
              aria-describedby={describedBy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                set('proof', file ? { name: file.name, size: file.size } : null);
              }}
            />
          )}
        </Field>
        <p className="notice" style={{ margin: 0 }}>
          Payouts pause from approval until the bank partner confirms the new account, for up to 2 working days.
        </p>
        {failure ? (
          <p className="field-error" role="alert">
            {failure}
          </p>
        ) : null}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Send for approval
          </button>
        </div>
      </form>
    </Modal>
  );
}

type BatchProps = { merchantId: number; reference: string; canExport: boolean; at: Date; onClose: () => void; onExported: (rows: number) => void };

export function BatchDialog({ merchantId, reference, canExport, at, onClose, onExported }: BatchProps) {
  const detail = batchDetail(merchantId, reference);
  if (!detail) {
    return (
      <Modal title={`Batch ${reference}`} onClose={onClose}>
        <p className="muted">This batch was not found.</p>
      </Modal>
    );
  }
  const { batch, account, differences, caseReference, refundCount } = detail;
  const status = BATCH_STATUS[batch.status];
  const exportCsv = (): void => {
    const filters = { ...filtersFromParams(new URLSearchParams()), batch: batch.reference, range: 'all' as const };
    const { csv, count: rows } = transactionsCsv({ merchantId, mode: 'live', outletId: null, at }, filters);
    downloadCsv(`nkabompay-batch-${batch.reference.toLowerCase()}.csv`, csv);
    onExported(rows);
  };
  return (
    <Modal title={`Batch ${batch.reference}`} description={`Payments from ${periodLabel(batch.period_start, batch.period_end)} · ${batchWhen(batch)}`} onClose={onClose} width={560}>
      <div className="stack" style={{ gap: 18 }}>
        <div className="row-wrap" style={{ gap: 8 }}>
          <Badge tone={status.tone}>{status.label}</Badge>
          <span className="small muted">
            {batch.reconciliation === 'matched' ? 'Matched with the bank partner file' : batch.reconciliation === 'differences' ? 'Differences found by the daily check' : 'Checked after payout'}
          </span>
        </div>
        <dl className="dl-pairs dl-money">
          <dt>Payments ({count(batch.txn_count)})</dt>
          <dd className="num">{cedis(batch.gross)}</dd>
          <dt>Processing fees</dt>
          <dd className="num">−{cedis(batch.fees)}</dd>
          {batch.refunds ? (
            <>
              <dt>Refunds ({count(refundCount)})</dt>
              <dd className="num">−{cedis(batch.refunds)}</dd>
            </>
          ) : null}
          <dt className="strong" style={{ color: 'var(--ink)' }}>
            {batch.paid_at ? 'Net paid' : 'Net to pay'}
          </dt>
          <dd className="num strong">{cedis(batch.net)}</dd>
        </dl>
        <div className="divider" />
        <dl className="dl-pairs">
          <dt>Paid to</dt>
          <dd>{account ? `${maskedAccount(account)}${account.branch ? ` · ${account.branch}` : ''}` : 'Your settlement account'}</dd>
          <dt>{batch.paid_at ? 'Paid at' : 'Due by'}</dt>
          <dd>{dayMonthTime(batch.paid_at ?? batch.due_at)}</dd>
          {batch.bank_reference ? (
            <>
              <dt>Bank reference</dt>
              <dd className="mono">{batch.bank_reference}</dd>
            </>
          ) : null}
        </dl>
        {differences.length ? (
          <div className="stack" style={{ gap: 8 }}>
            <span className="strong small">Differences</span>
            {differences.map((d) => (
              <div key={d.id} className="spread small">
                <span>
                  {DIFFERENCE_TITLE[d.kind]}
                  {d.transaction_reference ? <span className="mono muted"> · {d.transaction_reference}</span> : null}
                </span>
                <span className="row" style={{ gap: 8 }}>
                  <span className="num">{cedis(d.amount)}</span>
                  <Badge tone={d.status === 'resolved' ? 'success' : 'pending'}>{d.status === 'resolved' ? 'Resolved' : 'Checking'}</Badge>
                </span>
              </div>
            ))}
            {caseReference ? (
              <Link className="link-btn small" to={`/support?case=${caseReference}`}>
                Follow case {caseReference}
              </Link>
            ) : null}
          </div>
        ) : null}
        <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          {canExport ? (
            <button type="button" className="btn" onClick={exportCsv}>
              Download CSV
            </button>
          ) : null}
          <Link className="btn btn-primary" to={`/transactions?batch=${batch.reference}`}>
            View the {count(batch.txn_count)} payments
          </Link>
        </div>
      </div>
    </Modal>
  );
}
