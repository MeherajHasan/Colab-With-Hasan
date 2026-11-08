'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { Plus, UserPlus, Filter } from 'lucide-react';
import { StatusBadge, VenueBadge, ProgressBar, CollaboratorBadge } from '@/components/ui';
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
  const router = useRouter();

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

    const channels = [
      tasksChannel.subscribe(),
      projectsChannel.subscribe(),
      membersChannel.subscribe(),
      myNotificationsChannel.subscribe(),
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

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
      {/* Page header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl font-bold text-text-primary">
            {profile.is_owner ? 'All Projects' : 'My Projects'}
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            {profile.is_owner
              ? `${projects.length} project${projects.length !== 1 ? 's' : ''} across all collaborators`
              : `${projects.length} project${projects.length !== 1 ? 's' : ''} you're part of`}
          </p>
        </div>

        {profile.is_owner && (
          <div className="flex items-center gap-2">
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => setShowAddUser(true)}
            >
              <UserPlus size={15} />
              Add User
            </button>
            <button
              className="btn btn-primary"
              onClick={() => setShowCreateProject(true)}
            >
              <Plus size={16} />
              New Project
            </button>
          </div>
        )}
      </div>

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-3 mb-6">
        <div className="flex items-center gap-1.5 text-sm text-text-muted">
          <Filter size={14} />
          <span>Filters</span>
        </div>

        {/* Venue filter pills */}
        <div className="flex flex-wrap gap-1.5">
          {venueOptions.map((opt) => (
            <button
              key={opt.value}
              onClick={() => setVenueFilter(opt.value)}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                venueFilter === opt.value
                  ? 'bg-accent text-white'
                  : 'bg-bg-elevated text-text-secondary hover:text-text-primary border border-border'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="w-px h-5 bg-border hidden sm:block" />

        {/* Status filter pills */}
        <div className="flex flex-wrap gap-1.5">
          {statusOptions.map((status) => (
            <button
              key={status}
              onClick={() => setStatusFilter(status)}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                statusFilter === status
                  ? 'bg-accent text-white'
                  : 'bg-bg-elevated text-text-secondary hover:text-text-primary border border-border'
              }`}
            >
              {status}
            </button>
          ))}
        </div>
      </div>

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
          <p className="text-text-muted text-lg mb-2">
            {projects.length === 0
              ? profile.is_owner
                ? 'No projects yet'
                : 'No projects assigned to you yet'
              : 'No projects match the current filters'}
          </p>
          <p className="text-text-muted text-sm">
            {projects.length === 0 && profile.is_owner
              ? 'Create your first project to get started.'
              : projects.length === 0
                ? 'Contact your project owner for an invitation.'
                : 'Try adjusting the venue or status filters above.'}
          </p>
          {projects.length === 0 && profile.is_owner && (
            <button
              className="btn btn-primary mt-4"
              onClick={() => setShowCreateProject(true)}
            >
              <Plus size={16} />
              Create Project
            </button>
          )}
        </div>
      )}

      {/* All Collaborators section (Owner only) */}
      {profile.is_owner && allCollaborators.length > 0 && (
        <div className="mt-12">
          <h2 className="section-label">All Collaborators</h2>
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left py-3 px-4 text-text-muted font-medium">
                      Name
                    </th>
                    <th className="text-left py-3 px-4 text-text-muted font-medium">
                      Email
                    </th>
                    <th className="text-left py-3 px-4 text-text-muted font-medium">
                      Status
                    </th>
                    <th className="text-left py-3 px-4 text-text-muted font-medium">
                      Projects
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {allCollaborators.map((collab) => (
                    <tr
                      key={collab.id}
                      className="border-b border-border/50 hover:bg-bg-elevated/50 transition-colors"
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <CollaboratorBadge
                            name={collab.display_name}
                            src={collab.avatar_url}
                            size="sm"
                          />
                          <span className="text-text-primary">
                            {collab.display_name}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-text-secondary">
                        {collab.email}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`badge ${collab.is_active ? 'badge-accepted' : 'badge-rejected'}`}
                        >
                          {collab.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-text-secondary">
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
        </div>
      )}

      {/* Modals */}
      {showAddUser && (
        <AddUserModal onClose={() => setShowAddUser(false)} />
      )}
      {showCreateProject && (
        <CreateProjectModal
          onClose={() => setShowCreateProject(false)}
          existingUsers={allCollaborators}
        />
      )}
    </div>
  );
}
