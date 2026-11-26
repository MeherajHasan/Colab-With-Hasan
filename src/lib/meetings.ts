// Shared pure helpers for Project Meetings (client & server safe).
// All scheduling & display defaults to Bangladesh Standard Time (Asia/Dhaka, UTC+06:00, no DST).

export type MeetingPhase = 'ongoing' | 'upcoming' | 'previous';

export const MEETING_TIMEZONE = 'Asia/Dhaka';
export const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
export const ONE_DAY_MS = 24 * 60 * 60 * 1000;
// Daily cron runs at 03:00 UTC (09:00 BST) with up to ~60m Vercel Hobby jitter; add 75m buffer.
export const DAILY_CRON_UTC_HOUR = 3;
export const DAILY_CRON_JITTER_BUFFER_MS = 75 * 60 * 1000;

/**
 * Determines whether a meeting should trigger an immediate reminder email upon creation/update
 * rather than waiting for the daily 09:00 BST (03:00 UTC) reminder cron.
 *
 * Returns `true` when the meeting has not yet ended AND either:
 * 1. It starts within 24 hours (`startMs - nowMs <= ONE_DAY_MS`), OR
 * 2. It starts before the next daily 03:00 UTC cron run + 75m jitter buffer (closing the
 *    ~24h–25h blind spot right after today's cron run).
 */
export function shouldSendImmediateMeetingEmail(
  startMs: number,
  endMs: number,
  nowMs = Date.now()
): boolean {
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return false;
  if (endMs <= nowMs) return false;
  if (startMs - nowMs <= ONE_DAY_MS) return true;

  const nowDate = new Date(nowMs);
  let nextCronUtcMs = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate(),
    DAILY_CRON_UTC_HOUR,
    0,
    0,
    0
  );
  if (nextCronUtcMs <= nowMs) {
    nextCronUtcMs += ONE_DAY_MS;
  }

  return startMs <= nextCronUtcMs + DAILY_CRON_JITTER_BUFFER_MS;
}

/**
 * Validates and normalizes a Google Meet link strictly to `https://meet.google.com/...`.
 * Accepts users pasting `meet.google.com/abc-defg-hij` without protocol and prepends `https://`.
 * Returns `{ url }` on success or `{ error }` if invalid or unsafe.
 */
export function normalizeGoogleMeetUrl(
  raw: string
): { url: string; error?: undefined } | { url?: undefined; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: 'Please enter a Google Meet link.' };
  }
  if (trimmed.length > 500) {
    return { error: 'Meeting link is too long.' };
  }

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    return { error: 'Please enter a valid Google Meet link (e.g. https://meet.google.com/abc-defg-hij).' };
  }

  if (parsed.protocol !== 'https:') {
    return { error: 'Google Meet link must use https://.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'meet.google.com') {
    return { error: 'Please enter an official Google Meet link (https://meet.google.com/...).' };
  }

  // Require a non-empty meeting path segment (e.g. /abc-defg-hij or /lookup/...)
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (!cleanPath || cleanPath === '/') {
    return { error: 'Include the meeting room code in the URL (e.g. https://meet.google.com/abc-defg-hij).' };
  }

  if (parsed.username || parsed.password) {
    return { error: 'Meeting link cannot contain credentials.' };
  }

  if (parsed.port) {
    return { error: 'Meeting link cannot specify a custom port.' };
  }

  return { url: parsed.toString() };
}

/**
 * Converts a Bangladesh Standard Time (Asia/Dhaka, UTC+06:00) date + time pair
 * (`YYYY-MM-DD`, `HH:mm`) into an exact UTC ISO string.
 */
export function dhakaDateTimeToUtcIso(dateStr: string, timeStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  if (!/^\d{2}:\d{2}$/.test(timeStr)) return null;

  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);

  if (
    !Number.isInteger(y) ||
    !Number.isInteger(m) ||
    !Number.isInteger(d) ||
    !Number.isInteger(hh) ||
    !Number.isInteger(mm) ||
    m < 1 ||
    m > 12 ||
    d < 1 ||
    d > 31 ||
    hh < 0 ||
    hh > 23 ||
    mm < 0 ||
    mm > 59
  ) {
    return null;
  }

  // Verify calendar validity (e.g. reject Feb 30)
  const checkUtc = new Date(Date.UTC(y, m - 1, d));
  if (
    checkUtc.getUTCFullYear() !== y ||
    checkUtc.getUTCMonth() !== m - 1 ||
    checkUtc.getUTCDate() !== d
  ) {
    return null;
  }

  const utcMs = Date.UTC(y, m - 1, d, hh, mm, 0, 0) - DHAKA_OFFSET_MS;
  const dt = new Date(utcMs);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

/**
 * Extracts `YYYY-MM-DD` and `HH:mm` in Bangladesh Standard Time (`Asia/Dhaka`)
 * from any UTC ISO timestamp.
 */
export function utcIsoToDhakaParts(iso: string): { date: string; time: string } {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) {
    return getDefaultDhakaParts();
  }
  const dhaka = new Date(ms + DHAKA_OFFSET_MS);
  const y = dhaka.getUTCFullYear();
  const m = String(dhaka.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dhaka.getUTCDate()).padStart(2, '0');
  const hh = String(dhaka.getUTCHours()).padStart(2, '0');
  const mm = String(dhaka.getUTCMinutes()).padStart(2, '0');
  return { date: `${y}-${m}-${d}`, time: `${hh}:${mm}` };
}

