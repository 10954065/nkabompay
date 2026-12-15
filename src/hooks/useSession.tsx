import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { Mode, SessionRow } from '../db/types';
import { loadSession, setSessionMode, signOut, switchMerchant } from '../services/auth';
import { markActive } from './useIdleSignOut';
import type { SessionContext } from '../services/auth';
import { useQuery } from './useDb';

/**
 * The signed-in person. The demo has no server, so the session token lives in
 * the browser: localStorage when "keep me signed in" was ticked, otherwise
 * sessionStorage, which is cleared when the tab closes.
 */

const TOKEN_KEY = 'nkabompay.session';
const tokenListeners = new Set<() => void>();

function readToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY);
}

function writeToken(token: string | null, keep = false): void {
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  if (token) (keep ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
  tokenListeners.forEach((listener) => listener());
}

function subscribeToken(listener: () => void): () => void {
  tokenListeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === TOKEN_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    tokenListeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

interface SessionApi {
  token: string | null;
  current: SessionContext | null;
  begin: (session: SessionRow, keep: boolean) => void;
  end: () => void;
  setMode: (mode: Mode) => void;
  switchBusiness: (merchantId: number) => void;
}

const Context = createContext<SessionApi | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const token = useSyncExternalStore(subscribeToken, readToken, () => null);
  const current = useQuery(() => loadSession(token), [token]);

  const begin = useCallback((session: SessionRow, keep: boolean) => {
    markActive();
    writeToken(session.token, keep);
  }, []);
  const end = useCallback(() => {
    if (token) signOut(token);
    writeToken(null);
  }, [token]);
  const setMode = useCallback((mode: Mode) => {
    if (token) setSessionMode(token, mode);
  }, [token]);
  const switchBusiness = useCallback(
    (merchantId: number) => {
      if (token && current) switchMerchant(token, current.user.id, merchantId);
    },
    [token, current],
  );

  const api = useMemo(() => ({ token, current, begin, end, setMode, switchBusiness }), [token, current, begin, end, setMode, switchBusiness]);
  return <Context.Provider value={api}>{children}</Context.Provider>;
}

export function useSession(): SessionApi {
  const api = useContext(Context);
  if (!api) throw new Error('useSession must be used inside SessionProvider.');
  return api;
}

/** The signed-in merchant context. Only call inside routes that require a merchant. */
export function useMerchant(): SessionContext & { merchant: NonNullable<SessionContext['merchant']>; mode: Mode } {
  const { current } = useSession();
  if (!current?.merchant) throw new Error('No business is selected.');
  return { ...current, merchant: current.merchant, mode: current.session.mode };
}
