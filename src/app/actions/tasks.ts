'use server';

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { sendEmail, taskAssignmentEmailHtml } from '@/lib/email';
import { createInAppNotification } from '@/lib/notify';
import { collectAttachmentPaths, removeAttachmentFiles } from '@/lib/attachment-files';
import { logActivity, quoteTitle } from '@/lib/activity';
import {
  getTaskAssigneeIds,
  getTaskAssigneeRecords,
  isMissingAssigneesTable,
} from '@/lib/task-assignees-server';
import {
  check,
  idSchema,
  createTaskBatchSchema,
  editTaskSchema,
  taskStatusSchema,
  reorderTasksSchema,
  commentBodySchema,
  updateTaskAssigneesSchema,
} from '@/lib/validation';

// ---- Helpers ----

async function getCallerWithRole() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error('Not authenticated.');

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  if (!profile) throw new Error('Profile not found.');
  return { user, profile, supabase, admin };
}

async function requireOwner() {
  const result = await getCallerWithRole();
  if (!result.profile.is_owner) {
    throw new Error('Unauthorized: Owner access required.');
  }
  return result;
}

// ---- Activity helpers ----

type ActivityInput = Parameters<typeof logActivity>[0];
type AdminClient = ReturnType<typeof createAdminClient>;

/** Writes an activity entry after the response is sent; `build` may return null to skip it. */
function logLater(build: () => Promise<ActivityInput | ActivityInput[] | null> | ActivityInput) {
  after(async () => {
    try {
      const result = await build();
      const entries = Array.isArray(result) ? result : result ? [result] : [];
      // One by one so the entries keep their order in the feed
      for (const entry of entries) await logActivity(entry);
    } catch (err) {
      console.error('Activity log error:', err);
    }
  });
}

/** '"Title"' for a task, or 'subtask "Y" of "X"' for a subtask. */
async function taskLabel(
  admin: AdminClient,
  task: { title: string | null; parent_task_id?: string | null }
) {
  if (!task.parent_task_id) return quoteTitle(task.title);
  const { data: parent } = await admin
    .from('tasks')
    .select('title')
    .eq('id', task.parent_task_id)
    .maybeSingle();
  return parent
    ? `subtask ${quoteTitle(task.title)} of ${quoteTitle(parent.title)}`
    : `subtask ${quoteTitle(task.title)}`;
}

async function displayName(admin: AdminClient, userId: string) {
  const { data } = await admin.from('profiles').select('display_name').eq('id', userId).maybeSingle();
  return data?.display_name || 'someone';
}

async function displayNames(admin: AdminClient, userIds: string[]) {
  if (userIds.length === 0) return [];
  const { data } = await admin.from('profiles').select('id, display_name').in('id', userIds);
  const byId = new Map((data || []).map((p) => [p.id as string, (p.display_name as string) || 'someone']));
  return userIds.map((id) => byId.get(id) || 'someone');
}

