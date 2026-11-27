'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Paperclip,
  FileText,
  FileImage,
  FileArchive,
  FileSpreadsheet,
  File as FileIcon,
  Download,
  Trash2,
  Star,
  ArrowUpRight,
  Loader2,
  Upload,
  X,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  createProjectFileUpload,
  saveProjectFile,
  getProjectFileDownloadUrl,
  deleteProjectFile,
} from '@/app/actions/project-files';
import {
  getAttachmentDownloadUrl,
  toggleAttachmentStar,
} from '@/app/actions/attachments';
import { createClient } from '@/lib/supabase/client';
import type { ProjectFile, StarredTaskAttachment } from '@/lib/types';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PROJECT_FILES = 20;
const BUCKET = 'task-attachments';
const COLLAPSED_LIMIT = 6;

const SHORT_DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
});

const FULL_DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

export interface ProjectFilesSectionProps {
  projectId: string;
  isOwner: boolean;
  isArchived?: boolean;
  projectFiles: ProjectFile[];
  starredAttachments: StarredTaskAttachment[];
  onProjectFilesChange: (updater: (prev: ProjectFile[]) => ProjectFile[]) => void;
  onStarredAttachmentsChange: (
    updater: (prev: StarredTaskAttachment[]) => StarredTaskAttachment[]
  ) => void;
  onOpenTask?: (taskId: string) => void;
  hasDescription?: boolean;
}

type UnifiedResource =
  | { kind: 'project'; sortTs: number; item: ProjectFile }
  | { kind: 'starred'; sortTs: number; item: StarredTaskAttachment };

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return SHORT_DATE_FMT.format(date);
}

function formatFullDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return FULL_DATE_FMT.format(date);
}

function iconFor(name: string, mime: string | null) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (
    mime?.startsWith('image/') ||
    ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)
  ) {
    return FileImage;
  }
  if (['zip', 'rar', '7z', 'gz', 'tar', 'tgz'].includes(ext)) return FileArchive;
  if (['csv', 'tsv', 'xls', 'xlsx', 'json', 'parquet'].includes(ext)) {
    return FileSpreadsheet;
  }
  if (
    mime === 'application/pdf' ||
    ['pdf', 'doc', 'docx', 'txt', 'md', 'tex', 'rtf'].includes(ext)
  ) {
    return FileText;
  }
  return FileIcon;
}

