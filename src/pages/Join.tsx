import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AuthFrame } from '../components/AuthFrame';
import { PasswordChecklist } from '../components/PasswordChecklist';
import { Field, Spinner, errorMessage } from '../components/ui';
import { useQuery } from '../hooks/useDb';
import { useSession } from '../hooks/useSession';
import { longDate } from '../lib/dates';
import { acceptInvitation, invitationFor, joinErrors } from '../services/team';
import type { Invitation, JoinInput } from '../services/team';

function SignedInNotice({ invitation, name, onSignOut }: { invitation: Invitation; name: string; onSignOut: () => void }) {
  return (
    <div className="notice notice-info" role="status" style={{ display: 'block' }}>
      <p className="small">
        You are signed in as {name}. Sign out first to accept this invitation for <span className="strong">{invitation.email}</span>.
      </p>
      <button type="button" className="btn btn-sm" style={{ marginTop: 10 }} onClick={onSignOut}>
        Sign out and continue
      </button>
    </div>
  );
}

function JoinForm({ token, invitation }: { token: string; invitation: Invitation }) {
  const navigate = useNavigate();
  const [first, ...rest] = invitation.displayName.split(' ');
  const [form, setForm] = useState<JoinInput>({ firstName: first ?? '', lastName: rest.join(' '), phone: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (key: keyof JoinInput, value: string): void => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors(({ [key]: _cleared, ...rest }) => rest);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const found = joinErrors(form, invitation.hasAccount);
    setErrors(found);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const { email } = await acceptInvitation(token, form);
      navigate('/signin', { replace: true, state: { email, joined: invitation.businessName } });
    } catch (e) {
      setErrors({ password: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const input = (key: 'firstName' | 'lastName' | 'phone', label: string, extra: { autoComplete: string; type?: string; hint?: string; placeholder?: string }) => (
    <Field label={label} error={errors[key]} hint={extra.hint}>
      {(id, describedBy) => (
        <input
          id={id}
          className="input"
          type={extra.type ?? 'text'}
          autoComplete={extra.autoComplete}
          placeholder={extra.placeholder}
          value={form[key]}
          aria-describedby={describedBy}
          aria-invalid={Boolean(errors[key])}
          onChange={(e) => set(key, e.target.value)}
        />
      )}
    </Field>
  );

  return (
    <form className="stack" style={{ gap: 20 }} onSubmit={submit} noValidate>
      {invitation.hasAccount ? null : (
        <>
          <div className="form-pair">
            {input('firstName', 'First name', { autoComplete: 'given-name' })}
            {input('lastName', 'Last name', { autoComplete: 'family-name' })}
          </div>
          {input('phone', 'Mobile number', { autoComplete: 'tel', type: 'tel', placeholder: '024 412 7781', hint: 'We send your sign-in codes here by SMS.' })}
        </>
      )}
      <Field label={invitation.hasAccount ? 'Your NkabomPay password' : 'Create a password'} error={errors.password}>
        {(id, describedBy) => (
          <div className="stack" style={{ gap: 10 }}>
            <input
              id={id}
              className="input"
              type="password"
              autoComplete={invitation.hasAccount ? 'current-password' : 'new-password'}
              value={form.password}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.password)}
              onChange={(e) => set('password', e.target.value)}
            />
            {invitation.hasAccount ? null : <PasswordChecklist password={form.password} />}
          </div>
        )}
      </Field>
      <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
        {busy ? <Spinner /> : invitation.hasAccount ? 'Accept invitation' : 'Accept and create my login'}
      </button>
      <p className="tiny muted">You will sign in next with your email, password and a code sent to your phone. 2-step verification is required for everyone.</p>
    </form>
  );
}

/** Accepting a team invitation from the link in the email. */
export function Join() {
  const { token = '' } = useParams();
  const { current, end } = useSession();
  const invitation = useQuery(() => invitationFor(token), [token]);

  if ('problem' in invitation) {
    return (
      <AuthFrame>
        <div className="auth-form">
          <div className="stack">
            <h2>This invitation cannot be used</h2>
            <p className="muted">{invitation.problem}</p>
          </div>
          <Link to="/signin" className="btn btn-lg btn-block">
            Go to sign in
          </Link>
        </div>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <div className="auth-form">
        <div className="stack">
          <h2>Join {invitation.businessName}</h2>
          <p className="muted">
            {invitation.invitedBy ?? 'An owner'} invited you as <span className="strong">{invitation.roleName}</span>. You will sign in with{' '}
            <span className="strong">{invitation.email}</span>.
          </p>
          <p className="tiny muted">This invitation works until {longDate(invitation.expiresAt)}.</p>
        </div>
        {current ? (
          <SignedInNotice invitation={invitation} name={`${current.user.first_name} ${current.user.last_name}`} onSignOut={end} />
        ) : (
          <JoinForm token={token} invitation={invitation} />
        )}
      </div>
    </AuthFrame>
  );
}
