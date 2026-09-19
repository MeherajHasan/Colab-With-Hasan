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

  // Fetch profile
  const { data: profile } = await admin
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  if (!profile) redirect('/login');

  // Only Owner can access this page
  if (!profile.is_owner) notFound();

  // Fetch all users (including Owner)
  const { data: allProfiles } = await admin
    .from('profiles')
    .select('*')
    .order('created_at', { ascending: false });

  // Fetch project memberships for each user
  const { data: memberships } = await admin
    .from('project_members')
    .select('user_id, project_id, projects(name)');

  // Build user data with project names
  const users = (allProfiles || []).map((p) => ({
    ...p,
    projects: (memberships || [])
      .filter((m) => m.user_id === p.id)
      .map((m) => (m as any).projects?.name)
      .filter(Boolean),
  }));

  // Unread notifications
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
        <AdminUsersContent users={users} currentUser={profile} />
      </main>
    </>
  );
}
