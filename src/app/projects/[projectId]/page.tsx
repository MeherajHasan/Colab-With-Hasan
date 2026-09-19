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

  // Fetch profile
  let { data: profile } = await admin
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  if (!profile) redirect('/login');

  // Fetch project
  const { data: project } = await admin
    .from('projects')
    .select('*')
    .eq('id', projectId)
    .single();

  // Clean "not found" for unauthorized access — don't leak that the project exists
  if (!project) notFound();

  // Check access: must be owner or project member
  if (!profile.is_owner && project.owner_id !== user.id) {
    const { data: member } = await admin
      .from('project_members')
      .select('id')
      .eq('project_id', projectId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (!member) notFound();
  }

  // Fetch members with profiles
  const { data: memberships } = await admin
    .from('project_members')
    .select('user_id, profiles(id, email, display_name, is_active, is_owner)')
    .eq('project_id', projectId);

  const members = (memberships || [])
    .map((m) => (m as any).profiles)
    .filter(Boolean);

  // Include the owner in the members list for display
  if (!members.find((m: any) => m.id === project.owner_id)) {
    const { data: ownerProfile } = await admin
      .from('profiles')
      .select('id, email, display_name, is_active, is_owner')
      .eq('id', project.owner_id)
      .single();
    if (ownerProfile) {
      members.unshift(ownerProfile);
    }
  }

  // Fetch all tasks for this project
  const { data: tasks } = await admin
    .from('tasks')
    .select('*')
    .eq('project_id', projectId)
    .order('order_index', { ascending: true });

  // Fetch comment counts per task
  const taskIds = (tasks || []).map((t) => t.id);
  const { data: commentCounts } = await admin
    .from('comments')
    .select('task_id')
    .in('task_id', taskIds.length > 0 ? taskIds : ['00000000-0000-0000-0000-000000000000']);

  // Build comment count map
  const commentCountMap: Record<string, number> = {};
  (commentCounts || []).forEach((c) => {
    commentCountMap[c.task_id] = (commentCountMap[c.task_id] || 0) + 1;
  });

  // Fetch all profiles (for Owner to see available users for adding)
  let allUsers: any[] = [];
  if (profile.is_owner) {
    const { data: profiles } = await admin
      .from('profiles')
      .select('id, email, display_name, is_active, is_owner')
      .eq('is_active', true)
      .order('display_name');
    allUsers = profiles || [];
  }

  // Unread notification count
  const { count: unreadCount } = await admin
    .from('notifications')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .is('read_at', null);

  return (
    <>
      <Navbar
        user={{
          display_name: profile.display_name,
          email: profile.email,
          is_owner: profile.is_owner,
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
