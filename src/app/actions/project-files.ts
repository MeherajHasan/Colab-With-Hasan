'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { check, idSchema } from '@/lib/validation';
import { logActivity, quoteTitle } from '@/lib/activity';
import { indexProjectFileById, deleteSourceChunks } from '@/lib/ai/rag';
import type { ProjectFile, StarredTaskAttachment, TaskAttachment } from '@/lib/types';

// Direct files attached to a project's description (table public.project_files,
// private bucket "task-attachments" under `${projectId}/_project/${uuid}-${safeName}`).
// Uploads use one-time signed upload URLs straight from the browser to Supabase Storage.

const BUCKET = 'task-attachments';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB, same as the bucket's file_size_limit
const MAX_PROJECT_FILES = 20;

const NOT_SET_UP = 'Project files are not set up yet (database migration missing).';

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
  projectId: idSchema,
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
    .refine(
      (p) => !p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..'),
      'Invalid upload.'
    ),
});

// ---- Helpers ----

type Admin = ReturnType<typeof createAdminClient>;

interface PostgrestLikeError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

function isMissingProjectFilesSchema(error: PostgrestLikeError | null | undefined): boolean {
  if (!error) return false;
  if (
    error.code === '42P01' ||
    error.code === '42703' ||
    error.code === 'PGRST205' ||
    error.code === 'PGRST204'
  ) {
    return true;
  }
  const text = `${error.message ?? ''} ${error.details ?? ''} ${error.hint ?? ''}`.toLowerCase();
  const mentionsTarget =
    text.includes('project_files') ||
    text.includes('is_starred') ||
    text.includes('starred_at') ||
    text.includes('starred_by');
  if (!mentionsTarget) return false;
  return (
    text.includes('does not exist') ||
    text.includes('schema cache') ||
    text.includes('could not find') ||
    text.includes('relation') ||
    text.includes('column')
  );
}

/** Turns a display name into a storage-key-safe name, keeping the extension. */
function safeStorageName(fileName: string): string {
  const ascii = fileName.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const dot = ascii.lastIndexOf('.');
  const rawBase = dot > 0 ? ascii.slice(0, dot) : ascii;
  const rawExt = dot > 0 ? ascii.slice(dot + 1) : '';
  const clean = (s: string) =>
    s
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '');
  const base = clean(rawBase).slice(0, 80) || 'file';
  const ext = clean(rawExt).slice(0, 16);
  return ext ? `${base}.${ext}` : base;
}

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

  return {
    userId: user.id,
    displayName: (profile.display_name as string | null) ?? null,
    isOwner: Boolean(profile.is_owner),
    admin,
  };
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

/** Owner can view any existing project; non-owners must be active members of a non-archived project. */
async function canViewProject(
  admin: Admin,
  projectId: string,
  userId: string,
  isOwner: boolean
): Promise<boolean> {
  const project = await getProjectMeta(admin, projectId);
  if (!project) return false;
  if (isOwner) return true;
  if (project.archived_at !== null) return false;

  const { data } = await admin
    .from('project_members')
    .select('id')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .maybeSingle();
  return Boolean(data);
}

async function countProjectFiles(admin: Admin, projectId: string) {
  const { count, error } = await admin
    .from('project_files')
    .select('id', { count: 'exact' })
    .eq('project_id', projectId)
    .limit(1);
  return { count: count ?? 0, error };
}

// ---- Actions ----

/**
 * Step 1 of a project file upload: strictly Owner-only, checks non-archived project
 * and count limits, returns a one-time signed upload token under `${projectId}/_project/...`.
 */
export async function createProjectFileUpload(input: {
  projectId: string;
  fileName: string;
  size: number;
  mimeType?: string | null;
}): Promise<{ error: string } | { path: string; token: string }> {
  const parsed = check(createUploadSchema, input);
  if (parsed.error !== undefined) return { error: parsed.error };
  const { projectId, fileName } = parsed.data;

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  if (!caller.isOwner) {
    return { error: 'Only the Principal can upload project files.' };
  }
  const { admin } = caller;

  const project = await getProjectMeta(admin, projectId);
  if (!project) return { error: 'Project not found.' };
  if (project.archived_at !== null) {
    return { error: 'Archived projects cannot be modified.' };
  }

  const { count, error: countError } = await countProjectFiles(admin, projectId);
  if (isMissingProjectFilesSchema(countError)) return { error: NOT_SET_UP };
  if (countError) return { error: 'Could not check existing project files.' };
  if (count >= MAX_PROJECT_FILES) {
    return { error: `A project can have at most ${MAX_PROJECT_FILES} files.` };
  }

  const path = `${projectId}/_project/${randomUUID()}-${safeStorageName(fileName)}`;
  const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    console.error('createProjectFileUpload failed:', error);
    return { error: 'Could not start the upload. Please try again.' };
  }
  return { path: data.path || path, token: data.token };
}

/**
 * Step 2 of a project file upload: strictly Owner-only, verifies path containment,
 * real Storage object existence & measured size, saves DB row, and triggers activity + RAG.
 */