function listNames(names: string[]) {
  if (names.length <= 1) return names[0] || '';
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD' -> '12 Nov 2026' (no time zone shifts) */
function formatDueDate(value: string) {
  const [y, m, d] = value.split('-').map(Number);
  return `${d} ${MONTHS[m - 1] ?? ''} ${y}`;
}

// ---- Task Actions ----

interface TaskInput {
  title: string;
  description?: string;
  /** 'YYYY-MM-DD' or null for no due date */
  dueDate?: string | null;
  subtasks?: { title: string; description?: string }[];
}

/**
 * Create a batch of tasks (Owner can assign 1 or multiple project members; collaborators only for themselves)
 */
export async function createTaskBatch(data: {
  projectId: string;
  assignedTo?: string;
  assigneeIds?: string[];
  isSequential: boolean;
  tasks: TaskInput[];
}) {
  const input = check(createTaskBatchSchema, data);
  if (input.error !== undefined) return { error: input.error };
  const parsed = input.data;

  // Normalize & deduplicate assignees
  const rawAssignees =
    parsed.assigneeIds && parsed.assigneeIds.length > 0
      ? parsed.assigneeIds
      : parsed.assignedTo
        ? [parsed.assignedTo]
        : [];
  const assigneeIds = [...new Set(rawAssignees)];
  if (assigneeIds.length === 0) {
    return { error: 'Please select at least one collaborator.' };
  }

  const { user, profile, admin } = await getCallerWithRole();

  // Strict Owner-only multi-assign enforcement:
  // Non-owners can ONLY create tasks assigned solely to themselves in projects they belong to.
  if (!profile.is_owner) {
    if (assigneeIds.length > 1) {
      return { error: 'Only the project owner can assign tasks to multiple collaborators.' };
    }
    if (assigneeIds[0] !== user.id) {
      return { error: 'You can only create tasks for yourself.' };
    }

    const { data: membership } = await admin
      .from('project_members')
      .select('id')
      .eq('project_id', parsed.projectId)
      .eq('user_id', user.id)
      .single();

    if (!membership) {
      return { error: 'You are not a member of this project.' };
    }
  } else {
    // Owner: validate every selected assignee is an active member of this project (or the owner)
    const nonOwnerIds = assigneeIds.filter((id) => id !== profile.id);
    if (nonOwnerIds.length > 0) {
      const { data: memberships } = await admin
        .from('project_members')
        .select('user_id')
        .eq('project_id', parsed.projectId)
        .in('user_id', nonOwnerIds);

      const memberSet = new Set((memberships || []).map((m) => m.user_id as string));
      const invalid = nonOwnerIds.find((id) => !memberSet.has(id));
      if (invalid) {
        return { error: 'One or more selected users are not members of this project.' };
      }
    }
  }

  const primaryAssignee = assigneeIds[0];

  // Get the current max order_index for top-level tasks in this project
  const { data: existingTasks } = await admin
    .from('tasks')
    .select('order_index')
    .eq('project_id', parsed.projectId)
    .is('parent_task_id', null)
    .order('order_index', { ascending: false })
    .limit(1);

  let nextOrderIndex = (existingTasks?.[0]?.order_index ?? -1) + 1;

  const createdTaskIds: string[] = [];
  const createdTasks: { id: string; title: string }[] = [];
  const assigneeRowsToInsert: { task_id: string; user_id: string }[] = [];

  for (const task of parsed.tasks) {
    const { data: parentTask, error: parentError } = await admin
      .from('tasks')
      .insert({
        project_id: parsed.projectId,
        assigned_to: primaryAssignee,
        created_by: user.id,
        title: task.title,
        description: task.description || null,
        is_sequential: parsed.isSequential,
        order_index: nextOrderIndex++,
        ...(task.dueDate ? { due_date: task.dueDate } : {}),
      })
      .select()
      .single();

    if (parentError) return { error: parentError.message };
    createdTaskIds.push(parentTask.id);
    createdTasks.push({ id: parentTask.id, title: parentTask.title });

    for (const uid of assigneeIds) {
      assigneeRowsToInsert.push({ task_id: parentTask.id, user_id: uid });
    }

    if (task.subtasks && task.subtasks.length > 0) {
      const subtaskRows = task.subtasks.map((st, idx) => ({
        project_id: parsed.projectId,
        parent_task_id: parentTask.id,
        assigned_to: primaryAssignee,
        created_by: user.id,
        title: st.title,
        description: st.description || null,
        is_sequential: parsed.isSequential,
        order_index: idx,
      }));

      const { data: insertedSubs, error: subError } = await admin
        .from('tasks')
        .insert(subtaskRows)
        .select('id');

      if (subError) return { error: subError.message };

      for (const sub of insertedSubs || []) {
        for (const uid of assigneeIds) {
          assigneeRowsToInsert.push({ task_id: sub.id as string, user_id: uid });
        }
      }
    }
  }

  // Persist task_assignees join rows
  if (assigneeRowsToInsert.length > 0) {
    const { error: assignErr } = await admin
      .from('task_assignees')
      .upsert(assigneeRowsToInsert, { onConflict: 'task_id,user_id' });

    if (assignErr) {
      if (isMissingAssigneesTable(assignErr)) {
        if (assigneeIds.length > 1) {
          // Clean up created tasks so we don't leave partial single-assignee tasks behind
          await admin.from('tasks').delete().in('id', createdTaskIds);
          return {
            error:
              'Multi-assignee database migration has not been run yet. Run supabase/migrations/2026-11-22-multi-assignee.sql in Supabase SQL Editor first.',
          };
        }
      } else {
        console.error('createTaskBatch task_assignees insert error:', assignErr);
      }
    }
  }

  // One activity entry per created task
  logLater(async () => {
    const others = assigneeIds.filter((id) => id !== user.id);
    const forOthers = assigneeIds.length > 1 || others.length > 0;
    const names = forOthers ? await displayNames(admin, assigneeIds) : [];
    return createdTasks.map((t) => ({
      projectId: parsed.projectId,
      actorId: user.id,
      action: 'task_created' as const,
      taskId: t.id,
      summary: `created ${quoteTitle(t.title)}${forOthers ? ` for ${listNames(names)}` : ''}`,
    }));
  });

  // Notifications & emails after response is sent
  after(async () => {
    try {
      // Case A: Owner assigned tasks to one or more collaborators -> notify every assigned collaborator
      if (profile.is_owner) {
        const collabRecipients = assigneeIds.filter((id) => id !== profile.id);
        if (collabRecipients.length > 0) {
          const [{ data: assigneeProfiles }, { data: project }] = await Promise.all([
            admin
              .from('profiles')
              .select('id, email, display_name, is_active')
              .in('id', collabRecipients),
            admin
              .from('projects')
              .select('name')
              .eq('id', parsed.projectId)
              .single(),
          ]);

          if (project && assigneeProfiles && assigneeProfiles.length > 0) {
            const isShared = assigneeIds.length > 1;
            const taskLabelStr =
              parsed.tasks.length === 1
                ? parsed.tasks[0].title
                : `${parsed.tasks.length} tasks`;

            await Promise.all(
              assigneeProfiles.map(async (assigneeProfile) => {
                await createInAppNotification({
                  userId: assigneeProfile.id,
                  type: 'task_assigned',
                  title: isShared
                    ? `Shared task assigned in ${project.name}`
                    : `New tasks assigned in ${project.name}`,
                  message: isShared
                    ? `${profile.display_name} assigned ${parsed.tasks.length} shared task(s) to you and ${assigneeIds.length - 1} teammate${assigneeIds.length - 1 === 1 ? '' : 's'}.`
                    : `${profile.display_name} assigned you ${parsed.tasks.length} task(s).`,
                  projectId: parsed.projectId,
                  taskId: createdTaskIds[0] || null,
                  email: false, // the assignment email below is sent instead
                });

                if (assigneeProfile.email && assigneeProfile.is_active !== false) {
                  await sendEmail({
                    to: assigneeProfile.email,
                    subject: isShared
                      ? `Shared Task Assigned — ${project.name}`
                      : `New Task Assigned — ${project.name}`,
                    html: taskAssignmentEmailHtml(
                      project.name,
                      taskLabelStr,
                      profile.display_name,
                      false
                    ),
                  }).catch((e) => console.error('Failed to send assignment email:', e));
                }
              })
            );
          }
        }
      }

      // Case B: Collaborator opened tasks for themselves -> notify project owner
      if (!profile.is_owner) {
        const { data: project } = await admin
          .from('projects')
          .select('name, owner_id')
          .eq('id', parsed.projectId)
          .single();

        if (project && project.owner_id && project.owner_id !== user.id) {
          await createInAppNotification({
            userId: project.owner_id,
            type: 'task_assigned',
            title: `New task opened by ${profile.display_name}`,
            message: `${profile.display_name} added ${parsed.tasks.length} task(s) for themselves in ${project.name}.`,
            projectId: parsed.projectId,
            taskId: createdTaskIds[0] || null,
          });
        }
      }
    } catch (err) {
      console.error('Post-response createTaskBatch notification error:', err);
    }
  });

  revalidatePath(`/projects/${parsed.projectId}`);
  return { success: true };
}

/**
 * Toggle task status (check/uncheck) — Model B Individual Sign-Off for Shared Tasks!
 * - Solo task: toggles the task status directly (Assignee or Owner).
 * - Shared task (2+ assignees):
 *   - By default toggles the caller's own sign-off in `task_assignees` (or `targetUserId` if Owner).
 *   - Overall `tasks.status` flips to 'completed' automatically ONLY when ALL assignees have signed off.
 *   - Unchecking any assignee's part reverts overall `tasks.status` to 'pending' and re-locks downstream sequential tasks.
 *   - Owner can pass `{ overrideAll: true }` (or check the row when not personally assigned) to mark/unmark all assignees at once.
 */
export async function toggleTaskStatus(
  taskId: string,
  newStatus: 'pending' | 'completed',
  options?: { targetUserId?: string; overrideAll?: boolean }
) {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };
  if (check(taskStatusSchema, newStatus).error) return { error: 'Invalid status.' };
  if (options?.targetUserId && check(idSchema, options.targetUserId).error) {
    return { error: 'Invalid target user id.' };
  }

  const { user, profile, admin } = await getCallerWithRole();

  const { data: task } = await admin
    .from('tasks')
    .select('*')
    .eq('id', taskId)
    .single();

  if (!task) return { error: 'Task not found.' };

  const assignees = await getTaskAssigneeRecords(admin, task);
  const assigneeIds = assignees.map((a) => a.user_id);
  const isCallerAssigned = assigneeIds.includes(user.id);

  // Permission: only an assignee on this task or the Owner
  if (!isCallerAssigned && !profile.is_owner) {
    return { error: 'You can only check/uncheck tasks assigned to you.' };
  }

  // Server-side sequential lock check before allowing any completion on a sequential task
  if (newStatus === 'completed' && task.is_sequential) {
    let predQuery = admin
      .from('tasks')
      .select('id')
      .eq('project_id', task.project_id)
      .eq('is_sequential', true)
      .lt('order_index', task.order_index)
      .eq('status', 'pending')
      .limit(1);

    if (task.parent_task_id) {
      predQuery = predQuery.eq('parent_task_id', task.parent_task_id);
    } else {
      predQuery = predQuery.is('parent_task_id', null);
    }

    const { data: incompletePred } = await predQuery;
    if (incompletePred && incompletePred.length > 0) {
      return { error: 'Cannot complete this task: a prior sequential task is still pending.' };
    }
  }

  const nowIso = new Date().toISOString();
  const isShared = assignees.length > 1;
  const useOverrideAll =
    isShared &&
    profile.is_owner &&
    (options?.overrideAll === true || (!options?.targetUserId && !isCallerAssigned));

  // Helper to revert downstream sequential tasks AND clear their per-assignee sign-offs
  const relockDownstream = async () => {
    if (!task.is_sequential) return;
    let findQuery = admin
      .from('tasks')
      .select('id')
      .eq('project_id', task.project_id)
      .eq('is_sequential', true)
      .gt('order_index', task.order_index);

    if (task.parent_task_id) {
      findQuery = findQuery.eq('parent_task_id', task.parent_task_id);
    } else {
      findQuery = findQuery.is('parent_task_id', null);
    }

    const { data: downstreamRows } = await findQuery;
    const downstreamIds = (downstreamRows || []).map((r) => r.id as string);
    if (downstreamIds.length === 0) return;

    await admin
      .from('task_assignees')
      .update({ completed_at: null, completed_by: null })
      .in('task_id', downstreamIds);

    await admin
      .from('tasks')
      .update({ status: 'pending', completed_at: null, completed_by: null })
      .in('id', downstreamIds);
  };

  let overallTaskStatus: 'pending' | 'completed' = task.status;
  let completedCountAfter = 0;
  const totalCount = assignees.length;
  let affectedTargetUserId: string | null = null;

  if (!isShared || useOverrideAll) {
    // Solo task OR Owner overriding all assignees at once
    const updateData =
      newStatus === 'completed'
        ? { status: 'completed', completed_at: nowIso, completed_by: user.id }
        : { status: 'pending', completed_at: null, completed_by: null };

    const { error: taskErr } = await admin.from('tasks').update(updateData).eq('id', taskId);
    if (taskErr) return { error: taskErr.message };

    // Keep task_assignees rows synced
    const { error: assignUpdateErr } = await admin
      .from('task_assignees')
      .update(
        newStatus === 'completed'
          ? { completed_at: nowIso, completed_by: user.id }
          : { completed_at: null, completed_by: null }
      )
      .eq('task_id', taskId);

    if (assignUpdateErr && !isMissingAssigneesTable(assignUpdateErr)) {
      console.error('toggleTaskStatus task_assignees sync error:', assignUpdateErr);
    }

    overallTaskStatus = newStatus;
    completedCountAfter = newStatus === 'completed' ? totalCount : 0;

    if (newStatus === 'pending') {
      await relockDownstream();
    }
  } else {
    // Model B: Shared task — toggle ONE specific assignee's individual sign-off
    const targetUserId =
      profile.is_owner && options?.targetUserId ? options.targetUserId : user.id;

    if (!assigneeIds.includes(targetUserId)) {
      return { error: 'That user is not assigned to this task.' };
    }
    affectedTargetUserId = targetUserId;

    const { error: assignErr } = await admin
      .from('task_assignees')
      .update(
        newStatus === 'completed'
          ? { completed_at: nowIso, completed_by: user.id }
          : { completed_at: null, completed_by: null }
      )
      .eq('task_id', taskId)
      .eq('user_id', targetUserId);

    if (assignErr) return { error: assignErr.message };

    // Compute whether ALL assignees have now signed off
    completedCountAfter = assignees.reduce((acc, a) => {
      const done = a.user_id === targetUserId ? newStatus === 'completed' : Boolean(a.completed_at);
      return acc + (done ? 1 : 0);
    }, 0);

    const allDone = completedCountAfter === totalCount;
    overallTaskStatus = allDone ? 'completed' : 'pending';

    if (allDone && task.status !== 'completed') {
      const { error: completeErr } = await admin
        .from('tasks')
        .update({ status: 'completed', completed_at: nowIso, completed_by: user.id })
        .eq('id', taskId);
      if (completeErr) return { error: completeErr.message };
    } else if (!allDone && task.status === 'completed') {
      const { error: reopenErr } = await admin
        .from('tasks')
        .update({ status: 'pending', completed_at: null, completed_by: null })
        .eq('id', taskId);
      if (reopenErr) return { error: reopenErr.message };
      await relockDownstream();
    }
  }

  // Activity log
  logLater(async () => {
    const label = await taskLabel(admin, task);
    if (!isShared) {
      return {
        projectId: task.project_id,
        actorId: user.id,
        action: newStatus === 'completed' ? 'task_completed' : 'task_reopened',
        taskId: task.id,
        summary: `${newStatus === 'completed' ? 'completed' : 'reopened'} ${label}`,
      };
    }

    if (useOverrideAll) {
      return {
        projectId: task.project_id,
        actorId: user.id,
        action: newStatus === 'completed' ? 'task_completed' : 'task_reopened',
        taskId: task.id,
        summary:
          newStatus === 'completed'
            ? `marked ${label} completed for all ${totalCount} assignees`
            : `reopened ${label} for all assignees`,
      };
    }

    const targetSuffix =
      affectedTargetUserId && affectedTargetUserId !== user.id
        ? `${await displayName(admin, affectedTargetUserId)}'s part of`
        : 'their part of';

    if (newStatus === 'completed') {
      return {
        projectId: task.project_id,
        actorId: user.id,
        action: 'task_completed',
        taskId: task.id,
        summary:
          overallTaskStatus === 'completed'
            ? `completed ${targetSuffix} ${label} (all ${totalCount}/${totalCount} done)`
            : `marked ${targetSuffix} ${label} done (${completedCountAfter}/${totalCount})`,
      };
    }

    return {
      projectId: task.project_id,
      actorId: user.id,
      action: 'task_reopened',
      taskId: task.id,
      summary: `reopened ${targetSuffix} ${label} (${completedCountAfter}/${totalCount} done)`,
    };
  });

  // Notifications after response (for shared tasks, notify ALL co-assignees + Owner!)
  after(async () => {
    try {
      const notifyAdmin = createAdminClient();
      const { data: proj } = await notifyAdmin
        .from('projects')
        .select('name')
        .eq('id', task.project_id)
        .single();
      const projSuffix = proj ? ` in ${proj.name}` : '';

      if (isShared) {
        const recipients = new Set<string>();
        for (const uid of assigneeIds) {
          if (uid !== user.id) recipients.add(uid);
        }
        if (!profile.is_owner) {
          const { data: owners } = await notifyAdmin
            .from('profiles')
            .select('id')
            .eq('is_owner', true);
          owners?.forEach((o) => {
            if (o.id !== user.id) recipients.add(o.id);
          });
        }

        if (recipients.size > 0) {
          const isAllCompleted = overallTaskStatus === 'completed';
          const notifType = newStatus === 'completed' ? 'task_completed' : 'task_reopened';
          const title = useOverrideAll
            ? newStatus === 'completed'
              ? `Shared task completed: ${task.title}`
              : `Shared task reopened: ${task.title}`
            : newStatus === 'completed'
              ? isAllCompleted
                ? `Shared task completed: ${task.title}`
                : `Shared task progress (${completedCountAfter}/${totalCount}): ${task.title}`
              : `Shared task reopened: ${task.title}`;

          const message = useOverrideAll
            ? `${profile.display_name} ${newStatus === 'completed' ? 'marked' : 'reopened'} "${task.title}"${projSuffix} for all assignees.`
            : newStatus === 'completed'
              ? isAllCompleted
                ? `${profile.display_name} completed the final part of "${task.title}"${projSuffix} — all ${totalCount} assignees done.`
                : `${profile.display_name} completed their part of "${task.title}"${projSuffix} (${completedCountAfter}/${totalCount} done).`
              : `${profile.display_name} unchecked their part of "${task.title}"${projSuffix} (${completedCountAfter}/${totalCount} done).`;

          await Promise.all(
            [...recipients].map((recipientId) =>
              createInAppNotification({
                userId: recipientId,
                type: notifType,
                title,
                message,
                projectId: task.project_id,
                taskId: task.id,
              })
            )
          );
        }
      } else if (newStatus === 'completed') {
        if (!profile.is_owner) {
          const { data: owners } = await notifyAdmin
            .from('profiles')
            .select('id')
            .eq('is_owner', true);

          if (owners) {
            await Promise.all(
              owners.map((owner) =>
                createInAppNotification({
                  userId: owner.id,
                  type: 'task_completed',
                  title: `Task completed: ${task.title}`,
                  message: `${profile.display_name} completed "${task.title}"${projSuffix}.`,
                  projectId: task.project_id,
                  taskId: task.id,
                })
              )
            );
          }
        }
      } else if (newStatus === 'pending') {
        if (profile.is_owner && task.assigned_to && task.assigned_to !== user.id) {
          await createInAppNotification({
            userId: task.assigned_to,
            type: 'task_reopened',
            title: `Task reopened: ${task.title}`,
            message: `${profile.display_name} reopened task "${task.title}"${projSuffix}.`,
            projectId: task.project_id,
            taskId: task.id,
          });
        }
      }
    } catch (err) {
      console.error('Post-response toggleTaskStatus notification error:', err);
    }
  });

  revalidatePath(`/projects/${task.project_id}`);
  return { success: true, overallStatus: overallTaskStatus };
}

