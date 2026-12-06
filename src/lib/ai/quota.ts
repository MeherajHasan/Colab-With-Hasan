import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { normalizeProjectDomains } from '@/lib/domains';
import { idSchema } from '@/lib/validation';
import type { AiProviderName } from '@/lib/types';

export const DAILY_AI_QUOTA = 40;

export type AiFeatureName =
  | 'ask'
  | 'plan'
  | 'catchup'
  | 'comment_bot'
  | 'digest'
  | 'reindex'
  | 'transcribe';

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Detects Postgres / PostgREST errors raised when the Lumi AI migration
 * (`ai_document_chunks`, `ai_usage_log`, `projects.ai_enabled`, `comments.is_ai`,
 * or `match_project_chunks`) has not been applied to Supabase yet.
 */
export function isMissingAiTable(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  if (
    error.code === '42P01' ||
    error.code === '42703' ||
    error.code === '42883' ||
    error.code === 'PGRST205' ||
    error.code === 'PGRST204' ||
    error.code === 'PGRST202'
  ) {
    return true;
  }
  const msg = (error.message ?? '').toLowerCase();
  const hasMissingPhrasing =
    msg.includes('does not exist') || msg.includes('could not find');
  if (!hasMissingPhrasing) return false;

  return (
    msg.includes('ai_document_chunks') ||
    msg.includes('ai_usage_log') ||
    msg.includes('ai_daily_digests') ||
    msg.includes('match_project_chunks') ||
    msg.includes('match_workspace_chunks') ||
    msg.includes('ai_enabled') ||
    msg.includes('is_ai')
  );
}

const PROJECT_AI_BASE_SELECT =
  'id, name, description, target_venue, journal_tier, published_venue_name, publication_link, overleaf_link, status, owner_id, archived_at';

/**
 * Detects Postgres / PostgREST errors raised when `projects.domains` has not
 * been migrated yet (`42703` undefined column, `PGRST204` schema cache miss,
 * or missing-column error phrasing referencing `domains`).
 */
function isMissingDomainsColumn(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  const msg = (error.message ?? '').toLowerCase();
  if (!msg.includes('domains')) return false;
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    msg.includes('does not exist') ||
    msg.includes('could not find')
  );
}

export interface ProjectAiProfile {
  id: string;
  display_name: string;
  email: string;
  is_owner: boolean;
  is_active: boolean;
}

export interface ProjectAiSummary {
  id: string;
  name: string;
  description: string | null;
  target_venue: string;
  journal_tier?: string | null;
  published_venue_name?: string | null;
  publication_link?: string | null;
  overleaf_link?: string | null;
  status: string;
  owner_id: string;
  archived_at: string | null;
  ai_enabled: boolean;
  domains?: string[];
}

