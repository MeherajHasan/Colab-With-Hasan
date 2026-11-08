import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redirect, notFound } from 'next/navigation';
import { Navbar } from '@/components/layout/Navbar';
import { AdminUsersContent } from './AdminUsersContent';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { SetupBanner } from '@/components/ui';
import { mockAllProfiles, mockOwnerProfile, mockProjects, mockProjectMembers } from '@/lib/mock-data';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'User Management — ColabWithHasan',
  description: 'Manage user accounts, deactivate users, and reset passwords.',
};

export default async function AdminUsersPage() {
  const configured = isSupabaseConfigured();

  if (!configured) {
    const users = mockAllProfiles.map((p) => ({
      ...p,
      projects: mockProjects
        .filter((proj) => (mockProjectMembers[proj.id] || []).some((m) => m.id === p.id))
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
          <AdminUsersContent users={users} currentUser={mockOwnerProfile} />
        </main>
      </>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const admin = createAdminClient();

  // Parallelize all admin users queries
  const [profileRes, allProfilesRes, membershipsRes, unreadCountRes] = await Promise.all([
    admin.from('profiles').select('*').eq('id', user.id).single(),
    admin.from('profiles').select('*').order('created_at', { ascending: false }),
    admin.from('project_members').select('user_id, project_id, projects(name)'),
    admin.from('notifications').select('*', { count: 'exact', head: true }).eq('user_id', user.id).is('read_at', null),
  ]);

  const profile = profileRes.data;
  if (!profile) redirect('/login');

  // Only Owner can access this page
  if (!profile.is_owner) notFound();

  const allProfiles = allProfilesRes.data || [];
  const memberships = membershipsRes.data || [];
  const unreadCount = unreadCountRes.count || 0;

  // Build user data with project names
  const users = allProfiles.map((p) => ({
    ...p,
    projects: memberships
      .filter((m) => m.user_id === p.id)
      .map((m) => (m as any).projects?.name)
      .filter(Boolean),
  }));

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
        <AdminUsersContent users={users} currentUser={profile} />
      </main>
    </>
  );
}
