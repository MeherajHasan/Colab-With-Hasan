'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Check,
  Lock,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Trash2,
} from 'lucide-react';
import { toggleTaskStatus, deleteTask } from '@/app/actions/tasks';
import { ConfirmDialog } from '@/components/ui';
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
}: TaskRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [optimisticStatus, setOptimisticStatus] = useState(task.status);
  const [showUncheckWarning, setShowUncheckWarning] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [toggling, setToggling] = useState(false);
  const router = useRouter();

  useEffect(() => {
    setOptimisticStatus(task.status);
  }, [task.status]);

  const isOwner = currentUser.is_owner;
  const isAssignee = task.assigned_to === currentUser.id;
  const canInteract = isAssignee || isOwner;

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
    } else {
      router.refresh();
    }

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
        className={`group flex items-center gap-3 px-3 py-2 rounded-[var(--radius)] transition-colors ${
          isLocked
            ? 'opacity-50 border-l-2 border-warning/50'
            : 'hover:bg-bg-elevated/50'
        } ${isSubtask ? 'ml-8' : ''}`}
      >
        {/* Checkbox */}
        <button
          onClick={(e) => {
            e.stopPropagation();
            handleToggle();
          }}
          disabled={isLocked || !canInteract || toggling}
          className={`flex-shrink-0 w-5 h-5 rounded-[4px] border-2 flex items-center justify-center transition-all ${
            isLocked
              ? 'border-border bg-bg-elevated cursor-not-allowed'
              : isCompleted
                ? 'border-success bg-success cursor-pointer'
                : canInteract
                  ? 'border-border hover:border-accent cursor-pointer'
                  : 'border-border cursor-default'
          }`}
          title={
            isLocked
              ? `Complete "${previousTask?.title || 'the previous task'}" first`
              : undefined
          }
        >
          <AnimatePresence>
            {isLocked ? (
              <Lock size={10} className="text-text-muted" />
            ) : isCompleted ? (
              <motion.div
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0, opacity: 0 }}
                transition={{ duration: 0.15 }}
              >
                <Check size={12} className="text-white" />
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
            className={`text-sm ${
              isCompleted
                ? 'text-text-muted line-through'
                : isLocked
                  ? 'text-text-muted'
                  : 'text-text-primary'
            }`}
          >
            {task.title}
          </span>

          {/* Owner badge if completed by Owner override */}
          {task.completed_by &&
            task.completed_by !== task.assigned_to &&
            task.completed_by === projectOwner && (
              <span className="ml-2 text-[10px] text-text-muted bg-bg-elevated px-1.5 py-0.5 rounded-full">
                by Owner
              </span>
            )}
        </div>

        {/* Comment count */}
        {commentCount > 0 && (
          <button
            onClick={onClick}
            className="flex items-center gap-1 text-text-muted hover:text-text-secondary transition-colors"
          >
            <MessageSquare size={14} />
            <span className="text-xs">{commentCount}</span>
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

        {/* Owner delete button */}
        {isOwner && (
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
          router.refresh();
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
