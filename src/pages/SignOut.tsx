import { useEffect } from 'react';
import { Navigate } from 'react-router';
import { useSession } from '../hooks/useSession';

/**
 * Ends the session away from the signed-in pages. Signing out from inside the dashboard would
 * otherwise send the next person back to the page the last person was on.
 */
export function SignOut() {
  const { current, end } = useSession();
  useEffect(() => {
    if (current) end();
  }, [current, end]);
  return current ? null : <Navigate to="/signin" replace />;
}