/**
 * Edit task title/description/sequential/due date (Owner or Task Creator)
 */
export async function editTask(
  taskId: string,
  data: { title?: string; description?: string; is_sequential?: boolean; due_date?: string | null }
) {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };
  const input = check(editTaskSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;

  const { user, profile, admin } = await getCallerWithRole();

  // '*' so this works whether or not the due-date columns exist yet
  const { data: task } = await admin
    .from('tasks')
    .select('*')
    .eq('id', taskId)
    .single();

  if (!task) return { error: 'Task not found.' };

  const isOwner = profile.is_owner;
  const isCreator = task.created_by === user.id;

  if (!isOwner && !isCreator) {
    return { error: 'Unauthorized: Only the project owner or the creator of this task can edit it.' };
  }

  const updateData: Record<string, any> = {};
  if (data.title !== undefined) updateData.title = data.title;
  if (data.description !== undefined) updateData.description = data.description || null;

  // Only owner can alter sequencing
  if (isOwner && data.is_sequential !== undefined) {
    updateData.is_sequential = data.is_sequential;
  }

  // Due date: a new date also re-arms the "due tomorrow" reminder
  const newDueDate = data.due_date === undefined ? undefined : data.due_date || null;
  const dueDateChanged = newDueDate !== undefined && newDueDate !== (task.due_date ?? null);
  if (dueDateChanged) {
    updateData.due_date = newDueDate;
    updateData.due_reminder_sent_at = null;
  }

  // Update using admin client
  const { error: updateErr } = await admin
    .from('tasks')
    .update(updateData)
    .eq('id', taskId);

  if (updateErr) return { error: updateErr.message };

  if (isOwner && data.is_sequential !== undefined) {
    await admin
      .from('tasks')
      .update({ is_sequential: data.is_sequential })
      .eq('parent_task_id', taskId);
  }

  // Activity: one entry for title/description/sequencing edits, one for the due date
  const renamed = updateData.title !== undefined && updateData.title !== task.title;
  const descriptionChanged =
    updateData.description !== undefined && (updateData.description ?? '') !== (task.description ?? '');
  const sequentialChanged =
    updateData.is_sequential !== undefined && updateData.is_sequential !== task.is_sequential;
  if (renamed || descriptionChanged || sequentialChanged || dueDateChanged) {
    logLater(async () => {
      const label = await taskLabel(admin, { ...task, title: renamed ? updateData.title : task.title });
      const entries: ActivityInput[] = [];
      const edits: string[] = [];
      if (renamed) edits.push(`renamed ${quoteTitle(task.title)} to ${quoteTitle(updateData.title)}`);
      if (descriptionChanged) edits.push(`edited the description of ${label}`);
      if (sequentialChanged)
        edits.push(`made ${label} ${updateData.is_sequential ? 'sequential' : 'flexible (non-sequential)'}`);
      if (edits.length > 0) {
        entries.push({
          projectId: task.project_id,
          actorId: user.id,
          action: 'task_edited',
          taskId,
          summary: edits.join(', '),
        });
      }
      if (dueDateChanged) {
        entries.push({
          projectId: task.project_id,
          actorId: user.id,
          action: 'task_due_date_changed',
          taskId,
          summary: newDueDate
            ? `set the due date of ${label} to ${formatDueDate(newDueDate)}`
            : `removed the due date of ${label}`,
        });
      }
      return entries;
    });
  }

  // Runs after the response is sent (next/server `after`) so the UI doesn't wait
  // on notifications/emails. Same recipients and content as before.
  after(async () => {
    try {
      // Notify relevant parties
      try {
        const taskTitle = data.title || task.title;

        // If owner updated a task -> notify all assigned collaborators
        if (isOwner) {
          const targetAssignees = (await getTaskAssigneeIds(admin, task)).filter(
            (id) => id !== user.id
          );
          await Promise.all(
            targetAssignees.map((assigneeId) =>
              createInAppNotification({
                userId: assigneeId,
                type: 'task_updated',
                title: `Task updated: ${taskTitle}`,
                message: `${profile.display_name} updated the details of "${taskTitle}".`,
                projectId: task.project_id,
                taskId,
              })
            )
          );
        }

        // If a member updated their task -> notify project owner
        if (!isOwner) {
          const { data: project } = await admin
            .from('projects')
            .select('name, owner_id')
            .eq('id', task.project_id)
            .single();

          if (project && project.owner_id && project.owner_id !== user.id) {
            await createInAppNotification({
              userId: project.owner_id,
              type: 'task_updated',
              title: `Task updated by ${profile.display_name}`,
              message: `${profile.display_name} updated "${taskTitle}" in ${project.name}.`,
              projectId: task.project_id,
              taskId,
            });
          }
        }
      } catch (notifErr) {
        console.error('Failed to notify on task edit:', notifErr);
      }
    } catch (err) {
      console.error('Post-response editTask notification error:', err);
    }
  });

  revalidatePath(`/projects/${task.project_id}`);
  return { success: true };
}

