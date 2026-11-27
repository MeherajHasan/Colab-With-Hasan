'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Paperclip,
  FileText,
  FileImage,
  FileArchive,
  FileSpreadsheet,
  File as FileIcon,
  Download,
  Trash2,
  Loader2,
  Upload,
  X,
  Star,
  Lock,
} from 'lucide-react';
import {
  createAttachmentUpload,
  saveAttachment,
  listAttachments,
  getAttachmentDownloadUrl,
  deleteAttachment,
  toggleAttachmentStar,
} from '@/app/actions/attachments';
import { createClient } from '@/lib/supabase/client';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import type { StarredTaskAttachment } from '@/lib/types';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 20;
const BUCKET = 'task-attachments';

const SHORT_DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
});

const FULL_DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

type ListResult = Awaited<ReturnType<typeof listAttachments>>;
type Attachment = Extract<ListResult, { attachments: unknown }>['attachments'][number];

interface TaskAttachmentsProps {
  taskId: string;
  projectId: string;
  currentUserId: string;
  isOwner: boolean;
  canUpload: boolean;
  isArchived?: boolean;
  onStarToggled?: (attachment: StarredTaskAttachment, starred: boolean) => void;
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortDate(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return SHORT_DATE_FMT.format(date);
}

function formatFullDate(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return FULL_DATE_FMT.format(date);
}

function iconFor(name: string, mime: string | null) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (mime?.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return FileImage;
  if (['zip', 'rar', '7z', 'gz', 'tar', 'tgz'].includes(ext)) return FileArchive;
  if (['csv', 'tsv', 'xls', 'xlsx', 'json', 'parquet'].includes(ext)) return FileSpreadsheet;
  if (mime === 'application/pdf' || ['pdf', 'doc', 'docx', 'txt', 'md', 'tex', 'rtf'].includes(ext)) return FileText;
  return FileIcon;
}

export function TaskAttachments({
  taskId,
  currentUserId,
  isOwner,
  canUpload,
  isArchived = false,
  onStarToggled,
}: TaskAttachmentsProps) {
  const effectiveCanUpload = canUpload && !isArchived;
  const canStar = isOwner && !isArchived;

  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploadingName, setUploadingName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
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

  const attachmentsRef = useRef(attachments);
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  const load = useCallback(async () => {
    const res = await listAttachments(taskId);
    if ('error' in res) setError(res.error);
    else setAttachments(res.attachments);
    setLoading(false);
  }, [taskId]);

  // Initial load (the panel remounts this component per task via `key`, which resets state)
  useEffect(() => {
    let cancelled = false;
    listAttachments(taskId).then((res) => {
      if (cancelled) return;
      if ('error' in res) setError(res.error);
      else setAttachments(res.attachments);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [taskId]);

  // Live updates: files added/removed by others appear without reopening the task
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const reload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        load();
      }, 300);
    };
    const channel = supabase
      .channel(`task-attachments-${taskId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'task_attachments', filter: `task_id=eq.${taskId}` }, reload)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'task_attachments', filter: `task_id=eq.${taskId}` }, reload)
      // Delete events can't be filtered, so only react if the file is shown here
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'task_attachments' }, (payload) => {
        const deletedId = (payload.old as { id?: string } | null)?.id;
        if (deletedId && attachmentsRef.current.some((a) => a.id === deletedId)) reload();
      })
      .subscribe();
    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [taskId, load]);

  async function uploadOne(file: File): Promise<string | null> {
    if (file.size === 0) return `"${file.name}" is empty.`;
    if (file.size > MAX_FILE_BYTES) return `"${file.name}" is larger than 10 MB.`;
    if (file.name.length > 255) return 'File name is too long (max 255 characters).';

    const mimeType = file.type || null;
    const start = await createAttachmentUpload({ taskId, fileName: file.name, size: file.size, mimeType });
    if ('error' in start) return start.error;

    const { error: uploadError } = await createClient()
      .storage.from(BUCKET)
      .uploadToSignedUrl(start.path, start.token, file, { contentType: file.type || 'application/octet-stream' });
    if (uploadError) {
      const msg = uploadError.message || '';
      if (/size|too large|exceed/i.test(msg)) return `"${file.name}" is larger than 10 MB.`;
      return `Upload of "${file.name}" failed. Please try again.`;
    }

    const saved = await saveAttachment({ taskId, path: start.path, fileName: file.name, size: file.size, mimeType });
    if ('error' in saved) return saved.error;

    setAttachments((prev) =>
      prev.some((a) => a.id === saved.attachment.id) ? prev : [saved.attachment, ...prev]
    );
    return null;
  }

  async function handleFiles(list: FileList | File[] | null) {
    const files = Array.from(list ?? []);
    if (inputRef.current) inputRef.current.value = '';
    if (!effectiveCanUpload || files.length === 0 || uploadingName) return;
    setError(null);

    const room = MAX_ATTACHMENTS - attachmentsRef.current.length;
    if (room <= 0) {
      setError(`A task can have at most ${MAX_ATTACHMENTS} attachments.`);
      return;
    }
    const errors: string[] = [];
    if (files.length > room) errors.push(`Only ${room} more file${room === 1 ? '' : 's'} can be attached.`);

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
    if (errors.length) setError(errors.join(' '));
  }

  async function handleDownload(id: string, fileName: string) {
    const key = `dl-${id}`;
    addBusyKey(key);
    setError(null);
    try {
      const res = await getAttachmentDownloadUrl(id);
      if ('error' in res) {
        setError(res.error);
        return;
      }
      const link = document.createElement('a');
      link.href = res.url;
      link.download = fileName;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch {
      setError(`Could not download "${fileName}". Please try again.`);
    } finally {
      removeBusyKey(key);
    }
  }

  async function handleToggleStar(att: Attachment) {
    const key = `star-${att.id}`;
    if (!canStar || busyKeys.has(key)) return;
    const nextStarred = !att.is_starred;
    const prevStarred = Boolean(att.is_starred);
    const prevStarredAt = att.starred_at ?? null;
    const prevStarredBy = att.starred_by ?? null;

    addBusyKey(key);
    setError(null);

    // Immediate optimistic state update
    setAttachments((prev) =>
      prev.map((item) =>
        item.id === att.id
          ? {
              ...item,
              is_starred: nextStarred,
              starred_at: nextStarred ? new Date().toISOString() : null,
              starred_by: nextStarred ? currentUserId : null,
            }
          : item
      )
    );

    const revert = () => {
      setAttachments((prev) =>
        prev.map((item) =>
          item.id === att.id
            ? {
                ...item,
                is_starred: prevStarred,
                starred_at: prevStarredAt,
                starred_by: prevStarredBy,
              }
            : item
        )
      );
    };

    try {
      const res = await toggleAttachmentStar(att.id, nextStarred);
      if ('error' in res) {
        revert();
        setError(res.error);
        return;
      }

      setAttachments((prev) =>
        prev.map((item) =>
          item.id === att.id
            ? {
                ...item,
                is_starred: res.attachment.is_starred,
                starred_at: res.attachment.starred_at,
                starred_by: res.attachment.starred_by,
              }
            : item
        )
      );
      onStarToggled?.(res.attachment, nextStarred);
    } catch {
      revert();
      setError('Could not update star status. Please try again.');
    } finally {
      removeBusyKey(key);
    }
  }

  async function handleDelete(id: string) {
    if (isArchived) return;
    const key = `del-${id}`;
    addBusyKey(key);
    setError(null);
    try {
      const res = await deleteAttachment(id);
      if ('error' in res) setError(res.error);
      else setAttachments((prev) => prev.filter((a) => a.id !== id));
    } catch {
      setError('Could not delete attachment. Please try again.');
    } finally {
      removeBusyKey(key);
      setConfirmDeleteId(null);
    }
  }

  const atLimit = attachments.length >= MAX_ATTACHMENTS;

  return (
    <div
      onDragOver={(e) => {
        if (!effectiveCanUpload || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!effectiveCanUpload) return;
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!effectiveCanUpload || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(false);
        handleFiles(e.dataTransfer.files);
      }}
      className={`rounded-[2px] transition-colors ${dragOver ? 'ring-1 ring-signal bg-signal-dim/40' : ''}`}
    >
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <span className="section-label !mb-0">Attachments ({attachments.length})</span>
        {effectiveCanUpload && (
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
              title={atLimit ? `Maximum ${MAX_ATTACHMENTS} files per task` : 'Attach file (max 10 MB)'}
            >
              {uploadingName ? <Loader2 size={13} className="animate-spin" /> : <Paperclip size={13} />}
              <span>Attach file</span>
            </button>
          </>
        )}
      </div>

      {uploadingName && (
        <div className="flex items-center gap-2 px-3 py-2 mb-2 rounded-[2px] bg-paper border border-hairline font-display text-xs text-slate">
          <Loader2 size={13} className="animate-spin text-signal shrink-0" />
          <span className="truncate">Uploading {uploadingName}…</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 px-3 py-2 mb-2 rounded-[2px] border border-status-danger/35 bg-status-danger-bg font-display text-xs text-status-danger"
        >
          <span className="flex-1">{error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setError(null)} className="shrink-0 hover:opacity-80">
            <X size={13} />
          </button>
        </div>
      )}

      {loading ? (
        <div className="text-center py-3 font-display text-slate text-xs">Loading attachments…</div>
      ) : attachments.length === 0 ? (
        effectiveCanUpload ? (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={Boolean(uploadingName)}
            className="w-full flex flex-col items-center gap-1.5 py-5 rounded-[2px] border border-dashed border-hairline text-slate hover:border-signal hover:text-ink hover:bg-glow-surface transition-all"
          >
            <Upload size={17} />
            <span className="font-display text-xs">Drop files here or click to attach (max 10 MB each)</span>
          </button>
        ) : (
          <p className="font-serif text-sm text-slate py-1">No attachments.</p>
        )
      ) : (
        <ul className="space-y-1.5">
          {attachments.map((a) => {
            const Icon = iconFor(a.file_name, a.mime_type);
            const isStarred = Boolean(a.is_starred);
            const canDelete = !isArchived && (isOwner || (a.uploaded_by === currentUserId && !isStarred));
            const isProtectedByStar = !isArchived && !isOwner && a.uploaded_by === currentUserId && isStarred;
            const confirming = confirmDeleteId === a.id;
            const downloading = busyKeys.has(`dl-${a.id}`);
            const deleting = busyKeys.has(`del-${a.id}`);
            const starring = busyKeys.has(`star-${a.id}`);
            const dateLabel = formatShortDate(a.created_at);
            return (
              <li
                key={a.id}
                className="flex items-center gap-3 px-3 py-2 rounded-[2px] bg-paper border border-hairline"
              >
                <div
                  className={`w-8 h-8 rounded-[2px] border flex items-center justify-center shrink-0 ${
                    isStarred
                      ? 'border-status-pending/30 bg-status-pending-bg text-status-pending'
                      : 'border-hairline bg-surface text-signal'
                  }`}
                >
                  <Icon size={15} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-display text-sm text-ink truncate" title={a.file_name}>
                    {a.file_name}
                  </p>
                  <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                    {isStarred && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] font-display text-[11px] font-medium bg-status-pending-bg text-status-pending border border-status-pending/30 shrink-0">
                        <Star size={10} fill="currentColor" />
                        <span>Starred</span>
                      </span>
                    )}
                    <p className="font-display tabular-nums text-xs text-slate truncate min-w-0">
                      {formatSize(a.size_bytes)} · {a.uploader_name || 'Unknown'}
                      {dateLabel && (
                        <>
                          {' · '}
                          <span title={formatFullDate(a.created_at)}>{dateLabel}</span>
                        </>
                      )}
                    </p>
                  </div>
                </div>
                {confirming && canDelete ? (
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      className="btn btn-danger btn-xs"
                      onClick={() => handleDelete(a.id)}
                      disabled={deleting}
                    >
                      {deleting ? <Loader2 size={12} className="animate-spin" /> : 'Delete'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => setConfirmDeleteId(null)}
                      disabled={deleting}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-0.5 flex-shrink-0">
                    {canStar && (
                      <button
                        type="button"
                        title={
                          isStarred
                            ? 'Remove highlight from project description'
                            : 'Highlight in project description'
                        }
                        aria-label={
                          isStarred
                            ? `Remove highlight for ${a.file_name}`
                            : `Highlight ${a.file_name} in project description`
                        }
                        aria-pressed={isStarred}
                        onClick={() => handleToggleStar(a)}
                        disabled={starring || deleting}
                        className={`p-1.5 rounded-[2px] transition-colors ${
                          isStarred
                            ? 'text-status-pending hover:bg-status-pending-bg'
                            : 'text-slate hover:text-status-pending hover:bg-surface'
                        }`}
                      >
                        {starring ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Star size={14} fill={isStarred ? 'currentColor' : 'none'} />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      title="Download"
                      aria-label={`Download ${a.file_name}`}
                      onClick={() => handleDownload(a.id, a.file_name)}
                      disabled={downloading}
                      className="p-1.5 text-slate hover:text-signal rounded-[2px] transition-colors"
                    >
                      {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        title="Delete"
                        aria-label={`Delete ${a.file_name}`}
                        onClick={() => setConfirmDeleteId(a.id)}
                        disabled={deleting}
                        className="p-1.5 text-slate hover:text-status-danger rounded-[2px] transition-colors"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                    {isProtectedByStar && (
                      <span
                        tabIndex={0}
                        title="Starred in project description by Principal — protected from deletion"
                        aria-label="Starred in project description by Principal — protected from deletion"
                        className="p-1.5 rounded-[2px] text-slate/75 inline-flex items-center justify-center"
                      >
                        <Lock size={13} />
                      </span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
