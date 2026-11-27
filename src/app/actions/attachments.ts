'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { check, idSchema } from '@/lib/validation';
import { logActivity, quoteTitle } from '@/lib/activity';
import { createInAppNotification } from '@/lib/notify';
import { getTaskAssigneeIds } from '@/lib/task-assignees-server';
import { indexAttachmentById, deleteSourceChunks } from '@/lib/ai/rag';
import type { StarredTaskAttachment, TaskAttachment } from '@/lib/types';

// File attachments on tasks (table public.task_attachments, private bucket "task-attachments").
// Files never pass through these actions (server action bodies are capped at 1 MB): the browser
// asks for a signed upload URL, uploads straight to Supabase Storage, then registers the file.

const BUCKET = 'task-attachments';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB, same as the bucket's file_size_limit
const MAX_ATTACHMENTS_PER_TASK = 20;

const fileNameSchema = z
  .string()
  // Control characters make no sense in a file name and can break headers/logs
  .transform((v) => v.replace(/[\u0000-\u001f\u007f]/g, '').trim())
  .pipe(
    z
      .string()
      .min(1, 'File name is required.')
      .max(255, 'File name is too long (max 255 characters).')
  );

const sizeSchema = z
  .number('Invalid file size.')
  .int('Invalid file size.')
  .positive('The file is empty.')
  .max(MAX_FILE_BYTES, 'File is larger than 10 MB.');

const mimeTypeSchema = z
  .string()
  .trim()
  .max(255, 'Invalid file type.')
  .refine((v) => v === '' || /^[\w.+-]+\/[\w.+-]+$/.test(v), 'Invalid file type.')
  .optional()
  .nullable();

const createUploadSchema = z.object({
  taskId: idSchema,
  fileName: fileNameSchema,
  size: sizeSchema,
  mimeType: mimeTypeSchema,
});

const saveSchema = createUploadSchema.extend({
  path: z
    .string()
    .min(1, 'Invalid upload.')
    .max(1024, 'Invalid upload.')
    .regex(/^[A-Za-z0-9._\/-]+$/, 'Invalid upload.')
    .refine((p) => !p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..'), 'Invalid upload.'),
});

// ---- Helpers ----

type Admin = ReturnType<typeof createAdminClient>;

async function getCaller() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('id, display_name, is_owner, is_active')
    .eq('id', user.id)
    .single();
  if (!profile || profile.is_active === false) return null;

  return { userId: user.id, isOwner: Boolean(profile.is_owner), admin };
}

async function getTask(admin: Admin, taskId: string) {
  const { data } = await admin
    .from('tasks')
    .select('id, project_id, assigned_to, title')
    .eq('id', taskId)
    .single();
  return data as { id: string; project_id: string; assigned_to: string | null; title: string } | null;
}

async function getProjectMeta(
  admin: Admin,
  projectId: string
): Promise<{ id: string; archived_at: string | null } | null> {
  const { data } = await admin
    .from('projects')
    .select('id, archived_at')
    .eq('id', projectId)
    .maybeSingle();
  if (!data) return null;
  return {
    id: data.id as string,
    archived_at: (data.archived_at as string | null) ?? null,
  };
}

async function isProjectMember(admin: Admin, projectId: string, userId: string): Promise<boolean> {
  const { data } = await admin
    .from('project_members')
    .select('id')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .maybeSingle();
  return Boolean(data);
}

/** Owner can view any existing project; non-owners must be active members of a non-archived project. */
async function canViewProject(admin: Admin, projectId: string, userId: string, isOwner: boolean) {
  const project = await getProjectMeta(admin, projectId);
  if (!project) return false;
  if (isOwner) return true;
  if (project.archived_at !== null) return false;
  return isProjectMember(admin, projectId, userId);
}

/** Same rule as commenting: any assignee on this task (including shared tasks) or the Owner. */
async function canUploadToTask(
  admin: Admin,
  task: { id: string; assigned_to: string | null },
  userId: string,
  isOwner: boolean
) {
  if (isOwner) return true;
  const assigneeIds = await getTaskAssigneeIds(admin, task);
  return assigneeIds.includes(userId);
}

