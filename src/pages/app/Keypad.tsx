import { useEffect, useRef } from 'react';
import { MAX_PAYMENT } from '../../services/checkout';

/** Amount entry for the counter screens: the till types pesewas, the way a card machine does. */

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0', 'back'] as const;
export type Key = (typeof KEYS)[number];

const digits = new Intl.NumberFormat('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "86.00", "1,450.00": the amount without the currency sign. */
export function amountDigits(pesewas: number): string {
  return digits.format(pesewas / 100);
}

/** The amount after one key press. Keys that would go past the largest payment are ignored. */
export function pressKey(amount: number, key: Key): number {
  if (key === 'back') return Math.floor(amount / 10);
  const next = key === '00' ? amount * 100 : amount * 10 + Number(key);
  return next > MAX_PAYMENT ? amount : next;
}

function fromKeyboard(event: KeyboardEvent): Key | null {
  if (event.key === 'Backspace') return 'back';
  return /^\d$/.test(event.key) ? (event.key as Key) : null;
}

/** Digits on screen, and from a keyboard when one is attached and no text field has focus. */
export function Keypad({ amount, onChange }: { amount: number; onChange: (next: number) => void }) {
  const latest = useRef({ amount, onChange });
  useEffect(() => {
    latest.current = { amount, onChange };
  }, [amount, onChange]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [role="dialog"]') || event.metaKey || event.ctrlKey || event.altKey) return;
      const key = fromKeyboard(event);
      if (!key) return;
      event.preventDefault();
      latest.current.onChange(pressKey(latest.current.amount, key));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="app-keypad">
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          className="app-key"
          aria-label={key === 'back' ? 'Delete last digit' : key}
          onClick={() => onChange(pressKey(amount, key))}
        >
          {key === 'back' ? '⌫' : key}
        </button>
      ))}
    </div>
  );
}

export function AmountDisplay({ amount, label = 'Amount to charge' }: { amount: number; label?: string }) {
  return (
    <div className="app-amount-block">
      <span className="app-amount-label">{label}</span>
      <span className="app-amount" aria-live="polite">
        <span className="app-amount-currency">GH₵</span>
        <span className={`app-amount-value num${amount === 0 ? ' empty' : ''}`}>{amountDigits(amount)}</span>
      </span>
    </div>
  );
}
