import { NextResponse } from 'next/server';
import { z } from 'zod';
import { idSchema } from '@/lib/validation';
import type { AiPlanResponse } from '@/lib/types';
import { parseAiJsonBody } from '@/lib/ai/http';
import { AiUserFacingError, isAiConfigured } from '@/lib/ai/providers';
import {
  assertProjectAiAccess,
  checkQuota,
  DAILY_AI_QUOTA,
  recordAiUsage,
} from '@/lib/ai/quota';
import { runAgentTaskPlanner } from '@/lib/ai/agent-planner';

export const maxDuration = 60;

const MAX_PLAN_BODY_BYTES = 8 * 1024;

const planRequestSchema = z.object({
  projectId: idSchema,
  goal: z
    .string()
    .trim()
    .min(5, 'Describe your milestone or planning goal (at least 5 characters).')
    .max(3000, 'Planning goal is too long (max 3,000 characters).'),
});

export async function POST(request: Request) {
  const bodyResult = await parseAiJsonBody(request, MAX_PLAN_BODY_BYTES);
  if (bodyResult.response) {
    return bodyResult.response;
  }

  const parsed = planRequestSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid request parameters.' },
      { status: 400 }
    );
  }

  const { projectId, goal } = parsed.data;

  // Strictly Owner-only + per-project AI privacy check
  const access = await assertProjectAiAccess(projectId, {
    requireOwner: true,
    requireAiEnabled: true,
  });

  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  if (!isAiConfigured()) {
    return NextResponse.json(
      {
        error:
          'Lumi AI is not configured yet. Add GEMINI_API_KEY or GROQ_API_KEY to your environment variables.',
      },
      { status: 503 }
    );
  }

  const { admin, userId } = access;

  const quota = await checkQuota(admin, userId);
  if (!quota.allowed) {
    return NextResponse.json(
      {
        error: `You have reached your daily Lumi AI limit (${DAILY_AI_QUOTA} requests per 24 hours). Please try again later.`,
      },
      { status: 429 }
    );
  }

  try {
    const plan = await runAgentTaskPlanner({
      admin,
      projectId,
      ownerId: userId,
      goal,
    });

    await recordAiUsage(admin, userId, projectId, 'plan', plan.provider);

    const payload: AiPlanResponse = {
      summary: plan.summary,
      rationale: plan.rationale,
      tasks: plan.tasks,
      toolSteps: plan.toolSteps,
      provider: plan.provider,
      remainingQuota: Math.max(0, quota.remaining - 1),
    };

    return NextResponse.json(payload);
  } catch (err) {
    if (err instanceof AiUserFacingError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    console.error('[Lumi AI] /api/ai/plan unexpected error:', err);
    return NextResponse.json(
      { error: 'Unable to generate a task plan right now. Please try again.' },
      { status: 500 }
    );
  }
}
