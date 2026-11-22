'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2, ArrowUpRight } from 'lucide-react';
import {
  StatusBadge,
  VenueBadge,
  ProgressBar,
  CollaboratorBadge,
  ConfirmDialog,
} from '@/components/ui';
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
      <article
        role="button"
        tabIndex={0}
        onClick={() => router.push(projectHref)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            router.push(projectHref);
          }
        }}
        className="card-interactive group relative flex flex-col justify-between"
      >
        <div>
          {/* Top metadata row */}
          <div className="flex items-center justify-between gap-2 mb-3">
            <VenueBadge venue={project.target_venue} tier={projectTier} />
            <div className="flex items-center gap-1.5 shrink-0">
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
                  className="p-1.5 text-slate hover:text-status-danger hover:bg-status-danger-bg rounded-[2px] transition-colors cursor-pointer"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </div>

          {/* Title */}
          <div className="flex items-start justify-between gap-2 mb-2">
            <h3 className="font-display text-base font-semibold text-ink group-hover:text-signal transition-colors line-clamp-2 leading-snug">
              {project.name}
            </h3>
            <ArrowUpRight
              size={15}
              className="text-slate group-hover:text-signal shrink-0 mt-0.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              aria-hidden="true"
            />
          </div>

          {/* Description */}
          {project.description && (
            <p className="font-serif text-sm text-slate line-clamp-2 mb-5 leading-relaxed text-left sm:text-justify">
              {project.description}
            </p>
          )}
        </div>

        <div>
          {/* Progress */}
          <div className="mb-3.5">
            <div className="flex items-center justify-between font-display text-xs text-slate mb-1.5">
              <span>{isOwner ? 'Overall progress' : 'My progress'}</span>
              <span className="tabular-nums font-medium text-ink">
                {completedCount}/{taskCount} task{taskCount !== 1 ? 's' : ''}
              </span>
            </div>
            <ProgressBar value={completedCount} max={taskCount} />
          </div>

          {/* Members */}
          {project.members.length > 0 && (
            <div className="flex items-center justify-between gap-2 pt-3 border-t border-hairline">
              <div className="flex items-center gap-1">
                <div className="flex -space-x-1.5">
                  {project.members.slice(0, 4).map((member) => (
                    <CollaboratorBadge
                      key={member.id}
                      name={member.display_name}
                      email={member.email}
                      src={member.avatar_url}
                      size="sm"
                      className="ring-2 ring-surface"
                    />
                  ))}
                </div>
                {project.members.length > 4 && (
                  <span className="font-display tabular-nums text-xs text-slate ml-1.5">
                    +{project.members.length - 4}
                  </span>
                )}
              </div>
              <span className="font-display tabular-nums text-[11px] text-slate">
                {project.members.length} member{project.members.length !== 1 ? 's' : ''}
              </span>
            </div>
          )}
        </div>
      </article>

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
