import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redirect, notFound } from 'next/navigation';
import { AdminUsersContent } from './AdminUsersContent';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import {
  mockAllProfiles,
  mockOwnerProfile,
  mockProjects,
  mockProjectMembers,
} from '@/lib/mock-data';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'User Management — Collaborator Portal | Meheraj Hasan',
  description: 'Manage user accounts, deactivate users, and reset passwords.',
};

export default async function AdminUsersPage() {
  const configured = isSupabaseConfigured();

  if (!configured) {
    const users = mockAllProfiles.map((p) => ({
      ...p,
      projects: mockProjects
        .filter((proj) =>
          (mockProjectMembers[proj.id] || []).some((m) => m.id === p.id)
        )
        .map((proj) => proj.name),
    }));

    return <AdminUsersContent users={users} currentUser={mockOwnerProfile} />;
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const admin = createAdminClient();

  const [profileRes, allProfilesRes, membershipsRes] = await Promise.all([
    admin.from('profiles').select('*').eq('id', user.id).single(),
    admin.from('profiles').select('*').order('created_at', { ascending: false }),
    admin.from('project_members').select('user_id, project_id, projects(name)'),
  ]);

  const profile = profileRes.data;
  if (!profile) redirect('/login');

  // Only Owner can access this page
  if (!profile.is_owner) notFound();

  const allProfiles = allProfilesRes.data || [];
  const memberships = membershipsRes.data || [];

  const users = allProfiles.map((p) => ({
    ...p,
    projects: memberships
      .filter((m) => m.user_id === p.id)
      .map((m) => (m as { projects?: { name?: string } | null }).projects?.name)
      .filter((name): name is string => Boolean(name)),
  }));

  return <AdminUsersContent users={users} currentUser={profile} />;
}
