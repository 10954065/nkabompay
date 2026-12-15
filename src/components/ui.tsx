import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { TxnStatus } from '../db/types';
import { Icon } from './Icon';

export type Tone = 'success' | 'pending' | 'failed' | 'neutral';

export function Badge({ tone, children, plain = false }: { tone: Tone; children: ReactNode; plain?: boolean }) {
  return <span className={`badge badge-${tone}${plain ? ' badge-plain' : ''}`}>{children}</span>;
}

const TXN_TONE: Record<TxnStatus, Tone> = { successful: 'success', pending: 'pending', failed: 'failed', reversed: 'neutral' };
const TXN_LABEL: Record<TxnStatus, string> = { successful: 'Successful', pending: 'Pending', failed: 'Failed', reversed: 'Reversed' };

export function TxnBadge({ status }: { status: TxnStatus }) {
  return <Badge tone={TXN_TONE[status]}>{TXN_LABEL[status]}</Badge>;
}

type FieldProps = {
  label: ReactNode;
  error?: string;
  hint?: ReactNode;
  children: (id: string, describedBy: string | undefined) => ReactNode;
  aside?: ReactNode;
};

/** A labelled form control with an optional hint and error message. */
export function Field({ label, error, hint, children, aside }: FieldProps) {
  const id = useId();
  const messageId = `${id}-msg`;
  return (
    <div className="field">
      <div className="spread">
        <label htmlFor={id}>{label}</label>
        {aside}
      </div>
      {children(id, error || hint ? messageId : undefined)}
      {error ? (
        <span id={messageId} className="field-error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span id={messageId} className="field-hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function Spinner({ dark = false }: { dark?: boolean }) {
  return <span className={`spinner${dark ? ' spinner-dark' : ''}`} role="status" aria-label="Loading" />;
}

type ModalProps = {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  width?: number;
};

export function Modal({ title, description, onClose, children, width }: ModalProps) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  // Callers often pass a new onClose on every render; keep the latest one without
  // re-running the focus effect, which would pull focus away from the field being typed in.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    first?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, []);
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panel} style={width ? { maxWidth: width } : undefined}>
        <div className="dialog-head">
          <div className="stack">
            <h2 id={titleId} className="card-title" style={{ fontSize: 18 }}>
              {title}
            </h2>
            {description ? <p className="small muted">{description}</p> : null}
          </div>
          <button type="button" className="btn btn-ghost icon-btn" aria-label="Close" data-close onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/* Toasts */

type ToastItem = { id: number; message: string; tone: 'info' | 'error' };
type ToastApi = { show: (message: string, tone?: 'info' | 'error') => void };

const ToastContext = createContext<ToastApi>({ show: () => undefined });
const TOAST_MS = 4200;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const show = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    const id = next.current++;
    setItems((list) => [...list.slice(-2), { id, message, tone }]);
    setTimeout(() => setItems((list) => list.filter((t) => t.id !== id)), TOAST_MS);
  }, []);
  return (
    <ToastContext.Provider value={{ show }}>
      {children}
      {createPortal(
        <div className="toasts" aria-live="polite">
          {items.map((t) => (
            <div key={t.id} className={`toast${t.tone === 'error' ? ' toast-error' : ''}`} role={t.tone === 'error' ? 'alert' : 'status'}>
              <Icon name={t.tone === 'error' ? 'alert' : 'check'} />
              {t.message}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

/** The message to show a person for any thrown value. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Please try again.';
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="strong" style={{ color: 'var(--ink)' }}>
        {title}
      </span>
      {children}
    </div>
  );
}

export function initials(name: string): string {
  const parts = name.replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
