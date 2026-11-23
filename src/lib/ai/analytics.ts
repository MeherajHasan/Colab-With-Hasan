import 'server-only';
import type { createAdminClient } from '@/lib/supabase/admin';
import { fetchTaskAssigneesMap } from '@/lib/task-assignees-server';
import type { AiBottleneckItem, AiCatchupMetrics, TaskAssignee } from '@/lib/types';
import { isMissingAiTable } from './quota';

type Admin = ReturnType<typeof createAdminClient>;

export interface ProjectHealthAnalysis {
  projectName: string;
  todayDhaka: string;
  metrics: AiCatchupMetrics;
  factsText: string;
}

interface RawTaskRow {
  id: string;
  parent_task_id: string | null;
  assigned_to: string | null;
  title: string;
  description: string | null;
  status: string;
  is_sequential: boolean;
  order_index: number;
  due_date: string | null;
  completed_at: string | null;
  completed_by: string | null;
  created_at: string;
  updated_at: string;
}

interface RawCommentRow {
  id: string;
  task_id: string;
  user_id: string;
  body: string;
  created_at: string;
}

/** Returns today's calendar date (YYYY-MM-DD) in Asia/Dhaka timezone. */
export function getTodayDhaka(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getEffectiveAssignees(
  task: RawTaskRow,
  assigneesMap: Map<string, TaskAssignee[]> | null
): TaskAssignee[] {
  const mapped = assigneesMap?.get(task.id);
  if (mapped && mapped.length > 0) return mapped;

  if (task.assigned_to) {
    const done = task.status === 'completed';
    return [
      {
        task_id: task.id,
        user_id: task.assigned_to,
        assigned_at: task.created_at,
        completed_at: done ? task.completed_at || task.updated_at : null,
        completed_by: done ? task.completed_by || task.assigned_to : null,
      },
    ];
  }

  return [];
}

/**
 * Deterministically analyzes project (or single-task subtree) health:
 * - Overdue pending tasks (Asia/Dhaka calendar comparison)
 * - Stalled sequential head blockers (first pending sequential task in each parent scope blocking downstream siblings)
 * - Incomplete shared tasks under Model B (2+ assignees where 0 < completed < total)
 * - Recent 7-day comments, attachments, and activity log (plus full task description & latest 20 comments in task mode)
 */
export async function analyzeProjectHealth(
  admin: Admin,
  projectId: string,
  opts?: { taskId?: string | null }
): Promise<ProjectHealthAnalysis> {
  const todayDhaka = getTodayDhaka();
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const isTaskScoped = Boolean(opts?.taskId);

  const { data: projectRow } = await admin
    .from('projects')
    .select('id, name, status, target_venue, description')
    .eq('id', projectId)
    .maybeSingle();

  const projectName = (projectRow?.name as string | undefined) || 'Research Project';

  const { data: allTaskRows } = await admin
    .from('tasks')
    .select(
      'id, parent_task_id, assigned_to, title, description, status, is_sequential, order_index, due_date, completed_at, completed_by, created_at, updated_at'
    )
    .eq('project_id', projectId)
    .order('order_index', { ascending: true })
    .order('created_at', { ascending: true });

  const allTasks = (allTaskRows ?? []) as RawTaskRow[];

  const scopedTasks = opts?.taskId
    ? allTasks.filter((t) => t.id === opts.taskId || t.parent_task_id === opts.taskId)
    : allTasks;

  const scopedTaskIds = scopedTasks.map((t) => t.id);
  const assigneesMap = await fetchTaskAssigneesMap(admin, scopedTaskIds);

  // Comments:
  // - Task-scoped mode: fetch latest 20 non-AI comments WITHOUT 7-day cutoff so older task context is included
  // - Project-wide mode: fetch latest 30 non-AI comments from last 7 days
  let loadedComments: RawCommentRow[] = [];

  if (scopedTaskIds.length > 0) {
    let queryWithFlag = admin
      .from('comments')
      .select('id, task_id, user_id, body, is_ai, created_at')
      .in('task_id', scopedTaskIds)
      .order('created_at', { ascending: false })
      .limit(isTaskScoped ? 20 : 30);

    if (!isTaskScoped) {
      queryWithFlag = queryWithFlag.gte('created_at', sevenDaysAgo);
    }

    const { data: commentsWithFlag, error: commentsError } = await queryWithFlag;

    if (commentsError && isMissingAiTable(commentsError)) {
      let legacyQuery = admin
        .from('comments')
        .select('id, task_id, user_id, body, created_at')
        .in('task_id', scopedTaskIds)
        .order('created_at', { ascending: false })
        .limit(isTaskScoped ? 20 : 30);

      if (!isTaskScoped) {
        legacyQuery = legacyQuery.gte('created_at', sevenDaysAgo);
      }

      const { data: legacyComments } = await legacyQuery;
      loadedComments = (legacyComments ?? []) as RawCommentRow[];
    } else {
      loadedComments = (
        (commentsWithFlag ?? []) as Array<RawCommentRow & { is_ai?: boolean }>
      )
        .filter((c) => c.is_ai !== true)
        .map(({ id, task_id, user_id, body, created_at }) => ({
          id,
          task_id,
          user_id,
          body,
          created_at,
        }));
    }
  }

  const recentCommentCount = isTaskScoped
    ? loadedComments.filter((c) => c.created_at >= sevenDaysAgo).length
    : loadedComments.length;

  // Recent attachments (last 7 days)
  let recentAttachmentsQuery = admin
    .from('task_attachments')
    .select('id, task_id, file_name, uploaded_by, created_at')
    .eq('project_id', projectId)
    .gte('created_at', sevenDaysAgo)
    .order('created_at', { ascending: false })
    .limit(20);

  if (opts?.taskId && scopedTaskIds.length > 0) {
    recentAttachmentsQuery = recentAttachmentsQuery.in('task_id', scopedTaskIds);
  }

  const { data: recentAttachmentRows } = await recentAttachmentsQuery;
  const recentAttachments = (recentAttachmentRows ?? []) as Array<{
    id: string;
    task_id: string;
    file_name: string;
    uploaded_by: string | null;
    created_at: string;
  }>;

  // Recent activity entries (last 7 days)
  let activityQuery = admin
    .from('activity_log')
    .select('id, actor_id, action, summary, created_at')
    .eq('project_id', projectId)
    .gte('created_at', sevenDaysAgo)
    .order('created_at', { ascending: false })
    .limit(15);

  if (opts?.taskId && scopedTaskIds.length > 0) {
    activityQuery = activityQuery.in('task_id', scopedTaskIds);
  }

  const { data: activityRows } = await activityQuery;
  const recentActivities = (activityRows ?? []) as Array<{
    id: string;
    actor_id: string | null;
    action: string;
    summary: string;
    created_at: string;
  }>;

  // Gather all referenced profile IDs to resolve human names cleanly
  const profileIds = new Set<string>();
  for (const t of scopedTasks) {
    for (const a of getEffectiveAssignees(t, assigneesMap)) {
      profileIds.add(a.user_id);
    }
  }
  for (const c of loadedComments) profileIds.add(c.user_id);
  for (const a of recentAttachments) {
    if (a.uploaded_by) profileIds.add(a.uploaded_by);
  }
  for (const act of recentActivities) {
    if (act.actor_id) profileIds.add(act.actor_id);
  }

  const nameById = new Map<string, string>();
  if (profileIds.size > 0) {
    const { data: profiles } = await admin
      .from('profiles')
      .select('id, display_name')
      .in('id', [...profileIds]);
    for (const p of profiles ?? []) {
      nameById.set(p.id as string, (p.display_name as string) || 'Collaborator');
    }
  }

  const displayName = (uid: string | null | undefined): string =>
    (uid ? nameById.get(uid) : undefined) || 'Collaborator';

  const taskTitleById = new Map(scopedTasks.map((t) => [t.id, t.title]));

  // 1. Overdue pending tasks
  const overdueBottlenecks: AiBottleneckItem[] = [];
  const overdueFactLines: string[] = [];

  for (const task of scopedTasks) {
    if (task.status === 'pending' && task.due_date && task.due_date < todayDhaka) {
      const assignees = getEffectiveAssignees(task, assigneesMap);
      const pendingNames = assignees
        .filter((a) => !a.completed_at)
        .map((a) => displayName(a.user_id));
      const ownerLabel = pendingNames.length > 0 ? pendingNames.join(', ') : 'Unassigned';
      const detail = `Due ${task.due_date} — waiting on ${ownerLabel}`;

      overdueBottlenecks.push({
        taskId: task.id,
        title: task.title,
        kind: 'overdue',
        detail,
      });
      overdueFactLines.push(`- "${task.title}" (${detail})`);
    }
  }

  // 2. Stalled sequential head blockers (grouped by parent_task_id scope).
  // Only the FIRST pending sequential task in each chain is the true blocker;
  // downstream pending tasks are locked by it and must not be blamed as blockers.
  const seqByScope = new Map<string, RawTaskRow[]>();
  for (const task of scopedTasks) {
    if (!task.is_sequential) continue;
    const scopeKey = task.parent_task_id ?? '__root__';
    const list = seqByScope.get(scopeKey);
    if (list) list.push(task);
    else seqByScope.set(scopeKey, [task]);
  }

  const blockerBottlenecks: AiBottleneckItem[] = [];
  const blockerFactLines: string[] = [];

  for (const siblings of seqByScope.values()) {
    const sorted = [...siblings].sort((a, b) => a.order_index - b.order_index);
    for (const task of sorted) {
      if (task.status !== 'pending') continue;

      const blockedDownstream = sorted.filter(
        (other) => other.status === 'pending' && other.order_index > task.order_index
      );
      if (blockedDownstream.length > 0) {
        const assignees = getEffectiveAssignees(task, assigneesMap);
        const pendingNames = assignees
          .filter((a) => !a.completed_at)
          .map((a) => displayName(a.user_id));
        const ownerLabel = pendingNames.length > 0 ? pendingNames.join(', ') : 'Unassigned';
        const nextBlocked = blockedDownstream
          .slice(0, 2)
          .map((d) => `"${d.title}"`)
          .join(', ');
        const detail = `Blocking ${blockedDownstream.length} sequential step${blockedDownstream.length === 1 ? '' : 's'} (${nextBlocked}${blockedDownstream.length > 2 ? ', …' : ''}) — assigned to ${ownerLabel}`;

        blockerBottlenecks.push({
          taskId: task.id,
          title: task.title,
          kind: 'sequential_blocker',
          detail,
        });
        blockerFactLines.push(`- "${task.title}": ${detail}`);
      }

      // Stop after the head pending sequential task in this scope
      break;
    }
  }

  // 3. Incomplete shared tasks (Model B: 2+ assignees where 0 < completed < total)
  const sharedBottlenecks: AiBottleneckItem[] = [];
  const sharedFactLines: string[] = [];

  for (const task of scopedTasks) {
    if (task.status !== 'pending') continue;
    const assignees = getEffectiveAssignees(task, assigneesMap);
    if (assignees.length < 2) continue;

    const signedOff = assignees
      .filter((a) => Boolean(a.completed_at))
      .map((a) => displayName(a.user_id));
    const stillPending = assignees
      .filter((a) => !a.completed_at)
      .map((a) => displayName(a.user_id));

    if (signedOff.length > 0 && stillPending.length > 0) {
      const detail = `${signedOff.length}/${assignees.length} signed off (Done: ${signedOff.join(', ')}; Waiting on: ${stillPending.join(', ')})`;
      sharedBottlenecks.push({
        taskId: task.id,
        title: task.title,
        kind: 'shared_pending',
        detail,
      });
      sharedFactLines.push(`- "${task.title}": ${detail}`);
    }
  }

  const totalTasks = scopedTasks.length;
  const completedTasks = scopedTasks.filter((t) => t.status === 'completed').length;
  const bottlenecks: AiBottleneckItem[] = [
    ...overdueBottlenecks,
    ...blockerBottlenecks,
    ...sharedBottlenecks,
  ].slice(0, 15);

  const metrics: AiCatchupMetrics = {
    totalTasks,
    completedTasks,
    overdueCount: overdueBottlenecks.length,
    sequentialBlockerCount: blockerBottlenecks.length,
    pendingSharedCount: sharedBottlenecks.length,
    recentCommentCount,
    recentAttachmentCount: recentAttachments.length,
    bottlenecks,
  };

  // Compact structured facts digest for Lumi LLM synthesis
  const sections: string[] = [
    `Project: ${projectName}`,
    ...(projectRow?.status ? [`Status: ${projectRow.status as string}`] : []),
    ...(projectRow?.target_venue ? [`Target Venue: ${projectRow.target_venue as string}`] : []),
    `Date (Asia/Dhaka): ${todayDhaka}`,
    `Progress: ${completedTasks}/${totalTasks} tasks completed`,
  ];

  // In task-scoped mode, include the focused task's details and description (capped at 1500 chars)
  if (opts?.taskId) {
    const focusTask = scopedTasks.find((t) => t.id === opts.taskId);
    if (focusTask) {
      sections.push(
        '',
        `Focused Task: "${focusTask.title}" (status: ${focusTask.status}, due: ${focusTask.due_date || 'None'})`
      );
      const trimmedDesc = focusTask.description?.trim();
      if (trimmedDesc) {
        sections.push(`Task Description:\n${trimmedDesc.slice(0, 1500)}`);
      }
      const subtasks = scopedTasks.filter((t) => t.parent_task_id === focusTask.id);
      if (subtasks.length > 0) {
        sections.push(
          `Subtasks (${subtasks.filter((s) => s.status === 'completed').length}/${subtasks.length} done):`,
          ...subtasks.slice(0, 12).map((s) => `- [${s.status}] ${s.title}`)
        );
      }
    }
  }

  if (overdueFactLines.length > 0) {
    sections.push(
      '',
      `Overdue Pending Tasks (${overdueFactLines.length}):`,
      ...overdueFactLines.slice(0, 8)
    );
  } else {
    sections.push('', 'Overdue Pending Tasks: None');
  }

  if (blockerFactLines.length > 0) {
    sections.push(
      '',
      `Stalled Sequential Blockers (${blockerFactLines.length}):`,
      ...blockerFactLines.slice(0, 8)
    );
  }

  if (sharedFactLines.length > 0) {
    sections.push(
      '',
      `Partially Signed-Off Shared Tasks (${sharedFactLines.length}):`,
      ...sharedFactLines.slice(0, 8)
    );
  }

  if (loadedComments.length > 0) {
    const commentHeading = isTaskScoped
      ? `Task Discussion Comments (latest ${loadedComments.length}, ${recentCommentCount} in last 7 days):`
      : `Recent Collaborator Comments (last 7 days: ${recentCommentCount}):`;

    sections.push(
      '',
      commentHeading,
      ...loadedComments.slice(0, isTaskScoped ? 12 : 6).map((c) => {
        const taskTitle = taskTitleById.get(c.task_id) || 'Task';
        const snippet = c.body.replace(/\s+/g, ' ').trim().slice(0, 220);
        return `- [${c.created_at.slice(0, 10)}] ${displayName(c.user_id)} on "${taskTitle}": ${snippet}`;
      })
    );
  }

  if (recentAttachments.length > 0) {
    sections.push(
      '',
      `Recent File Uploads (last 7 days: ${recentAttachments.length}):`,
      ...recentAttachments.slice(0, 6).map((a) => {
        const taskTitle = taskTitleById.get(a.task_id) || 'Task';
        return `- [${a.created_at.slice(0, 10)}] ${a.file_name} on "${taskTitle}" by ${displayName(a.uploaded_by)}`;
      })
    );
  }

  if (recentActivities.length > 0) {
    sections.push(
      '',
      `Recent Activity (last 7 days: ${recentActivities.length}):`,
      ...recentActivities
        .slice(0, 8)
        .map((act) => `- [${act.created_at.slice(0, 10)}] ${displayName(act.actor_id)} ${act.summary}`)
    );
  }

  return {
    projectName,
    todayDhaka,
    metrics,
    factsText: sections.join('\n'),
  };
}
