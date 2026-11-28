'use client';

import { useState, useMemo } from 'react';
import Link from 'next/link';
import { Trash2, ArrowUpRight } from 'lucide-react';
import {
  StatusBadge,
  VenueBadge,
  ProgressBar,
  CollaboratorBadge,
  ConfirmDialog,
} from '@/components/ui';
import { deleteProject } from '@/app/actions/projects';
import { normalizeProjectDomains } from '@/lib/domains';
import { stripMarkdownToPlainText } from '@/lib/text';
import type { ProjectSearchMatchHint } from '@/lib/project-search';
import type { Profile, ProjectStatus, TargetVenue } from '@/lib/types';

interface ProjectCardProps {
  project: {
    id: string;
    name: string;
    description: string | null;
    domains?: string[];
    target_venue: TargetVenue;
    journal_tier?: string | null;
    published_venue_name?: string | null;
    status: ProjectStatus;
    members: Profile[];
    ownerName?: string | null;
    taskCount: number;
    completedTaskCount: number;
    myTaskCount: number;
    myCompletedCount: number;
  };
  isOwner: boolean;
  searchMatchHint?: ProjectSearchMatchHint | null;
  /** Optional precomputed plain-text snippet from Dashboard search index */
  plainDescription?: string;
}

export function ProjectCard({
  project,
  isOwner,
  searchMatchHint = null,
  plainDescription: precomputedPlainDescription,
}: ProjectCardProps) {
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const projectHref = `/projects/${project.id}`;

  const taskCount = isOwner ? project.taskCount : project.myTaskCount;
  const completedCount = isOwner
    ? project.completedTaskCount
    : project.myCompletedCount;

  const isJournal =
    project.target_venue === 'International Journals' ||
    project.target_venue === 'Journal';

  const projectTier = isJournal
    ? project.journal_tier ||
      (['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name || '')
        ? project.published_venue_name
        : null)
    : null;

  const projectDomains = normalizeProjectDomains(project.domains);
  const visibleDomains = projectDomains.slice(0, 3);
  const remainingDomains = projectDomains.slice(3);

  const plainDescription = useMemo(
    () =>
      precomputedPlainDescription !== undefined
        ? precomputedPlainDescription
        : stripMarkdownToPlainText(project.description),
    [precomputedPlainDescription, project.description]
  );

  async function handleDelete() {
    setIsDeleting(true);
    await deleteProject(project.id);
    setShowDeleteConfirm(false);
    setIsDeleting(false);
  }

  return (
    <>
      <article className="card-interactive group relative min-w-0 flex flex-col justify-between focus-within:border-[var(--glow-border)] focus-within:ring-1 focus-within:ring-signal/40">
        <div>
          {/* Top metadata row */}
          <div className="flex items-center justify-between gap-2 mb-3">
            <VenueBadge venue={project.target_venue} tier={projectTier} />
            <div className="flex items-center gap-1.5 shrink-0">
              <StatusBadge status={project.status} />
              {isOwner && (
                <button
                  type="button"
                  title={`Delete project ${project.name}`}
                  aria-label={`Delete project ${project.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowDeleteConfirm(true);
                  }}
                  className="relative z-10 p-1.5 text-slate hover:text-status-danger hover:bg-status-danger-bg rounded-[2px] transition-colors cursor-pointer"
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Title (stretched link makes the full card clickable without nested interactive controls) */}
          <div className="flex items-start justify-between gap-2 mb-2">
            <h3 className="font-display text-base font-semibold text-ink group-hover:text-signal transition-colors line-clamp-2 leading-snug">
              <Link
                href={projectHref}
                className="after:content-[''] after:absolute after:inset-0 focus:outline-none"
              >
                {project.name}
              </Link>
            </h3>
            <ArrowUpRight
              size={15}
              className="text-slate group-hover:text-signal shrink-0 mt-0.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              aria-hidden="true"
            />
          </div>

          {/* Research domain tags */}
          {visibleDomains.length > 0 && (
            <div
              className={`flex flex-wrap items-center gap-1.5 ${
                plainDescription || searchMatchHint ? 'mb-3' : 'mb-4'
              }`}
            >
              {visibleDomains.map((domain) => (
                <span
                  key={domain}
                  title={domain}
                  className="max-w-full truncate font-display text-[11px] font-medium px-2 py-0.5 rounded-[2px] border border-hairline bg-paper text-slate"
                >
                  {domain}
                </span>
              ))}
              {remainingDomains.length > 0 && (
                <span
                  title={remainingDomains.join(', ')}
                  className="font-display tabular-nums text-[11px] font-medium px-1.5 py-0.5 rounded-[2px] border border-signal/30 bg-signal-dim/60 text-signal"
                >
                  <span aria-hidden="true">+{remainingDomains.length}</span>
                  <span className="sr-only">
                    {' '}and {remainingDomains.length} more research domain
                    {remainingDomains.length === 1 ? '' : 's'}:{' '}
                    {remainingDomains.join(', ')}
                  </span>
                </span>
              )}
            </div>
          )}

          {/* Subtle search-match context pill (shown only when search matched outside the title) */}
          {searchMatchHint && (
            <div className={plainDescription ? 'mb-2.5' : 'mb-4'}>
              <span
                title={`${searchMatchHint.label}: ${searchMatchHint.value}`}
                className="inline-flex max-w-full items-center gap-1 font-display text-[11px] px-2 py-0.5 rounded-[2px] border border-signal/35 bg-signal-dim/45"
              >
                <span className="shrink-0 font-normal text-slate">
                  {searchMatchHint.label}:
                </span>
                <span className="truncate font-medium text-signal">
                  {searchMatchHint.value}
                </span>
              </span>
            </div>
          )}

          {/* Clean plain-text description preview (Markdown/HTML tags stripped) */}
          {plainDescription && (
            <p className="font-serif text-sm text-slate line-clamp-2 mb-5 leading-relaxed text-left break-words">
              {plainDescription}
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
                      email={isOwner ? member.email : undefined}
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
