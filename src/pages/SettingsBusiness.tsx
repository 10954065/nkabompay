import { useId, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Link } from 'react-router';
import { Badge, EmptyState, Field, Modal, errorMessage, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import { all } from '../db/core';
import { useQuery } from '../hooks/useDb';
import { useMerchant } from '../hooks/useSession';
import { dayMonth, longDate } from '../lib/dates';
import { cedis, count, percent } from '../lib/money';
import type { DocumentKind } from '../services/onboarding';
import {
  businessDocuments, limitErrors, pricing, profileErrors, replaceDocument, requestHigherLimit, updateProfile,
} from '../services/settings';
import type { BusinessDocument, SettingsActor } from '../services/settings';

function useActor(): SettingsActor {
  const { membership, user } = useMerchant();
  return { userId: user.id, name: `${user.first_name} ${user.last_name}`, membership };
}

/* ------------------------------------------------------------------------ */
/* Business profile                                                         */
/* ------------------------------------------------------------------------ */

function ContactForm({ canEdit }: { canEdit: boolean }) {
  const { merchant } = useMerchant();
  const actor = useActor();
  const toast = useToast();
  const [form, setForm] = useState({ tradingName: merchant.trading_name, email: merchant.email, phone: merchant.phone });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const dirty = form.tradingName !== merchant.trading_name || form.email !== merchant.email || form.phone !== merchant.phone;
  const save = (event: FormEvent): void => {
    event.preventDefault();
    const found = profileErrors(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      updateProfile(merchant.id, form, actor);
      toast.show('Business profile saved.');
    } catch (e) {
      setErrors({ tradingName: errorMessage(e) });
    }
  };
  const input = (key: keyof typeof form, label: string, type: string, hint?: string) => (
    <Field label={label} error={errors[key]} hint={hint}>
      {(id, describedBy) => (
        <input
          id={id}
          className="input"
          type={type}
          disabled={!canEdit}
          value={form[key]}
          aria-describedby={describedBy}
          aria-invalid={Boolean(errors[key])}
          onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        />
      )}
    </Field>
  );
  return (
    <section className="card card-pad stack" style={{ gap: 16 }} aria-labelledby="contact-title">
      <div className="stack" style={{ gap: 4 }}>
        <h2 id="contact-title" className="card-title">
          Name and contact details
        </h2>
        <p className="small muted">Customers see your trading name on receipts and checkout. NkabomPay uses the email and phone to reach the business.</p>
      </div>
      <form className="stack" style={{ gap: 16 }} onSubmit={save} noValidate>
        {input('tradingName', 'Trading name', 'text', 'The name customers know you by.')}
        <div className="form-pair">
          {input('email', 'Business email', 'email')}
          {input('phone', 'Business phone', 'tel')}
        </div>
        {canEdit ? (
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="submit" className="btn btn-primary" disabled={!dirty}>
              Save changes
            </button>
          </div>
        ) : (
          <p className="tiny muted">Only owners change the business profile.</p>
        )}
      </form>
    </section>
  );
}

export function ProfileTab() {
  const { merchant, membership } = useMerchant();
  const facts: [string, string][] = [
    ['Registered name', merchant.legal_name],
    ['Business type', merchant.business_type === 'company' ? 'Registered company' : 'Sole proprietor'],
    ['Industry', merchant.industry],
    ['Region', `${merchant.city}, ${merchant.region}`],
    ['Registration number', merchant.registration_number ?? 'Not given'],
    ['TIN', merchant.tin ?? 'Not given'],
    ['Merchant ID', String(merchant.id)],
    ['PSP partner reference', merchant.psp_merchant_ref ?? 'Given when you go live'],
    ['Live since', merchant.live_at ? longDate(merchant.live_at) : 'Not live yet'],
  ];
  return (
    <div className="settings-pair">
      <ContactForm canEdit={membership?.role === 'owner'} />
      <section className="card card-pad stack" style={{ gap: 16 }} aria-labelledby="registered-title">
        <div className="stack" style={{ gap: 4 }}>
          <h2 id="registered-title" className="card-title">
            Registered details
          </h2>
          <p className="small muted">
            The PSP partner checked these when you joined. To change them, <Link to="/support">open a case</Link> with your new documents.
          </p>
        </div>
        <dl className="summary-rows">
          {facts.map(([label, value]) => (
            <div key={label} className="spread" style={{ alignItems: 'flex-start', gap: 16 }}>
              <dt className="small muted">{label}</dt>
              <dd className="small strong" style={{ textAlign: 'right' }}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Documents & agreements                                                    */
/* ------------------------------------------------------------------------ */

const DOC_STATUS: Record<BusinessDocument['status'], { label: string; tone: Tone }> = {
  accepted: { label: 'Accepted', tone: 'success' },
  uploaded: { label: 'Being checked', tone: 'pending' },
  rejected: { label: 'Needs a new copy', tone: 'failed' },
  missing: { label: 'Missing', tone: 'neutral' },
};

function fileSize(bytes: number | null): string {
  if (!bytes) return '';
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ReplaceButton({ kind, label }: { kind: DocumentKind; label: string }) {
  const id = useId();
  const { merchant } = useMerchant();
  const actor = useActor();
  const toast = useToast();
  const pick = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      replaceDocument(merchant.id, kind, { name: file.name, size: file.size }, actor);
      toast.show(`${file.name} sent. NkabomPay onboarding will check it.`);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  return (
    <>
      <input id={id} type="file" accept=".pdf,.jpg,.jpeg,.png" className="sr-only file-input" onChange={pick} />
      <label htmlFor={id} className="btn btn-sm" aria-label={`Replace ${label}`}>
        Replace
      </label>
    </>
  );
}

const AGREEMENTS = [
  ['NkabomPay merchant terms', 'Version 3.2. How NkabomPay reports your payments, handles your data and supports you.'],
  ['PSP partner merchant agreement', 'The licensed PSP partner processes your payments, holds the money and decides refunds and disputes.'],
  ['Data processing agreement', 'How customer details are protected under the Data Protection Act, 2012 (Act 843).'],
] as const;

export function DocumentsTab() {
  const { merchant, membership } = useMerchant();
  const actor = useActor();
  const docs = useQuery(() => businessDocuments(merchant.id, actor), [merchant.id, actor.userId, actor.membership?.role]);
  const requests = useQuery(
    () =>
      all<{ reference: string; subject: string }>(
        "SELECT reference, subject FROM cases WHERE merchant_id = ? AND topic = 'account' AND status = 'waiting_on_merchant' ORDER BY created_at",
        [merchant.id],
      ),
    [merchant.id],
  );
  const canEdit = membership?.role === 'owner';
  const signed = merchant.submitted_at ?? merchant.created_at;
  return (
    <div className="stack" style={{ gap: 20 }}>
      {requests.map((r) => (
        <div key={r.reference} className="notice" role="note">
          <span>
            NkabomPay onboarding is waiting on you: {r.subject}. Case {r.reference}.
          </span>
          <Link to={`/support?case=${r.reference}`}>Open the case</Link>
        </div>
      ))}
      <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="documents-title">
        <div className="card-head stack" style={{ gap: 2 }}>
          <h2 id="documents-title" className="card-title">
            Business documents
          </h2>
          <span className="small muted">The documents the PSP partner checked. Send a newer copy when one changes or expires.</span>
        </div>
        <div className="table-wrap">
          <table className="table" style={{ minWidth: 680 }}>
            <thead>
              <tr>
                <th>Document</th>
                <th>File</th>
                <th>Status</th>
                <th>Sent</th>
                {canEdit ? (
                  <th>
                    <span className="sr-only">Replace</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.kind}>
                  <td className="strong">{d.label}</td>
                  <td>
                    {d.file_name ? (
                      <>
                        <div className="cell-main">{d.file_name}</div>
                        <div className="cell-sub">{fileSize(d.file_size)}</div>
                      </>
                    ) : (
                      <span className="small muted">Not sent</span>
                    )}
                  </td>
                  <td>
                    <Badge tone={DOC_STATUS[d.status].tone} plain>
                      {DOC_STATUS[d.status].label}
                    </Badge>
                    {d.review_note ? <div className="cell-sub">{d.review_note}</div> : null}
                  </td>
                  <td className="small muted nowrap">{d.uploaded_at ? dayMonth(d.uploaded_at) : ''}</td>
                  {canEdit ? (
                    <td className="right">
                      <ReplaceButton kind={d.kind} label={d.label} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="agreements-title">
        <div className="card-head">
          <h2 id="agreements-title" className="card-title">
            Agreements
          </h2>
        </div>
        <ul className="list-rows">
          {AGREEMENTS.map(([name, about]) => (
            <li key={name} className="list-row">
              <span className="stack" style={{ gap: 2 }}>
                <span className="small strong">{name}</span>
                <span className="tiny muted">{about}</span>
              </span>
              <span className="tiny muted nowrap">Accepted {longDate(signed)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Plan & billing                                                            */
/* ------------------------------------------------------------------------ */

function LimitDialog({ current, onClose, onDone }: { current: number | null; onClose: () => void; onDone: (reference: string) => void }) {
  const { merchant } = useMerchant();
  const actor = useActor();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = limitErrors({ amount, reason }, current);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      onDone(requestHigherLimit(merchant.id, { amount, reason }, actor));
    } catch (e) {
      setErrors({ reason: errorMessage(e) });
    }
  };
  return (
    <Modal title="Ask for a higher daily limit" description={`Your limit now: ${current === null ? 'the standard limit' : `${cedis(current)} a day`}.`} onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <Field label="New daily limit (GH₵)" error={errors.amount}>
          {(id, describedBy) => (
            <input
              id={id}
              className="input"
              inputMode="decimal"
              placeholder="300,000"
              value={amount}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.amount)}
              onChange={(e) => setAmount(e.target.value)}
            />
          )}
        </Field>
        <Field label="Why you need it" error={errors.reason} hint="For example: Christmas catering orders, or a new outlet opening.">
          {(id, describedBy) => (
            <textarea
              id={id}
              className="textarea"
              rows={3}
              maxLength={600}
              value={reason}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.reason)}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>
        <p className="small muted">NkabomPay onboarding sends this to the PSP partner, who decides. You can follow it as a support case.</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Send request
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function BillingTab() {
  const { merchant, membership } = useMerchant();
  const toast = useToast();
  const [limitOpen, setLimitOpen] = useState(false);
  const actor = useActor();
  const plan = useQuery(() => pricing(merchant.id, actor), [merchant.id, actor.userId, actor.membership?.role]);
  const canAsk = membership?.role === 'owner' || membership?.role === 'finance';
  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="settings-pair">
        <section className="card card-pad stack" style={{ gap: 14 }} aria-labelledby="plan-title">
          <div className="spread">
            <h2 id="plan-title" className="card-title">
              NkabomPay Standard
            </h2>
            <Badge tone="success" plain>
              Your plan
            </Badge>
          </div>
          <p className="small muted">No monthly fee and no setup fee. You pay the partner fee on each successful payment, and NkabomPay reporting, support and settlement checks are included.</p>
          <ul className="plain-list small">
            <li>Fees are taken before each payout, so there is nothing to invoice.</li>
            <li>Some channels stop charging at a cap on large payments, as shown below.</li>
            <li>
              Your monthly fees statement is under <Link to="/reports">Reports</Link>.
            </li>
          </ul>
        </section>
        <section className="card card-pad stack" style={{ gap: 14 }} aria-labelledby="month-title">
          <h2 id="month-title" className="card-title">
            {plan.month} so far
          </h2>
          <div className="mini-figures">
            <div>
              <span className="tiny muted">Payments</span>
              <span className="strong">{count(plan.payments)}</span>
            </div>
            <div>
              <span className="tiny muted">Collected</span>
              <span className="strong">{cedis(plan.gross)}</span>
            </div>
            <div>
              <span className="tiny muted">Partner fees</span>
              <span className="strong">{cedis(plan.fees)}</span>
            </div>
            <div>
              <span className="tiny muted">Effective rate</span>
              <span className="strong">{plan.gross ? percent(plan.fees / plan.gross, 2) : 'No payments yet'}</span>
            </div>
          </div>
          <div className="spread divider-top" style={{ paddingTop: 14 }}>
            <span className="stack" style={{ gap: 2 }}>
              <span className="tiny muted">Daily limit</span>
              <span className="strong">{plan.dailyLimit === null ? 'Standard limit' : `${cedis(plan.dailyLimit)} a day`}</span>
            </span>
            {canAsk ? (
              <button type="button" className="btn btn-sm" onClick={() => setLimitOpen(true)}>
                Ask for a higher limit
              </button>
            ) : null}
          </div>
        </section>
      </div>
      <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="fees-title">
        <div className="card-head stack" style={{ gap: 2 }}>
          <h2 id="fees-title" className="card-title">
            Fees by payment channel
          </h2>
          <span className="small muted">Set by the partner that processes each channel. The NkabomPay service is included in your plan.</span>
        </div>
        {plan.rows.length === 0 ? (
          <EmptyState title="No channels yet" />
        ) : (
          <div className="table-wrap">
            <table className="table" style={{ minWidth: 720 }}>
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Processed by</th>
                  <th>Partner fee</th>
                  <th>NkabomPay</th>
                  <th className="right">Fees in {plan.month}</th>
                </tr>
              </thead>
              <tbody>
                {plan.rows.map((r) => (
                  <tr key={r.code}>
                    <td>
                      <div className="cell-main">{r.label}</div>
                      <div className="cell-sub">{r.enabled ? 'Enabled' : 'Not enabled for your business'}</div>
                    </td>
                    <td className="small">{r.partner}</td>
                    <td className="small">{r.rate}</td>
                    <td className="small muted">Included in plan</td>
                    <td className="right num nowrap">{cedis(r.fees)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {limitOpen ? (
        <LimitDialog
          current={plan.dailyLimit}
          onClose={() => setLimitOpen(false)}
          onDone={(reference) => {
            setLimitOpen(false);
            toast.show(`Request sent as case ${reference}. NkabomPay onboarding answers within 1 working day.`);
          }}
        />
      ) : null}
    </div>
  );
}