/**
 * Toggle task sequential setting (Owner only)
 */
export async function toggleTaskSequential(taskId: string, isSequential: boolean) {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };
  if (typeof isSequential !== 'boolean') return { error: 'Invalid input.' };

  const { profile, supabase, admin } = await requireOwner();

  const { data: task, error: fetchError } = await supabase
    .from('tasks')
    .select('id, title, project_id, assigned_to, is_sequential')
    .eq('id', taskId)
    .single();

  if (fetchError || !task) {
    return { error: 'Task not found.' };
  }

  // Update using authenticated owner client so auth.uid() satisfies triggers
  let updateErr: any = null;
  const { error: sbError } = await supabase
    .from('tasks')
    .update({
      is_sequential: isSequential,
      updated_at: new Date().toISOString(),
    })
    .eq('id', taskId);

  if (sbError) {
    const { error: adminError } = await admin
      .from('tasks')
      .update({
        is_sequential: isSequential,
        updated_at: new Date().toISOString(),
      })
      .eq('id', taskId);
    updateErr = adminError;
  }

  if (updateErr) {
    console.error('toggleTaskSequential error:', updateErr);
    return { error: updateErr.message };
  }

  // Also update subtasks if any
  const { error: subSbError } = await supabase
    .from('tasks')
    .update({
      is_sequential: isSequential,
      updated_at: new Date().toISOString(),
    })
    .eq('parent_task_id', taskId);

  if (subSbError) {
    await admin
      .from('tasks')
      .update({
        is_sequential: isSequential,
        updated_at: new Date().toISOString(),
      })
      .eq('parent_task_id', taskId);
  }

  // Notify all assignees (excluding self) after response
  after(async () => {
    try {
      const targetAssignees = (await getTaskAssigneeIds(admin, task)).filter(
        (id) => id !== profile.id
      );
      await Promise.all(
        targetAssignees.map((assigneeId) =>
          createInAppNotification({
            userId: assigneeId,
            type: 'task_updated',
            title: `Task setting updated: ${task.title}`,
            message: `${profile.display_name} set "${task.title}" to ${isSequential ? 'sequential (locked until prior tasks complete)' : 'non-sequential (flexible)'}.`,
            projectId: task.project_id,
            taskId: task.id,
          }).catch((e) => console.error('Failed to notify assignee on sequential toggle:', e))
        )
      );
    } catch (err) {
      console.error('Post-response toggleTaskSequential notification error:', err);
    }
  });

  revalidatePath(`/projects/${task.project_id}`);
  return { success: true };
}

