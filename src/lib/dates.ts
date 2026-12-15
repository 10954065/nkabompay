/**
 * Date helpers. Ghana keeps UTC all year (GMT, no daylight saving), so UTC
 * calendar days are Accra business days and no time-zone maths is needed.
 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Fixed-date public holidays (month-day) when banks do not pay out. */
const FIXED_HOLIDAYS = new Set(['01-01', '01-07', '03-06', '05-01', '07-01', '08-04', '09-21', '12-25', '12-26']);

export function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

export function iso(date: Date): string {
  return date.toISOString();
}

/** 'YYYY-MM-DD' for the Accra calendar day of a timestamp. */
export function dayKey(value: string | Date): string {
  return toDate(value).toISOString().slice(0, 10);
}

export function startOfDay(value: string | Date): Date {
  const d = toDate(value);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function addDays(value: string | Date, days: number): Date {
  return new Date(toDate(value).getTime() + days * DAY);
}

export function addMinutes(value: string | Date, minutes: number): Date {
  return new Date(toDate(value).getTime() + minutes * MINUTE);
}

/** Midnight UTC of a 'YYYY-MM-DD' key. */
export function fromDayKey(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

export function isWorkingDay(value: string | Date): boolean {
  const d = toDate(value);
  const weekday = d.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const md = `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  return !FIXED_HOLIDAYS.has(md);
}

/** The first working day strictly after the given day. */
export function nextWorkingDay(value: string | Date): Date {
  let d = addDays(startOfDay(value), 1);
  while (!isWorkingDay(d)) d = addDays(d, 1);
  return d;
}

/**
 * The day a trading day's takings are paid out (T+1 working day).
 * Friday, Saturday and Sunday all pay out on Monday, so they share one batch.
 */
export function payoutDayFor(tradingDay: string): string {
  return dayKey(nextWorkingDay(fromDayKey(tradingDay)));
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** "10:42" */
export function time24(value: string | Date): string {
  const d = toDate(value);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** "10:42 AM" */
export function time12(value: string | Date): string {
  const d = toDate(value);
  const h = d.getUTCHours();
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${pad(d.getUTCMinutes())} ${suffix}`;
}

/** "3 Dec" */
export function dayMonth(value: string | Date): string {
  const d = toDate(value);
  return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]}`;
}

/** "3 Dec, 10:42" */
export function dayMonthTime(value: string | Date): string {
  return `${dayMonth(value)}, ${time24(value)}`;
}

/** "Thu 3 Dec" */
export function weekdayDayMonth(value: string | Date): string {
  const d = toDate(value);
  return `${DAYS_SHORT[d.getUTCDay()]} ${dayMonth(d)}`;
}

/** "Thursday, 3 December 2026" */
export function longDate(value: string | Date): string {
  const d = toDate(value);
  return `${DAYS_LONG[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "3 Dec 2026" */
export function shortDate(value: string | Date): string {
  const d = toDate(value);
  return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "Mar 2025" */
export function monthYear(value: string | Date): string {
  const d = toDate(value);
  return `${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "November" */
export function monthName(value: string | Date): string {
  return MONTHS_LONG[toDate(value).getUTCMonth()];
}

/** Working days from one day to another, counting both ends: Tue to Thu is 3. */
export function workingDaysBetween(from: string | Date, to: string | Date): number {
  let d = startOfDay(from);
  const end = startOfDay(to).getTime();
  let n = 0;
  while (d.getTime() <= end) {
    if (isWorkingDay(d)) n++;
    d = addDays(d, 1);
  }
  return n;
}

/** "November 2026" */
export function monthLong(value: string | Date): string {
  const d = toDate(value);
  return `${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** A settlement period label: "3 Dec" or "27 to 29 Nov". */
export function periodLabel(startKey: string, endKey: string): string {
  if (startKey === endKey) return dayMonth(fromDayKey(startKey));
  const s = fromDayKey(startKey);
  const e = fromDayKey(endKey);
  if (s.getUTCMonth() === e.getUTCMonth()) return `${s.getUTCDate()} to ${dayMonth(e)}`;
  return `${dayMonth(s)} to ${dayMonth(e)}`;
}

/** "Today, 10:42", "Yesterday, 18:05" or "28 Nov, 13:05". */
export function relativeDayTime(value: string | Date, now: Date = new Date()): string {
  const key = dayKey(value);
  if (key === dayKey(now)) return `Today, ${time24(value)}`;
  if (key === dayKey(addDays(now, -1))) return `Yesterday, ${time24(value)}`;
  return dayMonthTime(value);
}

/** "Just now", "12 min ago", "2 hours ago", "Yesterday", "28 Nov". */
export function ago(value: string | Date, now: Date = new Date()): string {
  const diff = now.getTime() - toDate(value).getTime();
  if (diff < MINUTE) return 'Just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY && dayKey(value) === dayKey(now)) {
    const hours = Math.floor(diff / HOUR);
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  if (dayKey(value) === dayKey(addDays(now, -1))) return 'Yesterday';
  return dayMonth(value);
}

/** "Good morning", "Good afternoon" or "Good evening" for the Accra hour. */
export function greeting(now: Date = new Date()): string {
  const h = now.getUTCHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

/** Human duration: 3h 10m, 45m, 1.2 days. */
export function duration(ms: number): string {
  if (ms >= 2 * DAY) return `${(ms / DAY).toFixed(1)} days`;
  const hours = Math.floor(ms / HOUR);
  const minutes = Math.round((ms % HOUR) / MINUTE);
  if (hours === 0) return `${minutes}m`;
  return minutes === 0 ? `${hours}h` : `${hours}h ${pad(minutes)}m`;
}
