'use server';

import { randomUUID } from 'node:crypto';
import { after } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { check, idSchema } from '@/lib/validation';
import { logActivity, quoteTitle } from '@/lib/activity';
import { createInAppNotification } from '@/lib/notify';
import { getTaskAssigneeIds } from '@/lib/task-assignees-server';
import { indexAttachmentById, deleteSourceChunks } from '@/lib/ai/rag';
import type { TaskAttachment } from '@/lib/types';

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

/** Owner, or a member of the project. */
async function canViewProject(admin: Admin, projectId: string, userId: string, isOwner: boolean) {
  if (isOwner) return true;
  const { data } = await admin
    .from('project_members')
    .select('id')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .maybeSingle();
  return Boolean(data);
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
    .select('id', { count: 'exact', head: true })
    .eq('task_id', taskId);
  return { count: count ?? 0, error };
}

function tableMissing(error: { code?: string } | null | undefined) {
  return error?.code === '42P01' || error?.code === 'PGRST205';
}

const NOT_SET_UP = 'Attachments are not set up yet (database migration missing).';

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
  if (!task) return { error: 'Task not found.' };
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
  if (!task) return { error: 'Task not found.' };
  if (!(await canUploadToTask(admin, task, userId, isOwner))) {
    return { error: 'Only an assigned collaborator or the Owner can attach files to this task.' };
  }

  // Never trust the client: the path must live under this task's folder
  if (!path.startsWith(`${task.project_id}/${task.id}/`) || path.split('/').length !== 3) {
    return { error: 'Invalid upload.' };
  }

  const storage = admin.storage.from(BUCKET);
  const removeObject = async () => {
    const { error } = await storage.remove([path]);
    if (error) console.error('saveAttachment cleanup failed:', error);
  };

  // The object must really exist; prefer the size Storage measured over the client's number
  const { data: info, error: infoError } = await storage.info(path);
  if (infoError || !info) return { error: 'Upload not found. Please try again.' };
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

  return {
    attachment: { ...(row as TaskAttachment), uploader_name: uploader?.display_name ?? null },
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
  if (!task) return { error: 'Task not found.' };
  if (!(await canViewProject(admin, task.project_id, userId, isOwner))) {
    return { error: 'You do not have access to this task.' };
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
    for (const p of profiles ?? []) names.set(p.id, p.display_name);
  }

  return {
    attachments: rows.map((r) => ({
      ...r,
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
  if (!att) return { error: 'Attachment not found.' };
  if (!(await canViewProject(admin, att.project_id, userId, isOwner))) {
    return { error: 'You do not have access to this file.' };
  }

  const { data, error } = await admin.storage
    .from(BUCKET)
    .createSignedUrl(att.storage_path, 60, {
      // ASCII-safe name: storage-js double-encodes non-ASCII download names
      download: safeStorageName(att.file_name),
    });
  if (error || !data) return { error: 'Could not create a download link.' };
  return { url: data.signedUrl };
}

/** Deletes the file and its row. Uploader or Owner. */
export async function deleteAttachment(attachmentId: string): Promise<{ error: string } | { success: true }> {
  if (check(idSchema, attachmentId).error) return { error: 'Invalid id.' };

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  const { admin, userId, isOwner } = caller;

  const { data: att } = await admin
    .from('task_attachments')
    .select('id, task_id, project_id, storage_path, file_name, uploaded_by')
    .eq('id', attachmentId)
    .maybeSingle();
  if (!att) return { error: 'Attachment not found.' };
  if (!isOwner && att.uploaded_by !== userId) {
    return { error: 'Only the uploader or the Owner can delete this file.' };
  }
  // A removed member can't delete files in a project they no longer belong to
  if (!(await canViewProject(admin, att.project_id, userId, isOwner))) {
    return { error: 'You no longer have access to this project.' };
  }

  const { error: storageError } = await admin.storage.from(BUCKET).remove([att.storage_path]);
  if (storageError) {
    console.error('deleteAttachment storage remove failed:', storageError);
    return { error: 'Could not delete the file. Please try again.' };
  }

  const { error } = await admin.from('task_attachments').delete().eq('id', attachmentId);
  if (error) return { error: 'Could not delete the attachment.' };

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

  return { success: true };
}
