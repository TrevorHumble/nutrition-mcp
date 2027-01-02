// The owner's log day and clock times. A log day starts at a set hour, not at midnight, so a
// night owl's 1 am snack counts toward the day before.

/** A log day as YYYY-MM-DD. */
export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True for a YYYY-MM-DD string naming a real calendar date. */
export function isLogDay(value: string): boolean {
  if (!DAY_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * The log day that `now` belongs to: the calendar date on the clock in `timeZone`, one day earlier
 * while that clock reads before `startsAtHour`. The hour is read from the local clock rather than
 * subtracted from the instant, so the one-hour shift on a clock-change day lands on the right day.
 */
export function logDay(now: Date, timeZone: string, startsAtHour: number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  const date = new Date(Date.UTC(part('year'), part('month') - 1, part('day')));
  if (part('hour') < startsAtHour) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** A moment as the owner reads a clock, such as "Dec 31, 1:05 AM PST". */
export function localTime(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(ms);
}
