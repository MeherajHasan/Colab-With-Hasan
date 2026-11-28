'use client';

import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  Edit3,
  Trash2,
  RotateCcw,
  UserCheck,
  Loader2,
  Send,
  Check,
  Reply,
  CornerDownRight,
  Link2,
  Unlink2,
  Sparkles,
} from 'lucide-react';
import {
  ConfirmDialog,
  CollaboratorBadge,
  FormattedText,
  RichTextarea,
  FloatingInput,
  BorderTrace,
  VoiceDictationBar,
  VoiceMicButton,
} from '@/components/ui';
import { useVoiceDictation } from '@/hooks/useVoiceDictation';
import { mergeDictatedText } from '@/lib/ai/transcribe-utils';
import { LumiAvatar } from '@/components/ai/LumiAvatar';
import { CatchUpModal } from '@/components/ai/CatchUpModal';
import {
  toggleTaskStatus,
  editTask,
  toggleTaskSequential,
  updateTaskAssignees,
  deleteTask,
  resetTaskProgress,
  addComment,
  editComment,
  deleteComment,
} from '@/app/actions/tasks';
import { TaskAttachments } from '@/components/tasks/TaskAttachments';
import { DueDateEditor } from '@/components/tasks/DueDateEditor';
import { createClient } from '@/lib/supabase/client';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import {
  getAssigneeIds,
  getAssigneeRecords,
  getCompletionSummary,
  isSharedTask,
  isUserAssigned,
} from '@/lib/task-assignees';
import { useRouter } from 'next/navigation';
import type { Profile, Task, Comment, StarredTaskAttachment } from '@/lib/types';

interface TaskDetailPanelProps {
  task: Task;
  subtasks: Task[];
  members: Profile[];
  currentUser: Profile;
  projectId: string;
  onClose: () => void;
  onUpdateTask?: (taskId: string, updates: Partial<Task>) => void;
  onToggleTask?: (
    taskId: string,
    newStatus: 'pending' | 'completed',
    options?: { targetUserId?: string; overrideAll?: boolean }
  ) => void;
  onToggleSequential?: (taskId: string, isSequential: boolean) => void;
  onAttachmentStarToggled?: (attachment: StarredTaskAttachment, starred: boolean) => void;
  isArchived?: boolean;
  aiEnabled?: boolean;
}

