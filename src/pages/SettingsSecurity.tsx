import { useState } from 'react';
import type { FormEvent } from 'react';
import { Pager, useNow } from '../components/listing';
import { PasswordChecklist } from '../components/PasswordChecklist';
import { EmptyState, Field, Modal, Spinner, errorMessage, useToast } from '../components/ui';
import type { MerchantSettingsRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant, useSession } from '../hooks/useSession';
import { dayMonthTime, relativeDayTime } from '../lib/dates';
import { downloadCsv, toCsv } from '../lib/files';
import { count } from '../lib/money';
import {
  ALERT_LABEL, TIMEOUT_CHOICES, auditLog, changePassword, securitySettings, seesBusinessRecords, signOutOtherSessions, timeoutLabel, updateSecurity, userSessions,
} from '../services/settings';

const AUDIT_PAGE = 25;
const AUDIT_EXPORT_MAX = 5000;

/** Every recorded action in the business, newest first, with search and CSV export. */
export function AuditLog({ merchantId }: { merchantId: number }) {
  const now = useNow();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const { membership, user } = useMerchant();
  const actor = { userId: user.id, name: `${user.first_name} ${user.last_name}`, membership };
  const result = useQuery(() => auditLog(merchantId, actor, search, AUDIT_PAGE, (page - 1) * AUDIT_PAGE), [merchantId, search, page, user.id, membership?.role]);
  const pages = Math.max(1, Math.ceil(result.total / AUDIT_PAGE));
  const exportCsv = (): void => {
    const rows = auditLog(merchantId, actor, search, AUDIT_EXPORT_MAX, 0).rows;
    downloadCsv(`nkabompay-audit-log-${merchantId}.csv`, toCsv(['When', 'Who', 'Action', 'Detail'], rows.map((r) => [r.created_at, r.actor, r.action, r.detail ?? ''])));
    toast.show(`Exported ${count(rows.length)} ${rows.length === 1 ? 'entry' : 'entries'}.`);
  };
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div className="spread audit-tools">
        <label className="sr-only" htmlFor="audit-search">
          Search the audit log
        </label>
        <input
          id="audit-search"
          className="input"
          type="search"
          placeholder="Search by person, action or detail"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <button type="button" className="btn btn-sm" onClick={exportCsv} disabled={result.total === 0}>
          Export CSV
        </button>
      </div>
      {result.rows.length === 0 ? (
        <EmptyState title={search ? 'Nothing matches that search' : 'Nothing recorded yet'}>
          <p className="small">Sign-ins, approvals, refunds and changes to settings are all recorded here.</p>
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table table-compact" style={{ minWidth: 640 }}>
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Action</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap small">{relativeDayTime(r.created_at, now)}</td>
                  <td className="small strong">{r.actor}</td>
                  <td className="small">{r.action}</td>
                  <td className="small muted">{r.detail ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 ? (
        <Pager page={page} pages={pages} onPage={setPage}>
          {count(result.total)} entries · page {count(page)} of {count(pages)}
        </Pager>
      ) : null}
    </div>
  );
}

export function AuditLogDialog({ merchantId, onClose }: { merchantId: number; onClose: () => void }) {
  return (
    <Modal title="Audit log" description="Who did what in your business, newest first. Entries cannot be changed or deleted." onClose={onClose} width={900}>
      <AuditLog merchantId={merchantId} />
    </Modal>
  );
}

function SignInSettings({ merchantId, canEdit, actorName, userId }: { merchantId: number; canEdit: boolean; actorName: string; userId: number }) {
  const toast = useToast();
  const { membership } = useMerchant();
  const saved = useQuery(() => securitySettings(merchantId), [merchantId]);
  const [timeout, setTimeoutMinutes] = useState(saved.session_timeout_minutes);
  const [alerts, setAlerts] = useState(saved.sign_in_alerts);
  const [error, setError] = useState<string | null>(null);
  const dirty = timeout !== saved.session_timeout_minutes || alerts !== saved.sign_in_alerts;
  const save = (event: FormEvent): void => {
    event.preventDefault();
    try {
      updateSecurity(merchantId, { session_timeout_minutes: timeout, sign_in_alerts: alerts }, { userId, name: actorName, membership });
      setError(null);
      toast.show('Security settings saved.');
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <section className="card card-pad stack" style={{ gap: 16 }} aria-labelledby="signin-title">
      <div className="stack" style={{ gap: 4 }}>
        <h2 id="signin-title" className="card-title">
          Sign-in security
        </h2>
        <p className="small muted">These apply to everyone in your business.</p>
      </div>
      <form className="stack" style={{ gap: 16 }} onSubmit={save}>
        <div className="setting-row">
          <span className="stack" style={{ gap: 2 }}>
            <span className="small strong">2-step verification</span>
            <span className="tiny muted">A code by SMS at every sign-in. It cannot be turned off.</span>
          </span>
          <span className="small strong" style={{ color: 'var(--green)' }}>
            Required
          </span>
        </div>
        <Field label="Sign out after" hint="People are signed out when they leave the dashboard idle this long.">
          {(id, describedBy) => (
            <select id={id} className="select" value={timeout} disabled={!canEdit} aria-describedby={describedBy} onChange={(e) => setTimeoutMinutes(Number(e.target.value) as MerchantSettingsRow['session_timeout_minutes'])}>
              {TIMEOUT_CHOICES.map((m) => (
                <option key={m} value={m}>
                  {timeoutLabel(m)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Sign-in alerts" hint="Each person is told when someone signs in to their account.">
          {(id, describedBy) => (
            <select id={id} className="select" value={alerts} disabled={!canEdit} aria-describedby={describedBy} onChange={(e) => setAlerts(e.target.value as MerchantSettingsRow['sign_in_alerts'])}>
              {(Object.keys(ALERT_LABEL) as MerchantSettingsRow['sign_in_alerts'][]).map((k) => (
                <option key={k} value={k}>
                  {ALERT_LABEL[k]}
                </option>
              ))}
            </select>
          )}
        </Field>
        {error ? (
          <div className="notice notice-bad small" role="alert">
            {error}
          </div>
        ) : null}
        {canEdit ? (
          <div className="spread">
            <span className="tiny muted">{saved.updated_by && saved.updated_at ? `Last changed by ${saved.updated_by}, ${dayMonthTime(saved.updated_at)}` : 'Using the NkabomPay defaults'}</span>
            <button type="submit" className="btn btn-primary" disabled={!dirty}>
              Save changes
            </button>
          </div>
        ) : (
          <p className="tiny muted">Only owners change these settings.</p>
        )}
      </form>
    </section>
  );
}

function SessionsCard() {
  const { token, current } = useSession();
  const toast = useToast();
  const now = useNow();
  const userId = current?.user.id ?? 0;
  const sessions = useQuery(() => userSessions(userId, token), [userId, token]);
  const others = sessions.filter((s) => !s.current).length;
  const signOutOthers = (): void => {
    if (!token || !current) return;
    const n = signOutOtherSessions(userId, token, `${current.user.first_name} ${current.user.last_name}`, current.merchant?.id ?? null);
    toast.show(n ? `Signed out ${n} other ${n === 1 ? 'session' : 'sessions'}.` : 'No other sessions were open.');
  };
  return (
    <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="sessions-title">
      <div className="spread card-head">
        <h2 id="sessions-title" className="card-title">
          Where you are signed in
        </h2>
        <button type="button" className="btn btn-sm" onClick={signOutOthers} disabled={others === 0}>
          Sign out other sessions
        </button>
      </div>
      <ul className="list-rows">
        {sessions.map((s) => (
          <li key={s.label} className="list-row">
            <span className="stack" style={{ gap: 2 }}>
              <span className="small strong">{s.current ? 'This browser' : `Session ${s.label}`}</span>
              <span className="tiny muted">
                Signed in {relativeDayTime(s.created_at, now)}
                {s.business ? ` · ${s.business}` : ''}
              </span>
            </span>
            <span className="tiny muted nowrap">Ends {relativeDayTime(s.expires_at, now)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const { token, current } = useSession();
  const toast = useToast();
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!token || !current) return;
    if (form.next !== form.confirm) {
      setError('The two new passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await changePassword(current.user.id, form.current, form.next, token, current.merchant?.id ?? null);
      toast.show('Password changed. Your other sessions were signed out.');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const field = (key: keyof typeof form, label: string, autoComplete: string) => (
    <Field label={label}>
      {(id) => (
        <input
          id={id}
          className="input"
          type="password"
          autoComplete={autoComplete}
          value={form[key]}
          onChange={(e) => {
            setForm((f) => ({ ...f, [key]: e.target.value }));
            setError(null);
          }}
        />
      )}
    </Field>
  );
  return (
    <Modal title="Change your password" description="You stay signed in here. Other sessions are signed out." onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        {field('current', 'Current password', 'current-password')}
        {field('next', 'New password', 'new-password')}
        <PasswordChecklist password={form.next} />
        {field('confirm', 'Type the new password again', 'new-password')}
        {error ? (
          <div className="notice notice-bad small" role="alert">
            {error}
          </div>
        ) : null}
        <p className="tiny muted">In this demo, Reset demo data in the account menu brings back the shared demo password.</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? <Spinner /> : 'Change password'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SecurityTab() {
  const { merchant, membership, user } = useMerchant();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const name = `${user.first_name} ${user.last_name}`;
  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="settings-pair">
        <SignInSettings merchantId={merchant.id} canEdit={membership?.role === 'owner'} actorName={name} userId={user.id} />
        <div className="stack" style={{ gap: 20 }}>
          <section className="card card-pad stack" style={{ gap: 12 }} aria-labelledby="password-title">
            <h2 id="password-title" className="card-title">
              Your password
            </h2>
            <p className="small muted">Use at least 12 characters with upper and lower case letters, a number and a symbol. NkabomPay staff will never ask for it.</p>
            <div>
              <button type="button" className="btn" onClick={() => setPasswordOpen(true)}>
                Change password
              </button>
            </div>
          </section>
          <SessionsCard />
        </div>
      </div>
      {seesBusinessRecords(membership?.role) ? (
        <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="audit-title">
          <div className="card-head stack" style={{ gap: 4 }}>
            <h2 id="audit-title" className="card-title">
              Audit log
            </h2>
            <p className="small muted">Who did what in your business, newest first. Entries cannot be changed or deleted.</p>
          </div>
          <AuditLog merchantId={merchant.id} />
        </section>
      ) : null}
      {passwordOpen ? <PasswordDialog onClose={() => setPasswordOpen(false)} /> : null}
    </div>
  );
}
