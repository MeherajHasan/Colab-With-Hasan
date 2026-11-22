import 'server-only';
import type { createAdminClient } from '@/lib/supabase/admin';
import type { TaskAssignee } from './types';

type Admin = ReturnType<typeof createAdminClient>;

/** True when the task_assignees migration hasn't been run in Supabase yet. */
export function isMissingAssigneesTable(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    Boolean(error.message && error.message.includes('task_assignees'))
  );
}

/**
 * Fetches task_assignees rows for a set of task IDs, grouped by task_id.
 * Returns `null` if the task_assignees table does not exist yet (pre-migration fallback).
 */
export async function fetchTaskAssigneesMap(
  admin: Admin,
  taskIds: string[]
): Promise<Map<string, TaskAssignee[]> | null> {
  if (taskIds.length === 0) return new Map();

  const { data, error } = await admin
    .from('task_assignees')
    .select('task_id, user_id, assigned_at, completed_at, completed_by')
    .in('task_id', taskIds)
    .order('assigned_at', { ascending: true });

  if (error) {
    if (isMissingAssigneesTable(error)) return null;
    console.error('fetchTaskAssigneesMap error:', error);
    return null;
  }

  const map = new Map<string, TaskAssignee[]>();
  for (const row of (data || []) as TaskAssignee[]) {
    const list = map.get(row.task_id);
    if (list) list.push(row);
    else map.set(row.task_id, [row]);
  }
  return map;
}

/** Returns normalized TaskAssignee records for a single task (with legacy assigned_to fallback). */
export async function getTaskAssigneeRecords(
  admin: Admin,
  task: {
    id: string;
    assigned_to: string | null;
    status?: string | null;
    completed_at?: string | null;
    completed_by?: string | null;
    created_at?: string | null;
  }
): Promise<TaskAssignee[]> {
  const { data, error } = await admin
    .from('task_assignees')
    .select('task_id, user_id, assigned_at, completed_at, completed_by')
    .eq('task_id', task.id)
    .order('assigned_at', { ascending: true });

  if (!error && data && data.length > 0) {
    return data as TaskAssignee[];
  }

  if (error && !isMissingAssigneesTable(error)) {
    console.error('getTaskAssigneeRecords error:', error);
  }

  if (task.assigned_to) {
    const done = task.status === 'completed';
    return [
      {
        task_id: task.id,
        user_id: task.assigned_to,
        assigned_at: task.created_at || new Date().toISOString(),
        completed_at: done ? task.completed_at || new Date().toISOString() : null,
        completed_by: done ? task.completed_by || task.assigned_to : null,
      },
    ];
  }

  return [];
}

/** Returns all unique assignee user IDs for a task. */
export async function getTaskAssigneeIds(
  admin: Admin,
  task: { id: string; assigned_to: string | null }
): Promise<string[]> {
  const records = await getTaskAssigneeRecords(admin, task);
  return records.map((r) => r.user_id);
}

/**
 * Removes a user from task_assignees (scoped to a project when projectId is provided,
 * or globally when deleting a user). Keeps shared tasks assigned to remaining co-assignees,
 * syncs `tasks.assigned_to`, and recomputes task completion under Model B if all remaining
 * assignees have already signed off.
 */
export async function removeUserFromTaskAssignees(
  admin: Admin,
  userId: string,
  projectId?: string
): Promise<void> {
  // 1. Find all tasks in scope where this user is assigned via task_assignees
  let affectedTaskIds: string[] = [];

  if (projectId) {
    const { data: projectTasks } = await admin
      .from('tasks')
      .select('id')
      .eq('project_id', projectId);
    const projectTaskIds = (projectTasks || []).map((t) => t.id as string);
    if (projectTaskIds.length > 0) {
      const { data: rows, error } = await admin
        .from('task_assignees')
        .select('task_id')
        .eq('user_id', userId)
        .in('task_id', projectTaskIds);

      if (!error && rows) {
        affectedTaskIds = [...new Set(rows.map((r) => r.task_id as string))];
        if (affectedTaskIds.length > 0) {
          await admin
            .from('task_assignees')
            .delete()
            .eq('user_id', userId)
            .in('task_id', affectedTaskIds);
        }
      }
    }
  } else {
    const { data: rows, error } = await admin
      .from('task_assignees')
      .select('task_id')
      .eq('user_id', userId);

    if (!error && rows) {
      affectedTaskIds = [...new Set(rows.map((r) => r.task_id as string))];
      if (affectedTaskIds.length > 0) {
        await admin.from('task_assignees').delete().eq('user_id', userId);
      }
    }
  }

  // 2. For each affected task, update legacy tasks.assigned_to & recompute status under Model B
  if (affectedTaskIds.length > 0) {
    const remainingMap = await fetchTaskAssigneesMap(admin, affectedTaskIds);
    const { data: taskRows } = await admin
      .from('tasks')
      .select('id, status')
      .in('id', affectedTaskIds);

    const statusById = new Map((taskRows || []).map((t) => [t.id as string, t.status as string]));

    await Promise.all(
      affectedTaskIds.map(async (tid) => {
        const remaining = remainingMap?.get(tid) || [];
        const nextPrimary = remaining[0]?.user_id ?? null;
        const updatePayload: Record<string, unknown> = { assigned_to: nextPrimary };

        // Under Model B: if remaining assignees exist and ALL of them already signed off, complete the task
        if (
          remaining.length > 0 &&
          remaining.every((r) => Boolean(r.completed_at)) &&
          statusById.get(tid) !== 'completed'
        ) {
          const latest = remaining
            .map((r) => r.completed_at)
            .filter((d): d is string => Boolean(d))
            .sort()
            .pop();
          updatePayload.status = 'completed';
          updatePayload.completed_at = latest || new Date().toISOString();
          updatePayload.completed_by = remaining[remaining.length - 1]?.completed_by ?? nextPrimary;
        }

        await admin.from('tasks').update(updatePayload).eq('id', tid);
      })
    );
  }

  // 3. Also clear any legacy tasks.assigned_to rows that weren't in task_assignees
  let legacyQuery = admin
    .from('tasks')
    .update({ assigned_to: null })
    .eq('assigned_to', userId);
  if (projectId) {
    legacyQuery = legacyQuery.eq('project_id', projectId);
  }
  await legacyQuery;
}
