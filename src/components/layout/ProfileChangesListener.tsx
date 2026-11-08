'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { isSupabaseConfigured } from '@/lib/supabase/config';

/**
 * Keeps names and profile pictures up to date on open pages: when anyone this user can
 * see (themselves or people in shared projects; RLS decides) changes their profile, the
 * page re-renders with the fresh data. Rendered once, inside the Navbar.
 */
export function ProfileChangesListener() {
  const router = useRouter();

  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Troubleshooting: run localStorage.setItem('debugRealtime', '1') in the console
    let debug = false;
    try {
      debug = localStorage.getItem('debugRealtime') === '1';
    } catch {}

    const channel = supabase
      .channel('profile-changes')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles' }, (payload) => {
        if (debug) console.log('[realtime] profiles UPDATE', payload.new);
        // Profile edits are rare; combine bursts into one refresh
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          router.refresh();
        }, 800);
      })
      .subscribe((status, err) => {
        if (debug) console.log('[realtime] profile-changes', status, err ?? '');
      });

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [router]);

  return null;
}
