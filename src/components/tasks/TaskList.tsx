'use client';

import { TaskRow } from './TaskRow';
import { CollaboratorBadge } from '@/components/ui';
import type { Profile, Task } from '@/lib/types';

interface TaskListProps {
  tasksByAssignee: Record<string, Task[]>;
  subtaskMap: Record<string, Task[]>;
  members: Profile[];
  currentUser: Profile;
  commentCountMap: Record<string, number>;
  onTaskClick: (task: Task) => void;
  projectOwner: string;
  onToggleTask?: (taskId: string, newStatus: 'pending' | 'completed') => void;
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
}: TaskListProps) {
  const getMemberName = (id: string) => {
    const member = members.find((m) => m.id === id);
    return member?.display_name || 'Unknown';
  };

  return (
    <div className="space-y-6">
      {Object.entries(tasksByAssignee).map(([assigneeId, assigneeTasks]) => {
        const member = members.find((m) => m.id === assigneeId);
        const isUnassigned = assigneeId === 'unassigned';

        return (
          <div key={assigneeId} className="card">
            {/* Assignee header */}
            <div className="flex items-center gap-2 mb-4 pb-3 border-b border-border/50">
              {!isUnassigned && member ? (
                <>
                  <CollaboratorBadge name={member.display_name} size="sm" />
                  <span className="text-sm font-medium text-text-primary">
                    {member.display_name}
                  </span>
                  {member.is_owner && (
                    <span className="badge badge-venue text-[10px]">Owner</span>
                  )}
                </>
              ) : (
                <span className="text-sm font-medium text-warning">
                  Unassigned Tasks
                </span>
              )}
              <span className="text-xs text-text-muted ml-auto">
                {assigneeTasks.filter((t) => t.status === 'completed').length}/
                {assigneeTasks.length} done
              </span>
            </div>

            {/* Task rows */}
            <div className="space-y-1">
              {assigneeTasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  subtasks={subtaskMap[task.id] || []}
                  siblings={assigneeTasks}
                  currentUser={currentUser}
                  commentCount={commentCountMap[task.id] || 0}
                  onClick={() => onTaskClick(task)}
                  projectOwner={projectOwner}
                  onToggleTask={onToggleTask}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
