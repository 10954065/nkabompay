import { Link, Navigate } from 'react-router';
import { Logo } from '../components/Icon';
import { initials } from '../components/ui';
import { useSession } from '../hooks/useSession';

/** Landing page for NkabomPay staff until the operations console is connected. */
export function OpsHome() {
  const { current } = useSession();
  if (!current) return <Navigate to="/signin" replace />;
  if (current.user.kind !== 'staff') return <Navigate to="/" replace />;
  const name = `${current.user.first_name} ${current.user.last_name}`;
  return (
    <div style={{ minHeight: '100vh', background: 'var(--ground)' }}>
      <header className="spread" style={{ background: 'var(--forest)', color: '#fff', padding: '14px 32px' }}>
        <span className="row" style={{ gap: 10, fontWeight: 700, fontSize: 18 }}>
          <Logo />
          NkabomPay Operations
        </span>
        <span className="row" style={{ gap: 12 }}>
          <span className="avatar">{initials(name)}</span>
          <Link to="/signout" className="btn btn-sm">
            Sign out
          </Link>
        </span>
      </header>
      <main className="page" style={{ margin: '0 auto' }}>
        <section className="card card-pad stack" style={{ gap: 12, maxWidth: 680 }}>
          <span className="small strong" style={{ color: 'var(--green)' }}>
            {current.user.staff_team}
          </span>
          <h1 style={{ fontSize: 22, fontWeight: 600 }}>Welcome, {current.user.first_name}</h1>
          <p className="muted">
            The operations console covers the five core processes: merchant onboarding, payment collection, settlement and reconciliation, support and disputes, and
            partner incidents. It is being connected to the live data and opens here in the next release.
          </p>
        </section>
      </main>
    </div>
  );
}
