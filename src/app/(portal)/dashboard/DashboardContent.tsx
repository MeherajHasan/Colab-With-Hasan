'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { createClient } from '@/lib/supabase/client';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { Plus, UserPlus, SlidersHorizontal } from 'lucide-react';
import { CollaboratorBadge, PageHeader, type StatCardItem } from '@/components/ui';
import { LumiAvatar } from '@/components/ai/LumiAvatar';
import { AskLumiDrawer } from '@/components/ai/AskLumiDrawer';
import {
  LumiIntroModal,
  hasSeenLumiIntroThisVisit,
  markLumiIntroSeenThisVisit,
} from '@/components/ai/LumiIntroModal';
import { PageTransition } from '@/components/layout/PageTransition';
import { ProjectCard } from '@/components/dashboard/ProjectCard';
import { AddUserModal } from '@/components/modals/AddUserModal';
import { CreateProjectModal } from '@/components/modals/CreateProjectModal';
import type { Profile, ProjectStatus, TargetVenue } from '@/lib/types';

interface EnrichedProject {
  id: string;
  name: string;
  description: string | null;
  target_venue: TargetVenue;
  journal_tier?: string | null;
  overleaf_link: string;
  status: ProjectStatus;
  published_venue_name: string | null;
  publication_link: string | null;
  owner_id: string;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  members: Profile[];
  taskCount: number;
  completedTaskCount: number;
  myTaskCount: number;
  myCompletedCount: number;
}

interface DashboardContentProps {
  profile: Profile;
  projects: EnrichedProject[];
  allCollaborators: (Profile & { projectNames: string[] })[];
}

type VenueFilter =
  | 'All'
  | 'International Conferences'
  | 'International Journals'
  | 'A* Conferences'
  | 'Q1'
  | 'Q2'
  | 'Q3'
  | 'Q4';

const venueOptions: { label: string; value: VenueFilter }[] = [
  { label: 'All Venues', value: 'All' },
  { label: 'International Conferences', value: 'International Conferences' },
  { label: 'International Journals', value: 'International Journals' },
  { label: 'A* Conferences', value: 'A* Conferences' },
  { label: 'Journal (Q1)', value: 'Q1' },
  { label: 'Journal (Q2)', value: 'Q2' },
  { label: 'Journal (Q3)', value: 'Q3' },
  { label: 'Journal (Q4)', value: 'Q4' },
];

const statusOptions: (ProjectStatus | 'All')[] = [
  'All',
  'Ongoing',
  'Submitted',
  'Accepted',
  'Rejected',
  'Revision',
  'Published',
];

