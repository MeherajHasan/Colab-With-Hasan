import 'server-only';
import type { createAdminClient } from '@/lib/supabase/admin';

// Deleting tasks/projects removes their task_attachments rows (ON DELETE CASCADE),
// but not the files in Storage. Collect the paths first, delete, then remove the files.

type Admin = ReturnType<typeof createAdminClient>;
const BUCKET = 'task-attachments';

/** Storage paths of the attachments of these tasks, or of a whole project. */
export async function collectAttachmentPaths(
  admin: Admin,
  filter: { taskIds: string[] } | { projectId: string }
): Promise<string[]> {
  try {
    let query = admin.from('task_attachments').select('storage_path');
    if ('projectId' in filter) {
      query = query.eq('project_id', filter.projectId);
    } else {
      if (filter.taskIds.length === 0) return [];
      query = query.in('task_id', filter.taskIds);
    }
    const { data, error } = await query;
    if (error || !data) return [];
    return data.map((row) => row.storage_path as string);
  } catch {
    return [];
  }
}

/** Removes files from the attachments bucket (best effort, never throws). */
export async function removeAttachmentFiles(admin: Admin, paths: string[]) {
  try {
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await admin.storage.from(BUCKET).remove(paths.slice(i, i + 100));
      if (error) console.error('removeAttachmentFiles failed:', error);
    }
  } catch (err) {
    console.error('removeAttachmentFiles failed:', err);
  }
}

/** Removes every profile picture stored for a user (best effort). */
export async function removeAvatarFiles(admin: Admin, userId: string) {
  try {
    const { data } = await admin.storage.from('avatars').list(userId, { limit: 100 });
    const paths = (data ?? []).map((f) => `${userId}/${f.name}`);
    if (paths.length) await admin.storage.from('avatars').remove(paths);
  } catch (err) {
    console.error('removeAvatarFiles failed:', err);
  }
}
