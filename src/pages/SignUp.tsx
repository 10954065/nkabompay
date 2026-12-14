import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { AuthFrame, CodeInput } from '../components/AuthFrame';
import { Icon } from '../components/Icon';
import { Field, Spinner, errorMessage, useToast } from '../components/ui';
import { passwordRules, passwordStrength, resendCode, signUp, validateSignUp, verifyEmail } from '../services/auth';
import type { SignUpInput } from '../services/auth';
import { INDUSTRIES, REGIONS } from '../services/onboarding';
import { useSession } from '../hooks/useSession';

const STEPS = [
  ['Create your login', 'Your name, work email and a password. About 2 minutes.'],
  ['Confirm your email', 'Enter the 6-digit code we send you.'],
  ['Set up your business', 'Business details, owners, outlets and where your money is settled.'],
  ['Partner checks, then go live', 'Our licensed PSP partner checks your business. Most merchants are live within 5 working days.'],
] as const;

const DOCS = [
  'Ghana Card for each owner and director',
  'Business registration certificate',
  'Tax Identification Number (TIN)',
  'A bank account or MoMo merchant wallet in the business name',
];

const KINDS = {
  company: { title: 'Registered company', desc: 'Limited company or partnership', label: 'Registered business name', help: 'Exactly as it appears on your certificate of incorporation.' },
  sole_proprietor: { title: 'Sole proprietor', desc: 'A business name registered to one person', label: 'Business name', help: 'The trading name on your business name registration.' },
} as const;

const STRENGTH_COLOR = ['#B42318', '#B7791F', '#5FB38E', '#0B6E4F'];

