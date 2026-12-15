import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { AuthFrame, CodeInput } from '../components/AuthFrame';
import { Icon } from '../components/Icon';
import { Field, Modal, Spinner, errorMessage, useToast } from '../components/ui';
import { get } from '../db/core';
import { DEMO_ACCOUNTS } from '../db/seed/accounts';
import { DEMO_PASSWORD, completeSignIn, resendCode, startSignIn, verifyEmail } from '../services/auth';
import { SIGNED_OUT_KEY } from '../hooks/useIdleSignOut';
import { useSession } from '../hooks/useSession';

type Step = { kind: 'password' } | { kind: 'code' | 'verify_email'; userId: number; sentTo: string };
const RESEND_SECONDS = 30;

const LANDING: Record<string, string> = { developer: '/developers', outlet_manager: '/app' };

/** Where each kind of person starts: staff in operations, developers on the Developers page, outlet managers in the mobile app. */
function landingFor(userId: number): string {
  const user = get<{ kind: string }>('SELECT kind FROM users WHERE id = ?', [userId]);
  if (user?.kind === 'staff') return '/ops';
  const role = get<{ role: string }>("SELECT role FROM memberships WHERE user_id = ? AND status = 'active' ORDER BY id LIMIT 1", [userId]);
  return (role && LANDING[role.role]) ?? '/';
}

function useCountdown(seconds: number, key: unknown): number {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    setLeft(seconds);
    const timer = setInterval(() => setLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(timer);
  }, [seconds, key]);
  return left;
}

/** Why the person is here: signed out after being idle, or just joined a team. Read once. */
function arrivalNotice(state: { joined?: string } | null): string | null {
  if (state?.joined) return `You have joined ${state.joined}. Sign in with your new password to continue.`;
  const idle = sessionStorage.getItem(SIGNED_OUT_KEY);
  if (!idle) return null;
  sessionStorage.removeItem(SIGNED_OUT_KEY);
  return `You were signed out after ${Number(idle) >= 60 ? `${Number(idle) / 60} ${Number(idle) === 60 ? 'hour' : 'hours'}` : `${idle} minutes`} without activity, to keep your business safe.`;
}

