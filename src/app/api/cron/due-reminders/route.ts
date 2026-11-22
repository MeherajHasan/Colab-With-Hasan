// Daily job (Vercel Cron, see vercel.json): reminds assignees about pending tasks that are
// due tomorrow (or today, in case a run was missed) in Asia/Dhaka. Each task is reminded once.
// For shared tasks (Model B), notifies every active assignee who has NOT yet completed their part.
import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createInAppNotification } from '@/lib/notify';
import { fetchTaskAssigneesMap } from '@/lib/task-assignees-server';

// Hobby plan functions without Fluid compute stop at 60s
export const maxDuration = 60;
// Stop starting new reminders after this long; leftovers are picked up on the next run
const TIME_BUDGET_MS = 45_000;

function dhakaDate(offsetDays = 0): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  if (offsetDays === 0) return today;
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + offsetDays)).toISOString().slice(0, 10);
}

function prettyDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function isAuthorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header ?? '');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type DueTask = {
  id: string;
  title: string;
  assigned_to: string | null;
  project_id: string;
  due_date: string;
  projects: { name: string; archived_at: string | null } | { name: string; archived_at: string | null }[] | null;
};

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: 'CRON_SECRET is not set. Add it in Vercel → Project Settings → Environment Variables.' },
      { status: 500 }
    );
  }
  if (!isAuthorized(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const started = Date.now();
  const today = dhakaDate(0);
  const tomorrow = dhakaDate(1);

  try {
    const admin = createAdminClient();

    const { data, error } = await admin
      .from('tasks')
      .select('id, title, assigned_to, project_id, due_date, projects(name, archived_at)')
      .eq('status', 'pending')
      .is('due_reminder_sent_at', null)
      .in('due_date', [today, tomorrow])
      .order('due_date', { ascending: true })
      .limit(500);

    if (error) {
      console.error('due-reminders: task query failed', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const rawTasks = ((data ?? []) as unknown as DueTask[])
      .map((t) => ({ ...t, project: Array.isArray(t.projects) ? t.projects[0] : t.projects }))
      .filter((t) => !t.project?.archived_at);

    // Fetch per-assignee rows so shared tasks remind every incomplete assignee
    const assigneesMap = await fetchTaskAssigneesMap(
      admin,
      rawTasks.map((t) => t.id)
    );

    const tasks = rawTasks
      .map((t) => {
        const records = assigneesMap?.get(t.id);
        const pendingUserIds =
          records && records.length > 0
            ? records.filter((r) => !r.completed_at).map((r) => r.user_id)
            : t.assigned_to
              ? [t.assigned_to]
              : [];
        return { ...t, pendingUserIds };
      })
      .filter((t) => t.pendingUserIds.length > 0);

    // Skip deactivated accounts
    const allAssigneeIds = [...new Set(tasks.flatMap((t) => t.pendingUserIds))];
    const active = new Set<string>();
    if (allAssigneeIds.length > 0) {
      const { data: profiles } = await admin
        .from('profiles')
        .select('id')
        .in('id', allAssigneeIds)
        .eq('is_active', true);
      for (const p of profiles ?? []) active.add(p.id as string);
    }

    let reminded = 0;
    let skipped = 0;
    let deferred = 0;

    // Sequential on purpose: Resend allows ~2 emails/second (sendEmail retries on that limit)
    for (const task of tasks) {
      const targetUserIds = task.pendingUserIds.filter((uid) => active.has(uid));
      if (targetUserIds.length === 0) {
        skipped++;
        continue;
      }
      if (Date.now() - started > TIME_BUDGET_MS) {
        deferred++;
        continue;
      }

      // Claim the task first so overlapping runs never send the same reminder twice
      const { data: claimed, error: claimError } = await admin
        .from('tasks')
        .update({ due_reminder_sent_at: new Date().toISOString() })
        .eq('id', task.id)
        .is('due_reminder_sent_at', null)
        .select('id');

      if (claimError) {
        console.error('due-reminders: could not mark task', task.id, claimError);
        continue;
      }
      if (!claimed || claimed.length === 0) continue;

      const isToday = task.due_date === today;
      const projectName = task.project?.name ?? 'your project';

      for (const userId of targetUserIds) {
        await createInAppNotification({
          userId,
          type: 'task_due_soon',
          title: `${isToday ? 'Due today' : 'Due tomorrow'}: ${task.title}`,
          message: `"${task.title}" in ${projectName} is due ${isToday ? 'today' : 'tomorrow'} (${prettyDate(task.due_date)}).`,
          projectId: task.project_id,
          taskId: task.id,
        });
        reminded++;
      }
    }

    return NextResponse.json({ reminded, skipped, deferred, today, tomorrow });
  } catch (err) {
    console.error('due-reminders failed', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unknown error' },
      { status: 500 }
    );
  }
}