async function countAttachments(admin: Admin, taskId: string) {
  const { count, error } = await admin
    .from('task_attachments')
    .select('id', { count: 'exact' })
    .eq('task_id', taskId)
    .limit(1);
  return { count: count ?? 0, error };
}

interface PostgrestLikeError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

function tableMissing(error: PostgrestLikeError | null | undefined) {
  return error?.code === '42P01' || error?.code === 'PGRST205';
}

function isMissingStarredColumn(error: PostgrestLikeError | null | undefined) {
  if (!error) return false;
  if (error.code === '42703' || error.code === 'PGRST204') return true;
  const text = `${error.message ?? ''} ${error.details ?? ''} ${error.hint ?? ''}`.toLowerCase();
  const mentionsCol =
    text.includes('is_starred') || text.includes('starred_at') || text.includes('starred_by');
  if (!mentionsCol) return false;
  return (
    text.includes('does not exist') ||
    text.includes('schema cache') ||
    text.includes('could not find') ||
    text.includes('column')
  );
}

const NOT_SET_UP = 'Attachments are not set up yet (database migration missing).';
const STARRING_NOT_SET_UP = 'Starring attachments is not set up yet (database migration missing).';

/** Turns a display name into a storage-key-safe name, keeping the extension. */
function safeStorageName(fileName: string) {
  const ascii = fileName.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  const dot = ascii.lastIndexOf('.');
  const rawBase = dot > 0 ? ascii.slice(0, dot) : ascii;
  const rawExt = dot > 0 ? ascii.slice(dot + 1) : '';
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  const base = clean(rawBase).slice(0, 80) || 'file';
  const ext = clean(rawExt).slice(0, 16);
  return ext ? `${base}.${ext}` : base;
}

// ---- Actions ----

/**
 * Step 1 of an upload: checks permission and limits, returns a one-time signed upload
 * URL token for a fresh path `${projectId}/${taskId}/${uuid}-${safeName}`.
 */
export async function createAttachmentUpload(input: {
  taskId: string;
  fileName: string;
  size: number;
  mimeType?: string | null;
}): Promise<{ error: string } | { path: string; token: string }> {
  const parsed = check(createUploadSchema, input);
  if (parsed.error !== undefined) return { error: parsed.error };
  const { taskId, fileName } = parsed.data;

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  const { admin, userId, isOwner } = caller;

  const task = await getTask(admin, taskId);
  if (!task) return { error: 'Task not found or access denied.' };

  const project = await getProjectMeta(admin, task.project_id);
  if (!project) return { error: 'Task not found or access denied.' };
  if (!isOwner && !(await isProjectMember(admin, task.project_id, userId))) {
    return { error: 'Task not found or access denied.' };
  }
  if (project.archived_at !== null) {
    return { error: 'Archived projects cannot be modified.' };
  }
  if (!(await canUploadToTask(admin, task, userId, isOwner))) {
    return { error: 'Only an assigned collaborator or the Owner can attach files to this task.' };
  }

  const { count, error: countError } = await countAttachments(admin, taskId);
  if (tableMissing(countError)) return { error: NOT_SET_UP };
  if (countError) return { error: 'Could not check existing attachments.' };
  if (count >= MAX_ATTACHMENTS_PER_TASK) {
    return { error: `A task can have at most ${MAX_ATTACHMENTS_PER_TASK} attachments.` };
  }

  const path = `${task.project_id}/${task.id}/${randomUUID()}-${safeStorageName(fileName)}`;
  const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    console.error('createAttachmentUpload failed:', error);
    return { error: 'Could not start the upload. Please try again.' };
  }
  return { path: data.path || path, token: data.token };
}

/**
 * Step 2 of an upload (after the browser uploaded to the signed URL): re-checks
 * permission, verifies the object belongs to this task and exists, and saves the row.
 */
