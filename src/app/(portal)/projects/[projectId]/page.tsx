import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redirect, notFound } from 'next/navigation';
import { ProjectDetailContent } from './ProjectDetailContent';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { fetchTaskAssigneesMap } from '@/lib/task-assignees-server';
import type {
  Profile,
  ProjectFile,
  ProjectMeeting,
  StarredTaskAttachment,
  TaskAttachment,
} from '@/lib/types';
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
      <ProjectDetailContent
        project={project}
        members={members}
        tasks={tasks}
        commentCountMap={commentCountMap}
        currentUser={mockOwnerProfile}
        allUsers={mockAllProfiles}
        initialMeetings={[]}
        initialProjectFiles={[]}
        initialStarredAttachments={[]}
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

  const [
    profileRes,
    projectRes,
    membershipsRes,
    tasksRes,
    allProfilesRes,
    commentCountsRes,
    meetingsRes,
    projectFilesRes,
    starredAttachmentsRes,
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
      .from('comments')
      .select('task_id, tasks!inner(project_id)')
      .eq('tasks.project_id', projectId),
    admin
      .from('project_meetings')
      .select('*')
      .eq('project_id', projectId)
      .order('starts_at', { ascending: false })
      .limit(100),
    admin
      .from('project_files')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(100),
    admin
      .from('task_attachments')
      .select('*')
      .eq('project_id', projectId)
      .eq('is_starred', true)
      .order('starred_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(100),
  ]);

  const profile = profileRes.data;
  if (!profile || profile.is_active === false) redirect('/login?deactivated=true');

  const project = projectRes.data;
  // Clean "not found" for unauthorized access — don't leak that the project exists
  if (!project) notFound();

  // Check access: must be owner or active member of a non-archived project
  if (!profile.is_owner && project.owner_id !== user.id) {
    if (project.archived_at !== null) notFound();
    const isMember = (membershipsRes.data || []).some((m) => m.user_id === user.id);
    if (!isMember) notFound();
  }

  // Extract members with profiles (redact co-member emails for non-owners)
  const rawMemberships = (membershipsRes.data || []) as unknown as Array<{
    user_id: string;
    profiles: Profile | Profile[] | null;
  }>;
  const redactProfile = (p: Profile): Profile =>
    profile.is_owner ? p : { ...p, email: p.id === user.id ? p.email : '' };

  const members: Profile[] = rawMemberships
    .map((m) => (Array.isArray(m.profiles) ? m.profiles[0] : m.profiles))
    .filter((p): p is Profile => Boolean(p))
    .map(redactProfile);

  // Include the owner in the members list for display if missing
  if (!members.find((m) => m.id === project.owner_id)) {
    const ownerProfile = ((allProfilesRes.data || []) as Profile[]).find(
      (p) => p.id === project.owner_id
    );
    if (ownerProfile) {
      members.unshift(redactProfile(ownerProfile));
    }
  }

  const rawTasks = tasksRes.data || [];
  const assigneesMap = await fetchTaskAssigneesMap(
    admin,
    rawTasks.map((t) => t.id as string)
  );
  const tasks = rawTasks.map((t) => ({
    ...t,
    assignees: assigneesMap ? assigneesMap.get(t.id as string) || [] : undefined,
  }));

  // Comment counts per task (fetched in the parallel batch above)
  const commentCounts = commentCountsRes.data;

  const commentCountMap: Record<string, number> = {};
  (commentCounts || []).forEach((c) => {
    commentCountMap[c.task_id] = (commentCountMap[c.task_id] || 0) + 1;
  });

  const allUsers = profile.is_owner ? (allProfilesRes.data || []) : [];

  const meetings: ProjectMeeting[] = meetingsRes.error
    ? []
    : ((meetingsRes.data ?? []) as ProjectMeeting[]);

  const rawProjectFiles: ProjectFile[] = projectFilesRes.error
    ? []
    : ((projectFilesRes.data ?? []) as ProjectFile[]);
  const rawStarredAttachments: TaskAttachment[] = starredAttachmentsRes.error
    ? []
    : ((starredAttachmentsRes.data ?? []) as TaskAttachment[]);

  // Build uploader display name lookup from already-loaded profiles, plus a fallback query for inactive/missing uploaders
  const profileNameById = new Map<string, string>();
  if (profile.id && profile.display_name) {
    profileNameById.set(profile.id as string, profile.display_name as string);
  }
  for (const p of (allProfilesRes.data ?? []) as Profile[]) {
    if (p.id && p.display_name) profileNameById.set(p.id, p.display_name);
  }
  for (const m of members) {
    if (m.id && m.display_name) profileNameById.set(m.id, m.display_name);
  }

  const missingUploaderIds = [
    ...new Set(
      [
        ...rawProjectFiles.map((f) => f.uploaded_by),
        ...rawStarredAttachments.map((a) => a.uploaded_by),
      ].filter((id): id is string => typeof id === 'string' && id.length > 0 && !profileNameById.has(id))
    ),
  ];

  if (missingUploaderIds.length > 0) {
    const { data: extraProfiles } = await admin
      .from('profiles')
      .select('id, display_name')
      .in('id', missingUploaderIds);
    for (const p of (extraProfiles ?? []) as Array<{ id: string; display_name: string | null }>) {
      if (p.display_name) profileNameById.set(p.id, p.display_name);
    }
  }

  const taskTitleById = new Map<string, string>();
  for (const t of rawTasks as Array<{ id: string; title: string | null }>) {
    if (t.id && t.title) taskTitleById.set(t.id, t.title);
  }

  const initialProjectFiles: ProjectFile[] = rawProjectFiles.map((file) => ({
    ...file,
    uploader_name: file.uploaded_by ? (profileNameById.get(file.uploaded_by) ?? null) : null,
  }));

  const initialStarredAttachments: StarredTaskAttachment[] = rawStarredAttachments.map((att) => ({
    ...att,
    is_starred: true,
    starred_at: att.starred_at ?? null,
    starred_by: att.starred_by ?? null,
    uploader_name: att.uploaded_by ? (profileNameById.get(att.uploaded_by) ?? null) : null,
    task_title: taskTitleById.get(att.task_id) ?? 'Task',
  }));

  return (
    <ProjectDetailContent
      project={project}
      members={members}
      tasks={tasks || []}
      commentCountMap={commentCountMap}
      currentUser={profile}
      allUsers={allUsers}
      initialMeetings={meetings}
      initialProjectFiles={initialProjectFiles}
      initialStarredAttachments={initialStarredAttachments}
    />
  );
}
