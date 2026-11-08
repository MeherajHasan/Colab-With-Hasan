import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import type { ActivityAction } from '@/lib/types';

// Shared helper for the per-project activity history (table public.activity_log).
// Call it from server actions AFTER the change succeeded, preferably inside next/server
// `after()` so the user doesn't wait for it. It never throws.

export async function logActivity({
  projectId,
  actorId,
  action,
  summary,
  taskId = null,
}: {
  projectId: string;
  /** Who did it (profiles.id); null for system actions such as reminders */
  actorId: string | null;
  action: ActivityAction;
  /** Shown after the actor's name, e.g. 'completed "Write the introduction"' */
  summary: string;
  taskId?: string | null;
}) {
  try {
    const admin = createAdminClient();
    const { error } = await admin.from('activity_log').insert({
      project_id: projectId,
      actor_id: actorId,
      action,
      task_id: taskId,
      summary: summary.slice(0, 500),
    });
    // 42P01 = table missing (migration not run yet): stay quiet, the app works without it
    if (error && error.code !== '42P01') console.error('logActivity failed:', error);
  } catch (err) {
    console.error('logActivity failed:', err);
  }
}

/** Shortens a title for activity summaries. */
export function quoteTitle(title: string | null | undefined, max = 80) {
  const t = (title ?? '').trim();
  return `"${t.length > max ? `${t.slice(0, max - 1)}…` : t}"`;
}
