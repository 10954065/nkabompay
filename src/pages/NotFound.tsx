import { Link } from 'react-router';
import { Logo } from '../components/Icon';

export function NotFound() {
  return (
    <div className="splash" style={{ background: 'var(--ground)', color: 'var(--ink)' }}>
      <Logo size={40} />
      <h1 style={{ fontSize: 22 }}>We could not find that page</h1>
      <p className="muted">The link may be old, or the page has moved.</p>
      <Link to="/" className="btn btn-primary">
        Go to your dashboard
      </Link>
    </div>
  );
}