/**
 * Reorder and relocate tasks (Owner only)
 */
export async function reorderTasks(
  projectId: string,
  taskUpdates: { id: string; order_index: number; assigned_to?: string | null }[]
) {
  if (check(idSchema, projectId).error) return { error: 'Invalid id.' };
  const updates = check(reorderTasksSchema, taskUpdates);
  if (updates.error !== undefined) return { error: updates.error };
  taskUpdates = updates.data;

  const { profile, supabase, admin } = await requireOwner();

  if (!taskUpdates || taskUpdates.length === 0) {
    return { success: true };
  }

  const taskIds = taskUpdates.map((u) => u.id);
  const { data: existingTasks } = await admin
    .from('tasks')
    .select('id, title, assigned_to')
    .in('id', taskIds);

  const existingMap = new Map(existingTasks?.map((t) => [t.id, t]) || []);

  const updatePromises = taskUpdates.map(async (u) => {
    const updatePayload: Record<string, any> = {
      order_index: u.order_index,
      updated_at: new Date().toISOString(),
    };
    if (u.assigned_to !== undefined) {
      updatePayload.assigned_to = u.assigned_to;
    }

    // Try supabase client first so auth.uid() is populated in Postgres triggers
    let updateErr: any = null;
    const { error: sbError } = await supabase
      .from('tasks')
      .update(updatePayload)
      .eq('id', u.id)
      .eq('project_id', projectId);

    if (sbError) {
      const { error: adminError } = await admin
        .from('tasks')
        .update(updatePayload)
        .eq('id', u.id)
        .eq('project_id', projectId);
      updateErr = adminError;
    }

    if (updateErr) throw updateErr;

    // If assigned_to changed, also update subtasks and notify
    if (u.assigned_to !== undefined) {
      const old = existingMap.get(u.id);
      if (old && old.assigned_to !== u.assigned_to) {
        const { error: subSbError } = await supabase
          .from('tasks')
          .update({
            assigned_to: u.assigned_to,
            updated_at: new Date().toISOString(),
          })
          .eq('parent_task_id', u.id);

        if (subSbError) {
          await admin
            .from('tasks')
            .update({
              assigned_to: u.assigned_to,
              updated_at: new Date().toISOString(),
            })
            .eq('parent_task_id', u.id);
        }

        // Keep task_assignees synced when dragging a solo task onto a new member card
        const { data: subIds } = await admin
          .from('tasks')
          .select('id, status, completed_at, completed_by')
          .or(`id.eq.${u.id},parent_task_id.eq.${u.id}`);

        if (subIds && subIds.length > 0) {
          const allTaskIds = subIds.map((r) => r.id as string);
          await admin.from('task_assignees').delete().in('task_id', allTaskIds);
          if (u.assigned_to) {
            await admin.from('task_assignees').insert(
              subIds.map((r) => ({
                task_id: r.id as string,
                user_id: u.assigned_to!,
                completed_at: r.status === 'completed' ? r.completed_at : null,
                completed_by: r.status === 'completed' ? r.completed_by : null,
              }))
            );
          }
        }

        // Notify new assignee if not self
        if (u.assigned_to && u.assigned_to !== profile.id) {
          const newAssigneeId = u.assigned_to;
          // Sent after the response so the reorder isn't kept waiting
          after(() =>
            createInAppNotification({
              userId: newAssigneeId,
              type: 'task_assigned',
              title: `Task assigned to you: ${old.title}`,
              message: `${profile.display_name} relocated "${old.title}" to you.`,
              projectId,
              taskId: u.id,
            })
          );
        }
      }
    }
  });

  try {
    await Promise.all(updatePromises);
  } catch (err: any) {
    console.error('reorderTasks error:', err);
    return { error: err.message || 'Failed to reorder tasks.' };
  }

  revalidatePath(`/projects/${projectId}`);
  return { success: true };
}