function triggerDownload(url: string, fileName: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function ProjectFilesSection({
  projectId,
  isOwner,
  isArchived = false,
  projectFiles,
  starredAttachments,
  onProjectFilesChange,
  onStarredAttachmentsChange,
  onOpenTask,
  hasDescription = false,
}: ProjectFilesSectionProps) {
  const canManage = isOwner && !isArchived;

  const [uploadingName, setUploadingName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const addBusyKey = (key: string) => {
    setBusyKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const removeBusyKey = (key: string) => {
    setBusyKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  const projectFilesCountRef = useRef(projectFiles.length);
  useEffect(() => {
    projectFilesCountRef.current = projectFiles.length;
  }, [projectFiles.length]);

  const resources = useMemo<UnifiedResource[]>(() => {
    const direct: UnifiedResource[] = projectFiles.map((file) => ({
      kind: 'project',
      sortTs: Date.parse(file.created_at) || 0,
      item: file,
    }));
    const starred: UnifiedResource[] = starredAttachments.map((att) => ({
      kind: 'starred',
      sortTs: Date.parse(att.starred_at || att.created_at) || 0,
      item: att,
    }));
    return [...direct, ...starred].sort((a, b) => b.sortTs - a.sortTs);
  }, [projectFiles, starredAttachments]);

  const totalCount = resources.length;
  const atLimit = projectFiles.length >= MAX_PROJECT_FILES;

  if (totalCount === 0 && !canManage) {
    return null;
  }

  async function uploadOne(file: File): Promise<string | null> {
    if (file.size === 0) return `"${file.name}" is empty.`;
    if (file.size > MAX_FILE_BYTES) return `"${file.name}" is larger than 10 MB.`;
    if (file.name.length > 255) return 'File name is too long (max 255 characters).';

    const mimeType = file.type || null;
    const start = await createProjectFileUpload({
      projectId,
      fileName: file.name,
      size: file.size,
      mimeType,
    });
    if ('error' in start) return start.error;

    const { error: uploadError } = await createClient()
      .storage.from(BUCKET)
      .uploadToSignedUrl(start.path, start.token, file, {
        contentType: file.type || 'application/octet-stream',
      });
    if (uploadError) {
      const msg = uploadError.message || '';
      if (/size|too large|exceed/i.test(msg)) return `"${file.name}" is larger than 10 MB.`;
      return `Upload of "${file.name}" failed. Please try again.`;
    }

    const saved = await saveProjectFile({
      projectId,
      path: start.path,
      fileName: file.name,
      size: file.size,
      mimeType,
    });
    if ('error' in saved) return saved.error;

    onProjectFilesChange((prev) =>
      prev.some((f) => f.id === saved.file.id) ? prev : [saved.file, ...prev]
    );
    projectFilesCountRef.current += 1;
    return null;
  }

  async function handleFiles(list: FileList | File[] | null) {
    const files = Array.from(list ?? []);
    if (inputRef.current) inputRef.current.value = '';
    if (!canManage || files.length === 0 || uploadingName) return;
    setError(null);

    const room = MAX_PROJECT_FILES - projectFilesCountRef.current;
    if (room <= 0) {
      setError(`A project can have at most ${MAX_PROJECT_FILES} direct files.`);
      return;
    }

    const errors: string[] = [];
    if (files.length > room) {
      errors.push(
        `Only ${room} more project file${room === 1 ? '' : 's'} can be attached.`
      );
    }

    for (const file of files.slice(0, room)) {
      setUploadingName(file.name);
      try {
        const err = await uploadOne(file);
        if (err) errors.push(err);
      } catch {
        errors.push(`Upload of "${file.name}" failed. Please try again.`);
      }
    }

    setUploadingName(null);
    if (errors.length > 0) setError(errors.join(' '));
  }

  async function handleDownloadProjectFile(file: ProjectFile) {
    const key = `dl-project-${file.id}`;
    addBusyKey(key);
    setError(null);
    try {
      const res = await getProjectFileDownloadUrl(file.id);
      if ('error' in res) {
        setError(res.error);
        return;
      }
      triggerDownload(res.url, res.fileName || file.file_name);
    } catch {
      setError(`Could not download "${file.file_name}". Please try again.`);
    } finally {
      removeBusyKey(key);
    }
  }

  async function handleDownloadStarred(att: StarredTaskAttachment) {
    const key = `dl-starred-${att.id}`;
    addBusyKey(key);
    setError(null);
    try {
      const res = await getAttachmentDownloadUrl(att.id);
      if ('error' in res) {
        setError(res.error);
        return;
      }
      triggerDownload(res.url, att.file_name);
    } catch {
      setError(`Could not download "${att.file_name}". Please try again.`);
    } finally {
      removeBusyKey(key);
    }
  }

  async function handleDeleteProjectFile(fileId: string) {
    const key = `del-project-${fileId}`;
    addBusyKey(key);
    setError(null);
    try {
      const res = await deleteProjectFile(fileId);
      if ('error' in res) {
        setError(res.error);
        return;
      }
      onProjectFilesChange((prev) => prev.filter((f) => f.id !== fileId));
    } catch {
      setError('Could not delete file. Please try again.');
    } finally {
      removeBusyKey(key);
      setConfirmDeleteId(null);
    }
  }

  async function handleUnstar(att: StarredTaskAttachment) {
    const key = `unstar-${att.id}`;
    if (!canManage || busyKeys.has(key)) return;
    addBusyKey(key);
    setError(null);
    // Optimistically remove from project description highlights
    onStarredAttachmentsChange((prev) => prev.filter((item) => item.id !== att.id));

    try {
      const res = await toggleAttachmentStar(att.id, false);
      if ('error' in res) {
        onStarredAttachmentsChange((prev) =>
          prev.some((item) => item.id === att.id) ? prev : [att, ...prev]
        );
        setError(res.error);
      }
    } catch {
      onStarredAttachmentsChange((prev) =>
        prev.some((item) => item.id === att.id) ? prev : [att, ...prev]
      );
      setError('Could not update star status. Please try again.');
    } finally {
      removeBusyKey(key);
    }
  }

  const visibleResources =
    expanded || totalCount <= COLLAPSED_LIMIT
      ? resources
      : resources.slice(0, COLLAPSED_LIMIT);

  return (
    <div
      onDragOver={(e) => {
        if (!canManage || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!canManage) return;
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (!canManage || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(false);
        handleFiles(e.dataTransfer.files);
      }}
      className={`${hasDescription ? 'border-t border-hairline pt-4 mt-4' : ''} rounded-[2px] transition-colors ${
        dragOver ? 'ring-1 ring-signal bg-signal-dim/30 rounded-[2px]' : ''
      }`}
    >
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <Paperclip size={14} className="text-signal shrink-0" />
          <h2 className="font-display text-xs sm:text-sm font-semibold text-ink">
            Project Files &amp; Highlights
          </h2>
          <span className="inline-flex items-center justify-center px-1.5 py-0.5 rounded-[2px] border border-hairline bg-paper font-display tabular-nums text-[11px] font-medium text-ink leading-none">
            {totalCount}
          </span>
          {projectFiles.length > 0 && starredAttachments.length > 0 && (
            <span className="font-display tabular-nums text-[11px] text-slate">
              {projectFiles.length} {projectFiles.length === 1 ? 'file' : 'files'} ·{' '}
              {starredAttachments.length} starred
            </span>
          )}
        </div>

        {canManage && (
          <>
            <input
              ref={inputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleFiles(e.target.files)}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => inputRef.current?.click()}
              disabled={Boolean(uploadingName) || atLimit}
              title={
                atLimit
                  ? `Maximum ${MAX_PROJECT_FILES} direct files per project`
                  : 'Attach file to project overview (max 10 MB)'
              }
            >
              {uploadingName ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Paperclip size={13} />
              )}
              <span>Attach file</span>
            </button>
          </>
        )}
      </div>

      {/* Uploading status */}
      {uploadingName && (
        <div className="flex items-center gap-2 px-3 py-2 mb-2.5 rounded-[2px] bg-paper border border-hairline font-display text-xs text-slate">
          <Loader2 size={13} className="animate-spin text-signal shrink-0" />
          <span className="truncate">
            Uploading &ldquo;{uploadingName}&rdquo;&hellip;
          </span>
        </div>
      )}

      {/* Dismissible inline error */}
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 px-3 py-2 mb-2.5 rounded-[2px] border border-status-danger/35 bg-status-danger-bg font-display text-xs text-status-danger"
        >
          <span className="flex-1">{error}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
            className="shrink-0 hover:opacity-80"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Empty drop strip for Owner */}
      {totalCount === 0 && canManage ? (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={Boolean(uploadingName)}
          className={`w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-[2px] border border-dashed text-left transition-colors ${
            dragOver
              ? 'border-signal bg-signal-dim/30 text-ink'
              : 'border-hairline bg-paper/50 text-slate hover:border-signal/60 hover:text-ink hover:bg-glow-surface'
          }`}
        >
          <Upload size={14} className="text-signal shrink-0" />
          <span className="font-serif text-xs sm:text-sm">
            Drop files here or click Attach file to add key protocols, sheets, or papers (max 10 MB each)
          </span>
        </button>
      ) : (
        <>
          {/* Unified 2-column resource grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {visibleResources.map((entry) => {
              if (entry.kind === 'project') {
                const file = entry.item;
                const Icon = iconFor(file.file_name, file.mime_type);
                const confirming = confirmDeleteId === file.id;
                const downloading = busyKeys.has(`dl-project-${file.id}`);
                const deleting = busyKeys.has(`del-project-${file.id}`);
                const dateLabel = formatShortDate(file.created_at);

                return (
                  <div
                    key={`project-${file.id}`}
                    className="flex items-start gap-2.5 rounded-[2px] border border-hairline bg-paper/75 hover:border-signal/45 px-3 py-2.5 transition-colors min-w-0"
                  >
                    <div className="w-8 h-8 rounded-[2px] border border-hairline bg-surface text-signal flex items-center justify-center shrink-0 mt-0.5">
                      <Icon size={15} />
                    </div>

                    <div className="min-w-0 flex-1">
                      <p
                        className="font-display text-xs sm:text-sm font-medium text-ink truncate"
                        title={file.file_name}
                      >
                        {file.file_name}
                      </p>

                      <div className="flex items-center gap-1.5 flex-wrap mt-1">
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-[2px] font-display text-[11px] font-medium bg-signal-dim text-signal border border-signal/30">
                          Project file
                        </span>
                      </div>

                      <p className="font-serif text-[11px] text-slate truncate mt-1">
                        <span className="font-display tabular-nums">
                          {formatSize(file.size_bytes)}
                        </span>
                        {file.uploader_name && <> · {file.uploader_name}</>}
                        {dateLabel && (
                          <>
                            {' · '}
                            <span title={formatFullDate(file.created_at)}>
                              {dateLabel}
                            </span>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="shrink-0 flex items-center gap-1">
                      {confirming && canManage ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-danger btn-xs"
                            onClick={() => handleDeleteProjectFile(file.id)}
                            disabled={deleting}
                          >
                            {deleting ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              'Delete'
                            )}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() => setConfirmDeleteId(null)}
                            disabled={deleting}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            title={`Download ${file.file_name}`}
                            aria-label={`Download ${file.file_name}`}
                            onClick={() => handleDownloadProjectFile(file)}
                            disabled={downloading}
                            className="p-1.5 rounded-[2px] text-slate hover:text-signal hover:bg-surface transition-colors"
                          >
                            {downloading ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : (
                              <Download size={14} />
                            )}
                          </button>
                          {canManage && (
                            <button
                              type="button"
                              title={`Delete ${file.file_name}`}
                              aria-label={`Delete ${file.file_name}`}
                              onClick={() => setConfirmDeleteId(file.id)}
                              className="p-1.5 rounded-[2px] text-slate hover:text-status-danger hover:bg-status-danger-bg transition-colors"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              }

              // Starred task attachment
              const att = entry.item;
              const Icon = iconFor(att.file_name, att.mime_type);
              const downloading = busyKeys.has(`dl-starred-${att.id}`);
              const unstarring = busyKeys.has(`unstar-${att.id}`);
              const displayDateIso = att.starred_at || att.created_at;
              const dateLabel = formatShortDate(displayDateIso);

              return (
                <div
                  key={`starred-${att.id}`}
                  className="flex items-start gap-2.5 rounded-[2px] border border-hairline bg-paper/75 hover:border-signal/45 px-3 py-2.5 transition-colors min-w-0"
                >
                  <div className="w-8 h-8 rounded-[2px] border border-status-pending/30 bg-status-pending-bg text-status-pending flex items-center justify-center shrink-0 mt-0.5">
                    <Icon size={15} />
                  </div>

                  <div className="min-w-0 flex-1">
                    <p
                      className="font-display text-xs sm:text-sm font-medium text-ink truncate"
                      title={att.file_name}
                    >
                      {att.file_name}
                    </p>

                    <div className="flex items-center gap-1.5 flex-wrap mt-1">
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] font-display text-[11px] font-medium bg-status-pending-bg text-status-pending border border-status-pending/30">
                        <Star size={10} fill="currentColor" />
                        <span>Starred</span>
                      </span>

                      {onOpenTask ? (
                        <button
                          type="button"
                          onClick={() => onOpenTask(att.task_id)}
                          title={`Open source task: ${att.task_title}`}
                          className="inline-flex items-center gap-0.5 max-w-full px-1.5 py-0.5 rounded-[2px] border border-hairline bg-surface hover:border-signal/50 hover:text-signal font-display text-[11px] text-slate transition-colors"
                        >
                          <span className="truncate max-w-[160px] sm:max-w-[200px]">
                            from: {att.task_title}
                          </span>
                          <ArrowUpRight size={11} className="shrink-0" />
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 max-w-full px-1.5 py-0.5 rounded-[2px] border border-hairline bg-surface font-display text-[11px] text-slate">
                          <span className="truncate max-w-[160px] sm:max-w-[200px]">
                            from: {att.task_title}
                          </span>
                        </span>
                      )}
                    </div>

                    <p className="font-serif text-[11px] text-slate truncate mt-1">
                      <span className="font-display tabular-nums">
                        {formatSize(att.size_bytes)}
                      </span>
                      {att.uploader_name && <> · {att.uploader_name}</>}
                      {dateLabel && (
                        <>
                          {' · '}
                          <span title={formatFullDate(displayDateIso)}>
                            {dateLabel}
                          </span>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="shrink-0 flex items-center gap-1">
                    <button
                      type="button"
                      title={`Download ${att.file_name}`}
                      aria-label={`Download ${att.file_name}`}
                      onClick={() => handleDownloadStarred(att)}
                      disabled={downloading}
                      className="p-1.5 rounded-[2px] text-slate hover:text-signal hover:bg-surface transition-colors"
                    >
                      {downloading ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Download size={14} />
                      )}
                    </button>

                    {canManage && (
                      <button
                        type="button"
                        title="Remove highlight from project description (keeps file on task)"
                        aria-label="Unstar file"
                        onClick={() => handleUnstar(att)}
                        disabled={unstarring}
                        className="p-1.5 rounded-[2px] text-status-pending hover:bg-status-pending-bg transition-colors"
                      >
                        <Star size={14} fill="currentColor" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {totalCount > COLLAPSED_LIMIT && (
            <div className="mt-2.5 flex justify-start">
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="btn btn-ghost btn-xs text-signal hover:text-ink"
              >
                {expanded ? (
                  <>
                    <ChevronUp size={13} />
                    <span>Show fewer</span>
                  </>
                ) : (
                  <>
                    <ChevronDown size={13} />
                    <span>Show all {totalCount} files</span>
                  </>
                )}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
