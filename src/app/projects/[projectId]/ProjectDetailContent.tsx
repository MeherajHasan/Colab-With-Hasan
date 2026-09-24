'use client';

import { useState, useEffect } from 'react';
import {
  ExternalLink,
  Plus,
  UserPlus,
  Archive,
  Trash2,
  Edit3,
  ChevronRight,
} from 'lucide-react';
import {
  StatusBadge,
  VenueBadge,
  ProgressBar,
  CollaboratorBadge,
  ConfirmDialog,
} from '@/components/ui';
import { TaskList } from '@/components/tasks/TaskList';
import { DynamicTaskBuilder } from '@/components/tasks/DynamicTaskBuilder';
import { TaskDetailPanel } from '@/components/tasks/TaskDetailPanel';
import { EditProjectModal } from '@/components/modals/EditProjectModal';
import { AddCollaboratorModal } from '@/components/modals/AddCollaboratorModal';
import {
  archiveProject,
  deleteProject,
  removeCollaborator,
} from '@/app/actions/projects';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import type { Profile, Project, Task } from '@/lib/types';

interface ProjectDetailContentProps {
  project: Project;
  members: Profile[];
  tasks: Task[];
  commentCountMap: Record<string, number>;
  currentUser: Profile;
  allUsers: Profile[];
}

