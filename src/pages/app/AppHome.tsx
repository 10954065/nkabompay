import { useState } from 'react';
import { Link } from 'react-router';
import { Icon } from '../../components/Icon';
import type { IconName } from '../../components/Icon';
import { useNow } from '../../components/listing';
import { get, scalar } from '../../db/core';
import { useQuery } from '../../hooks/useDb';
import { DAYS_LONG, greeting, weekdayDayMonth } from '../../lib/dates';
import { cedis, count, percent } from '../../lib/money';
import { upcomingPayout } from '../../services/metrics';
import { appOutlet, appPayments, appToday } from '../../services/mobileApp';
import { allowed } from '../../services/permissions';
import { AccountSheet, AppScreen, PaymentRow, useAppActor } from './AppShell';

type Action = { to: string; label: string; icon: IconName };

function changeText(change: number | null, at: Date): string | null {
  if (change === null) return null;
  return `${change >= 0 ? '+' : '−'}${percent(Math.abs(change))} vs last ${DAYS_LONG[at.getUTCDay()]}`;
}

export function AppHome() {
  const { actor, merchant, membership, user, mode } = useAppActor();
  const at = useNow();
  const [account, setAccount] = useState(false);
  const outletId = appOutlet(actor, mode);
  const canView = allowed(membership, 'view_transactions', mode);
  const canSettle = mode === 'live' && allowed(membership, 'view_settlements', mode);
  const today = useQuery(() => (canView ? appToday(merchant.id, mode, outletId, at) : null), [merchant.id, mode, outletId, at, canView]);
  const recent = useQuery(() => (canView ? appPayments(merchant.id, mode, outletId, { status: 'all', q: '' }, 5).rows : []), [merchant.id, mode, outletId, canView]);
  const payout = useQuery(() => (canSettle ? upcomingPayout(merchant.id) : null), [merchant.id, canSettle]);
  const outletName = useQuery(() => (outletId === null ? null : (get<{ name: string }>('SELECT name FROM outlets WHERE id = ?', [outletId])?.name ?? null)), [outletId]);
  const unread = useQuery(() => scalar<number>("SELECT COUNT(*) FROM notifications WHERE merchant_id = ? AND audience = 'merchant' AND read_at IS NULL", [merchant.id], 0), [merchant.id]);

  const canTake = allowed(membership, 'take_payments', mode);
  const actions: Action[] = [];
  if (canTake) actions.push({ to: '/app/receive', label: 'Receive', icon: 'qr' });
  if (allowed(membership, 'create_links', mode)) actions.push({ to: '/app/links', label: 'Share link', icon: 'link' });
  if (canView) actions.push({ to: '/app/reports', label: 'Reports', icon: 'reports' });
  const change = today ? changeText(today.change, at) : null;

  return (
    <AppScreen tabs>
      <header className="app-hero">
        <div className="spread" style={{ alignItems: 'center' }}>
          <button type="button" className="app-who" onClick={() => setAccount(true)} aria-label="Account and data mode">
            <span className="app-who-business">
              {merchant.trading_name} · {outletName ?? 'All outlets'}
            </span>
            <span className="app-who-name">
              {greeting(at)}, {user.first_name}
            </span>
          </button>
          <Link to="/app/notifications" className="app-round" aria-label={`Notifications, ${unread} unread`}>
            <Icon name="bell" size={18} />
            {unread ? <span className="app-round-dot" /> : null}
          </Link>
        </div>
        {today ? (
          <div className="app-collected">
            <span className="app-collected-label">Collected today</span>
            <span className="app-collected-amount num">{cedis(today.collected)}</span>
            <span className="app-collected-meta">{[change, `${count(today.payments)} ${today.payments === 1 ? 'payment' : 'payments'}`].filter(Boolean).join(' · ')}</span>
          </div>
        ) : (
          <p className="app-collected-meta">Your role does not include payment figures. Developers can switch to test data from the account menu.</p>
        )}
        {payout ? (
          <Link to="/app/settlements" className="app-next">
            <span className="stack" style={{ gap: 2 }}>
              <span className="app-next-label">Next settlement · {weekdayDayMonth(payout.payoutDay)}</span>
              <span className="app-next-amount num">{cedis(payout.net)}</span>
            </span>
            {payout.account ? <span className="app-next-label">Bank ••••{payout.account}</span> : null}
          </Link>
        ) : null}
      </header>

      {canTake ? (
        <div className="app-tap-wrap">
          <Link to="/app/tap" className="app-tap">
            <Icon name="contactless" size={22} strokeWidth={2.2} />
            Tap to pay with card or phone
          </Link>
        </div>
      ) : null}
      {actions.length ? (
        <div className="app-actions" style={{ gridTemplateColumns: `repeat(${actions.length}, minmax(0, 1fr))` }}>
          {actions.map((a) => (
            <Link key={a.to} to={a.to} className="app-action">
              <Icon name={a.icon} size={20} />
              {a.label}
            </Link>
          ))}
        </div>
      ) : null}

      {canView ? (
        <section className="app-section" aria-labelledby="recent-title">
          <div className="app-section-head">
            <h2 id="recent-title" className="app-section-title">
              Recent payments
            </h2>
            <Link to="/app/payments" className="small strong">
              See all
            </Link>
          </div>
          {recent.length === 0 ? <p className="small muted app-empty">No payments yet. They show here the moment they arrive.</p> : null}
          {recent.map((row) => (
            <PaymentRow key={row.reference} row={row} />
          ))}
        </section>
      ) : null}
      {account ? <AccountSheet onClose={() => setAccount(false)} /> : null}
    </AppScreen>
  );
}