export function SignIn() {
  const { current, begin } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const arrival = location.state as { from?: string; email?: string; joined?: string } | null;
  const [notice] = useState(() => arrivalNotice(arrival));
  const [email, setEmail] = useState(arrival?.email ?? '');
  const [password, setPassword] = useState('');
  const [keep, setKeep] = useState(true);
  const [code, setCode] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resends, setResends] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const left = useCountdown(RESEND_SECONDS, `${step.kind}-${resends}`);

  const from = (location.state as { from?: string } | null)?.from;
  if (current && step.kind === 'password') {
    return <Navigate to={current.user.kind === 'staff' ? '/ops' : from ?? '/'} replace />;
  }

  const submitPassword = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Enter your email address and password.');
      return;
    }
    setBusy(true);
    try {
      const next = await startSignIn(email, password);
      setCode('');
      setStep(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = (event: FormEvent): void => {
    event.preventDefault();
    if (step.kind === 'password') return;
    setError('');
    if (code.length !== 6) {
      setError('Enter all 6 digits of the code.');
      return;
    }
    try {
      const session = step.kind === 'code' ? completeSignIn(step.userId, code, keep) : verifyEmail(step.userId, code);
      begin(session, keep);
      navigate(from ?? landingFor(session.user_id), { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const resend = (): void => {
    if (step.kind === 'password') return;
    resendCode(step.userId, step.kind === 'code' ? 'sign_in' : 'verify_email');
    setResends((n) => n + 1);
    toast.show('A new code is on its way. Check the demo inbox.');
  };

  const fillDemo = (address: string): void => {
    setEmail(address);
    setPassword(DEMO_PASSWORD);
    setError('');
  };

  if (step.kind !== 'password') {
    const bySms = step.kind === 'code';
    return (
      <AuthFrame>
        <form className="auth-form" onSubmit={submitCode} noValidate>
          <button type="button" className="link-btn row" style={{ gap: 6 }} onClick={() => setStep({ kind: 'password' })}>
            <Icon name="arrowLeft" size={16} />
            Back
          </button>
          <span className="tile-icon" style={{ width: 48, height: 48, background: 'var(--ok-bg)', color: 'var(--green)' }}>
            <Icon name={bySms ? 'phone' : 'mail'} size={22} />
          </span>
          <div className="stack">
            <h2>{bySms ? 'Enter your sign-in code' : 'Confirm your email first'}</h2>
            <p className="muted">
              We sent a 6-digit code {bySms ? 'by SMS to ' : 'to '}
              <b style={{ color: 'var(--ink)' }}>{step.sentTo}</b>. It expires in 10 minutes.
            </p>
          </div>
          <Field label="Verification code" error={error}>
            {(id, describedBy) => <CodeInput id={id} describedBy={describedBy} value={code} onChange={setCode} />}
          </Field>
          <button type="submit" className="btn btn-primary btn-lg btn-block">
            Verify and continue
          </button>
          <div className="spread small">
            {left > 0 ? (
              <span className="muted">
                Didn't get it? Resend in <b>0:{String(left).padStart(2, '0')}</b>
              </span>
            ) : (
              <button type="button" className="link-btn" onClick={resend}>
                Send a new code
              </button>
            )}
          </div>
          <div className="notice notice-info" style={{ alignItems: 'flex-start', justifyContent: 'flex-start', flexWrap: 'nowrap' }}>
            <Icon name="inbox" />
            <span className="small">This is a demo, so codes are not really sent. Open the demo inbox at the bottom right of the screen to read it.</span>
          </div>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <form className="auth-form" onSubmit={submitPassword} noValidate>
        <div className="stack">
          <h2>Sign in to your dashboard</h2>
          <p className="muted">Use the email your business registered with.</p>
        </div>
        {error ? (
          <div className="notice notice-bad" role="alert">
            {error}
          </div>
        ) : notice ? (
          <div className="notice notice-info" role="status">
            {notice}
          </div>
        ) : null}
        <Field label="Email address">
          {(id) => <input id={id} className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field
          label="Password"
          aside={
            <button type="button" className="link-btn small" style={{ fontWeight: 500 }} onClick={() => setHelpOpen(true)}>
              Forgot password?
            </button>
          }
        >
          {(id) => <input id={id} className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <label className="check">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          Keep me signed in on this device for 12 hours
        </label>
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {busy ? <Spinner /> : 'Continue'}
        </button>
        <div className="notice notice-info" style={{ alignItems: 'flex-start', justifyContent: 'flex-start', flexWrap: 'nowrap' }}>
          <span style={{ color: 'var(--green)' }}>
            <Icon name="lock" />
          </span>
          <span className="small">Next, we'll ask for the 6-digit code we send to your phone by SMS. NkabomPay staff will never ask for your password or code.</span>
        </div>
        <div className="demo-panel">
          <span className="small strong">Demo accounts</span>
          <span className="tiny muted">
            Password for all: <span className="mono">{DEMO_PASSWORD}</span>
          </span>
          {DEMO_ACCOUNTS.map((a) => (
            <button key={a.email} type="button" className="demo-account" onClick={() => fillDemo(a.email)}>
              <span className="stack" style={{ gap: 0, minWidth: 0 }}>
                <span className="small strong">
                  {a.name} · {a.role}
                </span>
                <span className="tiny muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {a.email}
                </span>
              </span>
              <span className="tiny muted">{a.lands}</span>
            </button>
          ))}
        </div>
        <p className="muted" style={{ textAlign: 'center' }}>
          New business?{' '}
          <Link to="/signup" className="strong">
            Create a merchant account
          </Link>
        </p>
      </form>
      {helpOpen ? (
        <Modal title="Reset your password" onClose={() => setHelpOpen(false)}>
          <p className="muted">
            For your security, password resets are confirmed by the business owner or by NkabomPay support. In this demo, sign in with one of the demo accounts
            instead, or create a new merchant account.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => setHelpOpen(false)}>
            Got it
          </button>
        </Modal>
      ) : null}
    </AuthFrame>
  );
}
