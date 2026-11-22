'use client';

import { useState } from 'react';
import { Plus, Users } from 'lucide-react';
import { TaskRow } from './TaskRow';
import { CollaboratorBadge } from '@/components/ui';
import { isSharedTask } from '@/lib/task-assignees';
import type { Profile, Task } from '@/lib/types';

interface TaskListProps {
  tasksByAssignee: Record<string, Task[]>;
  subtaskMap: Record<string, Task[]>;
  members: Profile[];
  currentUser: Profile;
  commentCountMap: Record<string, number>;
  onTaskClick: (task: Task) => void;
  projectOwner: string;
  onToggleTask?: (
    taskId: string,
    newStatus: 'pending' | 'completed',
    options?: { targetUserId?: string; overrideAll?: boolean }
  ) => void;
  onToggleSequential?: (taskId: string, isSequential: boolean) => void;
  onReorderTasks?: (data: {
    draggedTaskId: string;
    targetTaskId?: string;
    position?: 'top' | 'bottom';
    targetAssigneeId?: string | null;
  }) => void;
  onOpenTaskBuilder?: (assigneeId?: string) => void;
}

export function TaskList({
  tasksByAssignee,
  subtaskMap,
  members,
  currentUser,
  commentCountMap,
  onTaskClick,
  projectOwner,
  onToggleTask,
  onToggleSequential,
  onReorderTasks,
  onOpenTaskBuilder,
}: TaskListProps) {
  const isOwner = currentUser.is_owner;
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dragOverTaskId, setDragOverTaskId] = useState<string | null>(null);
  const [dragOverPosition, setDragOverPosition] = useState<'top' | 'bottom' | null>(null);
  const [dragOverAssignee, setDragOverAssignee] = useState<string | null>(null);

  const cleanupDrag = () => {
    setDraggedTaskId(null);
    setDragOverTaskId(null);
    setDragOverPosition(null);
    setDragOverAssignee(null);
  };

  const handleDragStart = (e: React.DragEvent, task: Task) => {
    // Shared multi-assignee tasks are managed via "Manage Assignees" so drag-drop can't accidentally strip co-assignees
    if (!isOwner || isSharedTask(task)) return;
    setDraggedTaskId(task.id);
    e.dataTransfer.setData('text/plain', task.id);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOverTask = (e: React.DragEvent, task: Task) => {
    if (!isOwner || !draggedTaskId || draggedTaskId === task.id || isSharedTask(task)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';

    const rect = e.currentTarget.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const position = e.clientY < midY ? 'top' : 'bottom';

    if (dragOverTaskId !== task.id || dragOverPosition !== position) {
      setDragOverTaskId(task.id);
      setDragOverPosition(position);
      setDragOverAssignee(task.assigned_to || 'unassigned');
    }
  };

  const handleDragLeaveTask = (e: React.DragEvent, task: Task) => {
    if (dragOverTaskId === task.id) {
      setDragOverTaskId(null);
      setDragOverPosition(null);
    }
  };

  const handleDropOnTask = (e: React.DragEvent, targetTask: Task) => {
    if (!isOwner || isSharedTask(targetTask)) return;
    e.preventDefault();
    e.stopPropagation();

    const sourceTaskId = draggedTaskId || e.dataTransfer.getData('text/plain');
    if (!sourceTaskId || sourceTaskId === targetTask.id) {
      cleanupDrag();
      return;
    }

    onReorderTasks?.({
      draggedTaskId: sourceTaskId,
      targetTaskId: targetTask.id,
      position: dragOverPosition || 'bottom',
      targetAssigneeId: targetTask.assigned_to,
    });
    cleanupDrag();
  };

  const handleDragOverCard = (e: React.DragEvent, assigneeId: string) => {
    if (!isOwner || !draggedTaskId || assigneeId === 'shared') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverAssignee !== assigneeId) {
      setDragOverAssignee(assigneeId);
    }
  };

  const handleDragLeaveCard = (e: React.DragEvent, assigneeId: string) => {
    if (dragOverAssignee === assigneeId) {
      const rect = e.currentTarget.getBoundingClientRect();
      if (
        e.clientX < rect.left ||
        e.clientX >= rect.right ||
        e.clientY < rect.top ||
        e.clientY >= rect.bottom
      ) {
        setDragOverAssignee(null);
      }
    }
  };

  const handleDropOnCard = (e: React.DragEvent, assigneeId: string) => {
    if (!isOwner || assigneeId === 'shared') return;
    e.preventDefault();
    const sourceTaskId = draggedTaskId || e.dataTransfer.getData('text/plain');
    if (!sourceTaskId) {
      cleanupDrag();
      return;
    }

    onReorderTasks?.({
      draggedTaskId: sourceTaskId,
      targetAssigneeId: assigneeId === 'unassigned' ? null : assigneeId,
    });
    cleanupDrag();
  };

  return (
    <div className="space-y-6">
      {Object.entries(tasksByAssignee).map(([assigneeId, assigneeTasks]) => {
        const isSharedGroup = assigneeId === 'shared';
        const isUnassigned = assigneeId === 'unassigned';
        const member = !isSharedGroup && !isUnassigned ? members.find((m) => m.id === assigneeId) : undefined;
        const isTargetCard = dragOverAssignee === assigneeId;

        return (
          <div
            key={assigneeId}
            onDragOver={(e) => handleDragOverCard(e, assigneeId)}
            onDragLeave={(e) => handleDragLeaveCard(e, assigneeId)}
            onDrop={(e) => handleDropOnCard(e, assigneeId)}
            className={`card transition-all ${
              isSharedGroup ? 'border-signal/40' : ''
            } ${
              isTargetCard && !dragOverTaskId
                ? 'border-signal bg-glow-surface ring-1 ring-signal/50'
                : ''
            }`}
          >
            {/* Assignee header */}
            <div className="flex items-center gap-2 mb-4 pb-3 border-b border-hairline flex-wrap">
              {isSharedGroup ? (
                <>
                  <span className="w-6 h-6 rounded-[2px] border border-signal/35 bg-signal-dim text-signal inline-flex items-center justify-center shrink-0">
                    <Users size={13} />
                  </span>
                  <span className="font-display text-sm font-semibold text-ink">
                    Shared tasks
                  </span>
                  <span className="font-serif text-xs text-slate">
                    Each assigned collaborator checks off their own part
                  </span>
                </>
              ) : !isUnassigned && member ? (
                <>
                  <CollaboratorBadge name={member.display_name} src={member.avatar_url} size="sm" />
                  <span className="font-display text-sm font-semibold text-ink">
                    {member.display_name}
                  </span>
                  {member.is_owner && (
                    <span className="badge badge-venue text-[10px]">Principal</span>
                  )}
                  {member.id === currentUser.id && (
                    <span className="font-display text-[11px] text-slate">(You)</span>
                  )}
                  {(isOwner || member.id === currentUser.id) && onOpenTaskBuilder && (
                    <button
                      type="button"
                      onClick={() => onOpenTaskBuilder(member.id)}
                      className="btn btn-ghost btn-xs text-slate hover:text-signal ml-1"
                      title={
                        member.id === currentUser.id
                          ? 'Add task for yourself'
                          : `Add task for ${member.display_name}`
                      }
                    >
                      <Plus size={12} />
                      <span className="text-[11px]">Add task</span>
                    </button>
                  )}
                </>
              ) : (
                <span className="font-display text-sm font-semibold text-status-pending">
                  Unassigned tasks
                </span>
              )}
              <span className="font-display tabular-nums text-xs text-slate ml-auto">
                {assigneeTasks.filter((t) => t.status === 'completed').length}/
                {assigneeTasks.length} done
              </span>
            </div>

            {/* Task rows or empty placeholder */}
            {assigneeTasks.length === 0 ? (
              <div
                className={`py-6 px-4 text-center rounded-[2px] border border-dashed transition-all ${
                  isTargetCard
                    ? 'border-signal bg-signal-dim text-signal font-display font-medium text-xs'
                    : 'border-hairline text-slate font-serif text-xs'
                }`}
              >
                {isOwner ? (
                  `Drop tasks here to assign to ${member?.display_name || 'this member'}`
                ) : member?.id === currentUser.id ? (
                  <div className="flex flex-col items-center gap-2 py-1">
                    <span>You don&apos;t have any tasks in this project yet.</span>
                    {onOpenTaskBuilder && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onOpenTaskBuilder(currentUser.id)}
                      >
                        <Plus size={14} />
                        Add Task for Yourself
                      </button>
                    )}
                  </div>
                ) : (
                  'No tasks assigned yet'
                )}
              </div>
            ) : (
              <div className="space-y-1">
                {assigneeTasks.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    subtasks={subtaskMap[task.id] || []}
                    siblings={assigneeTasks}
                    members={members}
                    currentUser={currentUser}
                    commentCount={commentCountMap[task.id] || 0}
                    onClick={() => onTaskClick(task)}
                    projectOwner={projectOwner}
                    onToggleTask={onToggleTask}
                    onToggleSequential={onToggleSequential}
                    onDragStart={handleDragStart}
                    onDragOver={handleDragOverTask}
                    onDragLeave={handleDragLeaveTask}
                    onDrop={handleDropOnTask}
                    onDragEnd={cleanupDrag}
                    isDragging={draggedTaskId === task.id}
                    dragOverIndicator={
                      dragOverTaskId === task.id ? dragOverPosition : null
                    }
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