function SignUpAside({ active }: { active: number }) {
  return (
    <div className="stack" style={{ gap: 28, maxWidth: 460 }}>
      <div className="stack" style={{ gap: 14 }}>
        <h1 style={{ fontSize: 34 }}>Open a merchant account for your business.</h1>
        <p style={{ fontSize: 15, lineHeight: 1.6, color: 'var(--side-text)' }}>
          Create your login now, then set up your business in one sitting or over a few visits. Your progress is saved.
        </p>
      </div>
      <div className="stack" style={{ gap: 12 }}>
        <span className="tiny strong" style={{ textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--side-label)' }}>
          How it works
        </span>
        <ol className="steps">
          {STEPS.map(([title, desc], i) => {
            const done = i < active;
            const current = i === active;
            return (
              <li key={title} className="step" style={{ padding: '8px 0' }}>
                <span
                  className="step-dot"
                  style={{
                    background: done ? 'var(--green-light)' : 'transparent',
                    borderColor: done ? 'var(--green-light)' : current ? 'var(--green-light)' : '#3C6A5B',
                    color: done ? 'var(--forest)' : current ? '#fff' : 'var(--side-muted)',
                  }}
                >
                  {done ? <Icon name="check" size={14} strokeWidth={2.4} /> : i + 1}
                </span>
                <span className="stack" style={{ gap: 2 }}>
                  <span style={{ color: done || current ? '#fff' : 'var(--side-text)', fontWeight: current ? 600 : 500 }}>{title}</span>
                  <span className="small" style={{ color: 'var(--side-muted)' }}>
                    {desc}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="side-note stack" style={{ gap: 8 }}>
        <span className="small strong" style={{ color: '#fff' }}>
          Have these ready for setup
        </span>
        {DOCS.map((d) => (
          <span key={d} className="row small" style={{ gap: 8, alignItems: 'flex-start' }}>
            <span style={{ color: 'var(--green-light)' }}>
              <Icon name="file" size={16} />
            </span>
            {d}
          </span>
        ))}
      </div>
    </div>
  );
}

const EMPTY: SignUpInput = {
  businessType: 'company',
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  businessName: '',
  industry: INDUSTRIES[0],
  region: REGIONS[0],
  password: '',
  acceptedTerms: false,
};

export function SignUp() {
  const { current, begin } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [form, setForm] = useState<SignUpInput>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ userId: number; sentTo: string } | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');

  if (current && !pending) return <Navigate to="/" replace />;

  const set = <K extends keyof SignUpInput>(key: K, value: SignUpInput[K]): void => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: '' }));
  };
  const kind = KINDS[form.businessType];
  const rules = passwordRules(form.password);
  const strength = passwordStrength(form.password);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const found = validateSignUp(form);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await signUp(form);
      setPending({ userId: result.userId, sentTo: result.sentTo });
      window.scrollTo({ top: 0 });
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const verify = (event: FormEvent): void => {
    event.preventDefault();
    if (!pending) return;
    if (code.length !== 6) {
      setCodeError('Enter all 6 digits of the code.');
      return;
    }
    try {
      const session = verifyEmail(pending.userId, code);
      begin(session, true);
      navigate('/onboarding', { replace: true });
    } catch (e) {
      setCodeError(errorMessage(e));
    }
  };

  if (pending) {
    return (
      <AuthFrame aside={<SignUpAside active={1} />}>
        <form className="auth-form" onSubmit={verify} noValidate>
          <span className="tile-icon" style={{ width: 48, height: 48, background: 'var(--ok-bg)', color: 'var(--green)' }}>
            <Icon name="mail" size={22} />
          </span>
          <div className="stack">
            <h2>Check your email</h2>
            <p className="muted">
              We sent a 6-digit code to <b style={{ color: 'var(--ink)' }}>{pending.sentTo}</b>. Enter it below to confirm the address is yours. The code expires in 10 minutes.
            </p>
          </div>
          <Field label="Verification code" error={codeError}>
            {(id, describedBy) => <CodeInput id={id} describedBy={describedBy} value={code} onChange={setCode} />}
          </Field>
          <button type="submit" className="btn btn-primary btn-lg btn-block">
            Verify and continue
          </button>
          <div className="spread small">
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                resendCode(pending.userId, 'verify_email');
                toast.show('A new code is on its way. Check the demo inbox.');
              }}
            >
              Send a new code
            </button>
          </div>
          <div className="notice notice-info" style={{ alignItems: 'flex-start', justifyContent: 'flex-start', flexWrap: 'nowrap' }}>
            <Icon name="inbox" />
            <span className="small">This is a demo, so the email is not really sent. Open the demo inbox at the bottom right to read your code.</span>
          </div>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame aside={<SignUpAside active={0} />}>
      <form className="auth-form" style={{ maxWidth: 460 }} onSubmit={submit} noValidate>
        <div className="stack">
          <h2>Create your merchant account</h2>
          <p className="muted">Use your work email. It is how you sign in, and where we send settlement reports.</p>
        </div>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack">
          <legend className="small strong" style={{ marginBottom: 8 }}>
            What kind of business is it?
          </legend>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
            {(Object.keys(KINDS) as (keyof typeof KINDS)[]).map((k) => (
              <button key={k} type="button" className="choice" aria-pressed={form.businessType === k} onClick={() => set('businessType', k)}>
                <span className="stack" style={{ gap: 2 }}>
                  <span className="strong">{KINDS[k].title}</span>
                  <span className="small muted">{KINDS[k].desc}</span>
                </span>
              </button>
            ))}
          </div>
        </fieldset>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <Field label="First name" error={errors.firstName}>
            {(id, d) => <input id={id} aria-describedby={d} aria-invalid={Boolean(errors.firstName)} className="input" autoComplete="given-name" value={form.firstName} onChange={(e) => set('firstName', e.target.value)} />}
          </Field>
          <Field label="Last name" error={errors.lastName}>
            {(id, d) => <input id={id} aria-describedby={d} aria-invalid={Boolean(errors.lastName)} className="input" autoComplete="family-name" value={form.lastName} onChange={(e) => set('lastName', e.target.value)} />}
          </Field>
        </div>
        <Field label="Work email" error={errors.email}>
          {(id, d) => <input id={id} aria-describedby={d} aria-invalid={Boolean(errors.email)} className="input" type="email" autoComplete="email" value={form.email} onChange={(e) => set('email', e.target.value)} />}
        </Field>
        <Field label="Mobile number" error={errors.phone} hint="We send sign-in codes to this number by SMS.">
          {(id, d) => (
            <div className="input-group">
              <span className="input-addon">GH +233</span>
              <input id={id} aria-describedby={d} aria-invalid={Boolean(errors.phone)} className="input" type="tel" autoComplete="tel-national" placeholder="24 412 7781" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
            </div>
          )}
        </Field>
        <Field label={kind.label} error={errors.businessName} hint={kind.help}>
          {(id, d) => <input id={id} aria-describedby={d} aria-invalid={Boolean(errors.businessName)} className="input" autoComplete="organization" value={form.businessName} onChange={(e) => set('businessName', e.target.value)} />}
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <Field label="Industry" error={errors.industry}>
            {(id) => (
              <select id={id} className="select" style={{ height: 44 }} value={form.industry} onChange={(e) => set('industry', e.target.value)}>
                {INDUSTRIES.map((i) => (
                  <option key={i}>{i}</option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Region" error={errors.region}>
            {(id) => (
              <select id={id} className="select" style={{ height: 44 }} value={form.region} onChange={(e) => set('region', e.target.value)}>
                {REGIONS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Create a password" error={errors.password}>
          {(id, d) => (
            <div className="stack" style={{ gap: 8 }}>
              <div style={{ position: 'relative' }}>
                <input
                  id={id}
                  aria-describedby={d}
                  aria-invalid={Boolean(errors.password)}
                  className="input"
                  style={{ paddingRight: 64 }}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={form.password}
                  onChange={(e) => set('password', e.target.value)}
                />
                <button type="button" className="link-btn small" style={{ position: 'absolute', right: 12, top: 12 }} aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((v) => !v)}>
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              <div className="strength" aria-hidden="true">
                {[0, 1, 2, 3].map((i) => (
                  <span key={i} style={{ background: form.password && i < strength.score ? STRENGTH_COLOR[strength.score - 1] : undefined }} />
                ))}
              </div>
              <div className="spread tiny muted" style={{ fontWeight: 400 }}>
                <span>Password strength</span>
                <span className="strong" style={{ color: 'var(--ink)' }}>
                  {form.password ? strength.label : 'Not set'}
                </span>
              </div>
              <ul className="rules">
                {rules.map((r) => (
                  <li key={r.label} className={r.met ? 'met' : ''}>
                    <Icon name={r.met ? 'check' : 'info'} size={14} strokeWidth={2.2} />
                    {r.label}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Field>
        <div className="stack">
          <label className="check">
            <input type="checkbox" checked={form.acceptedTerms} onChange={(e) => set('acceptedTerms', e.target.checked)} />
            <span>I agree to the Merchant Terms and Privacy Notice, and I am allowed to open an account for this business.</span>
          </label>
          {errors.terms ? <span className="field-error">{errors.terms}</span> : null}
        </div>
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {busy ? <Spinner /> : 'Create account'}
        </button>
        <div className="notice notice-info" style={{ alignItems: 'flex-start', justifyContent: 'flex-start', flexWrap: 'nowrap' }}>
          <span style={{ color: 'var(--green)' }}>
            <Icon name="shield" />
          </span>
          <span className="small">Live payments switch on once our licensed PSP partner has checked your business. We keep you updated by email and SMS at every step.</span>
        </div>
        <p className="muted" style={{ textAlign: 'center' }}>
          Already have an account?{' '}
          <Link to="/signin" className="strong">
            Sign in
          </Link>
        </p>
      </form>
    </AuthFrame>
  );
}
