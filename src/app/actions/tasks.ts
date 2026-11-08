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
  check,
  idSchema,
  createTaskBatchSchema,
  editTaskSchema,
  taskStatusSchema,
  reorderTasksSchema,
  commentBodySchema,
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
 * Create a batch of tasks (Owner or Project Member for themselves)
 */
export async function createTaskBatch(data: {
  projectId: string;
  assignedTo: string;
  isSequential: boolean;
  tasks: TaskInput[];
}) {
  const input = check(createTaskBatchSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;

  const { user, profile, admin } = await getCallerWithRole();

  // If not owner, the caller can ONLY create tasks for themselves in projects they belong to
  if (!profile.is_owner) {
    if (data.assignedTo !== user.id) {
      return { error: 'You can only create tasks for yourself.' };
    }

    const { data: membership } = await admin
      .from('project_members')
      .select('id')
      .eq('project_id', data.projectId)
      .eq('user_id', user.id)
      .single();

    if (!membership) {
      return { error: 'You are not a member of this project.' };
    }
  } else {
    // If owner, validate the assignee is a member of the project (or is the owner)
    if (data.assignedTo !== profile.id) {
      const { data: membership } = await admin
        .from('project_members')
        .select('id')
        .eq('project_id', data.projectId)
        .eq('user_id', data.assignedTo)
        .single();

      if (!membership) {
        return { error: 'The selected user is not a member of this project.' };
      }
    }
  }

  // Get the current max order_index for top-level tasks in this project
  const { data: existingTasks } = await admin
    .from('tasks')
    .select('order_index')
    .eq('project_id', data.projectId)
    .is('parent_task_id', null)
    .order('order_index', { ascending: false })
    .limit(1);

  let nextOrderIndex = (existingTasks?.[0]?.order_index ?? -1) + 1;

  const createdTaskIds: string[] = [];
  const createdTasks: { id: string; title: string }[] = [];

  for (const task of data.tasks) {
    // Insert parent task using admin client
    const { data: parentTask, error: parentError } = await admin
      .from('tasks')
      .insert({
        project_id: data.projectId,
        assigned_to: data.assignedTo,
        created_by: user.id,
        title: task.title,
        description: task.description || null,
        is_sequential: data.isSequential,
        order_index: nextOrderIndex++,
        // Only sent when set, so creating tasks still works before the due-date migration
        ...(task.dueDate ? { due_date: task.dueDate } : {}),
      })
      .select()
      .single();

    if (parentError) return { error: parentError.message };
    createdTaskIds.push(parentTask.id);
    createdTasks.push({ id: parentTask.id, title: parentTask.title });

    // Insert subtasks if any
    if (task.subtasks && task.subtasks.length > 0) {
      const subtaskRows = task.subtasks.map((st, idx) => ({
        project_id: data.projectId,
        parent_task_id: parentTask.id,
        assigned_to: data.assignedTo,
        created_by: user.id,
        title: st.title,
        description: st.description || null,
        is_sequential: data.isSequential,
        order_index: idx,
      }));

      const { error: subError } = await admin
        .from('tasks')
        .insert(subtaskRows);

      if (subError) return { error: subError.message };
    }
  }

  // One activity entry per created task
  logLater(async () => {
    const forSomeoneElse = data.assignedTo !== user.id;
    const assigneeName = forSomeoneElse ? await displayName(admin, data.assignedTo) : '';
    return createdTasks.map((t) => ({
      projectId: data.projectId,
      actorId: user.id,
      action: 'task_created' as const,
      taskId: t.id,
      summary: `created ${quoteTitle(t.title)}${forSomeoneElse ? ` for ${assigneeName}` : ''}`,
    }));
  });

  // Runs after the response is sent (next/server `after`) so the UI doesn't wait
  // on notifications/emails. Same recipients and content as before.
  after(async () => {
    try {
      // Case A: Owner assigned tasks to a collaborator -> notify collaborator
      if (profile.is_owner && data.assignedTo !== profile.id) {
        const { data: assigneeProfile } = await admin
          .from('profiles')
          .select('email, display_name, is_active')
          .eq('id', data.assignedTo)
          .single();

        const { data: project } = await admin
          .from('projects')
          .select('name')
          .eq('id', data.projectId)
          .single();

        if (assigneeProfile && project) {
          // Create in-app notification
          await createInAppNotification({
            userId: data.assignedTo,
            type: 'task_assigned',
            title: `New tasks assigned in ${project.name}`,
            message: `${profile.display_name} assigned you ${data.tasks.length} task(s).`,
            projectId: data.projectId,
            taskId: createdTaskIds[0] || null,
            email: false, // the task-assignment email below is sent instead
          });

          // Send email notification (already off the response path inside after())
          if (assigneeProfile.email && assigneeProfile.is_active !== false) await sendEmail({
            to: assigneeProfile.email,
            subject: `New Task Assigned — ${project.name}`,
            html: taskAssignmentEmailHtml(
              project.name,
              data.tasks.length === 1
                ? data.tasks[0].title
                : `${data.tasks.length} tasks`,
              profile.display_name,
              false
            ),
          }).catch((e) => console.error('Failed to send assignment email:', e));
        }
      }

      // Case B: Collaborator opened tasks for themselves -> notify project owner
      if (!profile.is_owner) {
        const { data: project } = await admin
          .from('projects')
          .select('name, owner_id')
          .eq('id', data.projectId)
          .single();

        if (project && project.owner_id && project.owner_id !== user.id) {
          await createInAppNotification({
            userId: project.owner_id,
            type: 'task_assigned',
            title: `New task opened by ${profile.display_name}`,
            message: `${profile.display_name} added ${data.tasks.length} task(s) for themselves in ${project.name}.`,
            projectId: data.projectId,
            taskId: createdTaskIds[0] || null,
          });
        }
      }
    } catch (err) {
      console.error('Post-response createTaskBatch notification error:', err);
    }
  });

  revalidatePath(`/projects/${data.projectId}`);
  return { success: true };
}

/**
 * Toggle task status (check/uncheck) — Assignee or Owner (FR16)
 */
export async function toggleTaskStatus(
  taskId: string,
  newStatus: 'pending' | 'completed'
) {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };
  if (check(taskStatusSchema, newStatus).error) return { error: 'Invalid status.' };

  const { user, profile, supabase } = await getCallerWithRole();

  // Fetch the task
  const { data: task } = await supabase
    .from('tasks')
    .select('*')
    .eq('id', taskId)
    .single();

  if (!task) return { error: 'Task not found.' };

  // Check permission: only assignee or owner
  if (task.assigned_to !== user.id && !profile.is_owner) {
    return { error: 'You can only check/uncheck tasks assigned to you.' };
  }

  // Update the task
  const updateData: Record<string, any> = {
    status: newStatus,
  };

  if (newStatus === 'completed') {
    updateData.completed_at = new Date().toISOString();
    updateData.completed_by = user.id;
  } else {
    updateData.completed_at = null;
    updateData.completed_by = null;
  }

  const { error } = await supabase
    .from('tasks')
    .update(updateData)
    .eq('id', taskId);

  if (error) return { error: error.message };

  // If unchecking a sequential task, also revert downstream sequential tasks in the database
  if (newStatus === 'pending' && task.is_sequential) {
    let query = supabase
      .from('tasks')
      .update({
        status: 'pending',
        completed_at: null,
        completed_by: null,
      })
      .eq('project_id', task.project_id)
      .eq('is_sequential', true)
      .gt('order_index', task.order_index);

    if (task.parent_task_id) {
      query = query.eq('parent_task_id', task.parent_task_id);
    } else {
      query = query.is('parent_task_id', null);
    }

    await query;
  }

  logLater(async () => ({
    projectId: task.project_id,
    actorId: user.id,
    action: newStatus === 'completed' ? 'task_completed' : 'task_reopened',
    taskId: task.id,
    summary: `${newStatus === 'completed' ? 'completed' : 'reopened'} ${await taskLabel(createAdminClient(), task)}`,
  }));

  // Runs after the response is sent (next/server `after`) so the UI doesn't wait
  // on notifications/emails. Same recipients and content as before.
  after(async () => {
    try {
      // Send in-app notification
      try {
        const admin = createAdminClient();
        if (newStatus === 'completed') {
          // If completed by a collaborator, notify the owner
          if (!profile.is_owner) {
            const { data: owners } = await admin
              .from('profiles')
              .select('id')
              .eq('is_owner', true);

            const { data: proj } = await admin
              .from('projects')
              .select('name')
              .eq('id', task.project_id)
              .single();

            if (owners) {
              // All recipients in parallel (each also gets an email)
              await Promise.all(
                owners.map((owner) =>
                  createInAppNotification({
                    userId: owner.id,
                    type: 'task_completed',
                    title: `Task completed: ${task.title}`,
                    message: `${profile.display_name} completed "${task.title}"${proj ? ` in ${proj.name}` : ''}.`,
                    projectId: task.project_id,
                    taskId: task.id,
                  })
                )
              );
            }
          }
        } else if (newStatus === 'pending') {
          // If owner unchecks/reopens a task assigned to someone else
          if (profile.is_owner && task.assigned_to && task.assigned_to !== user.id) {
            const { data: proj } = await admin
              .from('projects')
              .select('name')
              .eq('id', task.project_id)
              .single();

            await createInAppNotification({
              userId: task.assigned_to,
              type: 'task_reopened',
              title: `Task reopened: ${task.title}`,
              message: `${profile.display_name} reopened task "${task.title}"${proj ? ` in ${proj.name}` : ''}.`,
              projectId: task.project_id,
              taskId: task.id,
            });
          }
        }
      } catch (notifErr) {
        console.error('Failed to send status toggle notification:', notifErr);
      }
    } catch (err) {
      console.error('Post-response toggleTaskStatus notification error:', err);
    }
  });

  revalidatePath(`/projects/${task.project_id}`);
  return { success: true };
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

        // If owner updated a collaborator's task -> notify collaborator
        if (isOwner && task.assigned_to && task.assigned_to !== user.id) {
          await createInAppNotification({
            userId: task.assigned_to,
            type: 'task_updated',
            title: `Task updated: ${taskTitle}`,
            message: `${profile.display_name} updated the details of "${taskTitle}".`,
            projectId: task.project_id,
            taskId,
          });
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

  // Runs after the response is sent (next/server `after`) so the UI doesn't wait
  // on notifications/emails. Same recipients and content as before.
  after(async () => {
    try {
      // Send in-app notification to assignee if not self
      if (task.assigned_to && task.assigned_to !== profile.id) {
        try {
          await createInAppNotification({
            userId: task.assigned_to,
            type: 'task_updated',
            title: `Task setting updated: ${task.title}`,
            message: `${profile.display_name} set "${task.title}" to ${isSequential ? 'sequential (locked until prior tasks complete)' : 'non-sequential (flexible)'}.`,
            projectId: task.project_id,
            taskId: task.id,
          });
        } catch (e) {
          console.error('Failed to notify assignee on sequential toggle:', e);
        }
      }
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
 * Reassign a task to a different collaborator (Owner only, FR21)
 */
export async function reassignTask(taskId: string, newAssigneeId: string) {
  if (check(idSchema, taskId).error || check(idSchema, newAssigneeId).error) return { error: 'Invalid id.' };

  const { profile, supabase } = await requireOwner();

  const { data: task } = await supabase
    .from('tasks')
    .select('*, projects(name)')
    .eq('id', taskId)
    .single();

  if (!task) return { error: 'Task not found.' };

  const oldAssignee = task.assigned_to;

  const { error } = await supabase
    .from('tasks')
    .update({ assigned_to: newAssigneeId })
    .eq('id', taskId);

  if (error) return { error: error.message };

  // Also reassign subtasks
  await supabase
    .from('tasks')
    .update({ assigned_to: newAssigneeId })
    .eq('parent_task_id', taskId);

  if (oldAssignee !== newAssigneeId) {
    logLater(async () => {
      const admin = createAdminClient();
      const [label, name] = await Promise.all([
        taskLabel(admin, task),
        displayName(admin, newAssigneeId),
      ]);
      return {
        projectId: task.project_id,
        actorId: profile.id,
        action: 'task_reassigned',
        taskId,
        summary: `reassigned ${label} to ${name}`,
      };
    });
  }

  // Runs after the response is sent (next/server `after`) so the UI doesn't wait
  // on notifications/emails. Same recipients and content as before.
  after(async () => {
    try {
      // Send notification to new assignee
      if (newAssigneeId !== profile.id) {
        const admin = createAdminClient();

        const { data: assigneeProfile } = await admin
          .from('profiles')
          .select('email, display_name, is_active')
          .eq('id', newAssigneeId)
          .single();

        if (assigneeProfile) {
          await createInAppNotification({
            userId: newAssigneeId,
            type: 'task_reassigned',
            title: `Task reassigned in ${(task as any).projects?.name || 'a project'}`,
            message: `${profile.display_name} reassigned "${task.title}" to you.`,
            projectId: task.project_id,
            taskId: taskId,
            email: false, // the reassignment email below is sent instead
          });

          try {
            if (assigneeProfile.email && assigneeProfile.is_active !== false) await sendEmail({
              to: assigneeProfile.email,
              subject: `Task Reassigned — ${(task as any).projects?.name || 'ColabWithHasan'}`,
              html: taskAssignmentEmailHtml(
                (task as any).projects?.name || 'Unknown Project',
                task.title,
                profile.display_name,
                true
              ),
            });
          } catch (e) {
            console.error('Failed to send reassignment email:', e);
          }
        }
      }
    } catch (err) {
      console.error('Post-response reassignTask notification/email error:', err);
    }
  });

  revalidatePath(`/projects/${task.project_id}`);
  return { success: true };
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

  // Also reset subtasks
  await admin
    .from('tasks')
    .update({
      status: 'pending',
      completed_at: null,
      completed_by: null,
    })
    .eq('parent_task_id', taskId);

  logLater(async () => ({
    projectId: task.project_id,
    actorId: profile.id,
    action: 'task_reset',
    taskId,
    summary: `reset the progress of ${await taskLabel(admin, task)}`,
  }));

  // Runs after the response is sent (next/server `after`) so the UI doesn't wait
  // on notifications/emails. Same recipients and content as before.
  after(async () => {
    try {
      // Notify assignee if not the owner
      if (task.assigned_to && task.assigned_to !== profile.id) {
        try {
          await createInAppNotification({
            userId: task.assigned_to,
            type: 'task_reopened',
            title: `Task progress reset: ${task.title}`,
            message: `${profile.display_name} reset the progress on "${task.title}".`,
            projectId: task.project_id,
            taskId,
          });
        } catch (notifErr) {
          console.error('Failed to notify assignee on progress reset:', notifErr);
        }
      }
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

  // Check permission: only assignee or owner
  const { data: task } = await admin
    .from('tasks')
    .select('assigned_to, project_id, title, parent_task_id')
    .eq('id', taskId)
    .single();

  if (!task) return { error: 'Task not found.' };

  if (task.assigned_to !== user.id && !profile.is_owner) {
    return { error: 'Only the assigned collaborator or the Owner can comment on this task.' };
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

        // 1. If author is not the assignee and task is assigned
        if (task.assigned_to && task.assigned_to !== user.id) {
          recipients.add(task.assigned_to);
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