export type ProjectAiAccessResult =
  | {
      ok: true;
      admin: Admin;
      userId: string;
      profile: ProjectAiProfile;
      project: ProjectAiSummary;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

/**
 * Verifies authentication, active profile, project membership (or Owner status),
 * optional Owner-only enforcement, and per-project `ai_enabled` privacy toggle.
 */
export async function assertProjectAiAccess(
  projectId: string,
  opts?: { requireOwner?: boolean; requireAiEnabled?: boolean; allowArchived?: boolean }
): Promise<ProjectAiAccessResult> {
  if (!idSchema.safeParse(projectId).success) {
    return { ok: false, status: 400, error: 'Invalid project ID.' };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, status: 401, error: 'You must be signed in to use Lumi AI.' };
  }

  const admin = createAdminClient();

  const { data: profileRow, error: profileError } = await admin
    .from('profiles')
    .select('id, display_name, email, is_owner, is_active')
    .eq('id', user.id)
    .single();

  if (profileError || !profileRow || profileRow.is_active === false) {
    return { ok: false, status: 401, error: 'Your account is not active.' };
  }

  const profile: ProjectAiProfile = {
    id: profileRow.id as string,
    display_name: (profileRow.display_name as string) || 'Collaborator',
    email: (profileRow.email as string) || '',
    is_owner: Boolean(profileRow.is_owner),
    is_active: Boolean(profileRow.is_active),
  };

  if (opts?.requireOwner && !profile.is_owner) {
    return {
      ok: false,
      status: 403,
      error: 'Only the project owner can use this Lumi AI feature.',
    };
  }

  if (!profile.is_owner) {
    const { data: membership } = await admin
      .from('project_members')
      .select('id')
      .eq('project_id', projectId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (!membership) {
      return {
        ok: false,
        status: 403,
        error: 'You do not have access to this project.',
      };
    }
  }

  let projectRow: Record<string, unknown> | null = null;
  let aiEnabled = true;

  const { data: withAiAndDomains, error: projectError } = await admin
    .from('projects')
    .select(`${PROJECT_AI_BASE_SELECT}, ai_enabled, domains`)
    .eq('id', projectId)
    .maybeSingle();

  if (projectError && (isMissingDomainsColumn(projectError) || isMissingAiTable(projectError))) {
    // Pre-migration fallback step 1: retry WITH `ai_enabled` and WITHOUT `domains`
    // so a missing `domains` column NEVER bypasses `ai_enabled = false`.
    const { data: withAiOnly, error: withAiOnlyError } = await admin
      .from('projects')
      .select(`${PROJECT_AI_BASE_SELECT}, ai_enabled`)
      .eq('id', projectId)
      .maybeSingle();

    if (!withAiOnlyError) {
      projectRow = withAiOnly as Record<string, unknown> | null;
      aiEnabled = projectRow?.ai_enabled !== false;
    } else if (isMissingAiTable(withAiOnlyError)) {
      // Pre-migration fallback step 2: `ai_enabled` itself is missing — query legacy columns
      const { data: legacyProject, error: legacyError } = await admin
        .from('projects')
        .select(PROJECT_AI_BASE_SELECT)
        .eq('id', projectId)
        .maybeSingle();
      if (legacyError) {
        return { ok: false, status: 500, error: 'Could not load project details.' };
      }
      projectRow = legacyProject as Record<string, unknown> | null;
      aiEnabled = true;
    } else {
      return { ok: false, status: 500, error: 'Could not load project details.' };
    }
  } else if (projectError) {
    return { ok: false, status: 500, error: 'Could not load project details.' };
  } else {
    projectRow = withAiAndDomains as Record<string, unknown> | null;
    aiEnabled = projectRow?.ai_enabled !== false;
  }

  if (!projectRow) {
    return { ok: false, status: 404, error: 'Project not found.' };
  }

  const project: ProjectAiSummary = {
    id: projectRow.id as string,
    name: (projectRow.name as string) || 'Untitled Project',
    description: (projectRow.description as string | null) ?? null,
    target_venue: (projectRow.target_venue as string) || '',
    journal_tier: (projectRow.journal_tier as string | null) ?? null,
    published_venue_name: (projectRow.published_venue_name as string | null) ?? null,
    publication_link: (projectRow.publication_link as string | null) ?? null,
    overleaf_link: (projectRow.overleaf_link as string | null) ?? null,
    status: (projectRow.status as string) || 'Ongoing',
    owner_id: (projectRow.owner_id as string) || '',
    archived_at: (projectRow.archived_at as string | null) ?? null,
    ai_enabled: aiEnabled,
    domains: normalizeProjectDomains(projectRow.domains),
  };

  if (opts?.allowArchived !== true && project.archived_at !== null) {
    return {
      ok: false,
      status: 403,
      error: 'Lumi AI is unavailable for archived projects.',
    };
  }

  if (opts?.requireAiEnabled !== false && project.ai_enabled === false) {
    return {
      ok: false,
      status: 403,
      error: 'Lumi AI is disabled for this project by the owner.',
    };
  }

  return {
    ok: true,
    admin,
    userId: user.id,
    profile,
    project,
  };
}

export type WorkspaceAiAccessResult =
  | {
      ok: true;
      user: { id: string; email?: string };
      profile: ProjectAiProfile;
      admin: Admin;
      projects: ProjectAiSummary[];
      totalAccessibleCount: number;
      disabledProjectCount: number;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

/**
 * Authenticates the caller and loads ONLY the non-archived projects they are
 * authorized to access (all non-archived projects for the Owner; strictly
 * `project_members` projects for collaborators), partitioned by `ai_enabled`.
 */
export async function assertWorkspaceAiAccess(): Promise<WorkspaceAiAccessResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, status: 401, error: 'You must be signed in to use Lumi AI.' };
  }

  const admin = createAdminClient();

  const { data: profileRow, error: profileError } = await admin
    .from('profiles')
    .select('id, display_name, email, is_owner, is_active')
    .eq('id', user.id)
    .single();

  if (profileError || !profileRow || profileRow.is_active === false) {
    return { ok: false, status: 401, error: 'Your account is not active.' };
  }

  const profile: ProjectAiProfile = {
    id: profileRow.id as string,
    display_name: (profileRow.display_name as string) || 'Collaborator',
    email: (profileRow.email as string) || '',
    is_owner: Boolean(profileRow.is_owner),
    is_active: Boolean(profileRow.is_active),
  };

  let memberProjectIds: string[] | null = null;
  if (!profile.is_owner) {
    const { data: memberships, error: memError } = await admin
      .from('project_members')
      .select('project_id')
      .eq('user_id', profile.id);

    if (memError) {
      return { ok: false, status: 500, error: 'Could not verify project memberships.' };
    }

    memberProjectIds = [
      ...new Set((memberships ?? []).map((m) => m.project_id as string).filter(Boolean)),
    ];

    if (memberProjectIds.length === 0) {
      return {
        ok: true,
        user: { id: user.id, email: user.email },
        profile,
        admin,
        projects: [],
        totalAccessibleCount: 0,
        disabledProjectCount: 0,
      };
    }
  }

  let projectRows: Array<Record<string, unknown>> = [];
  let hasAiEnabledCol = true;

  const runWorkspaceProjectsQuery = <TColumns extends string>(columns: TColumns) => {
    let q = admin
      .from('projects')
      .select(columns)
      .is('archived_at', null)
      .order('updated_at', { ascending: false });
    if (memberProjectIds !== null) {
      q = q.in('id', memberProjectIds);
    }
    return q;
  };

  const { data: withAiAndDomains, error: projError } = await runWorkspaceProjectsQuery(
    `${PROJECT_AI_BASE_SELECT}, ai_enabled, domains`
  );

  if (projError && (isMissingDomainsColumn(projError) || isMissingAiTable(projError))) {
    // Pre-migration fallback step 1: retry WITH `ai_enabled` and WITHOUT `domains`
    // so `ai_enabled = false` projects remain strictly excluded if only `domains` is missing.
    const { data: withAiOnly, error: withAiOnlyError } = await runWorkspaceProjectsQuery(
      `${PROJECT_AI_BASE_SELECT}, ai_enabled`
    );

    if (!withAiOnlyError) {
      hasAiEnabledCol = true;
      projectRows = (withAiOnly ?? []) as Array<Record<string, unknown>>;
    } else if (isMissingAiTable(withAiOnlyError)) {
      // Pre-migration fallback step 2: `ai_enabled` itself is missing — query legacy columns
      hasAiEnabledCol = false;
      const { data: legacyProjects, error: legacyError } = await runWorkspaceProjectsQuery(
        PROJECT_AI_BASE_SELECT
      );
      if (legacyError) {
        return { ok: false, status: 500, error: 'Could not load accessible projects.' };
      }
      projectRows = (legacyProjects ?? []) as Array<Record<string, unknown>>;
    } else {
      return { ok: false, status: 500, error: 'Could not load accessible projects.' };
    }
  } else if (projError) {
    return { ok: false, status: 500, error: 'Could not load accessible projects.' };
  } else {
    projectRows = (withAiAndDomains ?? []) as Array<Record<string, unknown>>;
  }

  const mapped: ProjectAiSummary[] = projectRows.map((row) => ({
    id: row.id as string,
    name: (row.name as string) || 'Untitled Project',
    description: (row.description as string | null) ?? null,
    target_venue: (row.target_venue as string) || '',
    journal_tier: (row.journal_tier as string | null) ?? null,
    published_venue_name: (row.published_venue_name as string | null) ?? null,
    publication_link: (row.publication_link as string | null) ?? null,
    overleaf_link: (row.overleaf_link as string | null) ?? null,
    status: (row.status as string) || 'Ongoing',
    owner_id: (row.owner_id as string) || '',
    archived_at: (row.archived_at as string | null) ?? null,
    ai_enabled: hasAiEnabledCol ? row.ai_enabled !== false : true,
    domains: normalizeProjectDomains(row.domains),
  }));

  const aiEnabledProjects = mapped.filter((p) => p.ai_enabled !== false);
  const disabledProjectCount = mapped.length - aiEnabledProjects.length;

  return {
    ok: true,
    user: { id: user.id, email: user.email },
    profile,
    admin,
    projects: aiEnabledProjects,
    totalAccessibleCount: mapped.length,
    disabledProjectCount,
  };
}

