import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redirect } from 'next/navigation';
import { DashboardContent } from './DashboardContent';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { fetchTaskAssigneesMap } from '@/lib/task-assignees-server';
import { hasUserCompleted, isUserAssigned } from '@/lib/task-assignees';
import { normalizeProjectDomains, type ResearchDomain } from '@/lib/domains';
import type { Profile, Task } from '@/lib/types';
import {
  mockOwnerProfile,
  mockProjects,
  mockProjectMembers,
  mockTasks,
  mockAllProfiles,
} from '@/lib/mock-data';

const PREVIEW_PROJECT_DOMAINS: Record<string, readonly ResearchDomain[]> = {
  'proj-1': ['Quantum ML (QML)', 'PINNs / Scientific ML'],
  'proj-2': ['Medical AI', 'LLMs', 'Multimodal AI', 'RAG & Agentic AI'],
  'proj-3': ['Federated Learning', 'Optimization & Efficient AI'],
};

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
        domains: normalizeProjectDomains(
          project.domains ?? PREVIEW_PROJECT_DOMAINS[project.id] ?? []
        ),
        ownerName: mockOwnerProfile.display_name,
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
      <DashboardContent
        profile={mockOwnerProfile}
        projects={enrichedProjects}
        allCollaborators={allCollaborators}
      />
    );
  }

  // Live Supabase flow
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const admin = createAdminClient();

  const [profileRes, ownedProjectsRes, membershipsRes] = await Promise.all([
    admin.from('profiles').select('*').eq('id', user.id).maybeSingle(),
    admin
      .from('projects')
      .select('*')
      .eq('owner_id', user.id)
      .is('archived_at', null)
      .order('created_at', { ascending: false }),
    admin.from('project_members').select('project_id').eq('user_id', user.id),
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

  // Fetch members, tasks, collaborators, and project owner names in parallel
  const projectIds = projects.map((p) => p.id);
  const targetIds = projectIds.length > 0 ? projectIds : ['00000000-0000-0000-0000-000000000000'];
  const uniqueOwnerIds = Array.from(
    new Set(projects.map((p) => p.owner_id).filter(Boolean))
  ) as string[];

  const [allMembersRes, allTasksRes, allProfilesRes, ownerProfilesRes] = await Promise.all([
    profile.is_owner
      ? admin
          .from('project_members')
          .select('project_id, user_id, profiles(id, email, display_name, is_active, is_owner, avatar_url)')
          .in('project_id', targetIds)
      : admin
          .from('project_members')
          .select('project_id, user_id, profiles(id, display_name, is_active, is_owner, avatar_url)')
          .in('project_id', targetIds),
    admin
      .from('tasks')
      .select('id, project_id, status, assigned_to, completed_at, completed_by, created_at')
      .in('project_id', targetIds)
      .is('parent_task_id', null),
    profile.is_owner
      ? admin.from('profiles').select('*').eq('is_owner', false).order('display_name')
      : Promise.resolve({ data: [] }),
    !profile.is_owner && uniqueOwnerIds.length > 0
      ? admin.from('profiles').select('id, display_name').in('id', uniqueOwnerIds)
      : Promise.resolve({ data: [] }),
  ]);

  const allMembers = allMembersRes.data || [];
  const rawTasks = allTasksRes.data || [];
  const allProfiles = allProfilesRes.data || [];
  const ownerNameById = new Map<string, string>(
    profile.is_owner
      ? [[profile.id, profile.display_name]]
      : (ownerProfilesRes.data || []).map((o) => [
          o.id as string,
          (o.display_name as string) || '',
        ])
  );

  // Load multi-assignee rows for accurate per-collaborator progress (Model B)
  const assigneesMap = await fetchTaskAssigneesMap(
    admin,
    rawTasks.map((t) => t.id as string)
  );
  const allTasks = rawTasks.map((t) => ({
    ...t,
    assignees: assigneesMap ? assigneesMap.get(t.id as string) || [] : undefined,
  })) as Pick<Task, 'id' | 'project_id' | 'status' | 'assigned_to' | 'assignees' | 'completed_at' | 'completed_by' | 'created_at'>[];

  // Build enriched project data
  const enrichedProjects = projects.map((project) => {
    const members: Profile[] = (allMembers || [])
      .filter((m) => m.project_id === project.id)
      .map((m): Profile | null => {
        const joined = (m as unknown as { profiles?: Partial<Profile> | null }).profiles;
        if (!joined || !joined.id) return null;
        return {
          id: joined.id,
          email: profile.is_owner ? joined.email || '' : '',
          display_name: joined.display_name || '',
          is_active: Boolean(joined.is_active),
          is_owner: Boolean(joined.is_owner),
          avatar_url: joined.avatar_url ?? null,
          created_at: joined.created_at || '',
        };
      })
      .filter((m): m is Profile => m !== null);

    const projectTasks = allTasks.filter((t) => t.project_id === project.id);

    const taskCount = projectTasks.length;
    const completedTaskCount = projectTasks.filter(
      (t) => t.status === 'completed'
    ).length;

    // For collaborator: solo + shared tasks they are assigned to, counted done when THEY signed off
    const myTasks = projectTasks.filter((t) => isUserAssigned(t, user.id));
    const myTaskCount = myTasks.length;
    const myCompletedCount = myTasks.filter((t) =>
      hasUserCompleted(t, user.id)
    ).length;

    return {
      ...project,
      domains: normalizeProjectDomains(project.domains),
      ownerName: ownerNameById.get(project.owner_id) || null,
      members,
      taskCount,
      completedTaskCount,
      myTaskCount,
      myCompletedCount,
    };
  });

  // For Owner: get all unique collaborators across all projects
  let allCollaborators: (Profile & { projectNames: string[] })[] = [];
  if (profile.is_owner && allProfiles.length > 0) {
    allCollaborators = (allProfiles as Profile[]).map((p) => ({
      ...p,
      projectNames: (allMembers || [])
        .filter((m) => m.user_id === p.id)
        .map((m) => projects.find((proj) => proj.id === m.project_id)?.name)
        .filter((name): name is string => Boolean(name)),
    }));
  }

  return (
    <DashboardContent
      profile={profile}
      projects={enrichedProjects}
      allCollaborators={allCollaborators}
    />
  );
}
