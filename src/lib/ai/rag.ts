import 'server-only';
import type { createAdminClient } from '@/lib/supabase/admin';
import {
  fetchTaskAssigneesMap,
  getTaskAssigneeRecords,
} from '@/lib/task-assignees-server';
import { idSchema } from '@/lib/validation';
import type { AiCitation, TaskAssignee } from '@/lib/types';
import {
  generateEmbedding,
  generateEmbeddingsBatchDetailed,
  wrapUntrustedData,
} from './providers';
import { isMissingAiTable } from './quota';
import { extractTextFromBuffer, isExtractableFile } from './extract';

type Admin = ReturnType<typeof createAdminClient>;

export type AiSourceType = 'task' | 'comment' | 'attachment';

export interface RetrievedChunk {
  id: string;
  project_id?: string | null;
  source_type: AiSourceType;
  source_id: string;
  task_id: string | null;
  source_label: string;
  chunk_index: number;
  content: string;
  score: number;
}

export interface ReindexResult {
  tasksIndexed: number;
  commentsIndexed: number;
  attachmentsIndexed: number;
  totalChunks: number;
  migrationMissing?: boolean;
}

export interface RetrieveContextResult {
  chunks: RetrievedChunk[];
  citations: AiCitation[];
  totalIndexedCount: number;
}

interface EmbeddingCircuitState {
  skipEmbeddings: boolean;
}

const ATTACHMENT_BUCKET = 'task-attachments';
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB pre-download guard
const MAX_CHUNKS_PER_SOURCE = 150;
const REINDEX_CONCURRENCY = 3;

/** Detects missing `project_files` table errors so RAG gracefully degrades pre-migration. */
function isMissingProjectFilesTable(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const msg = (error.message ?? '').toLowerCase();
  return (
    msg.includes('project_files') &&
    (msg.includes('does not exist') || msg.includes('could not find'))
  );
}

/**
 * Splits text into paragraph/sentence-aware chunks with overlap.
 * Caps output at 30 chunks per source so a single large file cannot exhaust free embeddings.
 */
export function chunkText(text: string, maxChars = 900, overlap = 150): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const safeMax = Math.max(200, maxChars);
  const safeOverlap = Math.min(Math.max(0, overlap), Math.floor(safeMax / 2));
  const chunks: string[] = [];

  let cursor = 0;
  while (cursor < cleaned.length && chunks.length < MAX_CHUNKS_PER_SOURCE) {
    const hardEnd = Math.min(cursor + safeMax, cleaned.length);
    let end = hardEnd;

    if (hardEnd < cleaned.length) {
      const windowSlice = cleaned.slice(cursor, hardEnd);
      const minBreak = Math.floor(safeMax * 0.55);

      const breakCandidates = [
        windowSlice.lastIndexOf('\n\n'),
        windowSlice.lastIndexOf('\n'),
        windowSlice.lastIndexOf('. '),
        windowSlice.lastIndexOf('? '),
        windowSlice.lastIndexOf('! '),
        windowSlice.lastIndexOf(' '),
      ];

      for (const idx of breakCandidates) {
        if (idx >= minBreak) {
          const extra =
            windowSlice[idx] === '.' || windowSlice[idx] === '?' || windowSlice[idx] === '!'
              ? 1
              : 0;
          end = cursor + idx + extra;
          break;
        }
      }
    }

    const piece = cleaned.slice(cursor, end).trim();
    if (piece.length > 0) {
      chunks.push(piece);
    }

    if (end >= cleaned.length) break;

    const nextCursor = Math.max(end - safeOverlap, cursor + 1);
    cursor = nextCursor;
  }

  return chunks;
}

/** Formats a numeric vector as a pgvector literal `[v1,v2,...]`. */
export function formatVectorLiteral(vec: number[]): string {
  return `[${vec.join(',')}]`;
}

async function isProjectAiEnabled(admin: Admin, projectId: string): Promise<boolean> {
  const { data, error } = await admin
    .from('projects')
    .select('id, ai_enabled, archived_at')
    .eq('id', projectId)
    .maybeSingle();

  if (error) {
    if (isMissingAiTable(error)) {
      const { data: legacy } = await admin
        .from('projects')
        .select('id, archived_at')
        .eq('id', projectId)
        .maybeSingle();
      if (!legacy || legacy.archived_at !== null) return false;
      return true;
    }
    return false;
  }

  if (!data || data.archived_at !== null) return false;
  return data.ai_enabled !== false;
}

async function upsertSourceChunks(
  admin: Admin,
  params: {
    projectId: string;
    sourceType: AiSourceType;
    sourceId: string;
    taskId: string | null;
    sourceLabel: string;
    text: string;
    circuitState?: EmbeddingCircuitState;
  }
): Promise<{ chunksWritten: number; migrationMissing: boolean }> {
  // Use slightly larger chunks for long documents/attachments so tables and sections stay intact
  const isAttachment = params.sourceType === 'attachment';
  const chunks = isAttachment
    ? chunkText(params.text, 1400, 220)
    : chunkText(params.text, 900, 150);

  if (chunks.length === 0) {
    await deleteSourceChunks(admin, params.sourceType, params.sourceId);
    return { chunksWritten: 0, migrationMissing: false };
  }

  const now = new Date().toISOString();
  let vectors: Array<number[] | null> = chunks.map(() => null);

  if (!params.circuitState?.skipEmbeddings) {
    const batch = await generateEmbeddingsBatchDetailed(
      chunks.map((content) => `${params.sourceLabel}\n${content}`),
      'RETRIEVAL_DOCUMENT'
    );
    vectors = batch.embeddings;
    if (batch.rateLimited && params.circuitState) {
      params.circuitState.skipEmbeddings = true;
    }
  }

  const rows = chunks.map((content, i) => ({
    project_id: params.projectId,
    source_type: params.sourceType,
    source_id: params.sourceId,
    task_id: params.taskId,
    source_label: params.sourceLabel.slice(0, 200),
    chunk_index: i,
    content,
    embedding: vectors[i] ? formatVectorLiteral(vectors[i]!) : null,
    updated_at: now,
  }));

  // Upsert in batches of 50 rows so large manuscripts never exceed PostgREST payload ceilings
  const UPSERT_BATCH = 50;
  for (let start = 0; start < rows.length; start += UPSERT_BATCH) {
    const { error: upsertError } = await admin
      .from('ai_document_chunks')
      .upsert(rows.slice(start, start + UPSERT_BATCH), {
        onConflict: 'source_type,source_id,chunk_index',
      });

    if (upsertError) {
      if (isMissingAiTable(upsertError)) {
        return { chunksWritten: 0, migrationMissing: true };
      }
      console.error('upsertSourceChunks error:', upsertError);
      return { chunksWritten: 0, migrationMissing: false };
    }
  }

  // Delete any stale trailing chunks when content shrinks
  await admin
    .from('ai_document_chunks')
    .delete()
    .eq('source_type', params.sourceType)
    .eq('source_id', params.sourceId)
    .gte('chunk_index', chunks.length);

  return { chunksWritten: chunks.length, migrationMissing: false };
}

/** Deletes all indexed chunks for a specific task, comment, or attachment. */
export async function deleteSourceChunks(
  admin: Admin,
  sourceType: AiSourceType,
  sourceId: string
): Promise<void> {
  const { error } = await admin
    .from('ai_document_chunks')
    .delete()
    .eq('source_type', sourceType)
    .eq('source_id', sourceId);

  if (error && !isMissingAiTable(error)) {
    console.error('deleteSourceChunks error:', error);
  }
}

/** Batch-deletes indexed chunks for multiple source IDs (e.g. cascaded comment replies). */
export async function deleteMultipleSourceChunks(
  admin: Admin,
  sourceType: AiSourceType,
  sourceIds: string[]
): Promise<void> {
  if (sourceIds.length === 0) return;

  const { error } = await admin
    .from('ai_document_chunks')
    .delete()
    .eq('source_type', sourceType)
    .in('source_id', sourceIds);

  if (error && !isMissingAiTable(error)) {
    console.error('deleteMultipleSourceChunks error:', error);
  }
}