export interface QuotaStatus {
  allowed: boolean;
  used: number;
  remaining: number;
}

/**
 * Checks a user's rolling 24-hour AI request count against `DAILY_AI_QUOTA`.
 * Gracefully allows requests only when `ai_usage_log` does not exist yet (pre-migration),
 * and fails CLOSED on unexpected database errors so quota cannot be bypassed during DB faults.
 */
export async function checkQuota(admin: Admin, userId: string): Promise<QuotaStatus> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { count, error } = await admin
    .from('ai_usage_log')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', since);

  if (error) {
    if (isMissingAiTable(error)) {
      return { allowed: true, used: 0, remaining: DAILY_AI_QUOTA };
    }
    console.error('checkQuota error (failing closed):', error);
    return { allowed: false, used: DAILY_AI_QUOTA, remaining: 0 };
  }

  const used = count ?? 0;
  const remaining = Math.max(0, DAILY_AI_QUOTA - used);
  return {
    allowed: used < DAILY_AI_QUOTA,
    used,
    remaining,
  };
}

export interface ReindexCooldownStatus {
  allowed: boolean;
  error?: string;
}

/**
 * Enforces a per-project reindex cooldown (default 2 minutes) against `ai_usage_log`.
 * Allows pre-migration missing-table fallback, and fails CLOSED on unexpected DB errors.
 */