/**
 * Update the full set of assignees on a task (Owner only — supports 1 or multiple collaborators).
 * Preserves existing sign-off timestamps for retained assignees, and recomputes overall
 * task completion status under Model B when adding/removing assignees.
 */
export async function updateTaskAssignees(taskId: string, rawAssigneeIds: string[]) {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };
  const parsed = check(updateTaskAssigneesSchema, { assigneeIds: rawAssigneeIds });
  if (parsed.error !== undefined) return { error: parsed.error };

  const assigneeIds = [...new Set(parsed.data.assigneeIds)];
  const { profile, admin } = await requireOwner();

  const { data: task } = await admin
    .from('tasks')
    .select('*, projects(name)')
    .eq('id', taskId)
    .single();

  if (!task) return { error: 'Task not found.' };

  // Validate every selected assignee is an active member of this project (or the owner)
  const nonOwnerIds = assigneeIds.filter((id) => id !== profile.id);
  if (nonOwnerIds.length > 0) {
    const { data: memberships } = await admin
      .from('project_members')
      .select('user_id')
      .eq('project_id', task.project_id)
      .in('user_id', nonOwnerIds);

    const memberSet = new Set((memberships || []).map((m) => m.user_id as string));
    if (nonOwnerIds.some((id) => !memberSet.has(id))) {
      return { error: 'One or more selected users are not members of this project.' };
    }
  }

  const existingRecords = await getTaskAssigneeRecords(admin, task);
  const existingMap = new Map(existingRecords.map((r) => [r.user_id, r]));
  const existingIds = new Set(existingRecords.map((r) => r.user_id));

  const addedIds = assigneeIds.filter((id) => !existingIds.has(id));
  const removedIds = existingRecords
    .map((r) => r.user_id)
    .filter((id) => !assigneeIds.includes(id));

  const primaryAssignee = assigneeIds[0] ?? null;

  // Sync parent + subtasks task_assignees rows (preserving completed_at for kept members)
  const { data: subtaskRows } = await admin
    .from('tasks')
    .select('id, status')
    .eq('parent_task_id', taskId);

  const allTaskIds = [taskId, ...(subtaskRows || []).map((s) => s.id as string)];

  if (removedIds.length > 0) {
    const { error: delErr } = await admin
      .from('task_assignees')
      .delete()
      .in('task_id', allTaskIds)
      .in('user_id', removedIds);

    if (delErr && isMissingAssigneesTable(delErr) && assigneeIds.length > 1) {
      return {
        error:
          'Multi-assignee database migration has not been run yet. Run supabase/migrations/2026-11-22-multi-assignee.sql in Supabase SQL Editor first.',
      };
    }
  }

  if (addedIds.length > 0) {
    const toUpsert: { task_id: string; user_id: string }[] = [];
    for (const tid of allTaskIds) {
      for (const uid of addedIds) {
        toUpsert.push({ task_id: tid, user_id: uid });
      }
    }
    const { error: insErr } = await admin
      .from('task_assignees')
      .upsert(toUpsert, { onConflict: 'task_id,user_id' });

    if (insErr) {
      if (isMissingAssigneesTable(insErr)) {
        if (assigneeIds.length > 1) {
          return {
            error:
              'Multi-assignee database migration has not been run yet. Run supabase/migrations/2026-11-22-multi-assignee.sql in Supabase SQL Editor first.',
          };
        }
      } else {
        return { error: insErr.message };
      }
    }
  }

  // Ensure existing retained single-assignee row is present in task_assignees (for pre-migration tasks)
  const retainedRows = assigneeIds
    .filter((id) => existingIds.has(id))
    .map((uid) => {
      const prev = existingMap.get(uid)!;
      return {
        task_id: taskId,
        user_id: uid,
        completed_at: prev.completed_at,
        completed_by: prev.completed_by,
      };
    });
  if (retainedRows.length > 0) {
    await admin
      .from('task_assignees')
      .upsert(retainedRows, { onConflict: 'task_id,user_id' });
  }

  // Recompute parent task overall status under Model B:
  // - Adding a pending assignee to a completed task reopens it (and re-locks downstream sequential tasks)
  // - Removing the only pending assignee when all remaining assignees already signed off completes it
  const allNowDone =
    assigneeIds.length > 0 &&
    assigneeIds.every((id) => Boolean(existingMap.get(id)?.completed_at));

  const parentUpdate: Record<string, unknown> = { assigned_to: primaryAssignee };
  if (allNowDone && task.status !== 'completed') {
    parentUpdate.status = 'completed';
    parentUpdate.completed_at = new Date().toISOString();
    parentUpdate.completed_by = profile.id;
  } else if (!allNowDone && task.status === 'completed') {
    parentUpdate.status = 'pending';
    parentUpdate.completed_at = null;
    parentUpdate.completed_by = null;
  }

  const { error: updateErr } = await admin
    .from('tasks')
    .update(parentUpdate)
    .eq('id', taskId);

  if (updateErr) return { error: updateErr.message };

  // Also sync legacy assigned_to on subtasks
  await admin
    .from('tasks')
    .update({ assigned_to: primaryAssignee })
    .eq('parent_task_id', taskId);

  if (addedIds.length > 0 || removedIds.length > 0) {
    logLater(async () => {
      const [label, names] = await Promise.all([
        taskLabel(admin, task),
        displayNames(admin, assigneeIds),
      ]);
      return {
        projectId: task.project_id,
        actorId: profile.id,
        action: 'task_reassigned',
        taskId,
        summary: `assigned ${label} to ${listNames(names)}`,
      };
    });
  }

  // Notify newly added assignees (in-app + email)
  after(async () => {
    try {
      const recipients = addedIds.filter((id) => id !== profile.id);
      if (recipients.length === 0) return;

      const notifyAdmin = createAdminClient();
      const { data: assigneeProfiles } = await notifyAdmin
        .from('profiles')
        .select('id, email, display_name, is_active')
        .in('id', recipients);

      const projectName = (task as { projects?: { name?: string } | null }).projects?.name || 'a project';
      const isShared = assigneeIds.length > 1;

      await Promise.all(
        (assigneeProfiles || []).map(async (assigneeProfile) => {
          await createInAppNotification({
            userId: assigneeProfile.id,
            type: 'task_reassigned',
            title: isShared
              ? `Added to shared task in ${projectName}`
              : `Task reassigned in ${projectName}`,
            message: isShared
              ? `${profile.display_name} assigned you to shared task "${task.title}" with ${assigneeIds.length - 1} teammate${assigneeIds.length - 1 === 1 ? '' : 's'}.`
              : `${profile.display_name} reassigned "${task.title}" to you.`,
            projectId: task.project_id,
            taskId,
            email: false,
          });

          if (assigneeProfile.email && assigneeProfile.is_active !== false) {
            await sendEmail({
              to: assigneeProfile.email,
              subject: isShared
                ? `Shared Task Assigned — ${projectName}`
                : `Task Reassigned — ${projectName}`,
              html: taskAssignmentEmailHtml(
                projectName,
                task.title,
                profile.display_name,
                true
              ),
            }).catch((e) => console.error('Failed to send reassignment email:', e));
          }
        })
      );
    } catch (err) {
      console.error('Post-response updateTaskAssignees notification error:', err);
    }
  });

  revalidatePath(`/projects/${task.project_id}`);
  return { success: true };
}