async function indexTaskByIdInternal(
  admin: Admin,
  taskId: string,
  circuitState?: EmbeddingCircuitState
): Promise<{ chunksWritten: number; migrationMissing?: boolean }> {
  const { data: task, error } = await admin
    .from('tasks')
    .select(
      'id, project_id, parent_task_id, assigned_to, title, description, is_sequential, status, due_date, created_at, completed_at, completed_by'
    )
    .eq('id', taskId)
    .maybeSingle();

  if (error || !task) {
    if (error) {
      console.error('[Lumi AI] indexTaskByIdInternal query error:', error);
    }
    return { chunksWritten: 0 };
  }

  const projectId = task.project_id as string;
  if (!(await isProjectAiEnabled(admin, projectId))) {
    return { chunksWritten: 0 };
  }

  const assigneeRecords = await getTaskAssigneeRecords(admin, {
    id: task.id as string,
    assigned_to: (task.assigned_to as string | null) ?? null,
    status: (task.status as string | null) ?? null,
    completed_at: (task.completed_at as string | null) ?? null,
    completed_by: (task.completed_by as string | null) ?? null,
    created_at: (task.created_at as string | null) ?? null,
  });

  const assigneeIds = assigneeRecords.map((r) => r.user_id);
  const nameById = new Map<string, string>();
  if (assigneeIds.length > 0) {
    const { data: profiles } = await admin
      .from('profiles')
      .select('id, display_name')
      .in('id', assigneeIds);
    for (const p of profiles ?? []) {
      nameById.set(p.id as string, (p.display_name as string) || 'Collaborator');
    }
  }

  let parentTitle: string | null = null;
  if (task.parent_task_id) {
    const { data: parent } = await admin
      .from('tasks')
      .select('title')
      .eq('id', task.parent_task_id as string)
      .maybeSingle();
    parentTitle = (parent?.title as string | undefined) ?? null;
  }

  const title = (task.title as string) || 'Untitled task';
  const assigneeLine =
    assigneeRecords.length === 0
      ? 'Unassigned'
      : assigneeRecords.length === 1
        ? nameById.get(assigneeRecords[0].user_id) || 'Collaborator'
        : assigneeRecords
            .map((r) => {
              const name = nameById.get(r.user_id) || 'Collaborator';
              return `${name} (${r.completed_at ? 'signed off' : 'pending'})`;
            })
            .join(', ');

  const lines: string[] = [
    `Task Title: ${title}`,
    ...(parentTitle ? [`Parent Task: ${parentTitle}`] : []),
    `Status: ${task.status as string}`,
    `Mode: ${task.is_sequential ? 'Sequential (ordered step)' : 'Independent'}`,
    `Due Date: ${(task.due_date as string | null) || 'None'}`,
    `Assignees: ${assigneeLine}`,
  ];

  const description = (task.description as string | null)?.trim();
  if (description) {
    lines.push('', 'Description:', description);
  }

  return upsertSourceChunks(admin, {
    projectId,
    sourceType: 'task',
    sourceId: task.id as string,
    taskId: task.id as string,
    sourceLabel: `Task: ${title}`,
    text: lines.join('\n'),
    circuitState,
  });
}

/** Indexes a single task (metadata, assignees, description) into `ai_document_chunks`. */
export async function indexTaskById(
  admin: Admin,
  taskId: string
): Promise<{ chunksWritten: number; migrationMissing?: boolean }> {
  return indexTaskByIdInternal(admin, taskId);
}

async function indexCommentByIdInternal(
  admin: Admin,
  commentId: string,
  circuitState?: EmbeddingCircuitState
): Promise<{ chunksWritten: number; migrationMissing?: boolean }> {
  let commentRow: Record<string, unknown> | null = null;

  const { data: withAiFlag, error } = await admin
    .from('comments')
    .select('id, task_id, user_id, body, is_ai, created_at')
    .eq('id', commentId)
    .maybeSingle();

  if (error && isMissingAiTable(error)) {
    const { data: legacy } = await admin
      .from('comments')
      .select('id, task_id, user_id, body, created_at')
      .eq('id', commentId)
      .maybeSingle();
    commentRow = legacy as Record<string, unknown> | null;
  } else if (!error) {
    commentRow = withAiFlag as Record<string, unknown> | null;
  }

  if (!commentRow || commentRow.is_ai === true) {
    return { chunksWritten: 0 };
  }

  const body = ((commentRow.body as string | null) ?? '').trim();
  if (!body) return { chunksWritten: 0 };

  const taskId = commentRow.task_id as string;
  const { data: task } = await admin
    .from('tasks')
    .select('id, project_id, title')
    .eq('id', taskId)
    .maybeSingle();

  if (!task) return { chunksWritten: 0 };

  const projectId = task.project_id as string;
  if (!(await isProjectAiEnabled(admin, projectId))) {
    return { chunksWritten: 0 };
  }

  const { data: author } = await admin
    .from('profiles')
    .select('display_name')
    .eq('id', commentRow.user_id as string)
    .maybeSingle();

  const authorName = (author?.display_name as string | undefined) || 'Collaborator';
  const taskTitle = (task.title as string) || 'Task';
  const dateStr = ((commentRow.created_at as string | undefined) ?? '').slice(0, 10);

  const text = [
    `Task: ${taskTitle}`,
    `Comment Author: ${authorName}`,
    ...(dateStr ? [`Date: ${dateStr}`] : []),
    '',
    body,
  ].join('\n');

  return upsertSourceChunks(admin, {
    projectId,
    sourceType: 'comment',
    sourceId: commentRow.id as string,
    taskId,
    sourceLabel: `Comment on "${taskTitle}" by ${authorName}`,
    text,
    circuitState,
  });
}

/** Indexes a single non-AI comment into `ai_document_chunks`. */
export async function indexCommentById(
  admin: Admin,
  commentId: string
): Promise<{ chunksWritten: number; migrationMissing?: boolean }> {
  return indexCommentByIdInternal(admin, commentId);
}

async function indexAttachmentByIdInternal(
  admin: Admin,
  attachmentId: string,
  circuitState?: EmbeddingCircuitState
): Promise<{ chunksWritten: number; migrationMissing?: boolean }> {
  const { data: attachment, error } = await admin
    .from('task_attachments')
    .select('id, task_id, project_id, file_name, storage_path, size_bytes, mime_type')
    .eq('id', attachmentId)
    .maybeSingle();

  if (error || !attachment) {
    return { chunksWritten: 0 };
  }

  // Pre-download size guard so oversized files never get pulled into serverless memory
  if (typeof attachment.size_bytes === 'number' && attachment.size_bytes > MAX_ATTACHMENT_BYTES) {
    return { chunksWritten: 0 };
  }

  const projectId = attachment.project_id as string;
  const fileName = (attachment.file_name as string) || 'attachment';
  const mimeType = (attachment.mime_type as string | null) ?? null;

  if (!(await isProjectAiEnabled(admin, projectId))) {
    return { chunksWritten: 0 };
  }

  if (!isExtractableFile(fileName, mimeType)) {
    return { chunksWritten: 0 };
  }

  const { data: blob, error: downloadError } = await admin.storage
    .from(ATTACHMENT_BUCKET)
    .download(attachment.storage_path as string);

  if (downloadError || !blob) {
    return { chunksWritten: 0 };
  }

  // Re-verify actual downloaded blob size before buffering into memory
  if (blob.size > MAX_ATTACHMENT_BYTES) {
    return { chunksWritten: 0 };
  }

  const buffer = Buffer.from(await blob.arrayBuffer());
  const extracted = await extractTextFromBuffer(buffer, fileName, mimeType);
  if (!extracted) {
    await deleteSourceChunks(admin, 'attachment', attachment.id as string);
    return { chunksWritten: 0 };
  }

  const { data: task } = await admin
    .from('tasks')
    .select('title')
    .eq('id', attachment.task_id as string)
    .maybeSingle();

  const taskTitle = (task?.title as string | undefined) || 'Task';
  const fullText = `File: ${fileName}\nAttached to Task: ${taskTitle}\n\n${extracted}`;

  return upsertSourceChunks(admin, {
    projectId,
    sourceType: 'attachment',
    sourceId: attachment.id as string,
    taskId: attachment.task_id as string,
    sourceLabel: `Attachment: ${fileName}`,
    text: fullText,
    circuitState,
  });
}

/** Downloads an extractable attachment from Supabase Storage and indexes its text chunks. */
export async function indexAttachmentById(
  admin: Admin,
  attachmentId: string
): Promise<{ chunksWritten: number; migrationMissing?: boolean }> {
  return indexAttachmentByIdInternal(admin, attachmentId);
}

async function indexProjectFileByIdInternal(
  admin: Admin,
  projectFileId: string,
  circuitState?: EmbeddingCircuitState
): Promise<{ chunksWritten: number; migrationMissing?: boolean }> {
  const { data: projectFile, error } = await admin
    .from('project_files')
    .select('id, project_id, file_name, storage_path, size_bytes, mime_type')
    .eq('id', projectFileId)
    .maybeSingle();

  if (error) {
    if (!isMissingProjectFilesTable(error)) {
      console.error('[Lumi AI] indexProjectFileByIdInternal query error:', error);
    }
    return { chunksWritten: 0 };
  }

  if (!projectFile) {
    return { chunksWritten: 0 };
  }

  // Pre-download size guard so oversized files never get pulled into serverless memory
  if (typeof projectFile.size_bytes === 'number' && projectFile.size_bytes > MAX_ATTACHMENT_BYTES) {
    return { chunksWritten: 0 };
  }

  const projectId = projectFile.project_id as string;
  const fileName = (projectFile.file_name as string) || 'project-file';
  const mimeType = (projectFile.mime_type as string | null) ?? null;

  if (!(await isProjectAiEnabled(admin, projectId))) {
    return { chunksWritten: 0 };
  }

  if (!isExtractableFile(fileName, mimeType)) {
    return { chunksWritten: 0 };
  }

  const { data: blob, error: downloadError } = await admin.storage
    .from(ATTACHMENT_BUCKET)
    .download(projectFile.storage_path as string);

  if (downloadError || !blob) {
    return { chunksWritten: 0 };
  }

  // Re-verify actual downloaded blob size before buffering into memory
  if (blob.size > MAX_ATTACHMENT_BYTES) {
    return { chunksWritten: 0 };
  }

  const buffer = Buffer.from(await blob.arrayBuffer());
  const extracted = await extractTextFromBuffer(buffer, fileName, mimeType);
  if (!extracted) {
    await deleteSourceChunks(admin, 'attachment', projectFile.id as string);
    return { chunksWritten: 0 };
  }

  const fullText = `Project File: ${fileName}\nAttached directly to Project Description\n\n${extracted}`;

  return upsertSourceChunks(admin, {
    projectId,
    sourceType: 'attachment',
    sourceId: projectFile.id as string,
    taskId: null,
    sourceLabel: `Project file: ${fileName}`,
    text: fullText,
    circuitState,
  });
}

