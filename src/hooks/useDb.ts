import { useMemo, useSyncExternalStore } from 'react';
import type { DependencyList } from 'react';
import { getVersion, subscribe } from '../db/core';

/** The database change counter. Components re-render when any data changes. */
export function useDbVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion);
}

/**
 * Runs a synchronous database read and re-runs it whenever the data changes
 * or one of the dependencies changes.
 */
export function useQuery<T>(read: () => T, deps: DependencyList = []): T {
  const version = useDbVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(read, [version, ...deps]);
}
