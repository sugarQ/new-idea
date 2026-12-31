const DEFAULT_TIMEZONE = 'Asia/Shanghai';
const MS_PER_DAY = 86_400_000;

export const MIN_SUPPORTED_YEAR = 1970;
export const MAX_SUPPORTED_YEAR = 2099;
export const MIN_SUPPORTED_LOCAL_DATE = '1970-01-01';
export const MAX_SUPPORTED_LOCAL_DATE = '2099-12-31';
export const MIN_SUPPORTED_UTC_MS = Date.UTC(1970, 0, 1, 0, 0, 0, 0);
export const MAX_SUPPORTED_UTC_MS = Date.UTC(2099, 11, 31, 23, 59, 59, 999);
export const PG_TIMESTAMPTZ_MIN_MS = Date.UTC(1970, 0, 1, 0, 0, 0, 0);
export const PG_TIMESTAMPTZ_MAX_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

function resolveTimeZone(timeZone?: string | null): string {
  const candidate = timeZone && timeZone.trim().length > 0 ? timeZone.trim() : DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date(0));
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

export function isSupportedTimestampMs(ms: number): boolean {
  return Number.isFinite(ms) && ms >= MIN_SUPPORTED_UTC_MS && ms <= MAX_SUPPORTED_UTC_MS;
}

export function isSupportedLocalDate(localDate: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_SUPPORTED_YEAR || year > MAX_SUPPORTED_YEAR) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  probe.setUTCHours(0, 0, 0, 0);
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

export function formatLocalDate(date: Date, timeZone?: string | null): string {
  const tz = resolveTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

/**
 * Formats a Prisma @db.Date value (UTC midnight) as YYYY-MM-DD.
 */
export function formatDbDate(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parses YYYY-MM-DD into a UTC midnight Date suitable for Prisma @db.Date columns.
 */
export function parseDbDate(localDate: string): Date {
  return new Date(`${localDate}T00:00:00.000Z`);
}

export function addLocalDays(localDate: string, deltaDays: number): string {
  const d = parseDbDate(localDate);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return formatDbDate(d);
}

/**
 * Returns integer calendar days (b - a) between two YYYY-MM-DD dates.
 */
export function diffLocalDays(a: string, b: string): number {
  return Math.round((parseDbDate(b).getTime() - parseDbDate(a).getTime()) / MS_PER_DAY);
}

export function maxLocalDate(a: string, b: string): string {
  return a >= b ? a : b;
}

export function minLocalDate(a: string, b: string): string {
  return a <= b ? a : b;
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = formatter.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  const hour = map.hour === 24 ? 0 : (map.hour ?? 0);
  const asUtcDate = new Date(0);
  asUtcDate.setUTCFullYear(map.year ?? 1970, (map.month ?? 1) - 1, map.day ?? 1);
  asUtcDate.setUTCHours(hour, map.minute ?? 0, map.second ?? 0, 0);
  return asUtcDate.getTime() - utcMs;
}

/**
 * Computes the UTC epoch ms corresponding to the first valid instant of `localDate`
 * in `timeZone` (00:00:00 on normal days, or e.g. 01:00:00 local on midnight
 * spring-forward DST transitions such as America/Havana or America/Santiago).
 */
export function localMidnightToUtcMs(localDate: string, timeZone?: string | null): number {
  const tz = resolveTimeZone(timeZone);
  const [yStr, mStr, dStr] = localDate.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const approxDate = new Date(0);
  approxDate.setUTCFullYear(y, m - 1, d);
  approxDate.setUTCHours(0, 0, 0, 0);
  const approxUtc = approxDate.getTime();

  const offset1 = getTimeZoneOffsetMs(approxUtc, tz);
  const c1 = approxUtc - offset1;
  const offset2 = getTimeZoneOffsetMs(c1, tz);
  const c2 = approxUtc - offset2;

  if (
    formatLocalDate(new Date(c2), tz) === localDate &&
    formatLocalDate(new Date(c2 - 1000), tz) < localDate
  ) {
    return c2;
  }
  if (
    formatLocalDate(new Date(c1), tz) === localDate &&
    formatLocalDate(new Date(c1 - 1000), tz) < localDate
  ) {
    return c1;
  }

  // Fallback binary search to find the exact first valid second of `localDate`
  let lo = approxUtc - 18 * 3_600_000;
  let hi = approxUtc + 18 * 3_600_000;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2000) * 1000;
    if (formatLocalDate(new Date(mid), tz) < localDate) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return hi;
}

export function getLocalDateRangeBoundsUtc(
  startLocalDate: string,
  endExclusiveLocalDate: string,
  timeZone?: string | null,
): { startUtcMs: number; endExclusiveUtcMs: number } {
  return {
    startUtcMs: localMidnightToUtcMs(startLocalDate, timeZone),
    endExclusiveUtcMs: localMidnightToUtcMs(endExclusiveLocalDate, timeZone),
  };
}

/**
 * Returns the Monday YYYY-MM-DD of the ISO week containing `localDate`.
 */
export function getMondayOfIsoWeek(localDate: string): string {
  const d = parseDbDate(localDate);
  const day = d.getUTCDay(); // 0 = Sun, 1 = Mon ... 6 = Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diffToMonday);
  return formatDbDate(d);
}

/**
 * Resolves `week` query param (`'current'`, `'YYYY-Www'`, or `'YYYY-MM-DD'`)
 * into Monday `weekStart`, Sunday `weekEnd`, and `nextMonday` (exclusive end).
 * Returns `null` if the year/date falls outside [1970, 2099] or is invalid.
 */
export function resolveWeekSpec(
  week: string,
  todayLocalDate: string,
): { weekStart: string; weekEnd: string; nextMonday: string } | null {
  let weekStart: string;
  if (week === 'current') {
    if (!isSupportedLocalDate(todayLocalDate)) return null;
    weekStart = getMondayOfIsoWeek(todayLocalDate);
  } else if (/^(\d{4})-W(\d{2})$/.test(week)) {
    const match = /^(\d{4})-W(\d{2})$/.exec(week)!;
    const year = Number(match[1]);
    const weekNum = Number(match[2]);
    if (year < MIN_SUPPORTED_YEAR || year > MAX_SUPPORTED_YEAR) return null;
    if (weekNum < 1 || weekNum > 53) return null;
    // Jan 4 is always in ISO week 1; use setUTCFullYear to avoid 0..99 -> 1900..1999 remapping
    const jan4 = new Date(0);
    jan4.setUTCFullYear(year, 0, 4);
    jan4.setUTCHours(0, 0, 0, 0);
    const jan4Day = jan4.getUTCDay() === 0 ? 7 : jan4.getUTCDay();
    const week1Monday = new Date(jan4.getTime());
    week1Monday.setUTCDate(jan4.getUTCDate() - (jan4Day - 1));
    week1Monday.setUTCDate(week1Monday.getUTCDate() + (weekNum - 1) * 7);
    weekStart = formatDbDate(week1Monday);
  } else {
    if (!isSupportedLocalDate(week)) return null;
    weekStart = getMondayOfIsoWeek(week);
  }
  const weekEnd = addLocalDays(weekStart, 6);
  const nextMonday = addLocalDays(weekStart, 7);
  return { weekStart, weekEnd, nextMonday };
}
