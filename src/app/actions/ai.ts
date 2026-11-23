'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { idSchema } from '@/lib/validation';
import { isAiConfigured } from '@/lib/ai/providers';
import {
  assertProjectAiAccess,
  assertWorkspaceAiAccess,
  checkQuota,
  isMissingAiTable,
} from '@/lib/ai/quota';
import {
  getProjectChunkCount,
  getWorkspaceChunkCounts,
} from '@/lib/ai/rag';

const toggleSchema = z.object({
  projectId: idSchema,
  enabled: z.boolean(),
});

export interface ToggleProjectAiResult {
  success: boolean;
  aiEnabled?: boolean;
  error?: string;
}

/**
 * Owner-only action to enable or disable Lumi AI on a project.
 * When disabling (`enabled === false`), immediately purges all rows in
 * `ai_document_chunks` for the project so sensitive data is removed from the AI index.
 */
export async function toggleProjectAiEnabled(
  projectId: string,
  enabled: boolean
): Promise<ToggleProjectAiResult> {
  const parsed = toggleSchema.safeParse({ projectId, enabled });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid input.',
    };
  }

  const access = await assertProjectAiAccess(parsed.data.projectId, {
    requireOwner: true,
    requireAiEnabled: false,
  });

  if (!access.ok) {
    return { success: false, error: access.error };
  }

  const { admin } = access;

  const { error: updateError } = await admin
    .from('projects')
    .update({ ai_enabled: parsed.data.enabled })
    .eq('id', parsed.data.projectId);

  if (updateError) {
    if (isMissingAiTable(updateError)) {
      return {
        success: false,
        error:
          'Lumi AI database migration has not been applied yet. Run supabase/migrations/2026-11-23-ai-rag-agents.sql in Supabase SQL Editor first.',
      };
    }
    return {
      success: false,
      error: 'Could not update Lumi AI setting for this project.',
    };
  }

  if (!parsed.data.enabled) {
    const { error: purgeError } = await admin
      .from('ai_document_chunks')
      .delete()
      .eq('project_id', parsed.data.projectId);

    if (purgeError && !isMissingAiTable(purgeError)) {
      console.error('toggleProjectAiEnabled purge error:', purgeError);
    }
  }

  revalidatePath(`/projects/${parsed.data.projectId}`);
  return { success: true, aiEnabled: parsed.data.enabled };
}

export interface ProjectAiStatus {
  aiEnabled: boolean;
  chunkCount: number;
  isConfigured: boolean;
  remainingQuota: number;
  error?: string;
}

/**
 * Returns Lumi AI status for a project (privacy toggle state, indexed chunk count,
 * provider configuration flag, and the caller's remaining daily quota).
 */
export async function getProjectAiStatus(
  projectId: string
): Promise<ProjectAiStatus> {
  if (!idSchema.safeParse(projectId).success) {
    return {
      aiEnabled: false,
      chunkCount: 0,
      isConfigured: isAiConfigured(),
      remainingQuota: 0,
      error: 'Invalid project ID.',
    };
  }

  const access = await assertProjectAiAccess(projectId, {
    requireOwner: false,
    requireAiEnabled: false,
  });

  if (!access.ok) {
    return {
      aiEnabled: false,
      chunkCount: 0,
      isConfigured: isAiConfigured(),
      remainingQuota: 0,
      error: access.error,
    };
  }

  const [chunkCount, quota] = await Promise.all([
    getProjectChunkCount(access.admin, projectId),
    checkQuota(access.admin, access.userId),
  ]);

  return {
    aiEnabled: access.project.ai_enabled,
    chunkCount,
    isConfigured: isAiConfigured(),
    remainingQuota: quota.remaining,
  };
}

export interface WorkspaceAiStatus {
  projectCount: number;
  disabledProjectCount: number;
  chunkCount: number;
  isConfigured: boolean;
  remainingQuota: number;
  error?: string;
}

/**
 * Returns workspace-level Lumi AI status across the signed-in user's authorized
 * non-archived projects (used by the Homepage / Dashboard Lumi assistant).
 */
export async function getWorkspaceAiStatus(): Promise<WorkspaceAiStatus> {
  const access = await assertWorkspaceAiAccess();

  if (!access.ok) {
    return {
      projectCount: 0,
      disabledProjectCount: 0,
      chunkCount: 0,
      isConfigured: isAiConfigured(),
      remainingQuota: 0,
      error: access.error,
    };
  }

  const projectIds = access.projects.map((p) => p.id);
  const [counts, quota] = await Promise.all([
    getWorkspaceChunkCounts(access.admin, projectIds),
    checkQuota(access.admin, access.profile.id),
  ]);

  return {
    projectCount: access.projects.length,
    disabledProjectCount: access.disabledProjectCount,
    chunkCount: counts.totalChunks,
    isConfigured: isAiConfigured(),
    remainingQuota: quota.remaining,
  };
}