export function DashboardContent({
  profile,
  projects,
  allCollaborators,
}: DashboardContentProps) {
  const [venueFilter, setVenueFilter] = useState<VenueFilter>('All');
  const [statusFilter, setStatusFilter] = useState<ProjectStatus | 'All'>('All');
  const [showAddUser, setShowAddUser] = useState(false);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [showAskLumi, setShowAskLumi] = useState(false);
  const [showLumiIntro, setShowLumiIntro] = useState(false);
  const [introChecked, setIntroChecked] = useState(false);
  const hasActiveOverlayRef = useRef(false);
  const router = useRouter();

  useEffect(() => {
    hasActiveOverlayRef.current = showAddUser || showCreateProject || showAskLumi;
  }, [showAddUser, showCreateProject, showAskLumi]);

  // Show the centered Lumi welcome spotlight once per website visit on /dashboard.
  // Deferring the check into requestAnimationFrame keeps SSR hydration clean,
  // avoids a 1-frame FAB flicker before deciding, and survives React 19 Strict Mode
  // double-mount without skipping the first visit.
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      setIntroChecked(true);
      if (!hasSeenLumiIntroThisVisit(profile.id) && !hasActiveOverlayRef.current) {
        markLumiIntroSeenThisVisit(profile.id);
        setShowLumiIntro(true);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [profile.id]);

  // Live dashboard: when anyone changes a project, its members, or its tasks, refresh the
  // project list and progress bars. Bursts of changes are combined into a single refresh.
  // Each table has its own channel so one table can't break the others.
  const projectIdsKey = projects.map((p) => p.id).sort().join(',');
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const supabase = createClient();
    const projectIds = projectIdsKey ? projectIdsKey.split(',') : [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        router.refresh();
      }, 800);
    };
    // Tasks of the projects shown here (progress bars)
    const tasksChannel = projectIds.reduce(
      (ch, id) =>
        ch.on('postgres_changes', { event: '*', schema: 'public', table: 'tasks', filter: `project_id=eq.${id}` }, scheduleRefresh),
      supabase.channel(`dashboard-tasks-${profile.id}`)
    )
      // Supabase can't filter delete events, and filtered listeners never receive them,
      // so deleted tasks are caught with an unfiltered delete listener.
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'tasks' }, scheduleRefresh);

    // Projects and memberships: unfiltered. Supabase only sends this user rows they're
    // allowed to see, and a filter can't know about a project that doesn't exist yet
    // (a new project, or being added to one). Deletes carry only the id, so they're
    // matched against the projects shown here.
    const shownProjectIds = new Set(projectIds);
    const projectsChannel = supabase
      .channel(`dashboard-projects-${profile.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          const deletedId = (payload.old as { id?: string } | null)?.id;
          if (!deletedId || !shownProjectIds.has(deletedId)) return;
        }
        scheduleRefresh();
      });

    const membersChannel = supabase
      .channel(`dashboard-members-${profile.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'project_members' }, scheduleRefresh);

    // Every change that affects this user's dashboard (added to / removed from a project,
    // a task assigned to them, ...) also creates a notification for them. Notifications are
    // reliably delivered to each user (only their own rows pass RLS), so refreshing on them
    // keeps a collaborator's dashboard live even if a membership event doesn't arrive.
    const myNotificationsChannel = supabase
      .channel(`dashboard-notifications-${profile.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications' }, (payload) => {
        const row = payload.new as { user_id?: string } | null;
        if (row?.user_id === profile.id) scheduleRefresh();
      });

    // Multi-assignee sign-off & assignment changes keep per-member progress bars live
    const taskAssigneesChannel = supabase
      .channel(`dashboard-task-assignees-${profile.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'task_assignees' }, scheduleRefresh);

    const channels = [
      tasksChannel.subscribe(),
      projectsChannel.subscribe(),
      membersChannel.subscribe(),
      myNotificationsChannel.subscribe(),
      taskAssigneesChannel.subscribe(),
    ];

    // Catch up on anything missed while the tab was in the background (browsers may
    // pause or drop the live connection for hidden tabs).
    let hiddenAt = 0;
    const onVisible = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (hiddenAt && Date.now() - hiddenAt > 10_000) {
        // Only after being away a while, not on every quick tab switch
        hiddenAt = 0;
        scheduleRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      channels.forEach((channel) => supabase.removeChannel(channel));
    };
  }, [profile.id, projectIdsKey, router]);

  // Apply filters
  const filteredProjects = projects.filter((p) => {
    if (venueFilter !== 'All') {
      const isJournal =
        p.target_venue === 'International Journals' ||
        p.target_venue === 'Journal';
      const isIntlConf =
        p.target_venue === 'International Conferences' ||
        p.target_venue === 'International Conference';
      const isAStarConf =
        p.target_venue === 'A* Conferences' ||
        p.target_venue === 'A* Conference';

      const tier =
        p.journal_tier ||
        (isJournal &&
        ['Q1', 'Q2', 'Q3', 'Q4'].includes(p.published_venue_name || '')
          ? p.published_venue_name
          : null);

      if (venueFilter === 'International Journals') {
        if (!isJournal) return false;
      } else if (venueFilter === 'International Conferences') {
        if (!isIntlConf) return false;
      } else if (venueFilter === 'A* Conferences') {
        if (!isAStarConf) return false;
      } else if (['Q1', 'Q2', 'Q3', 'Q4'].includes(venueFilter)) {
        if (!isJournal || tier !== venueFilter) return false;
      }
    }
    if (statusFilter !== 'All' && p.status !== statusFilter) return false;
    return true;
  });

  // Summary metrics for the editorial header (non-clickable stat cards)
  const totalTasks = projects.reduce(
    (sum, p) => sum + (profile.is_owner ? p.taskCount : p.myTaskCount),
    0
  );
  const completedTasks = projects.reduce(
    (sum, p) => sum + (profile.is_owner ? p.completedTaskCount : p.myCompletedCount),
    0
  );
  const completionPct =
    totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
  const activeCount = projects.filter((p) => p.status === 'Ongoing').length;
  const underReviewCount = projects.filter(
    (p) => p.status === 'Submitted' || p.status === 'Revision'
  ).length;
  const publishedOrAcceptedCount = projects.filter(
    (p) => p.status === 'Published' || p.status === 'Accepted'
  ).length;

  const headerStats: StatCardItem[] = [
    {
      label: profile.is_owner ? 'Total manuscripts' : 'Assigned projects',
      value: projects.length,
      hint: `${activeCount} ongoing`,
      accent: 'default',
    },
    {
      label: 'Submitted & revision',
      value: underReviewCount,
      hint: 'Peer review pipeline',
      accent: 'pending',
    },
    {
      label: 'Accepted & published',
      value: publishedOrAcceptedCount,
      hint: 'Completed venues',
      accent: 'published',
    },
    {
      label: profile.is_owner ? 'Task completion' : 'My task progress',
      value: `${completionPct}%`,
      hint: `${completedTasks}/${totalTasks} tasks done`,
      accent: 'signal',
    },
  ];

  return (
    <>
      <PageTransition className="mx-auto max-w-7xl px-4 sm:px-6 xl:px-10 py-8 sm:py-10">
      <PageHeader
        sectionLabel={profile.is_owner ? 'Research workspace' : 'Collaborator workspace'}
        title={profile.is_owner ? 'Research Projects' : 'My Assigned Projects'}
        description={
          profile.is_owner
            ? `Coordinating ${projects.length} active manuscript${projects.length !== 1 ? 's' : ''} across ${allCollaborators.length} collaborator${allCollaborators.length !== 1 ? 's' : ''}.`
            : `Tracking ${projects.length} research manuscript${projects.length !== 1 ? 's' : ''} you are contributing to.`
        }
        stats={headerStats}
        actions={
          <>
            <button
              type="button"
              className="btn btn-sm min-h-[40px] border border-signal/40 bg-signal-dim/50 hover:bg-signal-dim hover:border-signal text-ink font-display text-xs sm:text-sm"
              onClick={() => setShowAskLumi(true)}
              title="Ask Lumi across all your assigned projects, tasks, and attached documents"
            >
              <LumiAvatar size="xs" />
              <span>Ask Lumi</span>
            </button>
            {profile.is_owner && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm min-h-[40px]"
                  onClick={() => setShowAddUser(true)}
                >
                  <UserPlus size={15} />
                  <span>Add user</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary min-h-[40px]"
                  onClick={() => setShowCreateProject(true)}
                >
                  <Plus size={16} />
                  <span>New project</span>
                </button>
              </>
            )}
          </>
        }
      />

      {/* Filter bar with animated layoutId pills */}
      <section
        aria-label="Filter projects"
        className="mb-7 rounded-[2px] border border-hairline bg-surface/90 p-3.5 sm:p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-display text-xs font-medium text-slate mr-1">
            <SlidersHorizontal size={13} className="text-signal" />
            <span>Venue</span>
          </span>
          <div className="flex flex-wrap gap-1.5">
            {venueOptions.map((opt) => {
              const selected = venueFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setVenueFilter(opt.value)}
                  className={`relative px-2.5 py-1.5 min-h-[34px] rounded-[2px] font-display text-xs font-medium transition-colors cursor-pointer ${
                    selected
                      ? 'text-white'
                      : 'text-slate hover:text-ink border border-hairline bg-paper'
                  }`}
                >
                  {selected && (
                    <motion.span
                      layoutId="venue-filter-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      className="absolute inset-0 rounded-[2px] bg-signal-solid"
                    />
                  )}
                  <span className="relative z-10">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="border-t border-hairline pt-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-display text-xs font-medium text-slate mr-1">
            <span className="w-1.5 h-1.5 bg-signal inline-block" aria-hidden="true" />
            <span>Status</span>
          </span>
          <div className="flex flex-wrap gap-1.5">
            {statusOptions.map((status) => {
              const selected = statusFilter === status;
              return (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`relative px-2.5 py-1.5 min-h-[34px] rounded-[2px] font-display text-xs font-medium transition-colors cursor-pointer ${
                    selected
                      ? 'text-white'
                      : 'text-slate hover:text-ink border border-hairline bg-paper'
                  }`}
                >
                  {selected && (
                    <motion.span
                      layoutId="status-filter-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      className="absolute inset-0 rounded-[2px] bg-signal-solid"
                    />
                  )}
                  <span className="relative z-10">{status}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Project grid */}
      {filteredProjects.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredProjects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              isOwner={profile.is_owner}
            />
          ))}
        </div>
      ) : (
        <div className="card text-center py-16">
          <p className="font-display text-ink text-lg font-semibold mb-1.5">
            {projects.length === 0
              ? profile.is_owner
                ? 'No projects yet'
                : 'No projects assigned to you yet'
              : 'No projects match the current filters'}
          </p>
          <p className="font-serif text-slate text-sm">
            {projects.length === 0 && profile.is_owner
              ? 'Create your first research project to begin coordinating milestones.'
              : projects.length === 0
                ? 'Contact your project owner for an invitation.'
                : 'Try adjusting the venue or status filters above.'}
          </p>
          {projects.length === 0 && profile.is_owner && (
            <button
              type="button"
              className="btn btn-primary mt-5"
              onClick={() => setShowCreateProject(true)}
            >
              <Plus size={16} />
              <span>Create project</span>
            </button>
          )}
        </div>
      )}

      {/* All Collaborators section (Owner only) */}
      {profile.is_owner && allCollaborators.length > 0 && (
        <section className="mt-12">
          <h2 className="section-label">All collaborators</h2>
          <div className="rounded-[2px] border border-hairline bg-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-hairline bg-paper/60">
                    <th className="text-left py-3 px-4 font-display text-xs font-medium text-slate">
                      Researcher
                    </th>
                    <th className="text-left py-3 px-4 font-display text-xs font-medium text-slate">
                      Email
                    </th>
                    <th className="text-left py-3 px-4 font-display text-xs font-medium text-slate">
                      Status
                    </th>
                    <th className="text-left py-3 px-4 font-display text-xs font-medium text-slate">
                      Active projects
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {allCollaborators.map((collab) => (
                    <tr
                      key={collab.id}
                      className="hover:bg-glow-surface transition-colors"
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <CollaboratorBadge
                            name={collab.display_name}
                            src={collab.avatar_url}
                            size="sm"
                          />
                          <span className="font-display font-medium text-ink">
                            {collab.display_name}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-display text-xs sm:text-sm text-slate">
                        {collab.email}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`badge ${
                            collab.is_active ? 'badge-accepted' : 'badge-rejected'
                          }`}
                        >
                          {collab.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-serif text-sm text-slate">
                        {collab.projectNames.length > 0
                          ? collab.projectNames.join(', ')
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      </PageTransition>

      {/* Viewport Overlays (mounted outside PageTransition transform/opacity context) */}
      {showAddUser && (
        <AddUserModal onClose={() => setShowAddUser(false)} />
      )}
      {showCreateProject && (
        <CreateProjectModal
          onClose={() => setShowCreateProject(false)}
          existingUsers={allCollaborators}
        />
      )}

      {/* Centered Lumi Welcome Spotlight (once per website visit) */}
      <LumiIntroModal
        open={showLumiIntro}
        isOwner={profile.is_owner}
        onClose={() => setShowLumiIntro(false)}
        onOpenLumi={() => setShowAskLumi(true)}
      />

      {/* Workspace Lumi AI Assistant Drawer + Floating Launcher */}
      <AskLumiDrawer
        key={`lumi-workspace-${profile.id}`}
        mode="workspace"
        userId={profile.id}
        open={showAskLumi}
        onOpenChange={setShowAskLumi}
        isOwner={profile.is_owner}
        showFloatingLauncher={
          introChecked && !showAddUser && !showCreateProject && !showLumiIntro
        }
        onNavigateCitation={(citation) => {
          if (citation.project_id) {
            const url = citation.task_id
              ? `/projects/${citation.project_id}?taskId=${citation.task_id}`
              : `/projects/${citation.project_id}`;
            router.push(url);
          }
        }}
      />
    </>
  );
}
