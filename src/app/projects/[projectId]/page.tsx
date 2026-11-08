import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redirect, notFound } from 'next/navigation';
import { Navbar } from '@/components/layout/Navbar';
import { ProjectDetailContent } from './ProjectDetailContent';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { SetupBanner } from '@/components/ui';
import {
  mockProjects,
  mockProjectMembers,
  mockTasks,
  mockOwnerProfile,
  mockAllProfiles,
} from '@/lib/mock-data';

export async function generateMetadata({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!isSupabaseConfigured()) {
    const project = mockProjects.find((p) => p.id === projectId) || mockProjects[0];
    return {
      title: project ? `${project.name} — ColabWithHasan` : 'Project — ColabWithHasan',
    };
  }

  const supabase = await createClient();
  const { data: project } = await supabase
    .from('projects')
    .select('name')
    .eq('id', projectId)
    .single();

  return {
    title: project ? `${project.name} — ColabWithHasan` : 'Project — ColabWithHasan',
  };
}

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const configured = isSupabaseConfigured();

  // If in Preview Mode
  if (!configured) {
    const project = mockProjects.find((p) => p.id === projectId) || mockProjects[0];
    if (!project) notFound();

    const members = mockProjectMembers[project.id] || [];
    const rawTasks = mockTasks[project.id] || [];
    // Flatten top-level and subtasks
    const tasks = rawTasks.flatMap((t) => [
      {
        id: t.id,
        project_id: t.project_id,
        parent_task_id: t.parent_task_id,
        assigned_to: t.assigned_to,
        title: t.title,
        description: t.description,
        is_sequential: t.is_sequential,
        order_index: t.order_index,
        status: t.status,
        completed_at: t.completed_at,
        completed_by: t.completed_by,
        created_at: t.created_at,
        updated_at: t.updated_at,
      },
      ...t.subtasks.map((s) => ({
        id: s.id,
        project_id: s.project_id,
        parent_task_id: s.parent_task_id,
        assigned_to: s.assigned_to,
        title: s.title,
        description: s.description,
        is_sequential: s.is_sequential,
        order_index: s.order_index,
        status: s.status,
        completed_at: s.completed_at,
        completed_by: s.completed_by,
        created_at: s.created_at,
        updated_at: s.updated_at,
      })),
    ]);

    const commentCountMap: Record<string, number> = {
      'task-1-1': 2,
      'task-1-2': 3,
      'task-1-3': 1,
      'task-2-1': 4,
    };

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
          <ProjectDetailContent
            project={project}
            members={members}
            tasks={tasks}
            commentCountMap={commentCountMap}
            currentUser={mockOwnerProfile}
            allUsers={mockAllProfiles}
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

  // Parallelize all primary queries for maximum speed
  const [
    profileRes,
    projectRes,
    membershipsRes,
    tasksRes,
    allProfilesRes,
    unreadCountRes,
    commentCountsRes,
  ] = await Promise.all([
    admin.from('profiles').select('*').eq('id', user.id).single(),
    admin.from('projects').select('*').eq('id', projectId).single(),
    admin
      .from('project_members')
      .select('user_id, profiles(*)')
      .eq('project_id', projectId),
    admin
      .from('tasks')
      .select('*')
      .eq('project_id', projectId)
      .order('order_index', { ascending: true }),
    admin
      .from('profiles')
      .select('*')
      .eq('is_active', true)
      .order('display_name'),
    admin
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .is('read_at', null),
    // Comments on this project's tasks (for per-task counts). Joined through tasks so it
    // can run in this same batch instead of waiting for the task list first.
    admin
      .from('comments')
      .select('task_id, tasks!inner(project_id)')
      .eq('tasks.project_id', projectId),
  ]);

  const profile = profileRes.data;
  if (!profile) redirect('/login');

  const project = projectRes.data;
  // Clean "not found" for unauthorized access — don't leak that the project exists
  if (!project) notFound();

  // Check access: must be owner or project member
  if (!profile.is_owner && project.owner_id !== user.id) {
    const isMember = (membershipsRes.data || []).some((m) => m.user_id === user.id);
    if (!isMember) notFound();
  }

  // Extract members with profiles
  const members = (membershipsRes.data || [])
    .map((m) => (m as any).profiles)
    .filter(Boolean);

  // Include the owner in the members list for display if missing
  if (!members.find((m: any) => m.id === project.owner_id)) {
    const ownerProfile = (allProfilesRes.data || []).find((p) => p.id === project.owner_id);
    if (ownerProfile) {
      members.unshift(ownerProfile);
    }
  }

  const tasks = tasksRes.data || [];

  // Comment counts per task (fetched in the parallel batch above)
  const commentCounts = commentCountsRes.data;

  const commentCountMap: Record<string, number> = {};
  (commentCounts || []).forEach((c) => {
    commentCountMap[c.task_id] = (commentCountMap[c.task_id] || 0) + 1;
  });

  const allUsers = profile.is_owner ? (allProfilesRes.data || []) : [];
  const unreadCount = unreadCountRes.count || 0;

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
        <ProjectDetailContent
          project={project}
          members={members}
          tasks={tasks || []}
          commentCountMap={commentCountMap}
          currentUser={profile}
          allUsers={allUsers}
        />
      </main>
    </>
  );
}
