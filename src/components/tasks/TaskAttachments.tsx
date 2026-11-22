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
} from 'lucide-react';
import {
  createAttachmentUpload,
  saveAttachment,
  listAttachments,
  getAttachmentDownloadUrl,
  deleteAttachment,
} from '@/app/actions/attachments';
import { createClient } from '@/lib/supabase/client';
import { isSupabaseConfigured } from '@/lib/supabase/config';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 20;
const BUCKET = 'task-attachments';

type ListResult = Awaited<ReturnType<typeof listAttachments>>;
type Attachment = Extract<ListResult, { attachments: unknown }>['attachments'][number];

interface TaskAttachmentsProps {
  taskId: string;
  projectId: string;
  currentUserId: string;
  isOwner: boolean;
  canUpload: boolean;
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function relativeTime(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function iconFor(name: string, mime: string | null) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (mime?.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return FileImage;
  if (['zip', 'rar', '7z', 'gz', 'tar', 'tgz'].includes(ext)) return FileArchive;
  if (['csv', 'tsv', 'xls', 'xlsx', 'json', 'parquet'].includes(ext)) return FileSpreadsheet;
  if (mime === 'application/pdf' || ['pdf', 'doc', 'docx', 'txt', 'md', 'tex', 'rtf'].includes(ext)) return FileText;
  return FileIcon;
}

export function TaskAttachments({ taskId, currentUserId, isOwner, canUpload }: TaskAttachmentsProps) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploadingName, setUploadingName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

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
    if (files.length === 0 || uploadingName) return;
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
    if (inputRef.current) inputRef.current.value = '';
  }

  async function handleDownload(id: string) {
    setBusyId(id);
    setError(null);
    const res = await getAttachmentDownloadUrl(id);
    setBusyId(null);
    if ('error' in res) {
      setError(res.error);
      return;
    }
    window.location.assign(res.url);
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    setError(null);
    const res = await deleteAttachment(id);
    setBusyId(null);
    setConfirmDeleteId(null);
    if ('error' in res) setError(res.error);
    else setAttachments((prev) => prev.filter((a) => a.id !== id));
  }

  const atLimit = attachments.length >= MAX_ATTACHMENTS;

  return (
    <div
      onDragOver={(e) => {
        if (!canUpload) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!canUpload) return;
        e.preventDefault();
        setDragOver(false);
        handleFiles(e.dataTransfer.files);
      }}
      className={`rounded-[2px] transition-colors ${dragOver ? 'ring-1 ring-signal bg-signal-dim/40' : ''}`}
    >
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <span className="section-label !mb-0">Attachments ({attachments.length})</span>
        {canUpload && (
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
        canUpload ? (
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
            const canDelete = isOwner || a.uploaded_by === currentUserId;
            const confirming = confirmDeleteId === a.id;
            const busy = busyId === a.id;
            return (
              <li
                key={a.id}
                className="flex items-center gap-3 px-3 py-2 rounded-[2px] bg-paper border border-hairline"
              >
                <div className="w-8 h-8 rounded-[2px] border border-hairline bg-surface text-signal flex items-center justify-center shrink-0">
                  <Icon size={15} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-display text-sm text-ink truncate" title={a.file_name}>
                    {a.file_name}
                  </p>
                  <p className="font-display tabular-nums text-xs text-slate truncate">
                    {formatSize(a.size_bytes)} · {a.uploader_name || 'Unknown'} ·{' '}
                    <span title={new Date(a.created_at).toLocaleString()}>{relativeTime(a.created_at)}</span>
                  </p>
                </div>
                {confirming ? (
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => handleDelete(a.id)}
                      disabled={busy}
                    >
                      {busy ? <Loader2 size={13} className="animate-spin" /> : 'Delete'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setConfirmDeleteId(null)}
                      disabled={busy}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-0.5 flex-shrink-0">
                    <button
                      type="button"
                      title="Download"
                      aria-label={`Download ${a.file_name}`}
                      onClick={() => handleDownload(a.id)}
                      disabled={busy}
                      className="p-1.5 text-text-muted hover:text-accent rounded transition-colors"
                    >
                      {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        title="Delete"
                        aria-label={`Delete ${a.file_name}`}
                        onClick={() => setConfirmDeleteId(a.id)}
                        className="p-1.5 text-text-muted hover:text-danger rounded transition-colors"
                      >
                        <Trash2 size={14} />
                      </button>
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
