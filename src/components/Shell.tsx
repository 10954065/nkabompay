import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { all } from '../db/core';
import type { NotificationRow } from '../db/types';
import { downloadDatabase, resetDemoData } from '../db/browser';
import { ago } from '../lib/dates';
import { markNotificationsRead } from '../services/notify';
import { merchantsForUser } from '../services/auth';
import { securitySettings } from '../services/settings';
import { openCaseCount } from '../services/support';
import { useQuery } from '../hooks/useDb';
import { useIdleSignOut } from '../hooks/useIdleSignOut';
import { useMerchant, useSession } from '../hooks/useSession';
import { Icon, Logo } from './Icon';
import type { IconName } from './Icon';
import { initials, useToast } from './ui';

const ROLE_LABEL: Record<string, string> = {
  owner: 'Owner',
  finance: 'Finance',
  outlet_manager: 'Outlet manager',
  accountant: 'Accountant',
  developer: 'Developer',
};

type NavItem = { to: string; label: string; icon: IconName; count?: number };

/** Closes a popover on an outside click or Escape. */
export function useOutsideClose(open: boolean, close: () => void): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

function BusinessSwitcher() {
  const { merchant, user } = useMerchant();
  const { switchBusiness } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  const businesses = useQuery(() => merchantsForUser(user.id), [user.id]);
  const outlets = businesses.find((b) => b.id === merchant.id)?.outlets ?? 0;
  const canSwitch = businesses.length > 1;
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" className="biz-switch" aria-expanded={open} onClick={() => canSwitch && setOpen((v) => !v)} style={{ cursor: canSwitch ? 'pointer' : 'default' }}>
        <span className="stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="strong" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {merchant.legal_name}
          </span>
          <span className="tiny">
            Merchant ID {merchant.id} · {outlets} {outlets === 1 ? 'outlet' : 'outlets'}
          </span>
        </span>
        {canSwitch ? <Icon name="updown" size={16} strokeWidth={2} /> : null}
      </button>
      {open ? (
        <div className="popover" style={{ left: 0, right: 0, top: 58, padding: 6, color: 'var(--ink)' }}>
          {businesses.map((b) => (
            <button
              key={b.id}
              type="button"
              className="demo-account"
              style={{ border: 0 }}
              onClick={() => {
                switchBusiness(b.id);
                setOpen(false);
              }}
            >
              <span className="stack" style={{ gap: 0 }}>
                <span className="strong small">{b.trading_name}</span>
                <span className="tiny muted">ID {b.id}</span>
              </span>
              {b.id === merchant.id ? <Icon name="check" size={16} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function AccountMenu() {
  const { user, membership } = useMerchant();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  const name = `${user.first_name} ${user.last_name}`;
  const reset = (): void => {
    if (!window.confirm('Reset the demo? Every change you made in this browser will be replaced with fresh demo data.')) return;
    setResetting(true);
    resetDemoData().catch(() => setResetting(false));
  };
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {open ? (
        <div className="popover" style={{ left: 0, right: 0, bottom: 52, padding: 6, color: 'var(--ink)', transformOrigin: 'bottom left' }}>
          <button type="button" className="demo-account" style={{ border: 0 }} onClick={() => navigate('/settings')}>
            <span className="small strong">Settings</span>
          </button>
          <button type="button" className="demo-account" style={{ border: 0 }} onClick={downloadDatabase}>
            <span className="stack" style={{ gap: 0 }}>
              <span className="small strong">Download database</span>
              <span className="tiny muted">SQLite file of this demo</span>
            </span>
            <Icon name="download" size={16} />
          </button>
          <button type="button" className="demo-account" style={{ border: 0 }} onClick={reset} disabled={resetting}>
            <span className="stack" style={{ gap: 0 }}>
              <span className="small strong">{resetting ? 'Resetting' : 'Reset demo data'}</span>
              <span className="tiny muted">Start again with fresh data</span>
            </span>
            <Icon name="refresh" size={16} />
          </button>
          <div className="divider" style={{ margin: '4px 0' }} />
          <button type="button" className="demo-account" style={{ border: 0 }} onClick={() => navigate('/signout')}>
            <span className="small strong">Sign out</span>
            <Icon name="logout" size={16} />
          </button>
        </div>
      ) : null}
      <button type="button" className="me" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="avatar">{initials(name)}</span>
        <span className="stack" style={{ gap: 2 }}>
          <span className="small strong" style={{ color: '#fff' }}>
            {name}
          </span>
          <span className="tiny" style={{ color: 'var(--side-muted)' }}>
            {membership ? ROLE_LABEL[membership.role] : 'Member'}
          </span>
        </span>
      </button>
    </div>
  );
}

function Sidebar({ open, onNavigate }: { open: boolean; onNavigate: () => void }) {
  const { merchant, membership, user } = useMerchant();
  const openCases = useQuery(
    () => openCaseCount(merchant.id, { userId: user.id, name: '', membership }),
    [merchant.id, user.id, membership?.role],
  );
  const main: NavItem[] = [
    { to: '/', label: 'Overview', icon: 'overview' },
    { to: '/transactions', label: 'Transactions', icon: 'transactions' },
    { to: '/customers', label: 'Customers', icon: 'customers' },
    { to: '/payments', label: 'Payment links & QR', icon: 'link' },
    { to: '/settlements', label: 'Settlements', icon: 'bank' },
    { to: '/reports', label: 'Reports', icon: 'reports' },
    { to: '/outlets', label: 'Outlets', icon: 'outlets' },
    { to: '/app', label: 'Mobile app', icon: 'phone' },
  ];
  const manage: NavItem[] = [
    { to: '/support', label: 'Support & disputes', icon: 'support', count: openCases },
    { to: '/developers', label: 'Developers', icon: 'code' },
    { to: '/settings', label: 'Settings', icon: 'settings' },
  ];
  const link = (item: NavItem): ReactNode => (
    <NavLink key={item.to} to={item.to} end={item.to === '/'} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`} onClick={onNavigate}>
      <Icon name={item.icon} />
      <span style={{ flex: 1 }}>{item.label}</span>
      {item.count ? <span className="nav-count">{item.count}</span> : null}
    </NavLink>
  );
  return (
    <nav aria-label="Main navigation" className={`side${open ? ' open' : ''}`}>
      <NavLink to="/" className="brand" onClick={onNavigate}>
        <Logo />
        NkabomPay
      </NavLink>
      <BusinessSwitcher />
      <div className="nav-group">{main.map(link)}</div>
      <div className="nav-group">
        <span className="nav-label">Manage</span>
        {manage.map(link)}
      </div>
      <div className="side-foot">
        <p className="side-note">NkabomPay is not a bank. Payments are processed by a licensed PSP partner and settled by your partner bank.</p>
        <AccountMenu />
      </div>
    </nav>
  );
}

function Notifications() {
  const { merchant } = useMerchant();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  const items = useQuery(
    () => all<NotificationRow>("SELECT * FROM notifications WHERE merchant_id = ? AND audience = 'merchant' ORDER BY created_at DESC LIMIT 12", [merchant.id]),
    [merchant.id],
  );
  const unread = items.filter((n) => !n.read_at).length;
  const toggle = (): void => {
    setOpen((v) => !v);
    if (!open && unread) markNotificationsRead(merchant.id);
  };
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" className="btn icon-btn" aria-label={`Notifications, ${unread} unread`} aria-expanded={open} onClick={toggle}>
        <Icon name="bell" />
        {unread ? <span className="dot-alert" /> : null}
      </button>
      {open ? (
        <div className="popover" style={{ right: 0, top: 48, width: 360, maxHeight: 420, overflowY: 'auto' }}>
          <div className="spread" style={{ padding: '14px 16px' }}>
            <span className="strong">Notifications</span>
          </div>
          {items.length === 0 ? <p className="small muted" style={{ padding: '0 16px 16px' }}>You are all caught up.</p> : null}
          {items.map((n) => (
            <button
              key={n.id}
              type="button"
              className="message"
              style={{ width: '100%', textAlign: 'left', border: 0, borderTop: '1px solid var(--line)', background: 'none', cursor: n.link ? 'pointer' : 'default' }}
              onClick={() => {
                if (!n.link) return;
                setOpen(false);
                navigate(n.link);
              }}
            >
              <span className="small strong">{n.title}</span>
              {n.body ? <span className="small muted">{n.body}</span> : null}
              <span className="tiny muted">{ago(n.created_at)}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type TopbarProps = {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** Pages that explain test mode themselves (Developers) leave out the shared test banner. */
  ownModeNotice?: boolean;
};

export function Topbar({ title, subtitle, ownModeNotice = false }: TopbarProps) {
  const { merchant, mode } = useMerchant();
  const { setMode } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const q = query.trim();
    navigate(q ? `/transactions?q=${encodeURIComponent(q)}` : '/transactions');
  };
  const pick = (next: 'live' | 'test'): void => {
    if (next === 'live' && merchant.status !== 'live') {
      toast.show('Live mode opens once NkabomPay approves your application.', 'error');
      return;
    }
    setMode(next);
  };
  return (
    <>
      <header className="topbar">
        <div className="stack" style={{ gap: 2 }}>
          <h1 className="topbar-title">{title}</h1>
          {subtitle ? <span className="small muted">{subtitle}</span> : null}
        </div>
        <div className="row-wrap" style={{ gap: 12 }}>
          <form role="search" className="search" onSubmit={submit}>
            <Icon name="search" size={16} strokeWidth={2} />
            <label className="sr-only" htmlFor="global-search">
              Search
            </label>
            <input id="global-search" type="search" placeholder="Search reference, phone or amount" value={query} onChange={(e) => setQuery(e.target.value)} />
          </form>
          <div className="segmented" role="group" aria-label="Data mode">
            <button type="button" className="on-live" aria-pressed={mode === 'live'} onClick={() => pick('live')}>
              Live
            </button>
            <button type="button" className="on-test" aria-pressed={mode === 'test'} onClick={() => pick('test')}>
              Test
            </button>
          </div>
          <Notifications />
          <button type="button" className="btn icon-btn" aria-label="Help" onClick={() => navigate('/support')}>
            <Icon name="help" />
          </button>
        </div>
      </header>
      {mode === 'test' && !ownModeNotice ? (
        <div className="test-strip" role="note">
          You are viewing test data. Nothing here moves real money. Use the test numbers on the Developers page to try payments.
        </div>
      ) : null}
    </>
  );
}

/** Someone whose access to every business has ended, for example after being removed from a team. */
export function NoBusiness({ name }: { name: string }) {
  return (
    <div className="auth" style={{ alignItems: 'center', justifyContent: 'center', background: 'var(--ground)' }}>
      <section className="card card-pad stack" style={{ gap: 12, maxWidth: 460, margin: 24 }}>
        <h1 style={{ fontSize: 22, fontWeight: 600 }}>No business to show, {name}</h1>
        <p className="muted">Your login works, but you are not a member of any business on NkabomPay at the moment. Ask the business owner to invite you again.</p>
        <Link to="/signout" className="btn" style={{ alignSelf: 'flex-start' }}>
          Sign out
        </Link>
      </section>
    </div>
  );
}

/** Signs the person out after the business's idle timeout. */
export function IdleSignOut({ merchantId }: { merchantId: number }) {
  const { end } = useSession();
  const minutes = useQuery(() => securitySettings(merchantId).session_timeout_minutes, [merchantId]);
  useIdleSignOut(minutes, end);
  return null;
}

/** The signed-in merchant dashboard frame. Sends people to the right place first. */
export function MerchantLayout() {
  const { current } = useSession();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  if (!current) return <Navigate to="/signin" replace state={{ from: location.pathname + location.search }} />;
  if (current.user.kind === 'staff') return <Navigate to="/ops" replace />;
  if (!current.merchant) return <NoBusiness name={current.user.first_name} />;
  if (current.merchant.status === 'onboarding' && !current.merchant.submitted_at) return <Navigate to="/onboarding" replace />;
  return (
    <div className="shell">
      <IdleSignOut merchantId={current.merchant.id} />
      <div className={`scrim${menuOpen ? ' open' : ''}`} onClick={() => setMenuOpen(false)} />
      <Sidebar open={menuOpen} onNavigate={() => setMenuOpen(false)} />
      <div className="main-col">
        <div className="mobile-bar">
          <span className="brand" style={{ padding: 0 }}>
            <Logo size={24} />
            NkabomPay
          </span>
          <button type="button" className="btn btn-ghost icon-btn" style={{ color: '#fff' }} aria-label="Open menu" onClick={() => setMenuOpen(true)}>
            <Icon name="menu" />
          </button>
        </div>
        <Outlet />
      </div>
    </div>
  );
}
