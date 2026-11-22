import { AlertTriangle, CalendarDays, Clock } from 'lucide-react';

// Due dates are plain calendar dates (YYYY-MM-DD). "Today" is always worked out in
// Asia/Dhaka so the badge matches the reminder emails, whatever timezone the viewer is in.
export const DUE_DATE_TIME_ZONE = 'Asia/Dhaka';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's date in Asia/Dhaka as YYYY-MM-DD. */
export function todayInDhaka(now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: DUE_DATE_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function toUtcMs(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtcMs(to) - toUtcMs(from)) / 86_400_000);
}

/** "12 Nov", or "12 Nov 2027" when not in the current year. */
export function formatDueDate(date: string, today: string = todayInDhaka()): string {
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(new Date(toUtcMs(date)));
}

/** Shared look for native <input type="date"> (globals.css doesn't style date inputs). */
export const dateInputClass =
  'bg-paper border border-hairline rounded-[2px] text-ink font-display text-sm px-2.5 py-1.5 ' +
  'focus:border-signal focus:outline-none focus:ring-1 focus:ring-signal/40 transition-colors ' +
  '[color-scheme:dark] [.light_&]:[color-scheme:light] disabled:opacity-60';

interface DueDateBadgeProps {
  dueDate: string | null | undefined;
  completed: boolean;
  compact?: boolean;
}

export function DueDateBadge({ dueDate, completed, compact = false }: DueDateBadgeProps) {
  if (!dueDate || !DATE_RE.test(dueDate)) return null;

  const today = todayInDhaka();
  const diff = daysBetween(today, dueDate);
  const pretty = formatDueDate(dueDate, today);

  let tone: 'muted' | 'normal' | 'warning' | 'danger' = 'normal';
  let label = `Due ${pretty}`;
  let short = pretty;
  let Icon = CalendarDays;

  if (completed) {
    tone = 'muted';
  } else if (diff < 0) {
    tone = 'danger';
    label = `Overdue · ${pretty}`;
    short = 'Overdue';
    Icon = AlertTriangle;
  } else if (diff === 0) {
    tone = 'warning';
    label = 'Due today';
    short = 'Today';
    Icon = Clock;
  } else if (diff === 1) {
    tone = 'warning';
    label = 'Due tomorrow';
    short = 'Tomorrow';
    Icon = Clock;
  }

  const toneClass = {
    muted: 'text-slate border-hairline bg-paper',
    normal: 'text-slate bg-paper border-hairline',
    warning: 'text-status-pending bg-status-pending-bg border-status-pending/30',
    danger: 'text-status-danger bg-status-danger-bg border-status-danger/30',
  }[tone];

  const title = completed ? `Was due ${pretty} (completed)` : label;

  return (
    <span
      title={title}
      className={`inline-flex shrink-0 items-center gap-1 rounded-[2px] border font-display tabular-nums font-medium whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-xs'
      } ${toneClass}`}
    >
      <Icon size={compact ? 10 : 12} aria-hidden />
      {compact ? short : label}
    </span>
  );
}
