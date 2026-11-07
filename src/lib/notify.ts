// Server-only helper for notifications. This is deliberately NOT a 'use server' file:
// functions exported from 'use server' files become public server actions that any browser
// can call, and this one writes notifications and sends emails for any user.
// Only import it from server code (server actions, route handlers, server components).

import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { sendEmail, notificationEmailHtml, appUrl } from '@/lib/email';
import type { NotificationType } from '@/lib/types';

interface CreateNotificationParams {
  userId: string;
  type: NotificationType;
  title: string;
  message?: string | null;
  projectId?: string | null;
  taskId?: string | null;
  /**
   * Also email this notification to the recipient (default true).
   * Pass false where the caller already sends its own, more specific email
   * (task assignment / reassignment), so people don't get two emails.
   */
  email?: boolean;
}

/**
 * Creates an in-app notification for a user and emails the same notification to them.
 * Includes a fallback in case the database check constraint hasn't been updated yet.
 * Never throws: notification or email failures are logged and don't affect the caller.
 */
export async function createInAppNotification({
  userId,
  type,
  title,
  message = null,
  projectId = null,
  taskId = null,
  email = true,
}: CreateNotificationParams) {
  try {
    const admin = createAdminClient();

    // Primary insert attempt
    const { error } = await admin.from('notifications').insert({
      user_id: userId,
      type,
      title,
      message,
      project_id: projectId,
      task_id: taskId,
    });

    if (error) {
      // If check constraint violation (code 23514), fallback to allowed type 'task_reassigned'
      if (error.code === '23514') {
        await admin.from('notifications').insert({
          user_id: userId,
          type: 'task_reassigned',
          title,
          message,
          project_id: projectId,
          task_id: taskId,
        });
      } else {
        console.error('Error inserting notification:', error);
      }
    }

    if (email) {
      await emailNotification({ userId, title, message, projectId, taskId });
    }
  } catch (err) {
    console.error('Failed to create in-app notification:', err);
  }
}

/**
 * Emails a notification to the user (only to active accounts with an email address).
 */
async function emailNotification({
  userId,
  title,
  message,
  projectId,
  taskId,
}: {
  userId: string;
  title: string;
  message: string | null;
  projectId: string | null;
  taskId: string | null;
}) {
  try {
    const admin = createAdminClient();
    const { data: recipient } = await admin
      .from('profiles')
      .select('email, display_name, is_active')
      .eq('id', userId)
      .maybeSingle();

    if (!recipient?.email || recipient.is_active === false) return;

    // Deep link: the project page, opening the task when there is one
    const link = projectId
      ? `${appUrl()}/projects/${projectId}${taskId ? `?taskId=${taskId}` : ''}`
      : `${appUrl()}/dashboard`;

    const result = await sendEmail({
      to: recipient.email,
      subject: `${title} — ColabWithHasan`,
      html: notificationEmailHtml({
        recipientName: recipient.display_name,
        title,
        message,
        link,
      }),
    });

    if (result && 'error' in result && result.error) {
      console.error('Notification email not sent:', result.error);
    }
  } catch (err) {
    console.error('Failed to email notification:', err);
  }
}