/**
 * Reassign a task to a single collaborator (Owner only — delegates to updateTaskAssignees)
 */
export async function reassignTask(taskId: string, newAssigneeId: string) {
  return updateTaskAssignees(taskId, [newAssigneeId]);
}

/**
 * Delete a task (Owner or Task Creator) — cascades to subtasks + comments
 */
export async function deleteTask(taskId: string) {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };

  try {
    const { user, profile, admin } = await getCallerWithRole();

    const { data: task } = await admin
      .from('tasks')
      .select('id, project_id, title, created_by, parent_task_id')
      .eq('id', taskId)
      .single();

    if (!task) return { error: 'Task not found.' };

    const isOwner = profile.is_owner;
    const isCreator = task.created_by === user.id;

    if (!isOwner && !isCreator) {
      return { error: 'Unauthorized: Only the project owner or the creator of this task can delete it.' };
    }

    // Attachment files of the task and its subtasks (removed from Storage after the delete)
    const { data: subtaskRows } = await admin.from('tasks').select('id').eq('parent_task_id', taskId);
    const attachmentPaths = await collectAttachmentPaths(admin, {
      taskIds: [taskId, ...(subtaskRows ?? []).map((r) => r.id as string)],
    });

    // Delete subtasks first
    await admin.from('tasks').delete().eq('parent_task_id', taskId);

    const { error } = await admin.from('tasks').delete().eq('id', taskId);

    if (error) return { error: error.message };

    if (attachmentPaths.length) {
      after(() => removeAttachmentFiles(admin, attachmentPaths));
    }

    // No task_id: the task no longer exists
    logLater(async () => ({
      projectId: task.project_id,
      actorId: user.id,
      action: 'task_deleted',
      summary: `deleted ${await taskLabel(admin, task)}`,
    }));

    // Runs after the response is sent (next/server `after`) so the UI doesn't wait
    // on notifications/emails. Same recipients and content as before.
    after(async () => {
      try {
        // If deleted by member, notify owner
        if (!isOwner) {
          const { data: project } = await admin
            .from('projects')
            .select('name, owner_id')
            .eq('id', task.project_id)
            .single();

          if (project && project.owner_id && project.owner_id !== user.id) {
            await createInAppNotification({
              userId: project.owner_id,
              type: 'task_updated',
              title: `Task deleted by ${profile.display_name}`,
              message: `${profile.display_name} deleted task "${task.title}" in ${project.name}.`,
              projectId: task.project_id,
            });
          }
        }
      } catch (err) {
        console.error('Post-response deleteTask notification error:', err);
      }
    });

    revalidatePath(`/projects/${task.project_id}`);
    return { success: true };
  } catch (err: any) {
    console.error('deleteTask error:', err);
    return { error: err.message || 'Failed to delete task.' };
  }
}

/**
 * Reset task progress (Owner only, FR20)
 */
export async function resetTaskProgress(taskId: string) {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };

  const { profile, admin } = await requireOwner();

  const { data: task } = await admin
    .from('tasks')
    .select('project_id, title, assigned_to, parent_task_id')
    .eq('id', taskId)
    .single();

  if (!task) return { error: 'Task not found.' };

  // Reset the task and trigger will handle sequential re-lock
  const { error } = await admin
    .from('tasks')
    .update({
      status: 'pending',
      completed_at: null,
      completed_by: null,
    })
    .eq('id', taskId);

  if (error) return { error: error.message };

  // Also reset subtasks and clear all per-assignee sign-offs on parent + subtasks
  const { data: resetSubs } = await admin
    .from('tasks')
    .select('id')
    .eq('parent_task_id', taskId);

  const resetIds = [taskId, ...(resetSubs || []).map((s) => s.id as string)];

  await Promise.all([
    admin
      .from('tasks')
      .update({
        status: 'pending',
        completed_at: null,
        completed_by: null,
      })
      .eq('parent_task_id', taskId),
    admin
      .from('task_assignees')
      .update({ completed_at: null, completed_by: null })
      .in('task_id', resetIds),
  ]);

  logLater(async () => ({
    projectId: task.project_id,
    actorId: profile.id,
    action: 'task_reset',
    taskId,
    summary: `reset the progress of ${await taskLabel(admin, task)}`,
  }));

  // Notify all assignees (excluding owner)
  after(async () => {
    try {
      const targetAssignees = (
        await getTaskAssigneeIds(admin, { id: taskId, assigned_to: task.assigned_to })
      ).filter((id) => id !== profile.id);

      await Promise.all(
        targetAssignees.map((assigneeId) =>
          createInAppNotification({
            userId: assigneeId,
            type: 'task_reopened',
            title: `Task progress reset: ${task.title}`,
            message: `${profile.display_name} reset the progress on "${task.title}".`,
            projectId: task.project_id,
            taskId,
          }).catch((notifErr) =>
            console.error('Failed to notify assignee on progress reset:', notifErr)
          )
        )
      );
    } catch (err) {
      console.error('Post-response resetTaskProgress notification error:', err);
    }
  });

  revalidatePath(`/projects/${task.project_id}`);
  return { success: true };
}

