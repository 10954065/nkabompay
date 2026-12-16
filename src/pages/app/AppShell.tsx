import type { ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { Icon } from '../../components/Icon';
import type { IconName } from '../../components/Icon';
import { IdleSignOut, NoBusiness } from '../../components/Shell';
import { Modal, useToast } from '../../components/ui';
import type { ChannelKind, MembershipRow, MerchantRow, Mode, TxnStatus, UserRow } from '../../db/types';
import { useMerchant, useSession } from '../../hooks/useSession';
import { time24 } from '../../lib/dates';
import { cedis } from '../../lib/money';
import type { AppActor, AppPaymentRow } from '../../services/mobileApp';
import { ROLE_LABEL, allowed } from '../../services/permissions';

/**
 * The merchant mobile app. On a phone it fills the screen like an installed
 * app; on a larger screen it is shown in a phone-sized frame.
 */

export interface AppContext {
  actor: AppActor;
  merchant: MerchantRow;
  membership: MembershipRow | null;
  user: UserRow;
  mode: Mode;
}

export function useAppActor(): AppContext {
  const { merchant, membership, user, mode } = useMerchant();
  const actor: AppActor = { userId: user.id, name: `${user.first_name} ${user.last_name}`, membership };
  return { actor, merchant, membership, user, mode };
}

export function AppLayout() {
  const { current } = useSession();
  const location = useLocation();
  if (!current) return <Navigate to="/signin" replace state={{ from: location.pathname + location.search }} />;
  if (current.user.kind === 'staff') return <Navigate to="/ops" replace />;
  if (!current.merchant) return <NoBusiness name={current.user.first_name} />;
  if (current.merchant.status === 'onboarding' && !current.merchant.submitted_at) return <Navigate to="/onboarding" replace />;
  return (
    <div className="app-stage">
      <div className="app-phone">
        <IdleSignOut merchantId={current.merchant.id} />
        {current.session.mode === 'test' ? (
          <div className="app-test" role="note">
            Test mode. No real money moves.
          </div>
        ) : null}
        <Outlet />
      </div>
    </div>
  );
}

type Tab = { to: string; label: string; icon: IconName };

/** The bottom tab bar on the four main screens. Tabs a role cannot use are left out. */
export function AppTabs() {
  const { membership, mode } = useAppActor();
  const tabs: Tab[] = [{ to: '/app', label: 'Home', icon: 'overview' }];
  if (allowed(membership, 'view_transactions', mode)) tabs.push({ to: '/app/payments', label: 'Payments', icon: 'transactions' });
  if (allowed(membership, 'view_settlements', mode)) tabs.push({ to: '/app/settlements', label: 'Settlements', icon: 'bank' });
  tabs.push({ to: '/app/support', label: 'Support', icon: 'support' });
  return (
    <nav aria-label="App navigation" className="app-tabs" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
      {tabs.map((tab) => (
        <NavLink key={tab.to} to={tab.to} end={tab.to === '/app'} className={({ isActive }) => `app-tab${isActive ? ' active' : ''}`}>
          <Icon name={tab.icon} size={20} />
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}

type HeaderProps = {
  title: string;
  /** Where the back button goes: a path, a step back inside the screen, or "close" for a cross that returns Home. */
  back?: string | (() => void);
  right?: ReactNode;
};

export function AppHeader({ title, back, right }: HeaderProps) {
  const navigate = useNavigate();
  const closing = back === 'close';
  const goBack = (): void => {
    if (typeof back === 'function') back();
    else if (back) navigate(closing ? '/app' : back);
  };
  return (
    <header className="app-bar">
      {back ? (
        <button type="button" className="app-icon-btn" aria-label={closing ? 'Close' : 'Back'} onClick={goBack}>
          <Icon name={closing ? 'close' : 'arrowLeft'} size={20} strokeWidth={2} />
        </button>
      ) : null}
      <h1 className="app-bar-title" style={back ? undefined : { paddingLeft: 8 }}>
        {title}
      </h1>
      {right ? <div className="app-bar-right">{right}</div> : null}
    </header>
  );
}

/** A scrolling screen, with the tab bar under it on the main screens. */
export function AppScreen({ children, tabs = false, footer, className }: { children: ReactNode; tabs?: boolean; footer?: ReactNode; className?: string }) {
  return (
    <>
      <main className={className ? `app-body ${className}` : 'app-body'}>{children}</main>
      {footer ? <div className="app-foot">{footer}</div> : null}
      {tabs ? <AppTabs /> : null}
    </>
  );
}

/** Who is signed in, the data mode, and the way back to the full dashboard. */
export function AccountSheet({ onClose }: { onClose: () => void }) {
  const { merchant, membership, user, mode } = useAppActor();
  const { setMode } = useSession();
  const toast = useToast();
  const pick = (next: Mode): void => {
    if (next === mode) return;
    if (next === 'live' && merchant.status !== 'live') {
      toast.show('Live mode opens once NkabomPay approves your application.', 'error');
      return;
    }
    setMode(next);
    toast.show(next === 'test' ? 'Showing test data.' : 'Showing live data.');
  };
  return (
    <Modal title={`${user.first_name} ${user.last_name}`} description={`${merchant.trading_name} · ${membership ? ROLE_LABEL[membership.role] : 'Member'}`} onClose={onClose}>
      <div className="stack" style={{ gap: 16 }}>
        <div className="stack" style={{ gap: 8 }}>
          <span className="small strong">Data</span>
          <div className="segmented" role="group" aria-label="Data mode">
            <button type="button" className="on-live" aria-pressed={mode === 'live'} onClick={() => pick('live')}>
              Live
            </button>
            <button type="button" className="on-test" aria-pressed={mode === 'test'} onClick={() => pick('test')}>
              Test
            </button>
          </div>
        </div>
        <div className="app-menu">
          <Link to="/" className="app-menu-item">
            <Icon name="overview" />
            <span>Open the full dashboard</span>
            <Icon name="chevronRight" size={16} />
          </Link>
          <Link to="/signout" className="app-menu-item">
            <Icon name="logout" />
            <span>Sign out</span>
            <Icon name="chevronRight" size={16} />
          </Link>
        </div>
      </div>
    </Modal>
  );
}

const STATUS_TEXT: Record<TxnStatus, { label: string; className: string }> = {
  successful: { label: 'Successful', className: 'app-ok' },
  pending: { label: 'Pending', className: 'app-pending' },
  failed: { label: 'Failed', className: 'app-bad' },
  reversed: { label: 'Reversed', className: 'muted' },
};

const KIND_SHORT: Record<ChannelKind, string> = { momo: 'MoMo', card: 'Card', bank: 'Bank' };

/** One payment in an app list: payer, how and where, amount and status. */
export function PaymentRow({ row }: { row: AppPaymentRow }) {
  const status = STATUS_TEXT[row.status];
  return (
    <Link to={`/app/payments/${row.reference}`} className="app-row">
      <span className="app-row-main">
        <span className="app-row-title">{row.payer_name}</span>
        <span className="app-row-meta">
          {KIND_SHORT[row.kind]} · {row.outlet ?? 'Online'} · {time24(row.created_at)}
        </span>
      </span>
      <span className="app-row-side">
        <span className="app-row-amount num">{cedis(row.amount)}</span>
        <span className={`app-row-status ${status.className}`}>{status.label}</span>
      </span>
    </Link>
  );
}
