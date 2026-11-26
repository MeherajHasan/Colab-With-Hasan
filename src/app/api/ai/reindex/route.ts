import { NextResponse } from 'next/server';
import { z } from 'zod';
import { idSchema } from '@/lib/validation';
import { parseAiJsonBody } from '@/lib/ai/http';
import { AiUserFacingError } from '@/lib/ai/providers';
import {
  assertProjectAiAccess,
  checkProjectReindexCooldown,
  checkQuota,
  DAILY_AI_QUOTA,
  recordAiUsage,
} from '@/lib/ai/quota';
import { reindexProjectKnowledge } from '@/lib/ai/rag';

export const maxDuration = 60;

const MAX_REINDEX_BODY_BYTES = 2 * 1024;

const reindexRequestSchema = z.object({
  projectId: idSchema,
});

export async function POST(request: Request) {
  const bodyResult = await parseAiJsonBody(request, MAX_REINDEX_BODY_BYTES);
  if (bodyResult.response) {
    return bodyResult.response;
  }

  const parsed = reindexRequestSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid project ID.' },
      { status: 400 }
    );
  }

  const { projectId } = parsed.data;

  const access = await assertProjectAiAccess(projectId, {
    requireOwner: false,
    requireAiEnabled: true,
  });

  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const { admin, userId, profile } = access;

  const quota = await checkQuota(admin, userId);
  if (!quota.allowed) {
    return NextResponse.json(
      {
        error: `You have reached your daily Lumi AI limit (${DAILY_AI_QUOTA} requests per 24 hours). Please try again later.`,
      },
      { status: 429 }
    );
  }

  // Per-project 2-minute cooldown (fails closed on unexpected DB errors)
  const cooldown = await checkProjectReindexCooldown(admin, projectId);
  if (!cooldown.allowed) {
    return NextResponse.json(
      {
        error:
          cooldown.error ||
          'Knowledge was just synced — please wait a couple of minutes before syncing again.',
      },
      { status: 429 }
    );
  }

  // Reserve quota & cooldown UPFRONT before running reindex so concurrent clicks cannot bypass limits
  const provider = process.env.GEMINI_API_KEY?.trim() ? 'gemini' : 'deterministic';
  await recordAiUsage(admin, userId, projectId, 'reindex', provider);

  try {
    const result = await reindexProjectKnowledge(admin, projectId);

    if (result.migrationMissing) {
      return NextResponse.json(
        {
          error: profile.is_owner
            ? 'The Lumi AI database tables are not set up yet. Run supabase/migrations/2026-11-23-ai-rag-agents.sql in Supabase SQL Editor first.'
            : 'Lumi AI knowledge indexing is not set up yet. Please contact the project owner.',
        },
        { status: 503 }
      );
    }

    return NextResponse.json({
      tasksIndexed: result.tasksIndexed,
      commentsIndexed: result.commentsIndexed,
      attachmentsIndexed: result.attachmentsIndexed,
      totalChunks: result.totalChunks,
      remainingQuota: Math.max(0, quota.remaining - 1),
    });
  } catch (err) {
    if (err instanceof AiUserFacingError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    console.error('[Lumi AI] /api/ai/reindex unexpected error:', err);
    return NextResponse.json(
      { error: 'Unable to sync project knowledge right now. Please try again.' },
      { status: 500 }
    );
  }
}
