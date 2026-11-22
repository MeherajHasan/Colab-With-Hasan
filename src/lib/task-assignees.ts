import type { Task, TaskAssignee } from './types';

/**
 * Normalizes a task's assignees list.
 * Uses `task.assignees` when available (from `task_assignees` table), and gracefully
 * falls back to legacy `task.assigned_to` before migration or in mock data.
 */
export function getAssigneeRecords(
  task: Pick<Task, 'id' | 'assigned_to' | 'assignees' | 'status' | 'completed_at' | 'completed_by' | 'created_at'>
): TaskAssignee[] {
  if (Array.isArray(task.assignees) && task.assignees.length > 0) {
    return task.assignees;
  }
  // If assignees was explicitly loaded as an empty array AND assigned_to is null, it is unassigned.
  if (Array.isArray(task.assignees) && task.assignees.length === 0 && !task.assigned_to) {
    return [];
  }
  if (task.assigned_to) {
    return [
      {
        task_id: task.id,
        user_id: task.assigned_to,
        assigned_at: task.created_at || '',
        completed_at: task.status === 'completed' ? task.completed_at || task.created_at || '' : null,
        completed_by: task.status === 'completed' ? task.completed_by || task.assigned_to : null,
      },
    ];
  }
  return [];
}

/** Unique user IDs assigned to a task. */
export function getAssigneeIds(
  task: Pick<Task, 'id' | 'assigned_to' | 'assignees' | 'status' | 'completed_at' | 'completed_by' | 'created_at'>
): string[] {
  return getAssigneeRecords(task).map((a) => a.user_id);
}

/** True when 2+ collaborators are assigned to the same task. */
export function isSharedTask(
  task: Pick<Task, 'id' | 'assigned_to' | 'assignees' | 'status' | 'completed_at' | 'completed_by' | 'created_at'>
): boolean {
  return getAssigneeRecords(task).length > 1;
}

/** True if `userId` is one of this task's assignees. */
export function isUserAssigned(
  task: Pick<Task, 'id' | 'assigned_to' | 'assignees' | 'status' | 'completed_at' | 'completed_by' | 'created_at'>,
  userId: string
): boolean {
  return getAssigneeRecords(task).some((a) => a.user_id === userId);
}

/**
 * Under Model B (individual sign-off):
 * - For a shared task, returns true when this specific user has checked off their part (or task is overall completed).
 * - For a solo task, returns true when the task status is 'completed'.
 */
export function hasUserCompleted(
  task: Pick<Task, 'id' | 'assigned_to' | 'assignees' | 'status' | 'completed_at' | 'completed_by' | 'created_at'>,
  userId: string
): boolean {
  const records = getAssigneeRecords(task);
  if (records.length <= 1) {
    return task.status === 'completed';
  }
  const mine = records.find((a) => a.user_id === userId);
  if (!mine) return task.status === 'completed';
  return Boolean(mine.completed_at) || task.status === 'completed';
}

/** Per-assignee sign-off summary for shared tasks (e.g. 2 of 3 done). */
export function getCompletionSummary(
  task: Pick<Task, 'id' | 'assigned_to' | 'assignees' | 'status' | 'completed_at' | 'completed_by' | 'created_at'>
): { completedCount: number; totalCount: number; isAllDone: boolean } {
  const records = getAssigneeRecords(task);
  const totalCount = records.length;
  if (totalCount === 0) {
    return {
      completedCount: task.status === 'completed' ? 1 : 0,
      totalCount: 0,
      isAllDone: task.status === 'completed',
    };
  }
  if (task.status === 'completed') {
    return { completedCount: totalCount, totalCount, isAllDone: true };
  }
  const completedCount = records.filter((a) => Boolean(a.completed_at)).length;
  return {
    completedCount,
    totalCount,
    isAllDone: completedCount === totalCount,
  };
}
