'use server';

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { revalidatePath } from 'next/cache';
import type { Notification } from '@/lib/types';
import { check, idSchema } from '@/lib/validation';

// createInAppNotification lives in '@/lib/notify' (server-only, not a public server action).

async function getActiveNotificationUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('id, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (!profile || profile.is_active === false) return null;
  return { user, admin };
}

/**
 * Get the latest notifications for the logged-in active user.
 */
export async function getNotifications(
  limit = 20
): Promise<{ notifications: Notification[]; error?: string }> {
  limit = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 20;

  try {
    const caller = await getActiveNotificationUser();
    if (!caller) {
      return { notifications: [] };
    }

    const { data, error } = await caller.admin
      .from('notifications')
      .select('*')
      .eq('user_id', caller.user.id)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      console.error('getNotifications error:', error);
      return { notifications: [], error: 'Failed to fetch notifications.' };
    }

    return { notifications: (data as Notification[]) || [] };
  } catch (err) {
    console.error('getNotifications error:', err);
    return { notifications: [], error: 'Failed to fetch notifications.' };
  }
}

/**
 * Mark all notifications as read for the logged-in active user.
 */
export async function markAllNotificationsAsRead(): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const caller = await getActiveNotificationUser();
    if (!caller) {
      return { success: false, error: 'Unauthorized' };
    }

    const { error } = await caller.admin
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', caller.user.id)
      .is('read_at', null);

    if (error) {
      console.error('markAllNotificationsAsRead error:', error);
      return { success: false, error: 'Failed to mark notifications as read.' };
    }

    revalidatePath('/', 'layout');
    return { success: true };
  } catch (err) {
    console.error('markAllNotificationsAsRead error:', err);
    return { success: false, error: 'Failed to mark notifications as read.' };
  }
}

/**
 * Mark a single notification as read.
 */
export async function markNotificationAsRead(
  notificationId: string
): Promise<{ success: boolean; error?: string }> {
  if (check(idSchema, notificationId).error) {
    return { success: false, error: 'Invalid id.' };
  }

  try {
    const caller = await getActiveNotificationUser();
    if (!caller) {
      return { success: false, error: 'Unauthorized' };
    }

    const { error } = await caller.admin
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', notificationId)
      .eq('user_id', caller.user.id);

    if (error) {
      console.error('markNotificationAsRead error:', error);
      return { success: false, error: 'Failed to mark notification as read.' };
    }

    return { success: true };
  } catch (err) {
    console.error('markNotificationAsRead error:', err);
    return { success: false, error: 'Failed to mark notification as read.' };
  }
}
