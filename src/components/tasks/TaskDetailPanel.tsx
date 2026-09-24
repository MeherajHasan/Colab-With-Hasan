'use client';

import { useState, useEffect } from 'react';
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
  Lock,
} from 'lucide-react';
import { ConfirmDialog, CollaboratorBadge, FormattedText, RichTextarea } from '@/components/ui';
import {
  toggleTaskStatus,
  editTask,
  reassignTask,
  deleteTask,
  resetTaskProgress,
  addComment,
  editComment,
  deleteComment,
} from '@/app/actions/tasks';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import type { Profile, Task, Comment } from '@/lib/types';

interface TaskDetailPanelProps {
  task: Task;
  subtasks: Task[];
  members: Profile[];
  currentUser: Profile;
  projectId: string;
  onClose: () => void;
  onUpdateTask?: (taskId: string, updates: Partial<Task>) => void;
}

export function TaskDetailPanel({
  task,
  subtasks,
  members,
  currentUser,
  projectId,
  onClose,
  onUpdateTask,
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
  const [editingTitle, setEditingTitle] = useState(false);
  const [editTitle, setEditTitle] = useState(task.title);
  const [editDesc, setEditDesc] = useState(task.description || '');
  const [savingEdit, setSavingEdit] = useState(false);
  const [showReassign, setShowReassign] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const router = useRouter();

  useEffect(() => {
    setCurrentTitle(task.title);
    setCurrentDesc(task.description || '');
    setEditTitle(task.title);
    setEditDesc(task.description || '');
  }, [task.id, task.title, task.description]);

  const isOwner = currentUser.is_owner;
  const isAssignee = task.assigned_to === currentUser.id;
  const canComment = isAssignee || isOwner;
  const assignee = members.find((m) => m.id === task.assigned_to);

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
          profile: members.find((m) => m.id === c.user_id),
        }));
        setComments(enriched);
      }
      setLoadingComments(false);
    }
    fetchComments();
  }, [task.id, members]);

  async function handleAddComment() {
    if (!commentText.trim()) return;
    setSubmittingComment(true);

    const result = await addComment(task.id, commentText.trim());
    if (!result.error) {
      // Add optimistically
      setComments((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          task_id: task.id,
          user_id: currentUser.id,
          body: commentText.trim(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          profile: currentUser,
        },
      ]);
      setCommentText('');
    }
    setSubmittingComment(false);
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
    } else {
      router.refresh();
    }
  }

  async function handleReassign(newUserId: string) {
    onUpdateTask?.(task.id, { assigned_to: newUserId });
    await reassignTask(task.id, newUserId);
    setShowReassign(false);
    router.refresh();
    onClose();
  }

  async function handleDelete() {
    await deleteTask(task.id);
    router.refresh();
    onClose();
  }

  async function handleReset() {
    await resetTaskProgress(task.id);
    router.refresh();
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
    setComments((prev) => prev.filter((c) => c.id !== commentId));
  }

  async function handleDeleteSubtask(subtaskId: string) {
    await deleteTask(subtaskId);
    router.refresh();
  }

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex justify-end">
        {/* Backdrop */}
        <motion.div
          className="absolute inset-0 bg-black/40 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={onClose}
        />

        {/* Panel — slide in from right */}
        <motion.div
          className="relative w-full max-w-lg bg-bg-secondary border-l border-border shadow-xl flex flex-col h-full"
          initial={{ x: '100%' }}
          animate={{ x: 0 }}
          exit={{ x: '100%' }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
        >
          {/* Header */}
          <div className="flex items-center justify-between p-5 border-b border-border">
            <h2 className="text-lg font-semibold text-text-primary truncate">
              Task Detail
            </h2>
            <button
              className="btn btn-icon btn-ghost"
              onClick={onClose}
              aria-label="Close panel"
            >
              <X size={18} />
            </button>
          </div>

          {/* Scrollable content */}
          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {/* Title + Description */}
            <div>
              {editingTitle && isOwner ? (
                <div className="space-y-3">
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="text-lg font-semibold"
                    autoFocus
                  />
                  <RichTextarea
                    value={editDesc}
                    onChange={setEditDesc}
                    placeholder="Description (optional) — Use toolbar or markdown for formatting"
                    minRows={4}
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
                    {isOwner && (
                      <button
                        className="btn btn-icon btn-ghost flex-shrink-0"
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

            {/* Status + Assignee info */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <span className="section-label">Status</span>
                <span
                  className={`badge ${task.status === 'completed' ? 'badge-accepted' : 'badge-ongoing'}`}
                >
                  {task.status === 'completed' ? 'Completed' : 'Pending'}
                </span>
              </div>
              <div>
                <span className="section-label">Assigned to</span>
                <div className="flex items-center gap-2">
                  {assignee ? (
                    <>
                      <CollaboratorBadge
                        name={assignee.display_name}
                        size="sm"
                      />
                      <span className="text-sm text-text-primary">
                        {assignee.display_name}
                      </span>
                    </>
                  ) : (
                    <span className="text-sm text-warning">Unassigned</span>
                  )}
                </div>
              </div>
            </div>

            {/* Owner actions */}
            {isOwner && (
              <div className="flex flex-wrap gap-2">
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowReassign(true)}
                >
                  <UserCheck size={14} />
                  Reassign
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowResetConfirm(true)}
                >
                  <RotateCcw size={14} />
                  Reset Progress
                </button>
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() => setShowDeleteConfirm(true)}
                >
                  <Trash2 size={14} />
                  Delete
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
                        {isOwner && (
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
                  {comments.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-[var(--radius)] bg-bg-primary p-3"
                    >
                      <div className="flex items-center justify-between mb-1">
                        <div className="flex items-center gap-2">
                          <CollaboratorBadge
                            name={c.profile?.display_name || '?'}
                            size="sm"
                          />
                          <span className="text-sm font-medium text-text-primary">
                            {c.profile?.display_name || 'Unknown'}
                          </span>
                          <span className="text-xs text-text-muted">
                            {new Date(c.created_at).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                            {c.updated_at && c.updated_at !== c.created_at && (
                              <span className="ml-1 text-[10px] text-text-muted">
                                (edited)
                              </span>
                            )}
                          </span>
                        </div>

                        {(isOwner || c.user_id === currentUser.id) && (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              title="Edit comment"
                              onClick={() => {
                                setEditingCommentId(c.id);
                                setEditCommentText(c.body);
                              }}
                              className="p-1 text-text-muted hover:text-text-primary rounded transition-colors"
                            >
                              <Edit3 size={13} />
                            </button>
                            <button
                              type="button"
                              title="Delete comment"
                              onClick={() => handleDeleteComment(c.id)}
                              className="p-1 text-text-muted hover:text-danger rounded transition-colors"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        )}
                      </div>

                      {editingCommentId === c.id ? (
                        <div className="pl-8 pt-1 space-y-2">
                          <textarea
                            rows={2}
                            value={editCommentText}
                            onChange={(e) => setEditCommentText(e.target.value)}
                            className="text-sm w-full"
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
                              onClick={() => handleSaveComment(c.id)}
                              disabled={!editCommentText.trim() || savingComment}
                            >
                              {savingComment ? 'Saving…' : 'Save'}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="text-sm text-text-secondary pl-8">
                          <FormattedText content={c.body} />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Comment input */}
              {canComment && (
                <div className="flex items-end gap-2 mt-3">
                  <textarea
                    rows={2}
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder="Write a comment…"
                    className="text-sm flex-1"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleAddComment();
                      }
                    }}
                  />
                  <button
                    className="btn btn-primary btn-sm flex-shrink-0"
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
              )}
            </div>
          </div>

          {/* Reassign dropdown */}
          {showReassign && (
            <div className="absolute inset-0 bg-bg-secondary/95 z-10 flex flex-col p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-text-primary">
                  Reassign Task
                </h3>
                <button
                  className="btn btn-icon btn-ghost"
                  onClick={() => setShowReassign(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <div className="space-y-2">
                {members
                  .filter((m) => m.is_active && m.id !== task.assigned_to)
                  .map((m) => (
                    <button
                      key={m.id}
                      className="w-full flex items-center gap-3 p-3 rounded-[var(--radius)] bg-bg-primary hover:bg-bg-elevated transition-colors text-left"
                      onClick={() => handleReassign(m.id)}
                    >
                      <CollaboratorBadge name={m.display_name} size="md" />
                      <div>
                        <p className="text-sm font-medium text-text-primary">
                          {m.display_name}
                        </p>
                        <p className="text-xs text-text-muted">{m.email}</p>
                      </div>
                    </button>
                  ))}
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
      </div>
    </AnimatePresence>
  );
}
