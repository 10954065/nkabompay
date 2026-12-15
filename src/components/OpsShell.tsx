import { createContext, useCallback, useContext, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router';
import { useQuery } from '../hooks/useDb';
import { useSession } from '../hooks/useSession';
import { staffById } from '../services/staff';
import type { StaffMember } from '../services/staff';
import { Icon, Logo } from './Icon';
import { useOutsideClose } from './Shell';
import { initials } from './ui';

/** The internal operations console frame: staff only, with the six sections from the design. */

const StaffContext = createContext<StaffMember | null>(null);

export function useStaff(): StaffMember {
  const staff = useContext(StaffContext);
  if (!staff) throw new Error('useStaff must be used inside the operations console.');
  return staff;
}

const SECTIONS: [to: string, label: string][] = [
  ['/ops', 'Control room'],
  ['/ops/onboarding', 'Onboarding'],
  ['/ops/payments', 'Payments'],
  ['/ops/settlement', 'Settlement'],
  ['/ops/support', 'Support & disputes'],
  ['/ops/incidents', 'Partner incidents'],
];

function AccountMenu({ staff }: { staff: StaffMember }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useOutsideClose(open, close);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" className="ops-avatar" aria-haspopup="true" aria-expanded={open} aria-label={`Account: ${staff.name}`} onClick={() => setOpen((v) => !v)}>
        {initials(staff.name)}
      </button>
      {open ? (
        <div className="popover ops-account" role="menu">
          <div className="stack" style={{ gap: 2, padding: '12px 14px' }}>
            <span className="strong small">{staff.name}</span>
            <span className="tiny muted">{staff.title}</span>
          </div>
          <Link to="/signout" className="row-menu-item ops-account-item" role="menuitem">
            <Icon name="logout" size={16} />
            Sign out
          </Link>
        </div>
      ) : null}
    </div>
  );
}

export function OpsLayout() {
  const { current } = useSession();
  const location = useLocation();
  const userId = current?.user.kind === 'staff' ? current.user.id : 0;
  const staff = useQuery(() => (userId ? staffById(userId) : null), [userId]);
  if (!current) return <Navigate to="/signin" replace state={{ from: location.pathname }} />;
  if (current.user.kind !== 'staff' || !staff) return <Navigate to="/" replace />;
  return (
    <StaffContext.Provider value={staff}>
      <div className="ops">
        <header className="ops-bar">
          <div className="ops-bar-left">
            <Link to="/ops" className="ops-brand">
              <Logo />
              <span className="stack" style={{ gap: 0 }}>
                <span>NkabomPay Ops</span>
                <span className="ops-brand-sub">Internal, staff only</span>
              </span>
            </Link>
            <nav aria-label="Operations sections" className="ops-nav">
              {SECTIONS.map(([to, label]) => (
                <NavLink key={to} to={to} end={to === '/ops'} className={({ isActive }) => `ops-link${isActive ? ' active' : ''}`}>
                  {label}
                </NavLink>
              ))}
            </nav>
          </div>
          <div className="ops-bar-right">
            <span className="ops-who">
              <span>{staff.team}</span>
              <span>Every action here is logged</span>
            </span>
            <AccountMenu staff={staff} />
          </div>
        </header>
        <Outlet />
      </div>
    </StaffContext.Provider>
  );
}
