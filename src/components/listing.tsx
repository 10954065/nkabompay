import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { count } from '../lib/money';

/** Shared pieces for list pages: status tabs, the pager and a live clock. */

const TICK_MS = 30_000;

/** The current time, refreshed every 30 seconds so date ranges stay current. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type PillTab<T extends string> = { value: T; label: string; count?: number; hint?: string };

type PillTabsProps<T extends string> = {
  label: string;
  tabs: readonly PillTab<T>[];
  value: T;
  onChange: (value: T) => void;
};

/** A row of rounded filter tabs with optional counts, as in the Transactions and Customers designs. */
export function PillTabs<T extends string>({ label, tabs, value, onChange }: PillTabsProps<T>) {
  return (
    <div role="tablist" aria-label={label} className="pill-tabs">
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={tab.value === value}
          className="pill-tab"
          title={tab.hint}
          onClick={() => onChange(tab.value)}
        >
          {tab.label}
          {tab.count === undefined ? null : <span className="pill-count">{count(tab.count)}</span>}
        </button>
      ))}
    </div>
  );
}

type PagerProps = {
  page: number;
  pages: number;
  onPage: (page: number) => void;
  children?: ReactNode;
};

/** "Page 2 of 14" with Previous and Next. */
export function Pager({ page, pages, onPage, children }: PagerProps) {
  return (
    <nav className="pager" aria-label="Pages">
      <span>{children ?? `Page ${count(page)} of ${count(pages)}`}</span>
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </button>
        <button type="button" className="btn btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </button>
      </div>
    </nav>
  );
}

/** A label above a compact control, as used in filter bars. */
export function FilterField({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`filter-field${wide ? ' filter-wide' : ''}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}