export async function saveAttachment(input: {
  taskId: string;
  path: string;
  fileName: string;
  size: number;
  mimeType?: string | null;
}): Promise<{ error: string } | { attachment: TaskAttachment & { uploader_name: string | null } }> {
  const parsed = check(saveSchema, input);
  if (parsed.error !== undefined) return { error: parsed.error };
  const { taskId, path, fileName, mimeType } = parsed.data;

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  const { admin, userId, isOwner } = caller;

  const task = await getTask(admin, taskId);
  if (!task) return { error: 'Task not found or access denied.' };

  const project = await getProjectMeta(admin, task.project_id);
  if (!project) return { error: 'Task not found or access denied.' };
  if (!isOwner && !(await isProjectMember(admin, task.project_id, userId))) {
    return { error: 'Task not found or access denied.' };
  }
  if (project.archived_at !== null) {
    return { error: 'Archived projects cannot be modified.' };
  }
  if (!(await canUploadToTask(admin, task, userId, isOwner))) {
    return { error: 'Only an assigned collaborator or the Owner can attach files to this task.' };
  }

  // Never trust the client: the path must live under this task's folder
  if (!path.startsWith(`${task.project_id}/${task.id}/`) || path.split('/').length !== 3) {
    return { error: 'Invalid upload.' };
  }

  // Guard against replaying an already-saved storage_path to trigger cleanup removal
  const { data: existingRow, error: existingError } = await admin
    .from('task_attachments')
    .select('id')
    .eq('storage_path', path)
    .maybeSingle();
  if (tableMissing(existingError)) return { error: NOT_SET_UP };
  if (existingError) return { error: 'Could not verify the upload.' };
  if (existingRow) return { error: 'This file was already saved.' };

  const storage = admin.storage.from(BUCKET);
  const removeObject = async () => {
    const { error } = await storage.remove([path]);
    if (error) console.error('saveAttachment cleanup failed:', error);
  };

  // The object must really exist; prefer the size Storage measured over the client's number
  const { data: info, error: infoError } = await storage.info(path);
  if (infoError || !info) return { error: 'Upload not found. Please try again.' };
  if (typeof info.size === 'number' && info.size <= 0) {
    await removeObject();
    return { error: 'The file is empty.' };
  }
  const size = typeof info.size === 'number' && info.size > 0 ? info.size : parsed.data.size;
  if (size > MAX_FILE_BYTES) {
    await removeObject();
    return { error: 'File is larger than 10 MB.' };
  }

  const { count, error: countError } = await countAttachments(admin, taskId);
  if (tableMissing(countError)) {
    await removeObject();
    return { error: NOT_SET_UP };
  }
  if (countError) {
    await removeObject();
    return { error: 'Could not check existing attachments.' };
  }
  if (count >= MAX_ATTACHMENTS_PER_TASK) {
    await removeObject();
    return { error: `A task can have at most ${MAX_ATTACHMENTS_PER_TASK} attachments.` };
  }

  const { data: row, error } = await admin
    .from('task_attachments')
    .insert({
      task_id: task.id,
      project_id: task.project_id,
      uploaded_by: userId,
      file_name: fileName,
      storage_path: path,
      size_bytes: size,
      mime_type: mimeType || info.contentType || null,
    })
    .select('*')
    .single();

  if (error || !row) {
    if (error?.code === '23505') return { error: 'This file was already saved.' };
    await removeObject();
    console.error('saveAttachment insert failed:', error);
    return { error: tableMissing(error) ? NOT_SET_UP : 'Could not save the attachment.' };
  }

  const { data: uploader } = await admin.from('profiles').select('display_name').eq('id', userId).single();

  after(async () => {
    await logActivity({
      projectId: task.project_id,
      actorId: userId,
      action: 'attachment_added',
      taskId: task.id,
      summary: `attached ${quoteTitle(fileName)} to ${quoteTitle(task.title)}`,
    });

    // Notify co-assignees and Owner about the uploaded file (especially important on shared tasks)
    try {
      const notifyAdmin = createAdminClient();
      const [assigneeIds, projectRes] = await Promise.all([
        getTaskAssigneeIds(notifyAdmin, task),
        notifyAdmin.from('projects').select('owner_id').eq('id', task.project_id).maybeSingle(),
      ]);

      const recipients = new Set<string>();
      for (const id of assigneeIds) {
        if (id !== userId) recipients.add(id);
      }
      if (!isOwner && projectRes.data?.owner_id && projectRes.data.owner_id !== userId) {
        recipients.add(projectRes.data.owner_id as string);
      }

      if (recipients.size > 0) {
        const uploaderLabel = uploader?.display_name || 'A collaborator';
        await Promise.all(
          [...recipients].map((recipientId) =>
            createInAppNotification({
              userId: recipientId,
              type: 'task_updated',
              title: `File attached to "${task.title}"`,
              message: `${uploaderLabel} attached "${fileName}" to "${task.title}".`,
              projectId: task.project_id,
              taskId: task.id,
            })
          )
        );
      }
    } catch (notifErr) {
      console.error('saveAttachment notification error:', notifErr);
    }

    // Incremental RAG indexing for extractable attachments (PDF/DOCX/TXT/MD/CSV/TEX)
    try {
      await indexAttachmentById(createAdminClient(), row.id as string);
    } catch (ragErr) {
      console.error('saveAttachment RAG indexing error:', ragErr);
    }
  });

  const savedRow = row as TaskAttachment;
  return {
    attachment: {
      ...savedRow,
      is_starred: Boolean(savedRow.is_starred),
      starred_at: savedRow.starred_at ?? null,
      starred_by: savedRow.starred_by ?? null,
      uploader_name: (uploader?.display_name as string | null) ?? null,
    },
  };
}