export function TaskDetailPanel({
  task,
  subtasks,
  members,
  currentUser,
  projectId,
  onClose,
  onUpdateTask,
  onToggleTask,
  onToggleSequential,
  onAttachmentStarToggled,
  isArchived = false,
  aiEnabled = true,
}: TaskDetailPanelProps) {
  const [currentTitle, setCurrentTitle] = useState(task.title);
  const [currentDesc, setCurrentDesc] = useState(task.description || '');
  const [comments, setComments] = useState<(Comment & { profile?: Profile })[]>([]);
  const [loadingComments, setLoadingComments] = useState(true);
  const [commentText, setCommentText] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editCommentText, setEditCommentText] = useState('');
  const [savingComment, setSavingComment] = useState(false);
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [submittingReply, setSubmittingReply] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [editTitle, setEditTitle] = useState(task.title);
  const [editDesc, setEditDesc] = useState(task.description || '');
  const [savingEdit, setSavingEdit] = useState(false);
  const [showReassign, setShowReassign] = useState(false);
  const [draftAssigneeIds, setDraftAssigneeIds] = useState<string[]>(() => getAssigneeIds(task));
  const [savingAssignees, setSavingAssignees] = useState(false);
  const [assigneeError, setAssigneeError] = useState<string | null>(null);
  const [togglingMemberId, setTogglingMemberId] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showTaskSummary, setShowTaskSummary] = useState(false);
  const router = useRouter();

  const commentInputRef = useRef<HTMLTextAreaElement | null>(null);
  const commentTextRef = useRef(commentText);
  const commentCursorRef = useRef<{ start: number; end: number } | null>(null);

  useEffect(() => {
    commentTextRef.current = commentText;
  }, [commentText]);

  useEffect(() => {
    setCurrentTitle(task.title);
    setCurrentDesc(task.description || '');
    setEditTitle(task.title);
    setEditDesc(task.description || '');
  }, [task.id, task.title, task.description]);

  const isOwner = currentUser.is_owner;
  const assigneeRecords = getAssigneeRecords(task);
  const shared = isSharedTask(task);
  const summary = getCompletionSummary(task);
  const canCommentNow = !isArchived && (isOwner || isUserAssigned(task, currentUser.id));

  const captureCommentCursor = () => {
    const el = commentInputRef.current;
    if (el) {
      commentCursorRef.current = {
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
  };

  const commentVoice = useVoiceDictation({
    projectId,
    disabled: !aiEnabled || !canCommentNow || submittingComment,
    onTranscript: (dictated) => {
      const sel = commentCursorRef.current;
      commentCursorRef.current = null;
      const { nextValue, nextCursor } = mergeDictatedText(
        commentTextRef.current,
        dictated,
        sel?.start,
        sel?.end
      );
      setCommentText(nextValue);
      requestAnimationFrame(() => {
        const el = commentInputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
  });
  const isAssignee = isUserAssigned(task, currentUser.id);
  const isCreator = Boolean(task.created_by && task.created_by === currentUser.id);
  const canComment = isAssignee || isOwner;
  const canEdit = isOwner || isCreator;
  const canDelete = isOwner || isCreator;
  const assignee = members.find((m) => m.id === (assigneeRecords[0]?.user_id ?? task.assigned_to));

  // Fetch comments
  useEffect(() => {
    async function fetchComments() {
      const supabase = createClient();
      const { data } = await supabase
        .from('comments')
        .select('*')
        .eq('task_id', task.id)
        .order('created_at', { ascending: true });

      if (data) {
        // Attach profile info
        const enriched = data.map((c) => ({
          ...c,
          profile: members.find((m) => m.id === c.user_id) || (c.user_id === currentUser.id ? currentUser : undefined),
        }));
        setComments(enriched);
      }
      setLoadingComments(false);
    }
    fetchComments();
  }, [task.id, members, currentUser]);

  // Latest comment list, readable from the realtime callback without re-subscribing
  const commentsRef = useRef(comments);
  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  // Live comments: new, edited or deleted comments (from anyone) appear in this open panel
  // without reopening the task. Bursts are combined into one quick reload of the comments.
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const reload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        timer = null;
        const { data } = await supabase
          .from('comments')
          .select('*')
          .eq('task_id', task.id)
          .order('created_at', { ascending: true });
        if (data) {
          setComments(
            data.map((c) => ({
              ...c,
              profile: members.find((m) => m.id === c.user_id) || (c.user_id === currentUser.id ? currentUser : undefined),
            }))
          );
        }
      }, 300);
    };

    const channel = supabase
      .channel(`task-comments-${task.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'comments', filter: `task_id=eq.${task.id}` }, reload)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'comments', filter: `task_id=eq.${task.id}` }, reload)
      // Delete events can't be filtered by task, so only react if the comment is shown here
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'comments' }, (payload) => {
        const deletedId = (payload.old as { id?: string } | null)?.id;
        if (deletedId && commentsRef.current.some((c) => c.id === deletedId)) reload();
      })
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [task.id, members, currentUser]);

  async function handleAddComment() {
    if (!commentText.trim()) return;
    setSubmittingComment(true);

    const result = await addComment(task.id, commentText.trim());
    if (!result.error) {
      // Add optimistically
      setComments((prev) => [
        ...prev,
        {
          id: (result as any).comment?.id || crypto.randomUUID(),
          task_id: task.id,
          user_id: currentUser.id,
          body: commentText.trim(),
          parent_comment_id: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          profile: currentUser,
        },
      ]);
      setCommentText('');
    }
    setSubmittingComment(false);
  }

  async function handleAddReply(parentId: string) {
    if (!replyText.trim()) return;
    setSubmittingReply(true);

    const text = replyText.trim();
    const result = await addComment(task.id, text, parentId);
    if (!result.error) {
      setComments((prev) => [
        ...prev,
        {
          id: (result as any).comment?.id || crypto.randomUUID(),
          task_id: task.id,
          user_id: currentUser.id,
          body: text,
          parent_comment_id: parentId,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          profile: currentUser,
        },
      ]);
      setReplyText('');
      setReplyingToId(null);
    }
    setSubmittingReply(false);
  }

  async function handleSaveEdit() {
    if (!editTitle.trim()) return;
    const newTitle = editTitle.trim();
    const newDesc = editDesc.trim();
    setSavingEdit(true);

    // 1. Instant optimistic update inside panel
    setCurrentTitle(newTitle);
    setCurrentDesc(newDesc);
    setEditingTitle(false);

    // 2. Instant optimistic update in parent (updates task list + selectedTask)
    onUpdateTask?.(task.id, { title: newTitle, description: newDesc });

    // 3. Persist to server
    const result = await editTask(task.id, { title: newTitle, description: newDesc });
    setSavingEdit(false);

    if (result.error) {
      // Revert on error
      setCurrentTitle(task.title);
      setCurrentDesc(task.description || '');
      onUpdateTask?.(task.id, { title: task.title, description: task.description });
      console.error(result.error);
    }
    // No router.refresh(): editTask's revalidatePath already sends the fresh page.
  }

  async function handleSaveAssignees() {
    if (draftAssigneeIds.length === 0) {
      setAssigneeError('Select at least one collaborator.');
      return;
    }
    setSavingAssignees(true);
    setAssigneeError(null);

    const res = await updateTaskAssignees(task.id, draftAssigneeIds);
    setSavingAssignees(false);
    if (res?.error) {
      setAssigneeError(res.error);
      return;
    }

    setShowReassign(false);
    router.refresh();
  }

  async function handleMemberSignOffToggle(targetUserId: string, currentlyDone: boolean) {
    if (togglingMemberId) return;
    const nextStatus: 'pending' | 'completed' = currentlyDone ? 'pending' : 'completed';
    setTogglingMemberId(targetUserId);

    const opts = isOwner ? { targetUserId } : undefined;
    onToggleTask?.(task.id, nextStatus, opts);

    const res = await toggleTaskStatus(task.id, nextStatus, opts);
    setTogglingMemberId(null);
    if (res?.error) {
      onToggleTask?.(task.id, currentlyDone ? 'completed' : 'pending', opts);
      console.error(res.error);
    }
  }

  async function handleOverrideCompleteAll() {
    if (togglingMemberId) return;
    setTogglingMemberId('__all__');
    onToggleTask?.(task.id, 'completed', { overrideAll: true });
    const res = await toggleTaskStatus(task.id, 'completed', { overrideAll: true });
    setTogglingMemberId(null);
    if (res?.error) {
      router.refresh();
      console.error(res.error);
    }
  }

  async function handleDelete() {
    await deleteTask(task.id);
    onClose();
  }

  async function handleReset() {
    await resetTaskProgress(task.id);
    onClose();
  }

  async function handleSaveComment(commentId: string) {
    if (!editCommentText.trim()) return;
    setSavingComment(true);
    await editComment(commentId, editCommentText.trim());
    setComments((prev) =>
      prev.map((c) =>
        c.id === commentId
          ? {
              ...c,
              body: editCommentText.trim(),
              updated_at: new Date().toISOString(),
            }
          : c
      )
    );
    setEditingCommentId(null);
    setSavingComment(false);
  }

  async function handleDeleteComment(commentId: string) {
    await deleteComment(commentId);
    setComments((prev) => {
      const idsToRemove = new Set<string>([commentId]);
      let added = true;
      while (added) {
        added = false;
        for (const c of prev) {
          if (c.parent_comment_id && idsToRemove.has(c.parent_comment_id) && !idsToRemove.has(c.id)) {
            idsToRemove.add(c.id);
            added = true;
          }
        }
      }
      return prev.filter((c) => !idsToRemove.has(c.id));
    });
  }

  async function handleDeleteSubtask(subtaskId: string) {
    await deleteTask(subtaskId);
  }

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex justify-end">
        {/* Backdrop */}
        <motion.div
          className="absolute inset-0 bg-black/55 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={onClose}
        />

        {/* Panel — slide in from right */}
        <motion.div
          className="relative w-full max-w-lg bg-surface border-l border-hairline shadow-2xl flex flex-col h-full"
          initial={{ x: '100%' }}
          animate={{ x: 0 }}
          exit={{ x: '100%' }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 px-5 py-4 border-b border-hairline bg-paper/60">
            <div className="flex items-center gap-2 min-w-0">
              <span aria-hidden="true" className="w-1.5 h-1.5 bg-signal shrink-0" />
              <h2 className="font-display text-base font-semibold text-ink truncate">
                Task detail
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => setShowTaskSummary(true)}
                title="Summarize this task and its discussion with Lumi"
              >
                <LumiAvatar size="xs" />
                <span>Summarize</span>
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={onClose}
                aria-label="Close panel"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Scrollable content */}
          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {/* Title + Description */}
            <div>
              {editingTitle && canEdit ? (
                <div className="space-y-4">
                  <FloatingInput
                    type="text"
                    label="Task title"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="text-base font-semibold"
                    autoFocus
                  />
                  <RichTextarea
                    value={editDesc}
                    onChange={setEditDesc}
                    placeholder="Description (optional) — Use toolbar or markdown for formatting"
                    minRows={4}
                    disabled={savingEdit}
                    projectId={projectId}
                    enableVoice={aiEnabled && !isArchived}
                  />
                  <div className="flex gap-2">
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={handleSaveEdit}
                      disabled={savingEdit || !editTitle.trim()}
                    >
                      {savingEdit ? 'Saving…' : 'Save'}
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setEditTitle(currentTitle);
                        setEditDesc(currentDesc);
                        setEditingTitle(false);
                      }}
                      disabled={savingEdit}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="flex items-start gap-2">
                    <h3 className="text-lg font-semibold text-text-primary flex-1">
                      {currentTitle}
                    </h3>
                    {canEdit && (
                      <button
                        className="btn btn-icon btn-ghost flex-shrink-0"
                        title="Edit task"
                        onClick={() => {
                          setEditTitle(currentTitle);
                          setEditDesc(currentDesc);
                          setEditingTitle(true);
                        }}
                      >
                        <Edit3 size={14} />
                      </button>
                    )}
                  </div>
                  {currentDesc && (
                    <div className="mt-2.5">
                      <FormattedText content={currentDesc} />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Status + Assignee(s) info */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <span className="section-label">Status</span>
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`badge ${task.status === 'completed' ? 'badge-accepted' : 'badge-ongoing'}`}
                  >
                    {task.status === 'completed' ? 'Completed' : 'Pending'}
                  </span>
                  {shared && (
                    <span className="font-display tabular-nums text-xs text-slate">
                      {summary.completedCount}/{summary.totalCount} signed off
                    </span>
                  )}
                </div>
              </div>
              <div>
                <span className="section-label">
                  {shared ? `Assigned (${assigneeRecords.length})` : 'Assigned to'}
                </span>
                <div className="flex items-center gap-2">
                  {shared ? (
                    <div className="flex -space-x-1.5">
                      {assigneeRecords.slice(0, 5).map((rec) => {
                        const m = members.find((u) => u.id === rec.user_id);
                        if (!m) return null;
                        const done = Boolean(rec.completed_at) || task.status === 'completed';
                        return (
                          <CollaboratorBadge
                            key={rec.user_id}
                            name={m.display_name}
                            src={m.avatar_url}
                            size="sm"
                            className={`ring-2 ${done ? 'ring-status-published' : 'ring-surface'}`}
                          />
                        );
                      })}
                    </div>
                  ) : assignee ? (
                    <>
                      <CollaboratorBadge
                        name={assignee.display_name}
                        src={assignee.avatar_url}
                        size="sm"
                      />
                      <span className="font-display text-sm text-ink">
                        {assignee.display_name}
                      </span>
                    </>
                  ) : (
                    <span className="font-display text-sm text-status-pending">Unassigned</span>
                  )}
                </div>
              </div>
            </div>

            {/* Model B Individual Sign-Off Breakdown (shown for shared tasks with 2+ assignees) */}
            {shared && (
              <div className="rounded-[2px] border border-hairline bg-paper p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="section-label !mb-0">
                    Individual sign-off ({summary.completedCount}/{summary.totalCount})
                  </span>
                  {isOwner && !summary.isAllDone && (
                    <button
                      type="button"
                      onClick={handleOverrideCompleteAll}
                      disabled={togglingMemberId !== null}
                      className="btn btn-secondary btn-xs"
                    >
                      {togglingMemberId === '__all__' ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Check size={12} />
                      )}
                      <span>Complete all</span>
                    </button>
                  )}
                </div>
                <div className="space-y-1.5">
                  {assigneeRecords.map((rec) => {
                    const person = members.find((m) => m.id === rec.user_id);
                    const done = Boolean(rec.completed_at) || task.status === 'completed';
                    const canToggleThis = isOwner || rec.user_id === currentUser.id;
                    const busy = togglingMemberId === rec.user_id;
                    return (
                      <div
                        key={rec.user_id}
                        className="flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-[2px] border border-hairline bg-surface"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <button
                            type="button"
                            disabled={!canToggleThis || togglingMemberId !== null}
                            onClick={() => handleMemberSignOffToggle(rec.user_id, done)}
                            title={
                              canToggleThis
                                ? done
                                  ? 'Mark pending'
                                  : 'Mark done'
                                : 'Only this member or the Principal can toggle their sign-off'
                            }
                            className={`shrink-0 w-4 h-4 rounded-[2px] border flex items-center justify-center transition-colors ${
                              done
                                ? 'border-status-published bg-status-published text-paper'
                                : canToggleThis
                                  ? 'border-hairline bg-paper hover:border-signal'
                                  : 'border-hairline bg-paper opacity-50'
                            }`}
                          >
                            {busy ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : done ? (
                              <Check size={10} />
                            ) : null}
                          </button>
                          <CollaboratorBadge
                            name={person?.display_name || '?'}
                            src={person?.avatar_url}
                            size="sm"
                          />
                          <span className="font-display text-xs sm:text-sm text-ink truncate">
                            {person?.display_name || 'Former member'}
                            {rec.user_id === currentUser.id && (
                              <span className="ml-1 text-[11px] text-slate">(You)</span>
                            )}
                          </span>
                        </div>
                        <span
                          className={`badge text-[10px] shrink-0 ${
                            done ? 'badge-published' : 'badge-ongoing'
                          }`}
                        >
                          {done ? 'Done' : 'Pending'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <p className="font-serif text-[11px] text-slate">
                  This shared task is marked complete once every assigned collaborator signs off. Each member can upload files and delete only their own uploads.
                </p>
              </div>
            )}

            {/* Due date */}
            <div>
              <span className="section-label">Due date</span>
              <DueDateEditor
                key={`due-${task.id}`}
                taskId={task.id}
                dueDate={task.due_date ?? null}
                completed={task.status === 'completed'}
                canEdit={canEdit}
                onChange={(d) => onUpdateTask?.(task.id, { due_date: d })}
              />
            </div>

            {/* Sequential workflow setting */}
            <div className="p-3.5 rounded-[2px] bg-paper border border-hairline flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-[2px] border flex items-center justify-center shrink-0 ${
                    task.is_sequential
                      ? 'bg-signal-dim text-signal border-signal/35'
                      : 'bg-surface text-slate border-hairline'
                  }`}
                >
                  {task.is_sequential ? <Link2 size={16} /> : <Unlink2 size={16} />}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-display text-sm font-semibold text-ink">
                      {task.is_sequential ? 'Sequential task' : 'Independent task'}
                    </span>
                    <span
                      className={`badge text-[10px] ${
                        task.is_sequential ? 'badge-venue' : 'badge-ongoing'
                      }`}
                    >
                      {task.is_sequential ? 'Ordered' : 'Flexible'}
                    </span>
                  </div>
                  <p className="font-serif text-xs text-slate truncate mt-0.5">
                    {task.is_sequential
                      ? 'Locked until prior sequential tasks are completed.'
                      : 'Can be completed anytime independently of other tasks.'}
                  </p>
                </div>
              </div>
              {isOwner && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm shrink-0"
                  onClick={() => {
                    const nextVal = !task.is_sequential;
                    if (onToggleSequential) {
                      onToggleSequential(task.id, nextVal);
                    } else {
                      toggleTaskSequential(task.id, nextVal);
                      onUpdateTask?.(task.id, { is_sequential: nextVal });
                    }
                  }}
                >
                  {task.is_sequential ? (
                    <>
                      <Unlink2 size={13} />
                      <span>Make independent</span>
                    </>
                  ) : (
                    <>
                      <Link2 size={13} />
                      <span>Make sequential</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {/* Task actions */}
            {(isOwner || canDelete) && (
              <div className="flex flex-wrap gap-2">
                {isOwner && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setDraftAssigneeIds(getAssigneeIds(task));
                        setAssigneeError(null);
                        setShowReassign(true);
                      }}
                    >
                      <UserCheck size={14} />
                      <span>Manage assignees</span>
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setShowResetConfirm(true)}
                    >
                      <RotateCcw size={14} />
                      Reset Progress
                    </button>
                  </>
                )}
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() => setShowDeleteConfirm(true)}
                >
                  <Trash2 size={14} />
                  Delete Task
                </button>
              </div>
            )}

            {/* Subtasks */}
            {subtasks.length > 0 && (
              <div>
                <span className="section-label">Subtasks</span>
                <div className="space-y-1">
                  {subtasks
                    .sort((a, b) => a.order_index - b.order_index)
                    .map((st) => (
                      <div
                        key={st.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-[var(--radius)] bg-bg-primary group"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-4 h-4 rounded-[3px] border-2 flex items-center justify-center flex-shrink-0 ${
                              st.status === 'completed'
                                ? 'border-success bg-success'
                                : 'border-border'
                            }`}
                          >
                            {st.status === 'completed' && (
                              <Check size={10} className="text-white" />
                            )}
                          </span>
                          <span
                            className={`text-sm truncate ${
                              st.status === 'completed'
                                ? 'text-text-muted line-through'
                                : 'text-text-primary'
                            }`}
                          >
                            {st.title}
                          </span>
                        </div>
                        {(isOwner || (st.created_by && st.created_by === currentUser.id)) && (
                          <button
                            type="button"
                            title="Delete subtask"
                            onClick={() => handleDeleteSubtask(st.id)}
                            className="p-1 text-text-muted hover:text-danger rounded opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Attachments */}
            <TaskAttachments
              key={task.id}
              taskId={task.id}
              projectId={projectId}
              currentUserId={currentUser.id}
              isOwner={isOwner}
              canUpload={canComment}
              isArchived={isArchived}
              onStarToggled={onAttachmentStarToggled}
            />

            {/* Comments */}
            <div>
              <span className="section-label">
                Comments ({comments.length})
              </span>

              {loadingComments ? (
                <div className="text-center py-4 text-text-muted text-sm">
                  Loading comments…
                </div>
              ) : comments.length === 0 ? (
                <p className="text-sm text-text-muted py-2">
                  No comments yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {comments
                    .filter((c) => !c.parent_comment_id || !comments.some((p) => p.id === c.parent_comment_id))
                    .map((root) => (
                      <CommentItem
                        key={root.id}
                        comment={root}
                        allComments={comments}
                        currentUser={currentUser}
                        isOwner={isOwner}
                        canComment={canComment}
                        editingCommentId={editingCommentId}
                        setEditingCommentId={setEditingCommentId}
                        editCommentText={editCommentText}
                        setEditCommentText={setEditCommentText}
                        savingComment={savingComment}
                        handleSaveComment={handleSaveComment}
                        handleDeleteComment={handleDeleteComment}
                        replyingToId={replyingToId}
                        setReplyingToId={setReplyingToId}
                        replyText={replyText}
                        setReplyText={setReplyText}
                        submittingReply={submittingReply}
                        handleAddReply={handleAddReply}
                        projectId={projectId}
                        aiEnabled={aiEnabled && !isArchived}
                      />
                    ))}
                </div>
              )}

              {/* Comment input */}
              {canComment ? (
                <div className="mt-3 space-y-2">
                  {aiEnabled && !isArchived && (
                    <VoiceDictationBar
                      status={commentVoice.status}
                      language={commentVoice.language}
                      onLanguageChange={commentVoice.setLanguage}
                      elapsedSeconds={commentVoice.elapsedSeconds}
                      liveDraft={commentVoice.liveDraft}
                      levels={commentVoice.levels}
                      error={commentVoice.error}
                      onFinish={commentVoice.finishRecording}
                      onCancel={commentVoice.cancelRecording}
                      onDismissError={commentVoice.clearError}
                      onAfterCancel={() => commentInputRef.current?.focus()}
                      compact
                    />
                  )}
                  <div className="flex items-end gap-2">
                    <div className="outline-trace-box relative flex-1 min-w-0">
                      <textarea
                        ref={commentInputRef}
                        rows={2}
                        value={commentText}
                        onChange={(e) => {
                          setCommentText(e.target.value);
                          captureCommentCursor();
                        }}
                        onSelect={captureCommentCursor}
                        onKeyUp={captureCommentCursor}
                        onMouseUp={captureCommentCursor}
                        placeholder="Write a comment…"
                        className="text-sm w-full focus:!border-hairline focus:!shadow-[0_0_18px_-4px_var(--glow-outer)] focus-visible:!outline-none"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleAddComment();
                          }
                        }}
                      />
                      <BorderTrace />
                    </div>
                    {aiEnabled && !isArchived && (
                      <VoiceMicButton
                        size="sm"
                        status={commentVoice.status}
                        isStarting={commentVoice.isStarting}
                        disabled={submittingComment}
                        onStart={() => void commentVoice.startRecording()}
                        onFinish={commentVoice.finishRecording}
                        className="shrink-0"
                      />
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm shrink-0"
                      onClick={handleAddComment}
                      disabled={!commentText.trim() || submittingComment}
                    >
                      {submittingComment ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Send size={14} />
                      )}
                    </button>
                  </div>
                  <p className="mt-1.5 flex items-center gap-1.5 font-serif text-[11px] text-slate">
                    <Sparkles size={11} className="text-signal shrink-0" aria-hidden="true" />
                    <span>
                      Tip: Mention{' '}
                      <code className="font-display text-[11px] text-signal font-medium">@lumi</code>{' '}
                      to ask Lumi about this task and its attached files.
                    </span>
                  </p>
                </div>
              ) : (
                <div className="mt-3 p-3 rounded-[2px] bg-paper border border-hairline font-serif text-xs text-slate text-center leading-relaxed">
                  Only assigned collaborators and the project owner can check off, attach files, or comment on this task.
                </div>
              )}
            </div>
          </div>

          {/* Manage Assignees multi-select overlay (Owner only) */}
          {showReassign && (
            <div className="absolute inset-0 bg-surface/98 z-10 flex flex-col p-5">
              <div className="flex items-center justify-between mb-2">
                <div>
                  <h3 className="font-display text-lg font-semibold text-ink">
                    Manage assignees
                  </h3>
                  <p className="font-serif text-xs text-slate mt-0.5">
                    Select one collaborator for a solo task or multiple for a shared task (each signs off individually).
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  onClick={() => setShowReassign(false)}
                  aria-label="Close"
                >
                  <X size={16} />
                </button>
              </div>

              {assigneeError && (
                <div className="my-3 rounded-[2px] bg-status-danger-bg border border-status-danger/30 px-3 py-2 font-display text-xs text-status-danger">
                  {assigneeError}
                </div>
              )}

              <div className="flex-1 overflow-y-auto space-y-1.5 my-4">
                {members
                  .filter((m) => m.is_active)
                  .map((m) => {
                    const selected = draftAssigneeIds.includes(m.id);
                    const prevRecord = assigneeRecords.find((r) => r.user_id === m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setAssigneeError(null);
                          setDraftAssigneeIds((prev) =>
                            prev.includes(m.id)
                              ? prev.filter((id) => id !== m.id)
                              : [...prev, m.id]
                          );
                        }}
                        className={`w-full flex items-center gap-3 p-3 rounded-[2px] border transition-colors text-left cursor-pointer ${
                          selected
                            ? 'border-signal bg-signal-dim/40'
                            : 'border-hairline bg-paper hover:bg-glow-surface'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 rounded-[2px] border flex items-center justify-center shrink-0 ${
                            selected
                              ? 'border-signal bg-signal text-white'
                              : 'border-hairline bg-surface'
                          }`}
                        >
                          {selected && <Check size={11} />}
                        </span>
                        <CollaboratorBadge name={m.display_name} src={m.avatar_url} size="md" />
                        <div className="flex-1 min-w-0">
                          <p className="font-display text-sm font-medium text-ink truncate">
                            {m.display_name}
                            {m.is_owner && (
                              <span className="ml-1.5 badge badge-venue text-[10px]">Principal</span>
                            )}
                          </p>
                          <p className="font-display text-xs text-slate truncate">{m.email}</p>
                        </div>
                        {prevRecord?.completed_at && (
                          <span className="badge badge-published text-[10px] shrink-0">
                            Signed off
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>

              <div className="pt-3 border-t border-hairline flex items-center justify-between gap-2">
                <span className="font-display tabular-nums text-xs text-slate">
                  {draftAssigneeIds.length} selected
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setShowReassign(false)}
                    disabled={savingAssignees}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleSaveAssignees}
                    disabled={savingAssignees || draftAssigneeIds.length === 0}
                  >
                    {savingAssignees ? (
                      <>
                        <Loader2 size={14} className="animate-spin" />
                        <span>Saving…</span>
                      </>
                    ) : (
                      'Save assignees'
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
        </motion.div>

        {/* Confirm dialogs */}
        <ConfirmDialog
          open={showDeleteConfirm}
          onClose={() => setShowDeleteConfirm(false)}
          onConfirm={handleDelete}
          title="Delete this task?"
          description="This will permanently delete the task, all its subtasks, and comments."
          confirmLabel="Delete"
          variant="danger"
        />

        <ConfirmDialog
          open={showResetConfirm}
          onClose={() => setShowResetConfirm(false)}
          onConfirm={handleReset}
          title="Reset task progress?"
          description="This will uncheck this task and all its subtasks. Sequential tasks downstream will also be re-locked."
          confirmLabel="Reset"
          variant="warning"
        />

        <CatchUpModal
          open={showTaskSummary}
          onClose={() => setShowTaskSummary(false)}
          projectId={projectId}
          taskId={task.id}
          taskTitle={currentTitle}
        />
      </div>
    </AnimatePresence>
  );
}

// ---- Threaded Comment Item Component ----

interface CommentItemProps {
  comment: Comment & { profile?: Profile };
  allComments: (Comment & { profile?: Profile })[];
  currentUser: Profile;
  isOwner: boolean;
  canComment: boolean;
  depth?: number;
  editingCommentId: string | null;
  setEditingCommentId: (id: string | null) => void;
  editCommentText: string;
  setEditCommentText: (text: string) => void;
  savingComment: boolean;
  handleSaveComment: (id: string) => void;
  handleDeleteComment: (id: string) => void;
  replyingToId: string | null;
  setReplyingToId: (id: string | null) => void;
  replyText: string;
  setReplyText: (text: string) => void;
  submittingReply: boolean;
  handleAddReply: (parentId: string) => void;
  projectId: string;
  aiEnabled: boolean;
}

function CommentItem({
  comment,
  allComments,
  currentUser,
  isOwner,
  canComment,
  depth = 0,
  editingCommentId,
  setEditingCommentId,
  editCommentText,
  setEditCommentText,
  savingComment,
  handleSaveComment,
  handleDeleteComment,
  replyingToId,
  setReplyingToId,
  replyText,
  setReplyText,
  submittingReply,
  handleAddReply,
  projectId,
  aiEnabled,
}: CommentItemProps) {
  const isEditing = editingCommentId === comment.id;
  const isReplying = replyingToId === comment.id;
  const isAi = Boolean(comment.is_ai);
  const canModify = isOwner || comment.user_id === currentUser.id;

  // Direct replies to this comment
  const childReplies = allComments
    .filter((c) => c.parent_comment_id === comment.id)
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  return (
    <div
      className={`rounded-[var(--radius)] transition-colors ${
        isAi
          ? `border-l-2 border-l-signal/60 bg-signal-dim/20 ${depth === 0 ? 'p-3' : 'p-2.5'}`
          : depth === 0
            ? 'bg-bg-primary p-3'
            : 'bg-bg-elevated/40 p-2.5'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between mb-1.5">
        <div className="flex items-center gap-2 min-w-0">
          {isAi ? (
            <LumiAvatar size="sm" />
          ) : (
            <CollaboratorBadge
              name={comment.profile?.display_name || '?'}
              src={comment.profile?.avatar_url}
              size="sm"
            />
          )}
          <span className="text-sm font-medium text-text-primary truncate">
            {isAi ? 'Lumi' : comment.profile?.display_name || 'Unknown'}
          </span>
          {isAi && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-[2px] font-display text-[10px] font-semibold bg-signal-dim text-signal border border-signal/30 shrink-0">
              AI
            </span>
          )}
          <span className="text-xs text-text-muted flex-shrink-0">
            {new Date(comment.created_at).toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })}
            {!isAi && comment.updated_at && comment.updated_at !== comment.created_at && (
              <span className="ml-1 text-[10px] text-text-muted">(edited)</span>
            )}
          </span>
        </div>

        {/* Action icons */}
        <div className="flex items-center gap-1 flex-shrink-0">
          {canComment && (
            <button
              type="button"
              title="Reply to comment"
              onClick={() => {
                if (isReplying) {
                  setReplyingToId(null);
                  setReplyText('');
                } else {
                  setReplyingToId(comment.id);
                  setReplyText('');
                }
              }}
              className={`px-1.5 py-0.5 rounded text-xs flex items-center gap-1 transition-colors ${
                isReplying
                  ? 'text-accent bg-accent/15'
                  : 'text-text-muted hover:text-accent hover:bg-bg-elevated'
              }`}
            >
              <Reply size={12} />
              <span className="text-xs">Reply</span>
            </button>
          )}

          {canModify && (
            <>
              {!isAi && (
                <button
                  type="button"
                  title="Edit comment"
                  onClick={() => {
                    setEditingCommentId(comment.id);
                    setEditCommentText(comment.body);
                  }}
                  className="p-1 text-text-muted hover:text-text-primary rounded transition-colors"
                >
                  <Edit3 size={13} />
                </button>
              )}
              <button
                type="button"
                title="Delete comment"
                onClick={() => handleDeleteComment(comment.id)}
                className="p-1 text-text-muted hover:text-danger rounded transition-colors"
              >
                <Trash2 size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Body or Edit Box */}
      {isEditing && !isAi ? (
        <div className="pl-7 pt-1 space-y-2">
          <textarea
            rows={2}
            value={editCommentText}
            onChange={(e) => setEditCommentText(e.target.value)}
            className="text-sm w-full bg-bg-secondary p-2 rounded border border-border focus:outline-none focus:border-accent"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setEditingCommentId(null)}
              disabled={savingComment}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => handleSaveComment(comment.id)}
              disabled={!editCommentText.trim() || savingComment}
            >
              {savingComment ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      ) : (
        <div className="text-sm text-text-secondary pl-7">
          <FormattedText content={comment.body} />
        </div>
      )}

      {/* Inline Reply Box (mounted only while replying so voice resources clean up immediately on close) */}
      {isReplying && (
        <ReplyComposer
          replyTargetName={isAi ? 'Lumi' : comment.profile?.display_name || 'user'}
          projectId={projectId}
          aiEnabled={aiEnabled}
          replyText={replyText}
          setReplyText={setReplyText}
          submittingReply={submittingReply}
          onSubmit={() => handleAddReply(comment.id)}
          onCancel={() => {
            setReplyingToId(null);
            setReplyText('');
          }}
        />
      )}

      {/* Nested Replies (cap visual indentation at depth >= 2 while preserving nesting) */}
      {childReplies.length > 0 && (
        <div
          className={
            depth < 2
              ? 'mt-2.5 ml-3.5 pl-3 border-l-2 border-border/70 space-y-2.5'
              : 'mt-2.5 space-y-2.5'
          }
        >
          {childReplies.map((reply) => (
            <CommentItem
              key={reply.id}
              comment={reply}
              allComments={allComments}
              currentUser={currentUser}
              isOwner={isOwner}
              canComment={canComment}
              depth={depth + 1}
              editingCommentId={editingCommentId}
              setEditingCommentId={setEditingCommentId}
              editCommentText={editCommentText}
              setEditCommentText={setEditCommentText}
              savingComment={savingComment}
              handleSaveComment={handleSaveComment}
              handleDeleteComment={handleDeleteComment}
              replyingToId={replyingToId}
              setReplyingToId={setReplyingToId}
              replyText={replyText}
              setReplyText={setReplyText}
              submittingReply={submittingReply}
              handleAddReply={handleAddReply}
              projectId={projectId}
              aiEnabled={aiEnabled}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface ReplyComposerProps {
  replyTargetName: string;
  projectId: string;
  aiEnabled: boolean;
  replyText: string;
  setReplyText: (text: string) => void;
  submittingReply: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

function ReplyComposer({
  replyTargetName,
  projectId,
  aiEnabled,
  replyText,
  setReplyText,
  submittingReply,
  onSubmit,
  onCancel,
}: ReplyComposerProps) {
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const replyTextRef = useRef(replyText);
  const replyCursorRef = useRef<{ start: number; end: number } | null>(null);

  useEffect(() => {
    replyTextRef.current = replyText;
  }, [replyText]);

  const captureReplyCursor = () => {
    const el = replyInputRef.current;
    if (el) {
      replyCursorRef.current = {
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
  };

  const replyVoice = useVoiceDictation({
    projectId,
    disabled: !aiEnabled || submittingReply,
    onTranscript: (dictated) => {
      const sel = replyCursorRef.current;
      replyCursorRef.current = null;
      const { nextValue, nextCursor } = mergeDictatedText(
        replyTextRef.current,
        dictated,
        sel?.start,
        sel?.end
      );
      setReplyText(nextValue);
      requestAnimationFrame(() => {
        const el = replyInputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
  });

  return (
    <div className="mt-2.5 ml-4 sm:ml-7 p-2.5 rounded bg-bg-secondary border border-border/80 space-y-2 animate-in fade-in-50 duration-150">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs text-text-muted min-w-0">
          <CornerDownRight size={12} className="text-accent shrink-0" />
          <span className="truncate">
            Replying to{' '}
            <span className="font-medium text-text-primary">
              @{replyTargetName}
            </span>
          </span>
        </div>
        {aiEnabled && (
          <VoiceMicButton
            size="xs"
            status={replyVoice.status}
            isStarting={replyVoice.isStarting}
            disabled={submittingReply}
            onStart={() => void replyVoice.startRecording()}
            onFinish={replyVoice.finishRecording}
          />
        )}
      </div>
      {aiEnabled && (
        <VoiceDictationBar
          status={replyVoice.status}
          language={replyVoice.language}
          onLanguageChange={replyVoice.setLanguage}
          elapsedSeconds={replyVoice.elapsedSeconds}
          liveDraft={replyVoice.liveDraft}
          levels={replyVoice.levels}
          error={replyVoice.error}
          onFinish={replyVoice.finishRecording}
          onCancel={replyVoice.cancelRecording}
          onDismissError={replyVoice.clearError}
          onAfterCancel={() => replyInputRef.current?.focus()}
          compact
        />
      )}
      <textarea
        ref={replyInputRef}
        rows={2}
        value={replyText}
        onChange={(e) => {
          setReplyText(e.target.value);
          captureReplyCursor();
        }}
        onSelect={captureReplyCursor}
        onKeyUp={captureReplyCursor}
        onMouseUp={captureReplyCursor}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onSubmit();
          }
        }}
        placeholder="Write a reply… (Enter to send, Shift+Enter for new line)"
        className="w-full text-xs p-2 rounded bg-bg-primary border border-border text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent resize-none"
        autoFocus
      />
      <div className="flex justify-end gap-2">
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={onCancel}
          disabled={submittingReply}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary btn-xs"
          onClick={onSubmit}
          disabled={!replyText.trim() || submittingReply}
        >
          {submittingReply ? 'Replying…' : 'Reply'}
        </button>
      </div>
    </div>
  );
}

