'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  FilePlus2,
  FolderPlus,
  History,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  PlusCircle,
  RotateCcw,
  Settings2,
  Star,
  StarOff,
  Trash2,
  UserMinus,
  UserPlus,
  Video,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { createClient } from '@/lib/supabase/client';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { getProjectActivity, type ActivityFeedEntry } from '@/app/actions/activity';
import type { ActivityAction } from '@/lib/types';

interface ActivityFeedProps {
  projectId: string;
  /** First page, if the server already loaded it; otherwise it is loaded on mount */
  initialEntries?: ActivityFeedEntry[];
  /** Whether more entries exist after `initialEntries` */
  initialHasMore?: boolean;
  /** Opens a task (entries that mention a task become clickable when this returns true for its id) */
  canOpenTask?: (taskId: string) => boolean;
  onOpenTask?: (taskId: string) => void;
}

const PAGE_SIZE = 30;

const ACTION_ICONS: Partial<Record<ActivityAction, { icon: LucideIcon; className: string }>> = {
  project_created: { icon: FolderPlus, className: 'text-accent' },
  project_updated: { icon: Settings2, className: 'text-text-secondary' },
  project_archived: { icon: Archive, className: 'text-warning' },
  project_unarchived: { icon: ArchiveRestore, className: 'text-accent' },
  member_added: { icon: UserPlus, className: 'text-success' },
  member_removed: { icon: UserMinus, className: 'text-danger' },
  task_created: { icon: PlusCircle, className: 'text-accent' },
  task_edited: { icon: Pencil, className: 'text-text-secondary' },
  task_completed: { icon: CheckCircle2, className: 'text-success' },
  task_reopened: { icon: RotateCcw, className: 'text-warning' },
  task_reassigned: { icon: ArrowRightLeft, className: 'text-accent' },
  task_deleted: { icon: Trash2, className: 'text-danger' },
  task_reset: { icon: RotateCcw, className: 'text-warning' },
  task_due_date_changed: { icon: CalendarClock, className: 'text-accent' },
  comment_added: { icon: MessageSquare, className: 'text-text-secondary' },
  attachment_added: { icon: Paperclip, className: 'text-accent' },
  attachment_removed: { icon: Paperclip, className: 'text-text-muted' },
  attachment_starred: { icon: Star, className: 'text-warning' },
  attachment_unstarred: { icon: StarOff, className: 'text-text-muted' },
  project_file_added: { icon: FilePlus2, className: 'text-accent' },
  project_file_removed: { icon: Trash2, className: 'text-danger' },
  meeting_scheduled: { icon: Video, className: 'text-accent' },
  meeting_updated: { icon: CalendarClock, className: 'text-text-secondary' },
  meeting_deleted: { icon: Trash2, className: 'text-danger' },
};
const FALLBACK_ICON = { icon: History, className: 'text-text-muted' };

function relativeTime(iso: string, now: number) {
  const diff = Math.max(0, now - new Date(iso).getTime());
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function dayKey(d: Date) {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string, now: number) {
  const d = new Date(iso);
  const today = new Date(now);
  const yesterday = new Date(now - 86400000);
  if (dayKey(d) === dayKey(today)) return 'Today';
  if (dayKey(d) === dayKey(yesterday)) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** Newest first, without duplicates */
function mergeEntries(...lists: ActivityFeedEntry[][]) {
  const byId = new Map<string, ActivityFeedEntry>();
  for (const list of lists) for (const e of list) if (!byId.has(e.id)) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) =>
    a.created_at === b.created_at ? b.id.localeCompare(a.id) : b.created_at.localeCompare(a.created_at)
  );
}