/** Attachments of a task (newest first) with the uploader's display name. Members + Owner. */
export async function listAttachments(
  taskId: string
): Promise<{ error: string } | { attachments: (TaskAttachment & { uploader_name: string | null })[] }> {
  if (check(idSchema, taskId).error) return { error: 'Invalid id.' };

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  const { admin, userId, isOwner } = caller;

  const task = await getTask(admin, taskId);
  if (!task || !(await canViewProject(admin, task.project_id, userId, isOwner))) {
    return { error: 'Task not found or access denied.' };
  }

  const { data, error } = await admin
    .from('task_attachments')
    .select('*')
    .eq('task_id', taskId)
    .order('created_at', { ascending: false })
    .limit(100);

  if (tableMissing(error)) return { attachments: [] };
  if (error) return { error: 'Could not load attachments.' };

  const rows = (data ?? []) as TaskAttachment[];
  const uploaderIds = [...new Set(rows.map((r) => r.uploaded_by).filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (uploaderIds.length > 0) {
    const { data: profiles } = await admin.from('profiles').select('id, display_name').in('id', uploaderIds);
    for (const p of (profiles ?? []) as Array<{ id: string; display_name: string | null }>) {
      if (p.display_name) names.set(p.id, p.display_name);
    }
  }

  return {
    attachments: rows.map((r) => ({
      ...r,
      is_starred: Boolean(r.is_starred),
      starred_at: r.starred_at ?? null,
      starred_by: r.starred_by ?? null,
      uploader_name: r.uploaded_by ? names.get(r.uploaded_by) ?? null : null,
    })),
  };
}

/** A 60-second signed download URL (forces download with the original file name). Members + Owner. */
export async function getAttachmentDownloadUrl(
  attachmentId: string
): Promise<{ error: string } | { url: string }> {
  if (check(idSchema, attachmentId).error) return { error: 'Invalid id.' };

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  const { admin, userId, isOwner } = caller;

  const { data: att } = await admin
    .from('task_attachments')
    .select('id, project_id, storage_path, file_name')
    .eq('id', attachmentId)
    .maybeSingle();
  if (!att || !(await canViewProject(admin, att.project_id as string, userId, isOwner))) {
    return { error: 'Attachment not found or access denied.' };
  }

  const { data, error } = await admin.storage
    .from(BUCKET)
    .createSignedUrl(att.storage_path as string, 60, {
      // ASCII-safe name: storage-js double-encodes non-ASCII download names
      download: safeStorageName(att.file_name as string),
    });
  if (error || !data) return { error: 'Could not create a download link.' };
  return { url: data.signedUrl };
}

/** Stars or unstars a task attachment so it highlights in the project description. Owner-only. */
export async function toggleAttachmentStar(
  attachmentId: string,
  starred: boolean
): Promise<{ error: string } | { attachment: StarredTaskAttachment }> {
  if (check(idSchema, attachmentId).error) return { error: 'Invalid id.' };
  if (typeof starred !== 'boolean') return { error: 'Invalid star state.' };

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  if (!caller.isOwner) {
    return { error: 'Only the Principal can star or unstar task attachments.' };
  }
  const { admin, userId } = caller;

  const { data: existing, error: fetchError } = await admin
    .from('task_attachments')
    .select('id, task_id, project_id, uploaded_by, file_name')
    .eq('id', attachmentId)
    .maybeSingle();

  if (tableMissing(fetchError)) return { error: NOT_SET_UP };
  if (fetchError || !existing) return { error: 'Attachment not found.' };

  const projectId = existing.project_id as string;
  const project = await getProjectMeta(admin, projectId);
  if (!project) return { error: 'Project not found.' };
  if (project.archived_at !== null) {
    return { error: 'Archived projects cannot be modified.' };
  }

  const nowIso = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from('task_attachments')
    .update({
      is_starred: starred,
      starred_at: starred ? nowIso : null,
      starred_by: starred ? userId : null,
    })
    .eq('id', attachmentId)
    .select('*')
    .single();

  if (tableMissing(updateError)) return { error: NOT_SET_UP };
  if (isMissingStarredColumn(updateError)) return { error: STARRING_NOT_SET_UP };
  if (updateError || !updated) {
    console.error('toggleAttachmentStar update failed:', updateError);
    return { error: 'Could not update attachment star status.' };
  }

  const row = updated as TaskAttachment;

  const [uploaderRes, task] = await Promise.all([
    row.uploaded_by
      ? admin.from('profiles').select('display_name').eq('id', row.uploaded_by).maybeSingle()
      : Promise.resolve({ data: null as { display_name: string | null } | null }),
    getTask(admin, row.task_id),
  ]);

  const uploaderName =
    ((uploaderRes.data as { display_name: string | null } | null)?.display_name ?? null);
  const taskTitle = task?.title ?? 'Task';

  after(async () => {
    try {
      await logActivity({
        projectId: row.project_id,
        actorId: userId,
        action: starred ? 'attachment_starred' : 'attachment_unstarred',
        taskId: row.task_id,
        summary: starred
          ? `starred ${quoteTitle(row.file_name)} from ${quoteTitle(taskTitle)}`
          : `unstarred ${quoteTitle(row.file_name)} from ${quoteTitle(taskTitle)}`,
      });
    } catch (logErr) {
      console.error('toggleAttachmentStar activity log error:', logErr);
    }
  });

  revalidatePath(`/projects/${row.project_id}`);

  return {
    attachment: {
      ...row,
      is_starred: Boolean(row.is_starred),
      starred_at: row.starred_at ?? null,
      starred_by: row.starred_by ?? null,
      uploader_name: uploaderName,
      task_title: taskTitle,
    },
  };
}

/** Deletes the file and its row. Uploader or Owner (starred files are Owner-only). */
export async function deleteAttachment(attachmentId: string): Promise<{ error: string } | { success: true }> {
  if (check(idSchema, attachmentId).error) return { error: 'Invalid id.' };

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  const { admin, userId, isOwner } = caller;

  interface DeleteAttachmentRow {
    id: string;
    task_id: string;
    project_id: string;
    storage_path: string;
    file_name: string;
    uploaded_by: string | null;
    is_starred?: boolean | null;
  }

  let att: DeleteAttachmentRow | null = null;
  let hasStarredColumn = true;
  const primaryRes = await admin
    .from('task_attachments')
    .select('id, task_id, project_id, storage_path, file_name, uploaded_by, is_starred')
    .eq('id', attachmentId)
    .maybeSingle();

  if (primaryRes.error && isMissingStarredColumn(primaryRes.error)) {
    // Pre-migration fallback: is_starred column does not exist yet
    hasStarredColumn = false;
    const fallbackRes = await admin
      .from('task_attachments')
      .select('id, task_id, project_id, storage_path, file_name, uploaded_by')
      .eq('id', attachmentId)
      .maybeSingle();
    if (tableMissing(fallbackRes.error)) return { error: NOT_SET_UP };
    att = (fallbackRes.data as DeleteAttachmentRow | null) ?? null;
  } else {
    if (tableMissing(primaryRes.error)) return { error: NOT_SET_UP };
    att = (primaryRes.data as DeleteAttachmentRow | null) ?? null;
  }

  if (!att) return { error: 'Attachment not found or access denied.' };

  const project = await getProjectMeta(admin, att.project_id);
  if (!project) return { error: 'Attachment not found or access denied.' };

  // Check active project membership first to avoid cross-project UUID/archived oracles
  if (!isOwner && !(await isProjectMember(admin, att.project_id, userId))) {
    return { error: 'Attachment not found or access denied.' };
  }
  if (project.archived_at !== null) {
    return { error: 'Archived projects cannot be modified.' };
  }
  if (!isOwner && att.uploaded_by !== userId) {
    return { error: 'Only the uploader or the Owner can delete this file.' };
  }
  if (att.is_starred === true && !isOwner) {
    return {
      error:
        'This file is starred in the project description by the Principal and can only be unstarred or deleted by the Principal.',
    };
  }

  // Delete DB row atomically FIRST with strict predicates to prevent TOCTOU races
  let deleteQuery = admin.from('task_attachments').delete().eq('id', attachmentId);
  if (!isOwner) {
    deleteQuery = deleteQuery.eq('uploaded_by', userId);
    if (hasStarredColumn) {
      deleteQuery = deleteQuery.eq('is_starred', false);
    }
  }
  const { data: deletedRow, error: deleteError } = await deleteQuery
    .select('id')
    .maybeSingle();

  if (deleteError) {
    console.error('deleteAttachment db delete failed:', deleteError);
    return { error: 'Could not delete the attachment.' };
  }
  if (!deletedRow) {
    // Re-check if concurrently starred by the Principal before the DELETE landed
    if (!isOwner && hasStarredColumn) {
      const { data: recheck } = await admin
        .from('task_attachments')
        .select('is_starred')
        .eq('id', attachmentId)
        .maybeSingle();
      if (recheck && (recheck as { is_starred?: boolean | null }).is_starred === true) {
        return {
          error:
            'This file is starred in the project description by the Principal and can only be unstarred or deleted by the Principal.',
        };
      }
    }
    return { error: 'Attachment not found or access denied.' };
  }

  // Only remove the Storage object AFTER the DB delete succeeded and returned a row
  const { error: storageError } = await admin.storage.from(BUCKET).remove([att.storage_path]);
  if (storageError) {
    console.error('deleteAttachment storage remove failed:', storageError);
  }

  after(async () => {
    try {
      const task = await getTask(createAdminClient(), att.task_id);
      await logActivity({
        projectId: att.project_id,
        actorId: userId,
        action: 'attachment_removed',
        taskId: att.task_id,
        summary: `removed ${quoteTitle(att.file_name)} from ${quoteTitle(task?.title)}`,
      });
    } catch (logErr) {
      console.error('deleteAttachment activity log error:', logErr);
    }

    // Immediately remove deleted file chunks from Lumi's knowledge index
    try {
      await deleteSourceChunks(createAdminClient(), 'attachment', attachmentId);
    } catch (ragErr) {
      console.error('deleteAttachment RAG cleanup error:', ragErr);
    }
  });

  revalidatePath(`/projects/${att.project_id}`);

  return { success: true };
}