// ---- Comment Actions ----

/**
 * Add a comment or reply to a task (Assignee or Owner, FR19)
 */
export async function addComment(
  taskId: string,
  body: string,
  parentCommentId?: string | null
) {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };
  if (parentCommentId && check(idSchema, parentCommentId).error) return { error: 'Invalid id.' };
  const bodyInput = check(commentBodySchema, body);
  if (bodyInput.error !== undefined) return { error: bodyInput.error };
  body = bodyInput.data;

  const { user, profile, admin } = await getCallerWithRole();

  // Check permission: any assignee on this task (solo or shared) or Owner
  const { data: task } = await admin
    .from('tasks')
    .select('id, assigned_to, project_id, title, parent_task_id')
    .eq('id', taskId)
    .single();

  if (!task) return { error: 'Task not found.' };

  const taskAssigneeIds = await getTaskAssigneeIds(admin, task);
  if (!taskAssigneeIds.includes(user.id) && !profile.is_owner) {
    return { error: 'Only an assigned collaborator or the Owner can comment on this task.' };
  }

  const commentPayload: Record<string, any> = {
    task_id: taskId,
    user_id: user.id,
    body: body.trim(),
  };

  if (parentCommentId) {
    commentPayload.parent_comment_id = parentCommentId;
  }

  let { data: newComment, error } = await admin
    .from('comments')
    .insert(commentPayload)
    .select()
    .single();

  // Graceful fallback if parent_comment_id column does not exist yet in DB
  if (error && error.message.includes('parent_comment_id')) {
    delete commentPayload.parent_comment_id;
    const fallbackRes = await admin
      .from('comments')
      .insert(commentPayload)
      .select()
      .single();
    newComment = fallbackRes.data;
    error = fallbackRes.error;
  }

  if (error) return { error: error.message };

  logLater(async () => ({
    projectId: task.project_id,
    actorId: user.id,
    action: 'comment_added',
    taskId,
    summary: `${parentCommentId ? 'replied to a comment on' : 'commented on'} ${await taskLabel(admin, task)}`,
  }));

  // Runs after the response is sent (next/server `after`) so the UI doesn't wait
  // on notifications/emails. Same recipients and content as before.
  after(async () => {
    try {
      // Notify relevant users (Assignee, Owner, Parent author, Previous commenters)
      try {
        const recipients = new Set<string>();

        let parentAuthorId: string | null = null;
        if (parentCommentId) {
          const { data: parentComment } = await admin
            .from('comments')
            .select('user_id')
            .eq('id', parentCommentId)
            .single();
          if (parentComment && parentComment.user_id !== user.id) {
            parentAuthorId = parentComment.user_id;
            recipients.add(parentComment.user_id);
          }
        }

        // 1. Notify all assignees on this task (excluding the author)
        for (const uid of taskAssigneeIds) {
          if (uid !== user.id) recipients.add(uid);
        }

        // 2. If author is not an owner, notify the owner(s)
        if (!profile.is_owner) {
          const { data: owners } = await admin
            .from('profiles')
            .select('id')
            .eq('is_owner', true);
          owners?.forEach((o) => {
            if (o.id !== user.id) recipients.add(o.id);
          });
        }

        // 3. Notify previous commenters on this task (replies)
        const { data: prevComments } = await admin
          .from('comments')
          .select('user_id')
          .eq('task_id', taskId);

        prevComments?.forEach((c) => {
          if (c.user_id !== user.id) recipients.add(c.user_id);
        });

        const snippet = body.trim().length > 60 ? `${body.trim().slice(0, 60)}…` : body.trim();

        // All recipients in parallel (each also gets an email)
        await Promise.all(
          [...recipients].map((recipientId) => {
            const isDirectReply = recipientId === parentAuthorId;
            return createInAppNotification({
              userId: recipientId,
              type: 'new_comment',
              title: isDirectReply
                ? `New reply from ${profile.display_name} on "${task.title || 'task'}"`
                : `New comment on "${task.title || 'task'}"`,
              message: `${profile.display_name}: "${snippet}"`,
              projectId: task.project_id,
              taskId: taskId,
            });
          })
        );
      } catch (notifErr) {
        console.error('Failed to notify comment recipients:', notifErr);
      }
    } catch (err) {
      console.error('Post-response addComment notification error:', err);
    }
  });

  revalidatePath(`/projects/${task.project_id}`);
  return { success: true, comment: newComment };
}

/**
 * Edit a comment (Author or Owner)
 */
export async function editComment(commentId: string, body: string) {
  if (check(idSchema, commentId).error) return { error: 'Invalid id.' };
  const bodyInput = check(commentBodySchema, body);
  if (bodyInput.error !== undefined) return { error: bodyInput.error };
  body = bodyInput.data;

  try {
    const { user, profile, admin } = await getCallerWithRole();

    const { data: comment } = await admin
      .from('comments')
      .select('user_id, task_id, tasks(project_id)')
      .eq('id', commentId)
      .single();

    if (!comment) return { error: 'Comment not found.' };

    if (comment.user_id !== user.id && !profile.is_owner) {
      return { error: 'Unauthorized: You can only edit your own comments.' };
    }

    const { error } = await admin
      .from('comments')
      .update({
        body: body.trim(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', commentId);

    if (error) return { error: error.message };

    const projectId = (comment as any).tasks?.project_id;
    if (projectId) revalidatePath(`/projects/${projectId}`);

    return { success: true };
  } catch (err: any) {
    console.error('editComment error:', err);
    return { error: err.message || 'Failed to edit comment.' };
  }
}

/**
 * Delete a comment (Author or Owner)
 */
export async function deleteComment(commentId: string) {
  if (check(idSchema, commentId).error) return { error: 'Invalid id.' };

  try {
    const { user, profile, admin } = await getCallerWithRole();

    const { data: comment } = await admin
      .from('comments')
      .select('user_id, task_id, tasks(project_id)')
      .eq('id', commentId)
      .single();

    if (!comment) return { error: 'Comment not found.' };

    if (comment.user_id !== user.id && !profile.is_owner) {
      return { error: 'Unauthorized: You can only delete your own comments.' };
    }

    const { error } = await admin.from('comments').delete().eq('id', commentId);

    if (error) return { error: error.message };

    const projectId = (comment as any).tasks?.project_id;
    if (projectId) revalidatePath(`/projects/${projectId}`);

    return { success: true };
  } catch (err: any) {
    console.error('deleteComment error:', err);
    return { error: err.message || 'Failed to delete comment.' };
  }
}