/** Project activity history: who did what, newest first, with live updates. */
export function ActivityFeed({
  projectId,
  initialEntries,
  initialHasMore = false,
  canOpenTask,
  onOpenTask,
}: ActivityFeedProps) {
  const [entries, setEntries] = useState<ActivityFeedEntry[]>(initialEntries ?? []);
  const [hasMore, setHasMore] = useState(initialEntries ? initialHasMore : false);
  const [loading, setLoading] = useState(!initialEntries);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const entriesRef = useRef(entries);
  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  // First page (when not passed in)
  const loadFirstPage = useCallback(async () => {
    const res = await getProjectActivity(projectId, { limit: PAGE_SIZE });
    if (res.error) {
      setError(res.error);
    } else {
      setError(null);
      setEntries((prev) => mergeEntries(res.entries, prev));
      setHasMore(res.hasMore);
    }
    setNow(Date.now());
    setLoading(false);
  }, [projectId]);

  useEffect(() => {
    if (initialEntries) return;
    let cancelled = false;
    getProjectActivity(projectId, { limit: PAGE_SIZE }).then((res) => {
      if (cancelled) return;
      if (res.error) setError(res.error);
      else {
        setEntries(res.entries);
        setHasMore(res.hasMore);
      }
      setNow(Date.now());
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, initialEntries]);

  // Keep relative times fresh
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);

  // Live updates: new rows for this project are fetched again through the server action,
  // which adds the actor's name. Unfiltered listener checked against project_id (RLS limits
  // delivery to projects this user can see); bursts (e.g. a batch of tasks) load once.
  useEffect(() => {
    if (!isSupabaseConfigured()) return; // preview mode: no live connection
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const refreshNewest = async () => {
      timer = null;
      const res = await getProjectActivity(projectId, { limit: PAGE_SIZE });
      if (res.error) return;
      const known = new Set(entriesRef.current.map((e) => e.id));
      const overlaps = res.entries.some((e) => known.has(e.id));
      if (!overlaps && entriesRef.current.length > 0) {
        // More new entries than one page: start over from the newest page
        setEntries(res.entries);
        setHasMore(true);
      } else {
        setEntries((prev) => mergeEntries(res.entries, prev));
        if (entriesRef.current.length === 0) setHasMore(res.hasMore);
      }
      setNow(Date.now());
    };

    const channel = supabase
      .channel(`project-activity-${projectId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'activity_log' }, (payload) => {
        const row = payload.new as { project_id?: string } | null;
        if (row?.project_id !== projectId) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(refreshNewest, 400);
      })
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [projectId]);

  const loadMore = async () => {
    const oldest = entries[entries.length - 1];
    if (!oldest || loadingMore) return;
    setLoadingMore(true);
    const res = await getProjectActivity(projectId, { before: oldest.created_at, limit: PAGE_SIZE });
    if (res.error) setError(res.error);
    else {
      setEntries((prev) => mergeEntries(prev, res.entries));
      setHasMore(res.hasMore);
    }
    setLoadingMore(false);
  };

  if (loading) {
    return (
      <div className="card flex items-center justify-center gap-2 py-10 text-sm text-text-muted">
        <Loader2 size={16} className="animate-spin" />
        Loading activity…
      </div>
    );
  }

  if (error && entries.length === 0) {
    return (
      <div className="card text-center py-10">
        <p className="text-sm text-text-muted mb-3">{error}</p>
        <button
          className="btn btn-secondary btn-sm"
          onClick={() => {
            setLoading(true);
            loadFirstPage();
          }}
        >
          Try again
        </button>
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="card text-center py-12">
        <History size={28} className="mx-auto mb-3 text-text-muted" />
        <p className="text-text-muted text-lg mb-1">No activity yet</p>
        <p className="text-text-muted text-sm">
          New tasks, completed work, comments and project changes will show up here.
        </p>
      </div>
    );
  }

  // Group by day
  const groups: { label: string; items: ActivityFeedEntry[] }[] = [];
  for (const entry of entries) {
    const label = dayLabel(entry.created_at, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(entry);
    else groups.push({ label, items: [entry] });
  }

  return (
    <div className="rounded-[2px] border border-hairline bg-surface overflow-hidden">
      {groups.map((group) => (
        <section key={group.label} aria-label={group.label}>
          <h3 className="px-4 py-2 font-display text-xs font-medium text-slate bg-paper/70 border-b border-hairline flex items-center gap-2">
            <span aria-hidden="true" className="w-1.5 h-1.5 bg-signal inline-block" />
            <span>{group.label}</span>
          </h3>
          <ul className="divide-y divide-hairline">
            {group.items.map((entry) => {
              const { icon: Icon, className: iconClass } = ACTION_ICONS[entry.action] ?? FALLBACK_ICON;
              const name = entry.actor?.display_name || 'System';
              const clickable = !!entry.task_id && !!onOpenTask && (canOpenTask?.(entry.task_id) ?? true);
              const content = (
                <>
                  <span className="relative mt-0.5 shrink-0">
                    <Avatar name={name} src={entry.actor?.avatar_url} size="md" />
                    <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-[2px] bg-surface border border-hairline">
                      <Icon size={10} className={iconClass} aria-hidden />
                    </span>
                  </span>
                  <span className="min-w-0 flex-1 text-sm leading-snug">
                    <span className="font-display font-medium text-ink">{name}</span>{' '}
                    <span className="font-serif text-slate break-words">{entry.summary}</span>
                    <time
                      dateTime={entry.created_at}
                      title={new Date(entry.created_at).toLocaleString()}
                      className="block sm:inline sm:ml-1.5 font-display tabular-nums text-xs text-slate"
                      suppressHydrationWarning
                    >
                      <span className="hidden sm:inline">· </span>
                      {relativeTime(entry.created_at, now)}
                    </time>
                  </span>
                </>
              );
              return (
                <li key={entry.id}>
                  {clickable ? (
                    <button
                      type="button"
                      onClick={() => onOpenTask?.(entry.task_id!)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-glow-surface focus-visible:bg-glow-surface cursor-pointer"
                    >
                      {content}
                    </button>
                  ) : (
                    <div className="flex items-start gap-3 px-4 py-3">{content}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {(hasMore || error) && (
        <div className="flex flex-col items-center gap-2 border-t border-hairline px-4 py-3">
          {error && <p className="font-display text-xs text-status-danger">{error}</p>}
          {hasMore && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={loadMore}
              disabled={loadingMore}
            >
              {loadingMore && <Loader2 size={14} className="animate-spin" />}
              {loadingMore ? 'Loading…' : 'Load more'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
