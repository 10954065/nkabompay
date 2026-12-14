import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Icon, Logo } from './Icon';

export const LEGAL_LINE =
  'NkabomPay Financial Services Ltd. provides merchant reporting and support software. Payment processing and settlement are provided by licensed partners regulated by the Bank of Ghana.';

/** Two-panel layout for sign in and sign up: brand panel left, form right. */
export function AuthFrame({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="auth">
      <aside className="auth-aside">
        <div className="row" style={{ gap: 10 }}>
          <Logo size={32} />
          <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.02em' }}>NkabomPay</span>
        </div>
        {aside ?? <DefaultAside />}
        <p className="tiny" style={{ lineHeight: 1.6, color: 'var(--side-muted)', maxWidth: 460 }}>
          {LEGAL_LINE}
        </p>
      </aside>
      <main className="auth-main">{children}</main>
    </div>
  );
}

function DefaultAside() {
  const points = ['Mobile money, card and bank transfers in one view', 'Settlement reports your accountant can reconcile', 'Clear support routing to NkabomPay or our partners'];
  return (
    <div className="stack" style={{ gap: 20, maxWidth: 460 }}>
      <h1>Confidence in every connection.</h1>
      <p style={{ fontSize: 16, lineHeight: 1.6, color: 'var(--side-text)' }}>
        See every payment your business receives, know when it will settle, and get help from the right party when something needs attention.
      </p>
      <ul className="ticks">
        {points.map((p) => (
          <li key={p}>
            <span style={{ color: 'var(--green-light)' }}>
              <Icon name="check" strokeWidth={2.2} />
            </span>
            {p}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Dispatched by the demo inbox so a visitor can enter a code with one click. */
export const DEMO_CODE_EVENT = 'nkabompay:use-code';

type CodeInputProps = {
  id: string;
  describedBy?: string;
  value: string;
  onChange: (value: string) => void;
};

const onlyDigits = (raw: string): string => raw.replace(/\D/g, '').slice(0, 6);

/** A single six-digit code field that accepts pasted codes and codes sent from the demo inbox. */
export function CodeInput({ id, describedBy, value, onChange }: CodeInputProps) {
  useEffect(() => {
    const fill = (event: Event): void => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') onChange(onlyDigits(event.detail));
    };
    window.addEventListener(DEMO_CODE_EVENT, fill);
    return () => window.removeEventListener(DEMO_CODE_EVENT, fill);
  }, [onChange]);
  return (
    <input
      id={id}
      aria-describedby={describedBy}
      className="input code-input"
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="000000"
      value={value}
      onChange={(e) => onChange(onlyDigits(e.target.value))}
      autoFocus
    />
  );
}
