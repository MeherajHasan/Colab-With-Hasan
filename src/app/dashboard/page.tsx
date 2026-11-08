import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redirect } from 'next/navigation';
import { Navbar } from '@/components/layout/Navbar';
import { DashboardContent } from './DashboardContent';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { SetupBanner } from '@/components/ui';
import {
  mockOwnerProfile,
  mockProjects,
  mockProjectMembers,
  mockTasks,
  mockAllProfiles,
} from '@/lib/mock-data';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Dashboard — ColabWithHasan',
  description: 'View and manage your research projects and tasks.',
};

export default async function DashboardPage() {
  const configured = isSupabaseConfigured();

  // If Supabase is not configured yet, serve preview mode
  if (!configured) {
    const enrichedProjects = mockProjects.map((project) => {
      const members = mockProjectMembers[project.id] || [];
      const projectTasks = mockTasks[project.id] || [];
      const taskCount = projectTasks.length;
      const completedTaskCount = projectTasks.filter(
        (t) => t.status === 'completed'
      ).length;
      const myTasks = projectTasks.filter(
        (t) => t.assigned_to === mockOwnerProfile.id
      );

      return {
        ...project,
        members,
        taskCount,
        completedTaskCount,
        myTaskCount: myTasks.length,
        myCompletedCount: myTasks.filter((t) => t.status === 'completed').length,
      };
    });

    const allCollaborators = mockAllProfiles
      .filter((p) => !p.is_owner)
      .map((p) => ({
        ...p,
        projectNames: mockProjects
          .filter((proj) =>
            (mockProjectMembers[proj.id] || []).some((m) => m.id === p.id)
          )
          .map((proj) => proj.name),
      }));

    return (
      <>
        <SetupBanner />
        <Navbar
          user={{
            id: mockOwnerProfile.id,
            display_name: mockOwnerProfile.display_name,
            email: mockOwnerProfile.email,
            is_owner: true,
          }}
          unreadCount={1}
        />
        <main className="flex-1">
          <DashboardContent
            profile={mockOwnerProfile}
            projects={enrichedProjects}
            allCollaborators={allCollaborators}
          />
        </main>
      </>
    );
  }

  // Live Supabase flow
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const admin = createAdminClient();

  // These queries don't depend on each other, so they run together instead of one
  // after another. Owned projects are only used for owners; memberships only for
  // collaborators (an owner simply gets an empty memberships list and vice versa).
  const [profileRes, ownedProjectsRes, membershipsRes, unreadCountRes] = await Promise.all([
    admin.from('profiles').select('*').eq('id', user.id).maybeSingle(),
    admin
      .from('projects')
      .select('*')
      .eq('owner_id', user.id)
      .is('archived_at', null)
      .order('created_at', { ascending: false }),
    admin.from('project_members').select('project_id').eq('user_id', user.id),
    admin
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .is('read_at', null),
  ]);

  // Fetch the user's profile
  let profile = profileRes.data;

  // If profile is missing, auto-create it with service role to guarantee access
  if (!profile) {
    const { data: newProfile } = await admin
      .from('profiles')
      .upsert({
        id: user.id,
        email: user.email || '',
        display_name: user.user_metadata?.display_name || user.email?.split('@')[0] || 'Researcher',
        // Never grant admin automatically: a signed-in account without a profile row
        // (e.g. a half-deleted user) must not become the owner.
        is_owner: false,
        is_active: true,
      })
      .select('*')
      .single();
    profile = newProfile;
  }

  if (!profile || !profile.is_active) {
    await supabase.auth.signOut();
    redirect('/login?deactivated=true');
  }

  // Fetch projects based on role
  let projects;
  if (profile.is_owner) {
    // Owner sees all their projects
    projects = ownedProjectsRes.data || [];
  } else {
    // Collaborator sees only projects they're a member of
    const projectIds = membershipsRes.data?.map((m) => m.project_id) || [];

    if (projectIds.length > 0) {
      const { data } = await admin
        .from('projects')
        .select('*')
        .in('id', projectIds)
        .is('archived_at', null)
        .order('created_at', { ascending: false });
      projects = data || [];
    } else {
      projects = [];
    }
  }

  // Fetch members, tasks, and collaborators in parallel
  const projectIds = projects.map((p) => p.id);
  const targetIds = projectIds.length > 0 ? projectIds : ['00000000-0000-0000-0000-000000000000'];

  const [allMembersRes, allTasksRes, allProfilesRes] = await Promise.all([
    admin
      .from('project_members')
      .select('project_id, user_id, profiles(id, email, display_name, is_active, is_owner, avatar_url)')
      .in('project_id', targetIds),
    admin
      .from('tasks')
      .select('id, project_id, status, assigned_to')
      .in('project_id', targetIds)
      .is('parent_task_id', null),
    profile.is_owner
      ? admin.from('profiles').select('*').eq('is_owner', false).order('display_name')
      : Promise.resolve({ data: [] }),
  ]);

  const allMembers = allMembersRes.data || [];
  const allTasks = allTasksRes.data || [];
  const unreadCount = unreadCountRes.count || 0;
  const allProfiles = allProfilesRes.data || [];

  // Build enriched project data
  const enrichedProjects = projects.map((project) => {
    const members = (allMembers || [])
      .filter((m) => m.project_id === project.id)
      .map((m) => (m as any).profiles)
      .filter(Boolean);

    const projectTasks = (allTasks || []).filter(
      (t) => t.project_id === project.id
    );

    const taskCount = projectTasks.length;
    const completedTaskCount = projectTasks.filter(
      (t) => t.status === 'completed'
    ).length;

    // For collaborator: their own progress
    const myTasks = projectTasks.filter((t) => t.assigned_to === user.id);
    const myTaskCount = myTasks.length;
    const myCompletedCount = myTasks.filter(
      (t) => t.status === 'completed'
    ).length;

    return {
      ...project,
      members,
      taskCount,
      completedTaskCount,
      myTaskCount,
      myCompletedCount,
    };
  });

  // For Owner: get all unique collaborators across all projects
  let allCollaborators: any[] = [];
  if (profile.is_owner && allProfiles.length > 0) {
    allCollaborators = allProfiles.map((p) => ({
      ...p,
      projectNames: (allMembers || [])
        .filter((m) => m.user_id === p.id)
        .map((m) => projects.find((proj) => proj.id === m.project_id)?.name)
        .filter(Boolean),
    }));
  }

  return (
    <>
      <Navbar
        user={{
          id: profile.id,
          display_name: profile.display_name,
          email: profile.email,
          is_owner: profile.is_owner,
          avatar_url: profile.avatar_url ?? null,
        }}
        unreadCount={unreadCount || 0}
      />
      <main className="flex-1">
        <DashboardContent
          profile={profile}
          projects={enrichedProjects}
          allCollaborators={allCollaborators}
        />
      </main>
    </>
  );
}
