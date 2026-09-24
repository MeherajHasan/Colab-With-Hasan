'use server';

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { revalidatePath } from 'next/cache';
import type { Notification, NotificationType } from '@/lib/types';

interface CreateNotificationParams {
  userId: string;
  type: NotificationType;
  title: string;
  message?: string | null;
  projectId?: string | null;
  taskId?: string | null;
}

/**
 * Creates an in-app notification for a user.
 * Includes a fallback in case the database check constraint hasn't been updated yet.
 */
export async function createInAppNotification({
  userId,
  type,
  title,
  message = null,
  projectId = null,
  taskId = null,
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
  } catch (err) {
    console.error('Failed to create in-app notification:', err);
  }
}

/**
 * Get the latest notifications for the logged-in user.
 */
export async function getNotifications(limit = 20): Promise<{ notifications: Notification[]; error?: string }> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return { notifications: [] };
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      return { notifications: [], error: error.message };
    }

    return { notifications: (data as Notification[]) || [] };
  } catch (err: any) {
    return { notifications: [], error: err.message || 'Failed to fetch notifications.' };
  }
}

/**
 * Mark all notifications as read for the logged-in user.
 */
export async function markAllNotificationsAsRead(): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return { success: false, error: 'Unauthorized' };
    }

    const admin = createAdminClient();
    const { error } = await admin
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', user.id)
      .is('read_at', null);

    if (error) {
      return { success: false, error: error.message };
    }

    revalidatePath('/', 'layout');
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to mark notifications as read.' };
  }
}

/**
 * Mark a single notification as read.
 */
export async function markNotificationAsRead(notificationId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return { success: false, error: 'Unauthorized' };
    }

    const admin = createAdminClient();
    const { error } = await admin
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', notificationId)
      .eq('user_id', user.id);

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to mark notification as read.' };
  }
}
