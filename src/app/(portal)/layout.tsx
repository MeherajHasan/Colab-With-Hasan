import { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { Navbar } from '@/components/layout/Navbar';
import { SetupBanner } from '@/components/ui';
import { mockOwnerProfile } from '@/lib/mock-data';

/**
 * Persistent authenticated portal layout:
 * Keeps <Navbar /> continuously mounted across /dashboard, /admin/users, /settings,
 * and /projects/[projectId] so top-bar navigation never unmounts, never flashes dark,
 * and Framer Motion's layoutId="nav-spotlight" glides seamlessly between tabs.
 */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const configured = isSupabaseConfigured();

  if (!configured) {
    return (
      <>
        <SetupBanner />
        <Navbar
          user={{
            id: mockOwnerProfile.id,
            display_name: mockOwnerProfile.display_name,
            email: mockOwnerProfile.email,
            is_owner: true,
            avatar_url: mockOwnerProfile.avatar_url ?? null,
          }}
          unreadCount={1}
        />
        <main className="flex-1">{children}</main>
      </>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const admin = createAdminClient();
  const [profileRes, unreadCountRes] = await Promise.all([
    admin.from('profiles').select('*').eq('id', user.id).maybeSingle(),
    admin
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .is('read_at', null),
  ]);

  let profile = profileRes.data;

  // Auto-create missing profile row (same safeguard previously in /dashboard)
  if (!profile) {
    const { data: newProfile } = await admin
      .from('profiles')
      .upsert({
        id: user.id,
        email: user.email || '',
        display_name:
          user.user_metadata?.display_name ||
          user.email?.split('@')[0] ||
          'Researcher',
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
        unreadCount={unreadCountRes.count || 0}
      />
      <main className="flex-1">{children}</main>
    </>
  );
}
