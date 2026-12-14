/**
 * The current time for business logic. Tests and the seed can pin it; the
 * running app always uses the real clock.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

export function nowIso(): string {
  return now().toISOString();
}

export function setClock(fn: (() => Date) | null): void {
  override = fn;
}