export async function saveProjectFile(input: {
  projectId: string;
  path: string;
  fileName: string;
  size: number;
  mimeType?: string | null;
}): Promise<{ error: string } | { file: ProjectFile }> {
  const parsed = check(saveSchema, input);
  if (parsed.error !== undefined) return { error: parsed.error };
  const { projectId, path, fileName, mimeType } = parsed.data;

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  if (!caller.isOwner) {
    return { error: 'Only the Principal can upload project files.' };
  }
  const { admin, userId, displayName } = caller;

  const project = await getProjectMeta(admin, projectId);
  if (!project) return { error: 'Project not found.' };
  if (project.archived_at !== null) {
    return { error: 'Archived projects cannot be modified.' };
  }

  // Never trust the client: path must live directly inside `${projectId}/_project/`
  if (!path.startsWith(`${projectId}/_project/`) || path.split('/').length !== 3) {
    return { error: 'Invalid upload.' };
  }

  // Guard against replaying an already-saved storage_path to trigger cleanup removal
  const { data: existingRow, error: existingError } = await admin
    .from('project_files')
    .select('id')
    .eq('storage_path', path)
    .maybeSingle();
  if (isMissingProjectFilesSchema(existingError)) return { error: NOT_SET_UP };
  if (existingError) return { error: 'Could not verify the upload.' };
  if (existingRow) return { error: 'This file was already saved.' };

  const storage = admin.storage.from(BUCKET);
  const removeObject = async () => {
    const { error } = await storage.remove([path]);
    if (error) console.error('saveProjectFile cleanup failed:', error);
  };

  // Object must really exist; prefer Storage's measured size over client's reported size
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

  const { count, error: countError } = await countProjectFiles(admin, projectId);
  if (isMissingProjectFilesSchema(countError)) {
    await removeObject();
    return { error: NOT_SET_UP };
  }
  if (countError) {
    await removeObject();
    return { error: 'Could not check existing project files.' };
  }
  if (count >= MAX_PROJECT_FILES) {
    await removeObject();
    return { error: `A project can have at most ${MAX_PROJECT_FILES} files.` };
  }

  const { data: row, error } = await admin
    .from('project_files')
    .insert({
      project_id: projectId,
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
    console.error('saveProjectFile insert failed:', error);
    return {
      error: isMissingProjectFilesSchema(error)
        ? NOT_SET_UP
        : 'Could not save the project file.',
    };
  }

  const savedFile: ProjectFile = {
    ...(row as ProjectFile),
    uploader_name: displayName,
  };

  after(async () => {
    try {
      await logActivity({
        projectId,
        actorId: userId,
        action: 'project_file_added',
        summary: `attached project file ${quoteTitle(fileName)}`,
      });
    } catch (logErr) {
      console.error('saveProjectFile activity log error:', logErr);
    }

    try {
      await indexProjectFileById(createAdminClient(), savedFile.id);
    } catch (ragErr) {
      console.error('saveProjectFile RAG indexing error:', ragErr);
    }
  });

  revalidatePath(`/projects/${projectId}`);

  return { file: savedFile };
}

/** Lists direct project files and starred task attachments for a project. Owner or active member. */
export async function listProjectResources(
  projectId: string
): Promise<
  { error: string } | { projectFiles: ProjectFile[]; starredAttachments: StarredTaskAttachment[] }
> {
  if (check(idSchema, projectId).error) return { error: 'Invalid id.' };

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  const { admin, userId, isOwner } = caller;

  if (!(await canViewProject(admin, projectId, userId, isOwner))) {
    return { error: 'Project not found or access denied.' };
  }

  const [filesRes, starredRes] = await Promise.all([
    admin
      .from('project_files')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(100),
    admin
      .from('task_attachments')
      .select('*')
      .eq('project_id', projectId)
      .eq('is_starred', true)
      .order('starred_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(100),
  ]);

  let rawFiles: ProjectFile[] = [];
  if (filesRes.error) {
    if (!isMissingProjectFilesSchema(filesRes.error)) {
      console.error('listProjectResources project_files failed:', filesRes.error);
      return { error: 'Could not load project files.' };
    }
  } else {
    rawFiles = (filesRes.data ?? []) as ProjectFile[];
  }

  let rawStarred: TaskAttachment[] = [];
  if (starredRes.error) {
    if (!isMissingProjectFilesSchema(starredRes.error)) {
      console.error('listProjectResources starred attachments failed:', starredRes.error);
      return { error: 'Could not load starred attachments.' };
    }
  } else {
    rawStarred = (starredRes.data ?? []) as TaskAttachment[];
  }

  const uploaderIds = [
    ...new Set(
      [...rawFiles.map((f) => f.uploaded_by), ...rawStarred.map((a) => a.uploaded_by)].filter(
        (id): id is string => Boolean(id)
      )
    ),
  ];
  const taskIds = [...new Set(rawStarred.map((a) => a.task_id).filter(Boolean))];

  const [profilesRes, tasksRes] = await Promise.all([
    uploaderIds.length > 0
      ? admin.from('profiles').select('id, display_name').in('id', uploaderIds)
      : Promise.resolve({ data: [] as Array<{ id: string; display_name: string | null }> }),
    taskIds.length > 0
      ? admin.from('tasks').select('id, title').in('id', taskIds)
      : Promise.resolve({ data: [] as Array<{ id: string; title: string | null }> }),
  ]);

  const uploaderNames = new Map<string, string>();
  for (const p of (profilesRes.data ?? []) as Array<{ id: string; display_name: string | null }>) {
    if (p.display_name) uploaderNames.set(p.id, p.display_name);
  }

  const taskTitles = new Map<string, string>();
  for (const t of (tasksRes.data ?? []) as Array<{ id: string; title: string | null }>) {
    if (t.title) taskTitles.set(t.id, t.title);
  }

  const projectFiles: ProjectFile[] = rawFiles.map((f) => ({
    ...f,
    uploader_name: f.uploaded_by ? (uploaderNames.get(f.uploaded_by) ?? null) : null,
  }));

  const starredAttachments: StarredTaskAttachment[] = rawStarred.map((a) => ({
    ...a,
    is_starred: true,
    starred_at: a.starred_at ?? null,
    starred_by: a.starred_by ?? null,
    uploader_name: a.uploaded_by ? (uploaderNames.get(a.uploaded_by) ?? null) : null,
    task_title: taskTitles.get(a.task_id) ?? 'Task',
  }));

  return { projectFiles, starredAttachments };
}

/** Generates a 60-second signed forced-download URL for a project file. Owner or active member. */
export async function getProjectFileDownloadUrl(
  fileId: string
): Promise<{ error: string } | { url: string; fileName: string }> {
  if (check(idSchema, fileId).error) return { error: 'Invalid id.' };

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  const { admin, userId, isOwner } = caller;

  const { data: row, error: fetchError } = await admin
    .from('project_files')
    .select('id, project_id, storage_path, file_name')
    .eq('id', fileId)
    .maybeSingle();

  if (isMissingProjectFilesSchema(fetchError)) return { error: NOT_SET_UP };
  if (fetchError || !row) {
    return { error: 'File not found or access denied.' };
  }

  const projectId = row.project_id as string;
  if (!(await canViewProject(admin, projectId, userId, isOwner))) {
    return { error: 'File not found or access denied.' };
  }

  const fileName = row.file_name as string;
  const storagePath = row.storage_path as string;

  const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(storagePath, 60, {
    // ASCII-safe name: storage-js double-encodes non-ASCII download names
    download: safeStorageName(fileName),
  });
  if (error || !data) {
    console.error('getProjectFileDownloadUrl failed:', error);
    return { error: 'Could not create a download link.' };
  }

  return { url: data.signedUrl, fileName };
}

/** Deletes a project file row, removes its Storage object, and cleans up RAG chunks. Owner-only. */
export async function deleteProjectFile(
  fileId: string
): Promise<{ error: string } | { success: true }> {
  if (check(idSchema, fileId).error) return { error: 'Invalid id.' };

  const caller = await getCaller();
  if (!caller) return { error: 'Not authenticated.' };
  if (!caller.isOwner) {
    return { error: 'Only the Principal can delete project files.' };
  }
  const { admin, userId } = caller;

  const { data: row, error: fetchError } = await admin
    .from('project_files')
    .select('id, project_id, storage_path, file_name')
    .eq('id', fileId)
    .maybeSingle();

  if (isMissingProjectFilesSchema(fetchError)) return { error: NOT_SET_UP };
  if (fetchError || !row) return { error: 'File not found.' };

  const projectId = row.project_id as string;
  const storagePath = row.storage_path as string;
  const fileName = row.file_name as string;

  const project = await getProjectMeta(admin, projectId);
  if (!project) return { error: 'Project not found.' };
  if (project.archived_at !== null) {
    return { error: 'Archived projects cannot be modified.' };
  }

  const { data: deletedRow, error: deleteError } = await admin
    .from('project_files')
    .delete()
    .eq('id', fileId)
    .select('id')
    .maybeSingle();
  if (deleteError) {
    console.error('deleteProjectFile db delete failed:', deleteError);
    return { error: 'Could not delete the project file.' };
  }
  if (!deletedRow) {
    return { error: 'File not found.' };
  }

  const { error: storageError } = await admin.storage.from(BUCKET).remove([storagePath]);
  if (storageError) {
    console.error('deleteProjectFile storage remove failed:', storageError);
  }

  after(async () => {
    try {
      await deleteSourceChunks(createAdminClient(), 'attachment', fileId);
    } catch (ragErr) {
      console.error('deleteProjectFile RAG cleanup error:', ragErr);
    }

    try {
      await logActivity({
        projectId,
        actorId: userId,
        action: 'project_file_removed',
        summary: `removed project file ${quoteTitle(fileName)}`,
      });
    } catch (logErr) {
      console.error('deleteProjectFile activity log error:', logErr);
    }
  });

  revalidatePath(`/projects/${projectId}`);

  return { success: true };
}
