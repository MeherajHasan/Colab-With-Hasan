'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { StatusBadge, VenueBadge, ProgressBar, CollaboratorBadge, ConfirmDialog } from '@/components/ui';
import { deleteProject } from '@/app/actions/projects';
import type { Profile, ProjectStatus, TargetVenue } from '@/lib/types';

interface ProjectCardProps {
  project: {
    id: string;
    name: string;
    description: string | null;
    target_venue: TargetVenue;
    journal_tier?: string | null;
    published_venue_name?: string | null;
    status: ProjectStatus;
    members: Profile[];
    taskCount: number;
    completedTaskCount: number;
    myTaskCount: number;
    myCompletedCount: number;
  };
  isOwner: boolean;
}

export function ProjectCard({ project, isOwner }: ProjectCardProps) {
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const router = useRouter();
  const projectHref = `/projects/${project.id}`;

  // Warm up the project page (its code + loading screen) so opening it feels instant.
  // Data is still fetched fresh on click. Prefetching only runs in production builds.
  useEffect(() => {
    router.prefetch(projectHref);
  }, [router, projectHref]);

  const taskCount = isOwner ? project.taskCount : project.myTaskCount;
  const completedCount = isOwner
    ? project.completedTaskCount
    : project.myCompletedCount;

  const isJournal =
    project.target_venue === 'International Journals' ||
    project.target_venue === 'Journal';

  const projectTier =
    project.journal_tier ||
    (isJournal &&
    ['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name || '')
      ? project.published_venue_name
      : null);

  async function handleDelete() {
    setIsDeleting(true);
    await deleteProject(project.id);
    setShowDeleteConfirm(false);
    setIsDeleting(false);
  }

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        onClick={() => router.push(`/projects/${project.id}`)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            router.push(`/projects/${project.id}`);
          }
        }}
        className="card group cursor-pointer hover:border-accent/30 transition-all duration-200 relative flex flex-col justify-between"
      >
        <div>
          {/* Header */}
          <div className="flex items-start justify-between gap-2 mb-3">
            <h3 className="text-base font-semibold text-text-primary group-hover:text-accent transition-colors line-clamp-1">
              {project.name}
            </h3>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <StatusBadge status={project.status} />
              {isOwner && (
                <button
                  type="button"
                  title="Delete project"
                  aria-label="Delete project"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowDeleteConfirm(true);
                  }}
                  className="p-1 text-text-muted hover:text-danger hover:bg-danger/10 rounded transition-colors"
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          </div>

          {/* Venue badge with quartile tier if available */}
          <div className="mb-3">
            <VenueBadge venue={project.target_venue} tier={projectTier} />
          </div>

          {/* Description */}
          {project.description && (
            <p className="text-sm text-text-secondary line-clamp-2 mb-4">
              {project.description}
            </p>
          )}
        </div>

        <div>
          {/* Progress */}
          <div className="mb-3">
            <div className="flex items-center justify-between text-xs text-text-muted mb-1.5">
              <span>{isOwner ? 'Overall progress' : 'My progress'}</span>
              <span>
                {completedCount}/{taskCount} task{taskCount !== 1 ? 's' : ''}
              </span>
            </div>
            <ProgressBar value={completedCount} max={taskCount} />
          </div>

          {/* Members */}
          {project.members.length > 0 && (
            <div className="flex items-center gap-1 mt-3 pt-3 border-t border-border/50">
              <div className="flex -space-x-1.5">
                {project.members.slice(0, 4).map((member) => (
                  <CollaboratorBadge
                    key={member.id}
                    name={member.display_name}
                    email={member.email}
                    src={member.avatar_url}
                    size="sm"
                  />
                ))}
              </div>
              {project.members.length > 4 && (
                <span className="text-xs text-text-muted ml-1">
                  +{project.members.length - 4} more
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDelete}
        title={`Delete "${project.name}"?`}
        description="This will permanently delete the project and all its tasks, subtasks, and comments. This action cannot be undone."
        confirmLabel={isDeleting ? 'Deleting…' : 'Delete permanently'}
        variant="danger"
      />
    </>
  );
}
