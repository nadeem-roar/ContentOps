/**
 * Dates in the zones the team works in, not the server's.
 *
 * The app runs in a container whose clock is UTC. A due date worked out from the server's
 * local time is a day out for Sydney every morning before 10/11am, so everything that
 * means "today" or "a calendar date" goes through here with an explicit zone.
 */

export const SYDNEY = 'Australia/Sydney';
export const COLOMBO = 'Asia/Colombo';

/** The calendar date (YYYY-MM-DD) it is right now in `timeZone`. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Minutes `timeZone` is ahead of UTC at `instant` (e.g. 660 for AEDT). */
function offsetMinutes(timeZone: string, instant: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return Math.round((asUtc - Math.floor(instant.getTime() / 60_000) * 60_000) / 60_000);
}

/**
 * Wall-clock time in `timeZone` ('2026-11-05T09:00') to an ISO instant. Used for publish
 * times, which are always meant in Sydney time whoever types them and wherever they are.
 */
export function zonedTimeToIso(local: string, timeZone: string): string {
  const [date, time = '00:00'] = local.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);

  // Two passes so a time either side of a DST change lands on the right offset.
  let instant = wall - offsetMinutes(timeZone, new Date(wall)) * 60_000;
  instant = wall - offsetMinutes(timeZone, new Date(instant)) * 60_000;
  return new Date(instant).toISOString();
}

/** ISO weekday (1 = Monday … 7 = Sunday) of a YYYY-MM-DD date. */
function isoWeekday(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Adds whole days to a YYYY-MM-DD date. Pure calendar arithmetic, no zone involved. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.trunc(days));
  return d.toISOString().slice(0, 10);
}

/** Adds (or, with a negative count, subtracts) business days, skipping Saturday and Sunday. */
export function addBusinessDays(date: string, days: number): string {
  const step = days < 0 ? -1 : 1;
  let remaining = Math.abs(Math.trunc(days));
  let current = date;

  while (remaining > 0) {
    current = addDays(current, step);
    if (isoWeekday(current) <= 5) remaining -= 1;
  }

  return current;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). Negative if `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000,
  );
}
