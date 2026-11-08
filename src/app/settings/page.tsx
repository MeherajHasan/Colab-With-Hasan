import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { Navbar } from '@/components/layout/Navbar';
import { SetupBanner } from '@/components/ui';
import { mockOwnerProfile } from '@/lib/mock-data';
import { SettingsContent } from './SettingsContent';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Settings — ColabWithHasan',
  description: 'Edit your name, affiliation, profile picture and password.',
};

export default async function SettingsPage() {
  // Preview mode (Supabase not configured): show the page with mock data, saving disabled
  if (!isSupabaseConfigured()) {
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
        <main className="flex-1">
          <SettingsContent
            profile={{
              display_name: mockOwnerProfile.display_name,
              email: mockOwnerProfile.email,
              affiliation: mockOwnerProfile.affiliation ?? null,
              avatar_url: mockOwnerProfile.avatar_url ?? null,
              is_owner: true,
            }}
            preview
          />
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
  const [profileRes, unreadCountRes] = await Promise.all([
    admin
      .from('profiles')
      .select('id, email, display_name, is_owner, is_active, affiliation, avatar_url')
      .eq('id', user.id)
      .maybeSingle(),
    admin
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .is('read_at', null),
  ]);

  const profile = profileRes.data;

  // The dashboard creates a missing profile row; send the user there first
  if (!profile) redirect('/dashboard');

  if (!profile.is_active) {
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
          avatar_url: profile.avatar_url,
        }}
        unreadCount={unreadCountRes.count || 0}
      />
      <main className="flex-1">
        <SettingsContent
          profile={{
            display_name: profile.display_name,
            email: profile.email,
            affiliation: profile.affiliation,
            avatar_url: profile.avatar_url,
            is_owner: profile.is_owner,
          }}
        />
      </main>
    </>
  );
}