export async function checkProjectReindexCooldown(
  admin: Admin,
  projectId: string,
  cooldownMs = 120_000
): Promise<ReindexCooldownStatus> {
  const since = new Date(Date.now() - cooldownMs).toISOString();

  const { count, error } = await admin
    .from('ai_usage_log')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('feature', 'reindex')
    .gte('created_at', since);

  if (error) {
    if (isMissingAiTable(error)) {
      return { allowed: true };
    }
    console.error('checkProjectReindexCooldown error (failing closed):', error);
    return {
      allowed: false,
      error: 'Unable to verify sync cooldown right now. Please try again in a moment.',
    };
  }

  if ((count ?? 0) > 0) {
    return {
      allowed: false,
      error:
        'Knowledge was just synced — please wait a couple of minutes before syncing again.',
    };
  }

  return { allowed: true };
}

export type ActiveAiUserResult =
  | { ok: true; admin: Admin; userId: string; profile: ProjectAiProfile }
  | { ok: false; status: number; error: string };

/**
 * Authenticates the caller and verifies their profile is active (used for
 * workspace-level AI endpoints such as voice transcription outside a project).
 */
export async function assertActiveAiUser(): Promise<ActiveAiUserResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, status: 401, error: 'You must be signed in to use Lumi AI.' };
  }

  const admin = createAdminClient();
  const { data: profileRow, error: profileError } = await admin
    .from('profiles')
    .select('id, display_name, email, is_owner, is_active')
    .eq('id', user.id)
    .single();

  if (profileError || !profileRow || profileRow.is_active === false) {
    return { ok: false, status: 401, error: 'Your account is not active.' };
  }

  return {
    ok: true,
    admin,
    userId: user.id,
    profile: {
      id: profileRow.id as string,
      display_name: (profileRow.display_name as string) || 'Collaborator',
      email: (profileRow.email as string) || '',
      is_owner: Boolean(profileRow.is_owner),
      is_active: Boolean(profileRow.is_active),
    },
  };
}

/**
 * Logs one AI usage event into `ai_usage_log`. Swallows missing-table errors gracefully,
 * and falls back cleanly to `'ask'` if an older DB check constraint does not yet include
 * a newer feature name (such as `'transcribe'`).
 */
export async function recordAiUsage(
  admin: Admin,
  userId: string,
  projectId: string | null,
  feature: AiFeatureName,
  provider: AiProviderName
): Promise<void> {
  const { error } = await admin.from('ai_usage_log').insert({
    user_id: userId,
    project_id: projectId,
    feature,
    provider,
  });

  if (error) {
    if (error.code === '23514' && (feature === 'transcribe' || provider === 'openrouter')) {
      const safeFeature: AiFeatureName = feature === 'transcribe' ? 'ask' : feature;
      const safeProvider: AiProviderName = provider === 'openrouter' ? 'groq' : provider;
      const { error: fallbackErr } = await admin.from('ai_usage_log').insert({
        user_id: userId,
        project_id: projectId,
        feature: safeFeature,
        provider: safeProvider,
      });
      if (fallbackErr && !isMissingAiTable(fallbackErr)) {
        console.error('recordAiUsage fallback error:', fallbackErr);
      }
      return;
    }
    if (!isMissingAiTable(error)) {
      console.error('recordAiUsage error:', error);
    }
  }
}

/**
 * Atomically checks quota and records usage if allowed.
 */
export async function checkAndConsumeQuota(
  admin: Admin,
  userId: string,
  projectId: string | null,
  feature: AiFeatureName,
  provider: AiProviderName
): Promise<QuotaStatus> {
  const status = await checkQuota(admin, userId);
  if (!status.allowed) {
    return status;
  }

  await recordAiUsage(admin, userId, projectId, feature, provider);
  const nextUsed = status.used + 1;
  return {
    allowed: true,
    used: nextUsed,
    remaining: Math.max(0, DAILY_AI_QUOTA - nextUsed),
  };
}
