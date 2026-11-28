'use server';

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { check, idSchema } from '@/lib/validation';
import type { ActivityEntry } from '@/lib/types';

/** An activity entry with the actor's name and picture (actor may be null for system entries). */
export interface ActivityFeedEntry extends ActivityEntry {
  actor: { display_name: string; avatar_url: string | null } | null;
}

const optionsSchema = z.object({
  before: z.iso.datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

/**
 * Activity history of a project, newest first. Owner (admin), the project's owner or a
 * project member only. `before` (an entry's created_at) loads the next, older page.
 */
export async function getProjectActivity(
  projectId: string,
  options: { before?: string; limit?: number } = {}
): Promise<{ entries: ActivityFeedEntry[]; hasMore: boolean; error?: string }> {
  if (check(idSchema, projectId).error) return { entries: [], hasMore: false, error: 'Invalid id.' };
  const opts = check(optionsSchema, options ?? {});
  if (opts.error !== undefined) return { entries: [], hasMore: false, error: opts.error };

  // Preview mode (no Supabase): nothing to show
  if (!isSupabaseConfigured()) return { entries: [], hasMore: false };

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { entries: [], hasMore: false, error: 'Not authenticated.' };

    const admin = createAdminClient();
    const [profileRes, projectRes, membershipRes] = await Promise.all([
      admin.from('profiles').select('is_owner, is_active').eq('id', user.id).single(),
      admin.from('projects').select('owner_id, archived_at').eq('id', projectId).single(),
      admin
        .from('project_members')
        .select('id')
        .eq('project_id', projectId)
        .eq('user_id', user.id)
        .maybeSingle(),
    ]);

    const callerProfile = profileRes.data;
    const project = projectRes.data;
    const isOwner = callerProfile?.is_owner === true;
    const allowed =
      !!callerProfile &&
      callerProfile.is_active !== false &&
      !!project &&
      (isOwner ||
        project.owner_id === user.id ||
        (project.archived_at === null && !!membershipRes.data));
    // Same answer for "missing" and "not yours": don't leak that the project exists
    if (!allowed) return { entries: [], hasMore: false, error: 'Project not found.' };

    const limit = opts.data.limit ?? 30;
    let query = admin
      .from('activity_log')
      .select('id, project_id, actor_id, action, task_id, summary, created_at')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);
    if (opts.data.before) query = query.lt('created_at', opts.data.before);

    const { data: rows, error } = await query;
    if (error) {
      // 42P01 = table missing (migration not run yet): show an empty feed
      if (error.code === '42P01') return { entries: [], hasMore: false };
      console.error('getProjectActivity error:', error);
      return { entries: [], hasMore: false, error: 'Failed to load activity.' };
    }

    const list = (rows || []) as ActivityEntry[];
    const hasMore = list.length > limit;
    const page = hasMore ? list.slice(0, limit) : list;

    const actorIds = [...new Set(page.map((e) => e.actor_id).filter((id): id is string => !!id))];
    const actors = new Map<string, { display_name: string; avatar_url: string | null }>();
    if (actorIds.length > 0) {
      // select('*') so this keeps working whether or not the avatar_url column exists yet
      const { data: profiles } = await admin.from('profiles').select('*').in('id', actorIds);
      for (const p of (profiles || []) as { id: string; display_name?: string | null; avatar_url?: string | null }[]) {
        actors.set(p.id, { display_name: p.display_name || 'Someone', avatar_url: p.avatar_url ?? null });
      }
    }

    return {
      entries: page.map((e) => ({
        ...e,
        actor: e.actor_id ? actors.get(e.actor_id) ?? { display_name: 'Former member', avatar_url: null } : null,
      })),
      hasMore,
    };
  } catch (err) {
    console.error('getProjectActivity error:', err);
    return { entries: [], hasMore: false, error: 'Failed to load activity.' };
  }
}
