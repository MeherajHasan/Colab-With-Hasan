'use client';

import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Check,
  Lock,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Trash2,
  GripVertical,
  Link2,
  Unlink2,
} from 'lucide-react';
import { toggleTaskStatus, deleteTask } from '@/app/actions/tasks';
import { ConfirmDialog } from '@/components/ui';
import { DueDateBadge } from './DueDateBadge';
import type { Profile, Task } from '@/lib/types';

interface TaskRowProps {
  task: Task;
  subtasks: Task[];
  siblings: Task[];
  currentUser: Profile;
  commentCount: number;
  onClick: () => void;
  projectOwner: string;
  isSubtask?: boolean;
  onToggleTask?: (taskId: string, newStatus: 'pending' | 'completed') => void;
  onToggleSequential?: (taskId: string, isSequential: boolean) => void;
  onDragStart?: (e: React.DragEvent, task: Task) => void;
  onDragOver?: (e: React.DragEvent, task: Task) => void;
  onDragLeave?: (e: React.DragEvent, task: Task) => void;
  onDrop?: (e: React.DragEvent, task: Task) => void;
  onDragEnd?: (e: React.DragEvent) => void;
  isDragging?: boolean;
  dragOverIndicator?: 'top' | 'bottom' | null;
}

export function TaskRow({
  task,
  subtasks,
  siblings,
  currentUser,
  commentCount,
  onClick,
  projectOwner,
  isSubtask = false,
  onToggleTask,
  onToggleSequential,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  isDragging = false,
  dragOverIndicator = null,
}: TaskRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [optimisticStatus, setOptimisticStatus] = useState(task.status);
  const [showUncheckWarning, setShowUncheckWarning] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [toggling, setToggling] = useState(false);

  useEffect(() => {
    setOptimisticStatus(task.status);
  }, [task.status]);

  const isOwner = currentUser.is_owner;
  const isAssignee = task.assigned_to === currentUser.id;
  const isCreator = Boolean(task.created_by && task.created_by === currentUser.id);
  const canInteract = isAssignee || isOwner;
  const canDelete = isOwner || isCreator;

  // Compute lock state: locked if sequential and any prior sibling is still pending
  const isLocked =
    task.is_sequential &&
    siblings.some(
      (s) =>
        s.is_sequential &&
        s.order_index < task.order_index &&
        s.status === 'pending'
    );

  const isCompleted = optimisticStatus === 'completed';

  // Find how many downstream tasks would be affected by unchecking
  const downstreamCount = task.is_sequential
    ? siblings.filter(
        (s) =>
          s.is_sequential &&
          s.order_index > task.order_index &&
          s.status === 'completed'
      ).length
    : 0;

  async function handleToggle() {
    if (isLocked || !canInteract || toggling) return;

    // If unchecking a sequential task with downstream completed tasks, warn first
    if (isCompleted && downstreamCount > 0) {
      setShowUncheckWarning(true);
      return;
    }

    await performToggle();
  }

  async function performToggle() {
    setToggling(true);
    const newStatus = isCompleted ? 'pending' : 'completed';

    // 1. Instant optimistic update across UI
    setOptimisticStatus(newStatus);
    onToggleTask?.(task.id, newStatus);
    setShowUncheckWarning(false);

    // 2. Persist to server
    const result = await toggleTaskStatus(task.id, newStatus);

    if (result.error) {
      // Roll back on error
      setOptimisticStatus(task.status);
      onToggleTask?.(task.id, task.status);
      console.error(result.error);
    }
    // No router.refresh(): toggleTaskStatus's revalidatePath already sends the fresh page.

    setToggling(false);
  }

  // Find previous task title for lock tooltip
  const previousTask = task.is_sequential
    ? siblings
        .filter(
          (s) =>
            s.is_sequential &&
            s.order_index < task.order_index &&
            s.status === 'pending'
        )
        .sort((a, b) => b.order_index - a.order_index)[0]
    : null;

  return (
    <>
      <div
        draggable={isOwner && !isSubtask}
        onDragStart={(e) => onDragStart?.(e, task)}
        onDragOver={(e) => onDragOver?.(e, task)}
        onDragLeave={(e) => onDragLeave?.(e, task)}
        onDrop={(e) => onDrop?.(e, task)}
        onDragEnd={onDragEnd}
        className={`group relative flex items-center gap-2.5 px-3 py-2.5 rounded-[2px] border border-transparent transition-all ${
          isDragging
            ? 'opacity-30 scale-[0.99] border-dashed border-signal/60 bg-signal-dim/40'
            : ''
        } ${
          isLocked
            ? 'opacity-65 border-l-2 border-l-status-pending/60'
            : 'hover:bg-glow-surface hover:border-hairline'
        } ${isSubtask ? 'ml-6 sm:ml-8' : ''}`}
      >
        {/* Drop target indicator lines */}
        {dragOverIndicator === 'top' && (
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-signal z-10 shadow-[0_0_8px_var(--glow-outer)] pointer-events-none" />
        )}
        {dragOverIndicator === 'bottom' && (
          <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-signal z-10 shadow-[0_0_8px_var(--glow-outer)] pointer-events-none" />
        )}

        {/* Drag handle (Owner only, top-level tasks) */}
        {isOwner && !isSubtask && (
          <div
            className="cursor-grab active:cursor-grabbing text-slate hover:text-ink p-0.5 -ml-1 transition-colors shrink-0"
            title="Drag to relocate or reorder task"
          >
            <GripVertical size={14} />
          </div>
        )}

        {/* Checkbox */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleToggle();
          }}
          disabled={isLocked || !canInteract || toggling}
          className={`shrink-0 w-5 h-5 rounded-[2px] border flex items-center justify-center transition-all ${
            isLocked
              ? 'border-hairline bg-paper cursor-not-allowed'
              : isCompleted
                ? 'border-status-published bg-status-published cursor-pointer'
                : canInteract
                  ? 'border-hairline bg-paper hover:border-signal cursor-pointer'
                  : 'border-hairline cursor-default'
          }`}
          title={
            isLocked
              ? `Complete "${previousTask?.title || 'the previous task'}" first`
              : !canInteract
                ? 'Only the assigned collaborator or project owner can check/uncheck this task'
                : undefined
          }
        >
          <AnimatePresence>
            {isLocked ? (
              <Lock size={10} className="text-slate" />
            ) : isCompleted ? (
              <motion.div
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0, opacity: 0 }}
                transition={{ duration: 0.14 }}
              >
                <Check size={12} className="text-paper" />
              </motion.div>
            ) : null}
          </AnimatePresence>
        </button>

        {/* Task content */}
        <div
          className="flex-1 min-w-0 cursor-pointer"
          onClick={onClick}
        >
          <span
            className={`font-display text-sm ${
              isCompleted
                ? 'text-slate line-through'
                : isLocked
                  ? 'text-slate'
                  : 'text-ink'
            }`}
          >
            {task.title}
          </span>

          {/* Owner badge if completed by Owner override */}
          {task.completed_by &&
            task.completed_by !== task.assigned_to &&
            task.completed_by === projectOwner && (
              <span className="ml-2 font-display text-[10px] text-slate bg-paper border border-hairline px-1.5 py-0.5 rounded-[2px]">
                by Principal
              </span>
            )}

          {/* Due date */}
          {task.due_date && (
            <span className="ml-2 inline-flex align-middle">
              <DueDateBadge dueDate={task.due_date} completed={isCompleted} compact />
            </span>
          )}
        </div>

        {/* Sequentiality toggle / badge */}
        {isOwner ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSequential?.(task.id, !task.is_sequential);
            }}
            title={
              task.is_sequential
                ? 'Sequential task (locked until prior tasks complete). Click to make non-sequential.'
                : 'Non-sequential task (independent). Click to make sequential.'
            }
            className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-[2px] font-display text-[11px] font-medium transition-all ${
              task.is_sequential
                ? 'bg-signal-dim text-signal hover:border-signal border border-signal/35'
                : 'text-slate hover:text-ink hover:bg-paper opacity-75 group-hover:opacity-100 border border-hairline'
            }`}
          >
            {task.is_sequential ? (
              <>
                <Link2 size={11} />
                <span className="hidden sm:inline">Sequential</span>
              </>
            ) : (
              <>
                <Unlink2 size={11} />
                <span className="hidden sm:inline">Independent</span>
              </>
            )}
          </button>
        ) : task.is_sequential ? (
          <span
            title="Sequential task: prior tasks must be completed first"
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-[2px] font-display text-[11px] font-medium bg-signal-dim text-signal border border-signal/30"
          >
            <Link2 size={11} />
            <span className="hidden sm:inline">Sequential</span>
          </span>
        ) : null}

        {/* Comment count */}
        {commentCount > 0 && (
          <button
            type="button"
            onClick={onClick}
            className="flex items-center gap-1 text-slate hover:text-signal transition-colors"
          >
            <MessageSquare size={14} />
            <span className="font-display tabular-nums text-xs">{commentCount}</span>
          </button>
        )}

        {/* Expand subtasks */}
        {subtasks.length > 0 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(!expanded);
            }}
            className="btn btn-icon btn-ghost p-1"
          >
            {expanded ? (
              <ChevronDown size={14} />
            ) : (
              <ChevronRight size={14} />
            )}
          </button>
        )}

        {/* Delete button (Owner or task creator) */}
        {canDelete && (
          <button
            type="button"
            title={isSubtask ? 'Delete subtask' : 'Delete task'}
            onClick={(e) => {
              e.stopPropagation();
              setShowDeleteConfirm(true);
            }}
            className="p-1 text-text-muted hover:text-danger rounded opacity-0 group-hover:opacity-100 transition-opacity"
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>

      {/* Subtasks */}
      <AnimatePresence>
        {expanded && subtasks.length > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            {subtasks
              .sort((a, b) => a.order_index - b.order_index)
              .map((st) => (
                <TaskRow
                  key={st.id}
                  task={st}
                  subtasks={[]}
                  siblings={subtasks}
                  currentUser={currentUser}
                  commentCount={0}
                  onClick={onClick}
                  projectOwner={projectOwner}
                  isSubtask
                  onToggleTask={onToggleTask}
                  onToggleSequential={onToggleSequential}
                />
              ))}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Uncheck warning dialog (FR17) */}
      <ConfirmDialog
        open={showUncheckWarning}
        onClose={() => setShowUncheckWarning(false)}
        onConfirm={performToggle}
        title="Uncheck this task?"
        description={`Unchecking "${task.title}" will also lock ${downstreamCount} task(s) after it — they'll revert to unchecked and disabled.`}
        confirmLabel="Uncheck and re-lock"
        variant="warning"
        loading={toggling}
      />

      {/* Delete task/subtask dialog */}
      <ConfirmDialog
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={async () => {
          setIsDeleting(true);
          await deleteTask(task.id);
          setShowDeleteConfirm(false);
          setIsDeleting(false);
        }}
        title={`Delete ${isSubtask ? 'subtask' : 'task'} "${task.title}"?`}
        description={
          isSubtask
            ? 'This will delete this subtask permanently.'
            : 'This will permanently delete this task and all its subtasks and comments.'
        }
        confirmLabel={isDeleting ? 'Deleting…' : 'Delete'}
        variant="danger"
        loading={isDeleting}
      />
    </>
  );
}