/** Downloads an extractable direct project file from Supabase Storage and indexes its text chunks. */
export async function indexProjectFileById(
  admin: Admin,
  projectFileId: string
): Promise<void> {
  await indexProjectFileByIdInternal(admin, projectFileId);
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workerCount = Math.min(concurrency, items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (index < items.length) {
        const current = items[index++];
        await worker(current);
      }
    })
  );
}

async function pruneOrphanedProjectChunks(
  admin: Admin,
  projectId: string,
  liveTaskIds: Set<string>,
  liveCommentIds: Set<string>,
  liveAttachmentIds: Set<string>
): Promise<void> {
  const { data: existingRows, error } = await admin
    .from('ai_document_chunks')
    .select('id, source_type, source_id')
    .eq('project_id', projectId);

  if (error || !existingRows || existingRows.length === 0) {
    return;
  }

  const orphanIds: string[] = [];
  for (const row of existingRows) {
    const sourceType = row.source_type as AiSourceType;
    const sourceId = row.source_id as string;
    const isLive =
      (sourceType === 'task' && liveTaskIds.has(sourceId)) ||
      (sourceType === 'comment' && liveCommentIds.has(sourceId)) ||
      (sourceType === 'attachment' && liveAttachmentIds.has(sourceId));

    if (!isLive) {
      orphanIds.push(row.id as string);
    }
  }

  // Delete orphans in batches of 200 to stay safely within query parameter limits
  for (let i = 0; i < orphanIds.length; i += 200) {
    const batch = orphanIds.slice(i, i + 200);
    await admin.from('ai_document_chunks').delete().in('id', batch);
  }
}

/**
 * Reindexes all tasks, non-AI comments, and extractable attachments in a project.
 * Concurrency is bounded to 3, includes a 429 embedding circuit breaker, and prunes
 * any orphaned chunks whose underlying source was deleted.
 */
export async function reindexProjectKnowledge(
  admin: Admin,
  projectId: string
): Promise<ReindexResult> {
  if (!(await isProjectAiEnabled(admin, projectId))) {
    return { tasksIndexed: 0, commentsIndexed: 0, attachmentsIndexed: 0, totalChunks: 0 };
  }

  // Probe table existence via GET (not HEAD) so PostgREST returns full JSON error code if unmigrated
  const { error: probeError } = await admin
    .from('ai_document_chunks')
    .select('id')
    .eq('project_id', projectId)
    .limit(1);

  if (probeError && isMissingAiTable(probeError)) {
    return {
      tasksIndexed: 0,
      commentsIndexed: 0,
      attachmentsIndexed: 0,
      totalChunks: 0,
      migrationMissing: true,
    };
  }

  const { data: tasks, error: tasksErr } = await admin
    .from('tasks')
    .select('id')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true });

  const taskIds = (tasks ?? []).map((t) => t.id as string);

  // Fetch non-AI comments for all project tasks
  let commentIds: string[] = [];
  let commentsQueryFailed = false;
  if (taskIds.length > 0) {
    const { data: commentsWithFlag, error: commentErr } = await admin
      .from('comments')
      .select('id, is_ai')
      .in('task_id', taskIds)
      .order('created_at', { ascending: true });

    if (commentErr && isMissingAiTable(commentErr)) {
      const { data: legacyComments, error: legacyErr } = await admin
        .from('comments')
        .select('id')
        .in('task_id', taskIds)
        .order('created_at', { ascending: true });
      if (legacyErr) commentsQueryFailed = true;
      commentIds = (legacyComments ?? []).map((c) => c.id as string);
    } else if (commentErr) {
      commentsQueryFailed = true;
    } else {
      commentIds = (commentsWithFlag ?? [])
        .filter((c) => c.is_ai !== true)
        .map((c) => c.id as string);
    }
  }

  const { data: attachments, error: attachmentsErr } = await admin
    .from('task_attachments')
    .select('id, file_name, mime_type')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true });

  const attachmentIds = (attachments ?? [])
    .filter((a) => isExtractableFile((a.file_name as string) || '', (a.mime_type as string | null) ?? null))
    .map((a) => a.id as string);

  let projectFileIds: string[] = [];
  let projectFilesQueryFailed = false;
  const { data: projectFiles, error: projectFilesErr } = await admin
    .from('project_files')
    .select('id, file_name, mime_type')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true });

  if (projectFilesErr) {
    if (!isMissingProjectFilesTable(projectFilesErr)) {
      projectFilesQueryFailed = true;
    }
  } else {
    projectFileIds = (projectFiles ?? [])
      .filter((pf) =>
        isExtractableFile((pf.file_name as string) || '', (pf.mime_type as string | null) ?? null)
      )
      .map((pf) => pf.id as string);
  }

  const circuitState: EmbeddingCircuitState = { skipEmbeddings: false };

  let tasksIndexed = 0;
  let commentsIndexed = 0;
  let attachmentsIndexed = 0;
  let totalChunks = 0;
  let sawMigrationMissing = false;

  await runWithConcurrency(taskIds, REINDEX_CONCURRENCY, async (tid) => {
    const res = await indexTaskByIdInternal(admin, tid, circuitState);
    if (res.migrationMissing) sawMigrationMissing = true;
    if (res.chunksWritten > 0) {
      tasksIndexed++;
      totalChunks += res.chunksWritten;
    }
  });

  await runWithConcurrency(commentIds, REINDEX_CONCURRENCY, async (cid) => {
    const res = await indexCommentByIdInternal(admin, cid, circuitState);
    if (res.migrationMissing) sawMigrationMissing = true;
    if (res.chunksWritten > 0) {
      commentsIndexed++;
      totalChunks += res.chunksWritten;
    }
  });

  // Prioritize direct project files first since they are key project-level resources
  await runWithConcurrency(projectFileIds, REINDEX_CONCURRENCY, async (pfid) => {
    const res = await indexProjectFileByIdInternal(admin, pfid, circuitState);
    if (res.migrationMissing) sawMigrationMissing = true;
    if (res.chunksWritten > 0) {
      attachmentsIndexed++;
      totalChunks += res.chunksWritten;
    }
  });

  await runWithConcurrency(attachmentIds, REINDEX_CONCURRENCY, async (aid) => {
    const res = await indexAttachmentByIdInternal(admin, aid, circuitState);
    if (res.migrationMissing) sawMigrationMissing = true;
    if (res.chunksWritten > 0) {
      attachmentsIndexed++;
      totalChunks += res.chunksWritten;
    }
  });

  if (sawMigrationMissing && totalChunks === 0) {
    return {
      tasksIndexed: 0,
      commentsIndexed: 0,
      attachmentsIndexed: 0,
      totalChunks: 0,
      migrationMissing: true,
    };
  }

  if (!tasksErr && !commentsQueryFailed && !attachmentsErr && !projectFilesQueryFailed) {
    await pruneOrphanedProjectChunks(
      admin,
      projectId,
      new Set(taskIds),
      new Set(commentIds),
      new Set([...projectFileIds, ...attachmentIds])
    );
  }

  return {
    tasksIndexed,
    commentsIndexed,
    attachmentsIndexed,
    totalChunks,
  };
}

/** Returns the number of indexed RAG chunks for a project (0 pre-migration or on error). */
export async function getProjectChunkCount(admin: Admin, projectId: string): Promise<number> {
  const { count, error } = await admin
    .from('ai_document_chunks')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId);

  if (error) {
    if (!isMissingAiTable(error)) {
      console.error('getProjectChunkCount error:', error);
    }
    return 0;
  }

  return count ?? 0;
}

