import { useEffect } from 'react';

/**
 * Signs the person out after the business's idle timeout (Settings, Security).
 * Activity in any tab counts, so working in one tab never signs out another.
 */

const LAST_ACTIVE_KEY = 'nkabompay.lastActive';
/** Read once by the sign-in page to say why the person was signed out. */
export const SIGNED_OUT_KEY = 'nkabompay.signedOutAfter';
const CHECK_MS = 15_000;
const WRITE_EVERY_MS = 5_000;
const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

/** Called when someone signs in, so the idle clock starts from the sign-in, not a reload. */
export function markActive(): void {
  localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()));
}

export function useIdleSignOut(timeoutMinutes: number, signOut: () => void): void {
  useEffect(() => {
    let lastWrite = 0;
    const bump = (): void => {
      const at = Date.now();
      if (at - lastWrite < WRITE_EVERY_MS) return;
      lastWrite = at;
      localStorage.setItem(LAST_ACTIVE_KEY, String(at));
    };
    const check = (): void => {
      if (document.visibilityState !== 'visible') return;
      const last = Number(localStorage.getItem(LAST_ACTIVE_KEY)) || Date.now();
      if (Date.now() - last > timeoutMinutes * 60_000) {
        sessionStorage.setItem(SIGNED_OUT_KEY, String(timeoutMinutes));
        signOut();
      }
    };
    // Loading or reloading the page is not activity: a tab left idle is signed out when it is next shown.
    check();
    ACTIVITY.forEach((name) => window.addEventListener(name, bump, { passive: true }));
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, CHECK_MS);
    return () => {
      ACTIVITY.forEach((name) => window.removeEventListener(name, bump));
      document.removeEventListener('visibilitychange', check);
      clearInterval(timer);
    };
  }, [timeoutMinutes, signOut]);
}