export function ProjectDetailContent({
  project,
  members,
  tasks,
  commentCountMap,
  currentUser,
  allUsers,
}: ProjectDetailContentProps) {
  const [taskList, setTaskList] = useState<Task[]>(tasks);
  const [showTaskBuilder, setShowTaskBuilder] = useState(false);
  const [showEditProject, setShowEditProject] = useState(false);
  const [showAddCollaborator, setShowAddCollaborator] = useState(false);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [removingMember, setRemovingMember] = useState<Profile | null>(null);
  const router = useRouter();
  const searchParams = useSearchParams();

  // Auto-open task if navigated via notification link (?taskId=...)
  useEffect(() => {
    const taskIdParam = searchParams.get('taskId');
    if (taskIdParam && taskList.length > 0) {
      const target = taskList.find((t) => t.id === taskIdParam);
      if (target) {
        // If it's a subtask, select parent task if preferred, or select target directly
        setSelectedTask(target);
      }
    }
  }, [searchParams, taskList]);

  // Sync state when props update
  useEffect(() => {
    setTaskList(tasks);
    setSelectedTask((prev) => (prev ? tasks.find((t) => t.id === prev.id) || null : null));
  }, [tasks]);

  const handleUpdateTask = (taskId: string, updates: Partial<Task>) => {
    setTaskList((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, ...updates } : t))
    );
    setSelectedTask((prev) => (prev && prev.id === taskId ? { ...prev, ...updates } : prev));
  };

  // Real-time synchronization via Supabase channel
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`project-sync-${project.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tasks',
          filter: `project_id=eq.${project.id}`,
        },
        () => {
          router.refresh();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [project.id, router]);

  const handleToggleTask = (taskId: string, newStatus: 'pending' | 'completed') => {
    setTaskList((prev) => {
      const target = prev.find((t) => t.id === taskId);
      if (!target) return prev;

      return prev.map((t) => {
        if (t.id === taskId) {
          return {
            ...t,
            status: newStatus,
            completed_at: newStatus === 'completed' ? new Date().toISOString() : null,
            completed_by: newStatus === 'completed' ? currentUser.id : null,
          };
        }
        // If unchecking a sequential task, immediately revert downstream sequential tasks
        if (
          newStatus === 'pending' &&
          target.is_sequential &&
          t.is_sequential &&
          t.parent_task_id === target.parent_task_id &&
          t.order_index > target.order_index
        ) {
          return {
            ...t,
            status: 'pending',
            completed_at: null,
            completed_by: null,
          };
        }
        return t;
      });
    });
  };

  const isOwner = currentUser.is_owner;

  // Group tasks by assignee using reactive taskList
  const topLevelTasks = taskList.filter((t) => !t.parent_task_id);
  const subtaskMap: Record<string, Task[]> = {};
  taskList
    .filter((t) => t.parent_task_id)
    .forEach((t) => {
      if (!subtaskMap[t.parent_task_id!]) subtaskMap[t.parent_task_id!] = [];
      subtaskMap[t.parent_task_id!].push(t);
    });

  // Group by assigned_to
  const tasksByAssignee: Record<string, Task[]> = {};
  topLevelTasks.forEach((t) => {
    const key = t.assigned_to || 'unassigned';
    if (!tasksByAssignee[key]) tasksByAssignee[key] = [];
    tasksByAssignee[key].push(t);
  });

  // Per-member progress
  const memberProgress = members.map((m) => {
    const memberTasks = topLevelTasks.filter((t) => t.assigned_to === m.id);
    const completed = memberTasks.filter((t) => t.status === 'completed').length;
    return { ...m, taskCount: memberTasks.length, completedCount: completed };
  });

  async function handleArchive() {
    await archiveProject(project.id);
    router.push('/dashboard');
    router.refresh();
  }

  async function handleDelete() {
    await deleteProject(project.id);
    router.push('/dashboard');
    router.refresh();
  }

  async function handleRemoveMember(member: Profile) {
    await removeCollaborator(project.id, member.id);
    setRemovingMember(null);
    router.refresh();
  }

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-8">
      {/* Breadcrumb */}
      <div className="flex items-center gap-1.5 text-sm text-text-muted mb-6">
        <Link href="/dashboard" className="hover:text-text-primary transition-colors">
          Dashboard
        </Link>
        <ChevronRight size={14} />
        <span className="text-text-primary">{project.name}</span>
      </div>

      {/* Project header */}
      <div className="card mb-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex-1">
            <div className="flex items-center gap-3 flex-wrap mb-2">
              <h1 className="text-2xl font-bold text-text-primary">
                {project.name}
              </h1>
              <StatusBadge status={project.status} />
              <VenueBadge
                venue={project.target_venue}
                tier={
                  project.journal_tier ||
                  ((project.target_venue === 'International Journals' ||
                    project.target_venue === 'Journal') &&
                  ['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name || '')
                    ? project.published_venue_name
                    : null)
                }
              />
            </div>

            {project.description && (
              <p className="text-sm text-text-secondary mb-3">
                {project.description}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-4 text-sm">
              <a
                href={project.overleaf_link}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-accent hover:underline"
              >
                <ExternalLink size={14} />
                Open Paper / LaTeX
              </a>

              {(() => {
                const statusPrefixMap: Record<string, string> = {
                  Ongoing: 'Targeting',
                  Submitted: 'Submitted to',
                  Revision: 'Revision for',
                  Accepted: 'Accepted in',
                  Published: 'Published in',
                  Rejected: 'Rejected from',
                };
                const isJournal =
                  project.target_venue === 'International Journals' ||
                  project.target_venue === 'Journal';
                const tier =
                  project.journal_tier ||
                  (isJournal &&
                  ['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name || '')
                    ? project.published_venue_name
                    : null);
                const customVenue =
                  project.published_venue_name &&
                  !['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name)
                    ? project.published_venue_name
                    : null;
                const venueDisplay =
                  customVenue ||
                  (isJournal && tier
                    ? `${project.target_venue} (${tier})`
                    : project.target_venue);

                return (
                  <span className="text-text-secondary">
                    {statusPrefixMap[project.status] || 'Targeting'}:{' '}
                    <em className="text-text-primary">{venueDisplay}</em>
                    {project.publication_link && (
                      <>
                        {' — '}
                        <a
                          href={project.publication_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-accent hover:underline"
                        >
                          {project.status === 'Published'
                            ? 'View publication →'
                            : 'View paper link →'}
                        </a>
                      </>
                    )}
                  </span>
                );
              })()}
            </div>
          </div>

          {isOwner && (
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => setShowEditProject(true)}
              >
                <Edit3 size={14} />
                Edit
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => setShowArchiveConfirm(true)}
              >
                <Archive size={14} />
                Archive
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
        </div>
      </div>

      {/* Members + Progress */}
      <div className="card mb-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="section-label !mb-0">Team Members</h2>
          {isOwner && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => setShowAddCollaborator(true)}
            >
              <UserPlus size={14} />
              Add Collaborator
            </button>
          )}
        </div>

        <div className="space-y-3">
          {memberProgress.map((member) => (
            <div
              key={member.id}
              className="flex items-center gap-3 p-3 rounded-[var(--radius)] bg-bg-primary"
            >
              <CollaboratorBadge name={member.display_name} size="md" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text-primary truncate">
                    {member.display_name}
                  </span>
                  {member.is_owner && (
                    <span className="badge badge-venue text-[10px]">Owner</span>
                  )}
                </div>
                <ProgressBar
                  value={member.completedCount}
                  max={member.taskCount}
                  showLabel
                  className="mt-1"
                />
              </div>
              {isOwner && !member.is_owner && (
                <button
                  className="btn btn-ghost btn-sm text-text-muted hover:text-danger"
                  onClick={() => setRemovingMember(member)}
                >
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Tasks section */}
      <div className="flex items-center justify-between mb-4">
        <h2 className="section-label !mb-0">Tasks</h2>
        {isOwner && (
          <button
            className="btn btn-primary btn-sm"
            onClick={() => setShowTaskBuilder(true)}
          >
            <Plus size={14} />
            Add Tasks
          </button>
        )}
      </div>

      {topLevelTasks.length > 0 ? (
        <TaskList
          tasksByAssignee={tasksByAssignee}
          subtaskMap={subtaskMap}
          members={members}
          currentUser={currentUser}
          commentCountMap={commentCountMap}
          onTaskClick={setSelectedTask}
          projectOwner={project.owner_id}
          onToggleTask={handleToggleTask}
        />
      ) : (
        <div className="card text-center py-12">
          <p className="text-text-muted text-lg mb-2">No tasks yet</p>
          <p className="text-text-muted text-sm mb-4">
            {isOwner
              ? 'Use the Dynamic Task Builder to create tasks for your team.'
              : 'Your project owner will assign tasks to you soon.'}
          </p>
          {isOwner && (
            <button
              className="btn btn-primary"
              onClick={() => setShowTaskBuilder(true)}
            >
              <Plus size={16} />
              Create Tasks
            </button>
          )}
        </div>
      )}

      {/* Task Detail Panel (slide-over) */}
      {selectedTask && (
        <TaskDetailPanel
          task={selectedTask}
          subtasks={subtaskMap[selectedTask.id] || []}
          members={members}
          currentUser={currentUser}
          projectId={project.id}
          onClose={() => setSelectedTask(null)}
          onUpdateTask={handleUpdateTask}
        />
      )}

      {/* Dynamic Task Builder */}
      {showTaskBuilder && (
        <DynamicTaskBuilder
          projectId={project.id}
          members={members}
          currentUser={currentUser}
          onClose={() => setShowTaskBuilder(false)}
        />
      )}

      {/* Edit Project Modal */}
      {showEditProject && (
        <EditProjectModal
          project={project}
          onClose={() => setShowEditProject(false)}
        />
      )}

      {/* Add Collaborator Modal */}
      {showAddCollaborator && (
        <AddCollaboratorModal
          projectId={project.id}
          currentMembers={members}
          allUsers={allUsers}
          onClose={() => setShowAddCollaborator(false)}
        />
      )}

      {/* Confirm Dialogs */}
      <ConfirmDialog
        open={showArchiveConfirm}
        onClose={() => setShowArchiveConfirm(false)}
        onConfirm={handleArchive}
        title="Archive project?"
        description="This project will be hidden from the active list. You can restore it later."
        confirmLabel="Archive"
        variant="warning"
      />

      <ConfirmDialog
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDelete}
        title="Delete project permanently?"
        description="This will permanently delete the project and all its tasks, subtasks, and comments. This action cannot be undone."
        confirmLabel="Delete permanently"
        variant="danger"
      />

      <ConfirmDialog
        open={!!removingMember}
        onClose={() => setRemovingMember(null)}
        onConfirm={() => removingMember && handleRemoveMember(removingMember)}
        title={`Remove ${removingMember?.display_name}?`}
        description="Their tasks will become unassigned and locked until you reassign them."
        confirmLabel="Remove"
        variant="warning"
      />
    </div>
  );
}