function buildExcerpt(content: string, maxLen = 220): string {
  const oneLine = content.replace(/\s+/g, ' ').trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen - 1).trimEnd()}…`;
}

function toCitations(chunks: RetrievedChunk[]): AiCitation[] {
  const countBySource = new Map<string, number>();
  for (const c of chunks) {
    countBySource.set(c.source_id, (countBySource.get(c.source_id) ?? 0) + 1);
  }
  return chunks.map((c) => {
    const isMultiPart = (countBySource.get(c.source_id) ?? 0) > 1 && c.source_type === 'attachment';
    return {
      source_type: c.source_type,
      source_id: c.source_id,
      task_id: c.task_id,
      label: isMultiPart ? `${c.source_label} (Part ${c.chunk_index + 1})` : c.source_label,
      excerpt: buildExcerpt(c.content),
    };
  });
}

function keywordOverlapScore(queryTokens: string[], haystack: string): number {
  if (queryTokens.length === 0) return 0;
  const lower = haystack.toLowerCase();
  let hits = 0;
  for (const token of queryTokens) {
    if (lower.includes(token)) hits++;
  }
  return hits / queryTokens.length;
}

/**
 * Fallback retrieval directly from `tasks` + recent `comments` when the pgvector/FTS
 * migration hasn't been run yet OR when hybrid RPC returns 0 rows.
 */
async function fallbackRetrieveLiveContext(
  admin: Admin,
  opts: { projectId: string; query: string; taskId?: string | null; matchCount: number }
): Promise<RetrievedChunk[]> {
  const queryTokens = opts.query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3)
    .slice(0, 12);

  const safeTaskId =
    opts.taskId && idSchema.safeParse(opts.taskId).success ? opts.taskId : null;

  let tasksQuery = admin
    .from('tasks')
    .select('id, title, description, status, due_date, is_sequential, updated_at')
    .eq('project_id', opts.projectId)
    .order('updated_at', { ascending: false })
    .limit(40);

  if (safeTaskId) {
    tasksQuery = tasksQuery.or(`id.eq.${safeTaskId},parent_task_id.eq.${safeTaskId}`);
  }

  const { data: tasks } = await tasksQuery;
  const taskRows = tasks ?? [];
  const taskMap = new Map(taskRows.map((t) => [t.id as string, (t.title as string) || 'Task']));
  const taskIds = taskRows.map((t) => t.id as string);

  const candidates: RetrievedChunk[] = [];

  for (const t of taskRows) {
    const title = (t.title as string) || 'Untitled task';
    const content = [
      `Task Title: ${title}`,
      `Status: ${t.status as string}`,
      `Mode: ${t.is_sequential ? 'Sequential' : 'Independent'}`,
      `Due Date: ${(t.due_date as string | null) || 'None'}`,
      ...(t.description ? ['', `Description: ${(t.description as string).trim()}`] : []),
    ].join('\n');

    candidates.push({
      id: `live-task-${t.id as string}`,
      source_type: 'task',
      source_id: t.id as string,
      task_id: t.id as string,
      source_label: `Task: ${title}`,
      chunk_index: 0,
      content: content.slice(0, 1000),
      score: 0.1 + keywordOverlapScore(queryTokens, content),
    });
  }

  if (taskIds.length > 0) {
    let commentRows: Array<Record<string, unknown>> = [];
    const { data: commentsWithFlag, error: commentErr } = await admin
      .from('comments')
      .select('id, task_id, user_id, body, is_ai, created_at')
      .in('task_id', taskIds)
      .order('created_at', { ascending: false })
      .limit(30);

    if (commentErr && isMissingAiTable(commentErr)) {
      const { data: legacyComments } = await admin
        .from('comments')
        .select('id, task_id, user_id, body, created_at')
        .in('task_id', taskIds)
        .order('created_at', { ascending: false })
        .limit(30);
      commentRows = (legacyComments ?? []) as Array<Record<string, unknown>>;
    } else {
      commentRows = ((commentsWithFlag ?? []) as Array<Record<string, unknown>>).filter(
        (c) => c.is_ai !== true
      );
    }

    const authorIds = [...new Set(commentRows.map((c) => c.user_id as string).filter(Boolean))];
    const authorById = new Map<string, string>();
    if (authorIds.length > 0) {
      const { data: authors } = await admin
        .from('profiles')
        .select('id, display_name')
        .in('id', authorIds);
      for (const a of authors ?? []) {
        authorById.set(a.id as string, (a.display_name as string) || 'Collaborator');
      }
    }

    for (const c of commentRows) {
      const body = ((c.body as string | null) ?? '').trim();
      if (!body) continue;
      const tid = c.task_id as string;
      const taskTitle = taskMap.get(tid) || 'Task';
      const authorName = authorById.get(c.user_id as string) || 'Collaborator';
      const content = `Task: ${taskTitle}\nAuthor: ${authorName}\nComment: ${body}`;

      candidates.push({
        id: `live-comment-${c.id as string}`,
        source_type: 'comment',
        source_id: c.id as string,
        task_id: tid,
        source_label: `Comment on "${taskTitle}" by ${authorName}`,
        chunk_index: 0,
        content: content.slice(0, 1000),
        score: 0.08 + keywordOverlapScore(queryTokens, content),
      });
    }
  }

  const { data: projectFiles, error: projectFilesErr } = await admin
    .from('project_files')
    .select('id, file_name, mime_type, created_at')
    .eq('project_id', opts.projectId)
    .order('created_at', { ascending: false })
    .limit(20);

  if (!projectFilesErr) {
    for (const pf of projectFiles ?? []) {
      const fileName = (pf.file_name as string) || 'project-file';
      const content = `Project File: ${fileName}\nAttached directly to Project Description`;

      candidates.push({
        id: `live-project-file-${pf.id as string}`,
        source_type: 'attachment',
        source_id: pf.id as string,
        task_id: null,
        source_label: `Project file: ${fileName}`,
        chunk_index: 0,
        content,
        score: 0.075 + keywordOverlapScore(queryTokens, content),
      });
    }
  } else if (!isMissingProjectFilesTable(projectFilesErr)) {
    console.error('[Lumi AI] fallbackRetrieveLiveContext project_files error:', projectFilesErr);
  }

  let attachmentsQuery = admin
    .from('task_attachments')
    .select('id, task_id, file_name, mime_type, created_at')
    .eq('project_id', opts.projectId)
    .order('created_at', { ascending: false })
    .limit(20);

  if (safeTaskId) {
    attachmentsQuery = attachmentsQuery.eq('task_id', safeTaskId);
  }

  const { data: taskAttachments } = await attachmentsQuery;

  for (const a of taskAttachments ?? []) {
    const tid = a.task_id as string;
    const fileName = (a.file_name as string) || 'attachment';
    const taskTitle = taskMap.get(tid) || 'Task';
    const content = `Attachment File: ${fileName}\nAttached to Task: ${taskTitle}`;

    candidates.push({
      id: `live-attachment-${a.id as string}`,
      source_type: 'attachment',
      source_id: a.id as string,
      task_id: tid,
      source_label: `Attachment: ${fileName}`,
      chunk_index: 0,
      content,
      score: 0.07 + keywordOverlapScore(queryTokens, content),
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, opts.matchCount);
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'when', 'where',
  'which', 'who', 'why', 'how', 'does', 'did', 'are', 'was', 'were', 'has', 'have',
  'had', 'can', 'could', 'would', 'should', 'will', 'about', 'into', 'over', 'our',
  'their', 'your', 'they', 'them', 'than', 'then', 'there', 'here', 'also', 'been',
]);

function stemToken(token: string): string {
  if (token.length <= 4) return token;
  if (token.endsWith('ations') && token.length > 7) return token.slice(0, -6);
  if (token.endsWith('ation') && token.length > 6) return token.slice(0, -5);
  if (token.endsWith('ments') && token.length > 6) return token.slice(0, -5);
  if (token.endsWith('ment') && token.length > 5) return token.slice(0, -4);
  if (token.endsWith('ings') && token.length > 6) return token.slice(0, -4);
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  if (token.endsWith('ies') && token.length > 4) return token.slice(0, -3) + 'y';
  if (token.endsWith('ied') && token.length > 4) return token.slice(0, -3) + 'y';
  if (token.endsWith('ed') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('s') && token.length > 4) return token.slice(0, -1);
  return token;
}

/**
 * Relaxed stem-aware keyword search over already-indexed `ai_document_chunks`.
 * Used to backfill `retrieveProjectContext` when vector embeddings are rate-limited (HTTP 429)
 * or when strict-AND `websearch_to_tsquery` misses relevant manuscript sections/tables.
 */
async function fallbackRetrieveIndexedChunks(
  admin: Admin,
  opts: {
    projectId: string;
    query: string;
    taskId?: string | null;
    matchCount: number;
    existingIds: Set<string>;
  }
): Promise<RetrievedChunk[]> {
  const rawTokens = opts.query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .slice(0, 14);

  if (rawTokens.length === 0) return [];
  const stemmedTokens = [...new Set(rawTokens.map((t) => stemToken(t)))];

  let query = admin
    .from('ai_document_chunks')
    .select('id, source_type, source_id, task_id, source_label, chunk_index, content')
    .eq('project_id', opts.projectId)
    .order('chunk_index', { ascending: true })
    .limit(400);

  if (opts.taskId) {
    query = query.or(`task_id.eq.${opts.taskId},and(source_type.eq.attachment,task_id.is.null)`);
  }

  const { data, error } = await query;
  if (error || !data || data.length === 0) return [];

  const scored: RetrievedChunk[] = [];
  const bySourceAndIndex = new Map<string, RetrievedChunk>();

  for (const row of data as Array<Record<string, unknown>>) {
    const chunk: RetrievedChunk = {
      id: row.id as string,
      source_type: row.source_type as AiSourceType,
      source_id: row.source_id as string,
      task_id: (row.task_id as string | null) ?? null,
      source_label: (row.source_label as string) || 'Project Source',
      chunk_index: Number(row.chunk_index ?? 0),
      content: (row.content as string) || '',
      score: 0,
    };
    bySourceAndIndex.set(`${chunk.source_id}:${chunk.chunk_index}`, chunk);

    if (opts.existingIds.has(chunk.id)) continue;

    const hay = `${chunk.source_label}\n${chunk.content}`.toLowerCase();
    let distinctHits = 0;
    let totalHits = 0;
    for (const stem of stemmedTokens) {
      if (hay.includes(stem)) {
        distinctHits += 1;
        totalHits += 1;
      }
    }

    if (distinctHits === 0) continue;

    // Reward multi-term coverage strongly; gently prioritize manuscript/attachment excerpts
    const coverage = distinctHits / stemmedTokens.length;
    const attachmentBoost = chunk.source_type === 'attachment' ? 0.004 : 0;
    chunk.score = 0.008 * coverage + 0.002 * totalHits + attachmentBoost;
    scored.push(chunk);
  }

  scored.sort((a, b) => b.score - a.score);

  // Pull top hits plus the immediate next continuation chunk (chunk_index + 1) for top attachment hits
  // so section headings near the bottom of a chunk keep their full accompanying table/metrics!
  const result: RetrievedChunk[] = [];
  const added = new Set<string>(opts.existingIds);
  let continuationsAdded = 0;

  for (const item of scored) {
    if (result.length >= opts.matchCount) break;
    if (!added.has(item.id)) {
      added.add(item.id);
      result.push(item);
    }
    if (
      item.source_type === 'attachment' &&
      continuationsAdded < 2 &&
      result.length < opts.matchCount
    ) {
      const next = bySourceAndIndex.get(`${item.source_id}:${item.chunk_index + 1}`);
      if (next && !added.has(next.id)) {
        added.add(next.id);
        result.push({ ...next, score: Math.max(0.001, item.score - 0.0005) });
        continuationsAdded += 1;
      }
    }
  }

  return result;
}

/**
 * Fetches immediate continuation chunks (`chunk_index + 1`) for the top attachment/manuscript
 * matches so section headers near the end of one chunk keep their accompanying table or results
 * in the next chunk without leaving a gap (e.g. chunk #72 + #73 + #74).
 */
async function expandAttachmentContinuations(
  admin: Admin,
  projectId: string,
  chunks: RetrievedChunk[],
  maxAdditions = 2
): Promise<RetrievedChunk[]> {
  if (chunks.length === 0 || maxAdditions <= 0) return chunks;

  const existingKeys = new Set(chunks.map((c) => `${c.source_id}:${c.chunk_index}`));
  const gapCandidates: Array<{ sourceId: string; nextIndex: number; parentScore: number }> = [];
  const tailCandidates: Array<{ sourceId: string; nextIndex: number; parentScore: number }> = [];
  const queuedKeys = new Set<string>();

  for (const ch of chunks) {
    if (ch.source_type !== 'attachment') continue;
    const nextIdx = ch.chunk_index + 1;
    const key = `${ch.source_id}:${nextIdx}`;
    if (existingKeys.has(key) || queuedKeys.has(key)) continue;
    queuedKeys.add(key);
    const entry = { sourceId: ch.source_id, nextIndex: nextIdx, parentScore: ch.score };
    // Prioritize bridging a 1-chunk gap (e.g. #72 and #74 retrieved -> pull #73 first!)
    if (existingKeys.has(`${ch.source_id}:${nextIdx + 1}`)) {
      gapCandidates.push(entry);
    } else {
      tailCandidates.push(entry);
    }
  }

  const candidates = [...gapCandidates, ...tailCandidates].slice(0, maxAdditions);

  if (candidates.length === 0) return chunks;

  const sourceIds = [...new Set(candidates.map((c) => c.sourceId))];
  const nextIndices = [...new Set(candidates.map((c) => c.nextIndex))];

  const { data, error } = await admin
    .from('ai_document_chunks')
    .select('id, source_type, source_id, task_id, source_label, chunk_index, content')
    .eq('project_id', projectId)
    .eq('source_type', 'attachment')
    .in('source_id', sourceIds)
    .in('chunk_index', nextIndices);

  if (error || !data || data.length === 0) return chunks;

  const parentScoreByKey = new Map(
    candidates.map((c) => [`${c.sourceId}:${c.nextIndex}`, c.parentScore])
  );
  const existingIds = new Set(chunks.map((c) => c.id));
  const additions: RetrievedChunk[] = [];

  for (const row of data as Array<Record<string, unknown>>) {
    const id = row.id as string;
    const sourceId = row.source_id as string;
    const chunkIndex = Number(row.chunk_index ?? 0);
    const parentScore = parentScoreByKey.get(`${sourceId}:${chunkIndex}`);
    if (parentScore === undefined || existingIds.has(id)) continue;
    existingIds.add(id);
    additions.push({
      id,
      source_type: 'attachment',
      source_id: sourceId,
      task_id: (row.task_id as string | null) ?? null,
      source_label: (row.source_label as string) || 'Project Source',
      chunk_index: chunkIndex,
      content: (row.content as string) || '',
      score: Math.max(0.001, parentScore - 0.0001),
    });
  }

  return additions.length > 0 ? [...chunks, ...additions] : chunks;
}

const FILE_SUMMARY_INTENT_RE =
  /\b(summar(?:ize|y|ise)|overview|explain|describe|outline|key\s+(?:points|findings|takeaways|insights)|what(?:'s|\s+is)\s+in|contents?\s+of|tell\s+me\s+about|read|review|walk\s+me\s+through|break\s+down)\b/i;

function normalizeFileMatchText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[_\-./\\"'`()[\]{}:;,!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholePhrase(haystack: string, phrase: string): boolean {
  if (!phrase) return false;
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(phrase)}(?:$|\\s)`);
  return re.test(haystack);
}

/**
 * Matches uploaded project files or task attachments explicitly named in a user's query,
 * tolerating underscore/hyphen/space differences (e.g., `"related reviews.pdf"` matches
 * `"Attachment: related_reviews.pdf"`). Returns matched `source_id`s ordered by specificity.
 */
export function matchMentionedFileSources(
  query: string,
  files: ReadonlyArray<{ source_id: string; source_label: string }>
): string[] {
  const normQuery = normalizeFileMatchText(query);
  if (!normQuery || files.length === 0) return [];

  const matches: Array<{ source_id: string; specificity: number }> = [];

  for (const file of files) {
    const rawName = file.source_label
      .replace(/^(?:Project file|Attachment):\s*/i, '')
      .trim();
    if (!rawName) continue;

    const fullNorm = normalizeFileMatchText(rawName);
    const stemRaw = rawName.replace(/\.[a-z0-9]{1,8}$/i, '').trim();
    const stemNorm = normalizeFileMatchText(stemRaw);

    if (fullNorm.length >= 4 && containsWholePhrase(normQuery, fullNorm)) {
      matches.push({ source_id: file.source_id, specificity: fullNorm.length + 100 });
      continue;
    }

    // Match by filename stem when distinctive enough (>= 5 chars or 2+ words)
    const stemWords = stemNorm.split(' ').filter(Boolean);
    const isDistinctiveStem = stemNorm.length >= 5 || stemWords.length >= 2;
    if (isDistinctiveStem && containsWholePhrase(normQuery, stemNorm)) {
      matches.push({ source_id: file.source_id, specificity: stemNorm.length });
    }
  }

  matches.sort((a, b) => b.specificity - a.specificity);
  return matches.map((m) => m.source_id);
}

export function isWholeFileSummaryQuery(query: string): boolean {
  return FILE_SUMMARY_INTENT_RE.test(query);
}

/**
 * When a user explicitly names an uploaded file (e.g., `"summarize related reviews.pdf"`),
 * pulls that file's chunks in clean reading order (`chunk_index ASC`), evenly sampling across
 * intro/middle/conclusion if the file exceeds `maxChunks`.
 */
async function retrieveMentionedFileChunks(
  admin: Admin,
  opts: {
    projectId: string;
    query: string;
    taskId?: string | null;
    maxChunks: number;
  }
): Promise<{ chunks: RetrievedChunk[]; matchedSourceIds: string[] }> {
  let metaQuery = admin
    .from('ai_document_chunks')
    .select('source_id, source_label')
    .eq('project_id', opts.projectId)
    .eq('source_type', 'attachment')
    .eq('chunk_index', 0)
    .limit(80);

  if (opts.taskId) {
    metaQuery = metaQuery.or(`task_id.eq.${opts.taskId},task_id.is.null`);
  }

  const { data: fileHeads, error: headErr } = await metaQuery;
  if (headErr || !fileHeads || fileHeads.length === 0) {
    return { chunks: [], matchedSourceIds: [] };
  }

  const distinctFiles = (fileHeads as Array<Record<string, unknown>>)
    .map((r) => ({
      source_id: r.source_id as string,
      source_label: (r.source_label as string) || '',
    }))
    .filter((f) => Boolean(f.source_id && f.source_label));

  const matchedIds = matchMentionedFileSources(opts.query, distinctFiles);
  if (matchedIds.length === 0) {
    return { chunks: [], matchedSourceIds: [] };
  }

  // Focus on the most specifically matched file (or top 2 if comparing two named files)
  const targetIds = matchedIds.slice(0, 2);
  const { data: fileRows, error: rowsErr } = await admin
    .from('ai_document_chunks')
    .select('id, source_type, source_id, task_id, source_label, chunk_index, content')
    .eq('project_id', opts.projectId)
    .eq('source_type', 'attachment')
    .in('source_id', targetIds)
    .order('chunk_index', { ascending: true })
    .limit(200);

  if (rowsErr || !fileRows || fileRows.length === 0) {
    return { chunks: [], matchedSourceIds: [] };
  }

  const allFileChunks: RetrievedChunk[] = (fileRows as Array<Record<string, unknown>>).map((row) => ({
    id: row.id as string,
    source_type: 'attachment',
    source_id: row.source_id as string,
    task_id: (row.task_id as string | null) ?? null,
    source_label: (row.source_label as string) || 'Project Source',
    chunk_index: Number(row.chunk_index ?? 0),
    content: (row.content as string) || '',
    score: 0.95,
  }));

  // Group chunks by matched priority order
  const primaryId = targetIds[0];
  const primaryChunks = allFileChunks.filter((c) => c.source_id === primaryId);
  const secondaryChunks = targetIds.length > 1 ? allFileChunks.filter((c) => c.source_id !== primaryId) : [];

  const selectRepresentative = (list: RetrievedChunk[], limit: number): RetrievedChunk[] => {
    if (list.length <= limit) return list;
    if (limit <= 2) return [list[0], list[list.length - 1]].slice(0, limit);
    // Keep chunk 0 (title/abstract), last chunk (conclusion), and evenly spaced interior chunks
    const selectedIndices = new Set<number>([0, list.length - 1]);
    const interiorSlots = limit - 2;
    for (let i = 1; i <= interiorSlots; i++) {
      const idx = Math.round((i * (list.length - 1)) / (interiorSlots + 1));
      selectedIndices.add(idx);
    }
    return [...selectedIndices]
      .sort((a, b) => a - b)
      .slice(0, limit)
      .map((i) => list[i]);
  };

  let chosen: RetrievedChunk[];
  if (secondaryChunks.length > 0) {
    const half = Math.max(2, Math.floor(opts.maxChunks / 2));
    chosen = [
      ...selectRepresentative(primaryChunks, opts.maxChunks - Math.min(half, secondaryChunks.length)),
      ...selectRepresentative(secondaryChunks, half),
    ].slice(0, opts.maxChunks);
  } else {
    chosen = selectRepresentative(primaryChunks, opts.maxChunks);
  }

  return { chunks: chosen, matchedSourceIds: targetIds };
}

/**
 * Performs Hybrid RAG retrieval (pgvector cosine + Postgres FTS via Reciprocal Rank Fusion)
 * strictly scoped to `projectId`, with filename-targeted document summarization,
 * relaxed indexed-chunk backfill, and live-table fallback.
 */
export async function retrieveProjectContext(
  admin: Admin,
  opts: {
    projectId: string;
    query: string;
    taskId?: string | null;
    matchCount?: number;
    /** Optional pre-fetched indexed chunk count to avoid duplicate DB count queries and skip unused embeddings when 0. */
    knownIndexedCount?: number;
  }
): Promise<RetrieveContextResult> {
  const matchCount = Math.min(Math.max(opts.matchCount ?? 8, 1), 16);
  const safeTaskId =
    opts.taskId && idSchema.safeParse(opts.taskId).success ? opts.taskId : null;

  const totalIndexedCount =
    typeof opts.knownIndexedCount === 'number'
      ? opts.knownIndexedCount
      : await getProjectChunkCount(admin, opts.projectId);

  let chunks: RetrievedChunk[] = [];

  if (totalIndexedCount > 0) {
    // 1. Check if the user explicitly asked about a named uploaded PDF/DOCX/file
    const wantsSummary = isWholeFileSummaryQuery(opts.query);
    const mentioned = await retrieveMentionedFileChunks(admin, {
      projectId: opts.projectId,
      query: opts.query,
      taskId: safeTaskId,
      maxChunks: wantsSummary ? matchCount : Math.min(matchCount, 8),
    });

    if (mentioned.chunks.length > 0 && wantsSummary) {
      // Whole-file summary request: return that file's ordered chunks directly without noise from other PDFs
      chunks = mentioned.chunks;
    } else {
      const queryEmbedding = await generateEmbedding(opts.query, 'RETRIEVAL_QUERY');
      const { data, error } = await admin.rpc('match_project_chunks', {
        p_project_id: opts.projectId,
        p_query_text: opts.query,
        p_query_embedding: queryEmbedding ? formatVectorLiteral(queryEmbedding) : null,
        p_match_count: matchCount,
        p_task_id: safeTaskId,
      });

      if (!error && Array.isArray(data) && data.length > 0) {
        chunks = (data as Array<Record<string, unknown>>).map((row) => ({
          id: row.id as string,
          source_type: row.source_type as AiSourceType,
          source_id: row.source_id as string,
          task_id: (row.task_id as string | null) ?? null,
          source_label: (row.source_label as string) || 'Project Source',
          chunk_index: Number(row.chunk_index ?? 0),
          content: (row.content as string) || '',
          score: Number(row.score ?? 0),
        }));
      } else if (error && !isMissingAiTable(error)) {
        console.error('match_project_chunks rpc error:', error);
      }

      // If a specific file was named in a targeted question, prioritize its chunks ahead of generic matches
      if (mentioned.chunks.length > 0) {
        const seenIds = new Set<string>();
        const merged: RetrievedChunk[] = [];
        for (const ch of [...mentioned.chunks, ...chunks]) {
          if (merged.length >= matchCount) break;
          if (!seenIds.has(ch.id)) {
            seenIds.add(ch.id);
            merged.push(ch);
          }
        }
        chunks = merged;
      }

      // If embeddings were rate-limited or strict-AND FTS returned fewer than matchCount chunks,
      // backfill with relaxed stem-aware keyword search + attachment continuation chunks.
      if (chunks.length < matchCount) {
        const backfill = await fallbackRetrieveIndexedChunks(admin, {
          projectId: opts.projectId,
          query: opts.query,
          taskId: safeTaskId,
          matchCount: matchCount - chunks.length,
          existingIds: new Set(chunks.map((c) => c.id)),
        });
        chunks = [...chunks, ...backfill];
      }

      // Pull immediate +1 continuation chunks for top attachment hits so tables/subsections aren't split
      chunks = await expandAttachmentContinuations(admin, opts.projectId, chunks, 2);
    }
  }

  if (chunks.length === 0) {
    chunks = await fallbackRetrieveLiveContext(admin, {
      projectId: opts.projectId,
      query: opts.query,
      taskId: safeTaskId,
      matchCount,
    });
  }

  return {
    chunks,
    citations: toCitations(chunks),
    totalIndexedCount,
  };
}

// ---- Cross-Project Workspace RAG (Strictly Scoped to User's Authorized Projects) ----

export interface WorkspaceProjectSummary {
  id: string;
  name: string;
  status: string;
  target_venue: string;
  journal_tier?: string | null;
  published_venue_name?: string | null;
  owner_id?: string;
  description: string | null;
  domains?: string[];
}

export interface WorkspaceChunkCounts {
  totalChunks: number;
  countByProject: Map<string, number>;
}

export interface RetrieveWorkspaceContextResult {
  chunks: RetrievedChunk[];
  citations: AiCitation[];
  totalIndexedCount: number;
  workspaceSnapshot: string;
}

function getDhakaTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Returns total and per-project indexed chunk counts across a set of authorized projects.
 * Gracefully returns zeros if `projectIds` is empty or the AI table does not exist yet.
 */
export async function getWorkspaceChunkCounts(
  admin: Admin,
  projectIds: string[]
): Promise<WorkspaceChunkCounts> {
  const countByProject = new Map<string, number>();
  for (const pid of projectIds) {
    countByProject.set(pid, 0);
  }

  if (projectIds.length === 0) {
    return { totalChunks: 0, countByProject };
  }

  const perProjectCounts = await Promise.all(
    projectIds.map(async (pid) => ({
      pid,
      count: await getProjectChunkCount(admin, pid),
    }))
  );

  let totalChunks = 0;
  for (const { pid, count } of perProjectCounts) {
    countByProject.set(pid, count);
    totalChunks += count;
  }

  return { totalChunks, countByProject };
}

function toWorkspaceCitations(
  chunks: RetrievedChunk[],
  projectNameById: Map<string, string>
): AiCitation[] {
  return chunks.map((c) => {
    const projId = c.project_id ?? null;
    return {
      source_type: c.source_type,
      source_id: c.source_id,
      task_id: c.task_id,
      project_id: projId,
      project_name: projId ? projectNameById.get(projId) ?? null : null,
      label: c.source_label,
      excerpt: buildExcerpt(c.content),
    };
  });
}

async function fallbackRetrieveWorkspaceLiveContext(
  admin: Admin,
  opts: {
    projectIds: string[];
    projectNameById: Map<string, string>;
    query: string;
    matchCount: number;
  }
): Promise<RetrievedChunk[]> {
  const queryTokens = opts.query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3)
    .slice(0, 12);

  const { data: tasks } = await admin
    .from('tasks')
    .select('id, project_id, title, description, status, due_date, is_sequential, updated_at')
    .in('project_id', opts.projectIds)
    .order('updated_at', { ascending: false })
    .limit(60);

  const taskRows = tasks ?? [];
  const taskInfoById = new Map(
    taskRows.map((t) => [
      t.id as string,
      {
        title: (t.title as string) || 'Task',
        projectId: t.project_id as string,
      },
    ])
  );
  const taskIds = taskRows.map((t) => t.id as string);

  const candidates: RetrievedChunk[] = [];

  for (const t of taskRows) {
    const pid = t.project_id as string;
    const projName = opts.projectNameById.get(pid) || 'Project';
    const title = (t.title as string) || 'Untitled task';
    const content = [
      `Project: ${projName}`,
      `Task Title: ${title}`,
      `Status: ${t.status as string}`,
      `Mode: ${t.is_sequential ? 'Sequential' : 'Independent'}`,
      `Due Date: ${(t.due_date as string | null) || 'None'}`,
      ...(t.description ? ['', `Description: ${(t.description as string).trim()}`] : []),
    ].join('\n');

    candidates.push({
      id: `live-ws-task-${t.id as string}`,
      project_id: pid,
      source_type: 'task',
      source_id: t.id as string,
      task_id: t.id as string,
      source_label: `Task: ${title}`,
      chunk_index: 0,
      content: content.slice(0, 1000),
      score: 0.1 + keywordOverlapScore(queryTokens, content),
    });
  }

  if (taskIds.length > 0) {
    let commentRows: Array<Record<string, unknown>> = [];
    const { data: commentsWithFlag, error: commentErr } = await admin
      .from('comments')
      .select('id, task_id, user_id, body, is_ai, created_at')
      .in('task_id', taskIds)
      .order('created_at', { ascending: false })
      .limit(40);

    if (commentErr && isMissingAiTable(commentErr)) {
      const { data: legacyComments } = await admin
        .from('comments')
        .select('id, task_id, user_id, body, created_at')
        .in('task_id', taskIds)
        .order('created_at', { ascending: false })
        .limit(40);
      commentRows = (legacyComments ?? []) as Array<Record<string, unknown>>;
    } else {
      commentRows = ((commentsWithFlag ?? []) as Array<Record<string, unknown>>).filter(
        (c) => c.is_ai !== true
      );
    }

    const authorIds = [...new Set(commentRows.map((c) => c.user_id as string).filter(Boolean))];
    const authorById = new Map<string, string>();
    if (authorIds.length > 0) {
      const { data: authors } = await admin
        .from('profiles')
        .select('id, display_name')
        .in('id', authorIds);
      for (const a of authors ?? []) {
        authorById.set(a.id as string, (a.display_name as string) || 'Collaborator');
      }
    }

    for (const c of commentRows) {
      const body = ((c.body as string | null) ?? '').trim();
      if (!body) continue;
      const tid = c.task_id as string;
      const info = taskInfoById.get(tid);
      if (!info) continue;
      const authorName = authorById.get(c.user_id as string) || 'Collaborator';
      const projName = opts.projectNameById.get(info.projectId) || 'Project';
      const content = `Project: ${projName}\nTask: ${info.title}\nAuthor: ${authorName}\nComment: ${body}`;

      candidates.push({
        id: `live-ws-comment-${c.id as string}`,
        project_id: info.projectId,
        source_type: 'comment',
        source_id: c.id as string,
        task_id: tid,
        source_label: `Comment on "${info.title}" by ${authorName}`,
        chunk_index: 0,
        content: content.slice(0, 1000),
        score: 0.08 + keywordOverlapScore(queryTokens, content),
      });
    }
  }

  const { data: projectFiles, error: projectFilesErr } = await admin
    .from('project_files')
    .select('id, project_id, file_name, mime_type, created_at')
    .in('project_id', opts.projectIds)
    .order('created_at', { ascending: false })
    .limit(25);

  if (!projectFilesErr) {
    for (const pf of projectFiles ?? []) {
      const pid = pf.project_id as string;
      const projName = opts.projectNameById.get(pid);
      if (!projName) continue;
      const fileName = (pf.file_name as string) || 'project-file';
      const content = `Project: ${projName}\nProject File: ${fileName}\nAttached directly to Project Description`;

      candidates.push({
        id: `live-ws-project-file-${pf.id as string}`,
        project_id: pid,
        source_type: 'attachment',
        source_id: pf.id as string,
        task_id: null,
        source_label: `Project file: ${fileName}`,
        chunk_index: 0,
        content,
        score: 0.075 + keywordOverlapScore(queryTokens, content),
      });
    }
  } else if (!isMissingProjectFilesTable(projectFilesErr)) {
    console.error(
      '[Lumi AI] fallbackRetrieveWorkspaceLiveContext project_files error:',
      projectFilesErr
    );
  }

  const { data: attachments } = await admin
    .from('task_attachments')
    .select('id, project_id, task_id, file_name, mime_type, created_at')
    .in('project_id', opts.projectIds)
    .order('created_at', { ascending: false })
    .limit(25);

  for (const a of attachments ?? []) {
    const pid = a.project_id as string;
    const tid = a.task_id as string;
    const fileName = (a.file_name as string) || 'attachment';
    const taskTitle = taskInfoById.get(tid)?.title || 'Task';
    const projName = opts.projectNameById.get(pid) || 'Project';
    const content = `Project: ${projName}\nAttachment File: ${fileName}\nAttached to Task: ${taskTitle}`;

    candidates.push({
      id: `live-ws-attachment-${a.id as string}`,
      project_id: pid,
      source_type: 'attachment',
      source_id: a.id as string,
      task_id: tid,
      source_label: `Attachment: ${fileName}`,
      chunk_index: 0,
      content,
      score: 0.07 + keywordOverlapScore(queryTokens, content),
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, opts.matchCount);
}

/**
 * Retrieves cross-project workspace context strictly scoped to `opts.projects`
 * (the authenticated user's authorized, non-archived, AI-enabled projects).
 * Builds a structured User Workspace Snapshot (assigned tasks, Model B sign-off state,
 * due dates, recent attached filenames) plus Hybrid RRF chunks with `project_id`/`project_name` citations.
 */
export async function retrieveWorkspaceContext(
  admin: Admin,
  opts: {
    userId: string;
    isOwner: boolean;
    projects: WorkspaceProjectSummary[];
    query: string;
    matchCount?: number;
    /** Optional pre-fetched total chunk count to skip unused embedding calls when 0. */
    knownTotalChunks?: number;
  }
): Promise<RetrieveWorkspaceContextResult> {
  const projectIds = opts.projects.map((p) => p.id);
  if (projectIds.length === 0) {
    return {
      chunks: [],
      citations: [],
      totalIndexedCount: 0,
      workspaceSnapshot: '',
    };
  }

  const matchCount = Math.min(Math.max(opts.matchCount ?? 10, 1), 16);
  const projectNameById = new Map(opts.projects.map((p) => [p.id, p.name]));
  const todayDhaka = getDhakaTodayIso();

  const totalChunksPromise =
    typeof opts.knownTotalChunks === 'number'
      ? Promise.resolve(opts.knownTotalChunks)
      : getWorkspaceChunkCounts(admin, projectIds).then((c) => c.totalChunks);

  // Run snapshot DB queries in parallel; skip Gemini embedding call completely if 0 chunks are indexed
  const [totalIndexedCount, tasksRes, attachmentsRes, projectFilesRes, membersRes] =
    await Promise.all([
      totalChunksPromise,
      admin
        .from('tasks')
        .select(
          'id, project_id, assigned_to, title, status, due_date, is_sequential, completed_at, completed_by, created_at, updated_at'
        )
        .in('project_id', projectIds)
        .order('status', { ascending: false })
        .order('due_date', { ascending: true, nullsFirst: false })
        .order('updated_at', { ascending: false })
        .limit(500),
      admin
        .from('task_attachments')
        .select('id, project_id, task_id, file_name, created_at')
        .in('project_id', projectIds)
        .order('created_at', { ascending: false })
        .limit(25),
      admin
        .from('project_files')
        .select('id, project_id, file_name, created_at')
        .in('project_id', projectIds)
        .order('created_at', { ascending: false })
        .limit(25),
      admin
        .from('project_members')
        .select('project_id, user_id')
        .in('project_id', projectIds),
    ]);

  const queryEmbedding =
    totalIndexedCount > 0 ? await generateEmbedding(opts.query, 'RETRIEVAL_QUERY') : null;

  // Resolve collaborator & owner names per project
  const memberIdsByProject = new Map<string, Set<string>>();
  const allMemberIds = new Set<string>();
  for (const p of opts.projects) {
    const set = new Set<string>();
    if (p.owner_id) {
      set.add(p.owner_id);
      allMemberIds.add(p.owner_id);
    }
    memberIdsByProject.set(p.id, set);
  }
  for (const m of membersRes.data ?? []) {
    const pid = m.project_id as string;
    const uid = m.user_id as string;
    if (!pid || !uid) continue;
    allMemberIds.add(uid);
    const set = memberIdsByProject.get(pid) ?? new Set<string>();
    set.add(uid);
    memberIdsByProject.set(pid, set);
  }

  const profileById = new Map<string, { display_name: string; is_owner: boolean }>();
  if (allMemberIds.size > 0) {
    const { data: teamProfiles } = await admin
      .from('profiles')
      .select('id, display_name, is_owner')
      .in('id', [...allMemberIds])
      .eq('is_active', true);
    for (const p of teamProfiles ?? []) {
      profileById.set(p.id as string, {
        display_name: (p.display_name as string) || 'Collaborator',
        is_owner: Boolean(p.is_owner),
      });
    }
  }

  const allTasks = (tasksRes.data ?? []) as Array<{
    id: string;
    project_id: string;
    assigned_to: string | null;
    title: string;
    status: string;
    due_date: string | null;
    is_sequential: boolean;
    completed_at: string | null;
    completed_by: string | null;
    created_at: string;
    updated_at: string;
  }>;

  const taskIds = allTasks.map((t) => t.id);
  const taskTitleById = new Map(allTasks.map((t) => [t.id, t.title]));
  const assigneesMap = await fetchTaskAssigneesMap(admin, taskIds);

  const getTaskAssignees = (task: (typeof allTasks)[number]): TaskAssignee[] => {
    const mapped = assigneesMap?.get(task.id);
    if (mapped && mapped.length > 0) return mapped;
    if (task.assigned_to) {
      const done = task.status === 'completed';
      return [
        {
          task_id: task.id,
          user_id: task.assigned_to,
          assigned_at: task.created_at,
          completed_at: done ? task.completed_at || task.updated_at : null,
          completed_by: done ? task.completed_by || task.assigned_to : null,
        },
      ];
    }
    return [];
  };

  const myTasks: string[] = [];
  const otherPendingTasks: string[] = [];

  for (const task of allTasks) {
    const assignees = getTaskAssignees(task);
    const myRecord = assignees.find((a) => a.user_id === opts.userId);
    const projName = projectNameById.get(task.project_id) || 'Project';
    const isOverdue = task.status === 'pending' && Boolean(task.due_date) && (task.due_date as string) < todayDhaka;
    const dueLabel = task.due_date ? `due ${task.due_date}${isOverdue ? ' [OVERDUE]' : ''}` : 'no due date';

    if (myRecord) {
      const sharedInfo =
        assignees.length > 1
          ? ` | shared (${assignees.filter((a) => Boolean(a.completed_at)).length}/${assignees.length} signed off; your sign-off: ${myRecord.completed_at ? 'done' : 'pending'})`
          : '';
      myTasks.push(
        `- [${projName}] "${task.title}" (${task.status}, ${dueLabel}${task.is_sequential ? ', sequential' : ''}${sharedInfo})`
      );
    } else if (opts.isOwner && task.status === 'pending') {
      const sharedInfo =
        assignees.length > 1
          ? ` | shared ${assignees.filter((a) => Boolean(a.completed_at)).length}/${assignees.length} signed off`
          : '';
      otherPendingTasks.push(
        `- [${projName}] "${task.title}" (pending, ${dueLabel}${sharedInfo})`
      );
    }
  }

  if (projectFilesRes.error && !isMissingProjectFilesTable(projectFilesRes.error)) {
    console.error('[Lumi AI] retrieveWorkspaceContext project_files error:', projectFilesRes.error);
  }
  const safeProjectFiles = projectFilesRes.error ? [] : (projectFilesRes.data ?? []);

  const recentFiles = [
    ...safeProjectFiles
      .filter((pf) => projectNameById.has(pf.project_id as string))
      .map((pf) => {
        const projName = projectNameById.get(pf.project_id as string) || 'Project';
        const createdAt = (pf.created_at as string) || '';
        return {
          createdAt,
          line: `- [${projName}] ${pf.file_name as string} (project description file, uploaded ${createdAt.slice(0, 10)})`,
        };
      }),
    ...(attachmentsRes.data ?? [])
      .filter((a) => projectNameById.has(a.project_id as string))
      .map((a) => {
        const projName = projectNameById.get(a.project_id as string) || 'Project';
        const taskTitle = taskTitleById.get(a.task_id as string) || 'Task';
        const createdAt = (a.created_at as string) || '';
        return {
          createdAt,
          line: `- [${projName}] ${a.file_name as string} (on task "${taskTitle}", uploaded ${createdAt.slice(0, 10)})`,
        };
      }),
  ]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((entry) => entry.line);

  const taskCountsByProject = new Map<string, { total: number; completed: number; pending: number }>();
  for (const pid of projectIds) {
    taskCountsByProject.set(pid, { total: 0, completed: 0, pending: 0 });
  }
  for (const t of allTasks) {
    const stats = taskCountsByProject.get(t.project_id);
    if (!stats) continue;
    stats.total++;
    if (t.status === 'completed') stats.completed++;
    else stats.pending++;
  }

  const snapshotLines: string[] = [
    `Date (Asia/Dhaka): ${todayDhaka}`,
    '',
    `Authorized Active Projects (${opts.projects.length}):`,
    ...opts.projects.map((p) => {
      const parts: string[] = [`status: ${p.status}`];
      if (p.domains && p.domains.length > 0) {
        parts.push(`Domains: ${p.domains.join(', ')}`);
      }
      if (p.target_venue) {
        parts.push(`target: ${p.target_venue}${p.journal_tier ? ` (${p.journal_tier})` : ''}`);
      }
      if (p.published_venue_name) {
        parts.push(`submitted/published venue: ${p.published_venue_name}`);
      }
      const counts = taskCountsByProject.get(p.id) ?? { total: 0, completed: 0, pending: 0 };
      parts.push(`tasks: ${counts.total} total (${counts.completed} completed, ${counts.pending} pending)`);

      const teamIds = [...(memberIdsByProject.get(p.id) ?? [])];
      const teamNames = teamIds
        .map((uid) => profileById.get(uid))
        .filter((prof): prof is { display_name: string; is_owner: boolean } => Boolean(prof))
        .sort((a, b) => Number(b.is_owner) - Number(a.is_owner))
        .map((prof) => (prof.is_owner ? `${prof.display_name} (Owner)` : prof.display_name));
      parts.push(`team/collaborators: ${teamNames.length > 0 ? teamNames.join(', ') : 'none'}`);

      if (p.description) {
        const cleanDesc = p.description.replace(/\s+/g, ' ').trim().slice(0, 180);
        if (cleanDesc) parts.push(`notes: ${cleanDesc}`);
      }
      return `- ${p.name} (${parts.join('; ')})`;
    }),
    '',
    `Tasks Assigned to You (${myTasks.length}):`,
    ...(myTasks.length > 0 ? myTasks.slice(0, 35) : ['- No tasks directly assigned to you right now.']),
  ];

  if (opts.isOwner && otherPendingTasks.length > 0) {
    snapshotLines.push(
      '',
      `Other Pending Tasks Across Your Projects (${otherPendingTasks.length}):`,
      ...otherPendingTasks.slice(0, 20)
    );
  }

  if (recentFiles.length > 0) {
    snapshotLines.push(
      '',
      `Recent Attached Documents (${recentFiles.length}):`,
      ...recentFiles.slice(0, 20)
    );
  }

  const workspaceSnapshot = wrapUntrustedData(
    'workspace_snapshot',
    snapshotLines.join('\n')
  );

  // Hybrid cross-project RAG search via `match_workspace_chunks` RPC
  let chunks: RetrievedChunk[] = [];

  if (totalIndexedCount > 0) {
    const { data, error } = await admin.rpc('match_workspace_chunks', {
      p_project_ids: projectIds,
      p_query_text: opts.query,
      p_query_embedding: queryEmbedding ? formatVectorLiteral(queryEmbedding) : null,
      p_match_count: matchCount,
    });

    if (!error && Array.isArray(data) && data.length > 0) {
      chunks = (data as Array<Record<string, unknown>>)
        .map((row) => ({
          id: row.id as string,
          project_id: (row.project_id as string | null) ?? null,
          source_type: row.source_type as AiSourceType,
          source_id: row.source_id as string,
          task_id: (row.task_id as string | null) ?? null,
          source_label: (row.source_label as string) || 'Project Source',
          chunk_index: Number(row.chunk_index ?? 0),
          content: (row.content as string) || '',
          score: Number(row.score ?? 0),
        }))
        // Defense-in-depth: strictly reject any row outside the caller's authorized project set
        .filter((c) => c.project_id !== null && projectNameById.has(c.project_id));
    } else if (error && !isMissingAiTable(error)) {
      console.error('match_workspace_chunks rpc error:', error);
    }
  }

  if (chunks.length === 0) {
    chunks = await fallbackRetrieveWorkspaceLiveContext(admin, {
      projectIds,
      projectNameById,
      query: opts.query,
      matchCount,
    });
  }

  return {
    chunks,
    citations: toWorkspaceCitations(chunks, projectNameById),
    totalIndexedCount,
    workspaceSnapshot,
  };
}