/** Default form values: today (or tomorrow if past 9 PM BST) at 9:00 PM Bangladesh time. */
export function getDefaultDhakaParts(nowMs = Date.now()): { date: string; time: string } {
  const dhakaNow = new Date(nowMs + DHAKA_OFFSET_MS);
  const target = new Date(dhakaNow.getTime());
  if (dhakaNow.getUTCHours() >= 21) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  const y = target.getUTCFullYear();
  const m = String(target.getUTCMonth() + 1).padStart(2, '0');
  const d = String(target.getUTCDate()).padStart(2, '0');
  return { date: `${y}-${m}-${d}`, time: '21:00' };
}

/** Returns YYYY-MM-DD in Asia/Dhaka for a given epoch ms. */
export function getDhakaDateString(ms = Date.now()): string {
  const dhaka = new Date(ms + DHAKA_OFFSET_MS);
  const y = dhaka.getUTCFullYear();
  const m = String(dhaka.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dhaka.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Dynamically derives a meeting's live status purely from `(startsAt, durationMinutes)` vs `nowMs`.
 * - `now < startsAt` -> `'upcoming'`
 * - `startsAt <= now < endsAt` -> `'ongoing'`
 * - `now >= endsAt` -> `'previous'`
 */
export function getMeetingPhase(
  startsAt: string,
  durationMinutes: number,
  nowMs = Date.now()
): MeetingPhase {
  const startMs = new Date(startsAt).getTime();
  if (Number.isNaN(startMs)) return 'previous';
  const safeDuration = Math.max(5, Number(durationMinutes) || 60);
  const endMs = startMs + safeDuration * 60 * 1000;

  if (nowMs < startMs) return 'upcoming';
  if (nowMs < endMs) return 'ongoing';
  return 'previous';
}

/**
 * Returns the soonest future phase-transition boundary (start or end ms) across a list of meetings,
 * so UI components can schedule an exact timer to flip Upcoming -> Ongoing -> Previous on the dot.
 */
export function getNextMeetingBoundaryMs(
  meetings: Array<{ starts_at: string; duration_minutes: number }>,
  nowMs = Date.now()
): number | null {
  let soonest: number | null = null;
  for (const m of meetings) {
    const startMs = new Date(m.starts_at).getTime();
    if (Number.isNaN(startMs)) continue;
    const endMs = startMs + Math.max(5, Number(m.duration_minutes) || 60) * 60 * 1000;

    if (startMs > nowMs && (soonest === null || startMs < soonest)) {
      soonest = startMs;
    } else if (endMs > nowMs && (soonest === null || endMs < soonest)) {
      soonest = endMs;
    }
  }
  return soonest;
}

/** Formats meeting date & time range clearly in Bangladesh Standard Time (Asia/Dhaka). */
export function formatMeetingDateTimeDhaka(
  startsAt: string,
  durationMinutes: number
): { dateLabel: string; timeRangeLabel: string; fullLabel: string } {
  const startDate = new Date(startsAt);
  if (Number.isNaN(startDate.getTime())) {
    return { dateLabel: 'Invalid date', timeRangeLabel: '', fullLabel: 'Invalid date' };
  }

  const safeDuration = Math.max(5, Number(durationMinutes) || 60);
  const endDate = new Date(startDate.getTime() + safeDuration * 60 * 1000);

  const dateLabel = new Intl.DateTimeFormat('en-GB', {
    timeZone: MEETING_TIMEZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(startDate);

  const timeFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: MEETING_TIMEZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  const startLabel = timeFmt.format(startDate);
  const endLabel = timeFmt.format(endDate);
  const timeRangeLabel = `${startLabel} – ${endLabel} BST`;

  return {
    dateLabel,
    timeRangeLabel,
    fullLabel: `${dateLabel} · ${timeRangeLabel} (${safeDuration} min)`,
  };
}

/** Human-friendly relative status label for live UI badges. */
export function formatMeetingCountdown(
  startsAt: string,
  durationMinutes: number,
  nowMs = Date.now()
): string {
  const startMs = new Date(startsAt).getTime();
  if (Number.isNaN(startMs)) return '';
  const safeDuration = Math.max(5, Number(durationMinutes) || 60);
  const endMs = startMs + safeDuration * 60 * 1000;

  if (nowMs < startMs) {
    const diffMin = Math.ceil((startMs - nowMs) / 60_000);
    if (diffMin <= 1) return 'Starts in <1 min';
    if (diffMin < 60) return `Starts in ${diffMin} min`;
    const hours = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    if (hours < 24) return mins > 0 ? `Starts in ${hours}h ${mins}m` : `Starts in ${hours}h`;
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `Starts in ${days}d ${remHours}h` : `Starts in ${days}d`;
  }

  if (nowMs < endMs) {
    const leftMin = Math.max(1, Math.ceil((endMs - nowMs) / 60_000));
    if (leftMin < 60) return `Live now · ${leftMin}m left`;
    const h = Math.floor(leftMin / 60);
    const m = leftMin % 60;
    return m > 0 ? `Live now · ${h}h ${m}m left` : `Live now · ${h}h left`;
  }

  const agoMin = Math.floor((nowMs - endMs) / 60_000);
  if (agoMin < 60) return agoMin <= 1 ? 'Ended just now' : `Ended ${agoMin}m ago`;
  const agoHours = Math.floor(agoMin / 60);
  if (agoHours < 24) return `Ended ${agoHours}h ago`;
  const agoDays = Math.floor(agoHours / 24);
  return agoDays === 1 ? 'Ended yesterday' : `Ended ${agoDays}d ago`;
}
