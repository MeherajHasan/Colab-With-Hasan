'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createInAppNotification } from '@/lib/notify';
import { sendEmail, meetingEmailHtml, appUrl } from '@/lib/email';
import { logActivity, quoteTitle } from '@/lib/activity';
import { check, idSchema } from '@/lib/validation';
import {
  normalizeGoogleMeetUrl,
  dhakaDateTimeToUtcIso,
  formatMeetingDateTimeDhaka,
  shouldSendImmediateMeetingEmail,
} from '@/lib/meetings';
import type { ProjectMeeting } from '@/lib/types';

const MISSING_SCHEMA_ERROR =
  'Meetings are not set up yet. Run supabase/migrations/2026-11-26-project-meetings.sql in Supabase SQL Editor first.';

// ---- Validation schemas ----

const meetingTopicSchema = z
  .string()
  .transform((s) => s.replace(/[\r\n]+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1, 'Meeting topic is required.')
      .max(200, 'Meeting topic is too long (max 200 characters).')
  );

const meetingDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Please pick a valid date (YYYY-MM-DD).');

const meetingTimeSchema = z
  .string()
  .trim()
  .regex(/^\d{2}:\d{2}$/, 'Please pick a valid time (HH:mm).');

const meetingDurationSchema = z
  .number({ error: 'Duration must be a number of minutes.' })
  .int('Duration must be a whole number of minutes.')
  .min(5, 'Duration must be at least 5 minutes.')
  .max(720, 'Duration cannot exceed 12 hours (720 minutes).');

const meetingNotesSchema = z
  .string()
  .trim()
  .max(1000, 'Agenda / notes are too long (max 1000 characters).')
  .nullable()
  .optional();

const meetingLinkOptionalSchema = z
  .string()
  .trim()
  .max(500, 'Meeting link is too long.')
  .optional();

const createMeetingSchema = z.object({
  projectId: idSchema,
  topic: meetingTopicSchema,
  date: meetingDateSchema,
  time: meetingTimeSchema,
  durationMinutes: meetingDurationSchema,
  meetingLink: meetingLinkOptionalSchema,
  notes: meetingNotesSchema,
});

const updateMeetingSchema = z.object({
  meetingId: idSchema,
  topic: meetingTopicSchema,
  date: meetingDateSchema,
  time: meetingTimeSchema,
  durationMinutes: meetingDurationSchema,
  meetingLink: meetingLinkOptionalSchema,
  notes: meetingNotesSchema,
});

// ---- Types & helpers ----

interface OwnerProfile {
  id: string;
  display_name: string | null;
  email: string | null;
  is_owner: boolean;
  is_active: boolean | null;
}

interface ProjectRow {
  id: string;
  name: string;
  owner_id: string;
  archived_at: string | null;
  meeting_link: string | null;
}

interface MeetingRecipient {
  id: string;
  display_name: string | null;
  email: string | null;
}

interface PostgrestErrorLike {
  code?: string;
  message?: string;
}

function isMissingMeetingsSchema(error: PostgrestErrorLike | null | undefined): boolean {
  if (!error) return false;
  if (
    error.code === '42P01' ||
    error.code === '42703' ||
    error.code === 'PGRST205' ||
    error.code === 'PGRST204'
  ) {
    return true;
  }
  const msg = error.message ?? '';
  return (
    /(project_meetings|meeting_link)/i.test(msg) &&
    /(does not exist|could not find|schema cache|relation|column)/i.test(msg)
  );
}

async function requireActiveOwner(): Promise<
  | {
      owner: { id: string; display_name: string | null; email: string | null };
      admin: ReturnType<typeof createAdminClient>;
      error?: undefined;
    }
  | { owner?: undefined; admin?: undefined; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: 'Not authenticated.' };
  }

  const admin = createAdminClient();
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('id, display_name, email, is_owner, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (profileError || !profile) {
    return { error: 'Profile not found.' };
  }

  const typed = profile as OwnerProfile;
  if (typed.is_active === false) {
    return { error: 'Your account is deactivated.' };
  }
  if (!typed.is_owner) {
    return { error: 'Unauthorized: Owner access required.' };
  }

  return {
    owner: {
      id: typed.id,
      display_name: typed.display_name,
      email: typed.email,
    },
    admin,
  };
}

/**
 * Returns all active (`is_active !== false`) profiles in `project_members` for `projectId`
 * PLUS `ownerId`, deduplicated by `id`.
 */
async function getActiveProjectRecipients(
  admin: ReturnType<typeof createAdminClient>,
  projectId: string,
  ownerId: string
): Promise<MeetingRecipient[]> {
  const { data: memberships, error: memErr } = await admin
    .from('project_members')
    .select('user_id')
    .eq('project_id', projectId);

  if (memErr) {
    console.error('meetings: failed to load project_members:', memErr);
  }

  const candidateIds = new Set<string>();
  for (const row of memberships ?? []) {
    const uid = (row as { user_id?: string | null }).user_id;
    if (uid) candidateIds.add(uid);
  }
  if (ownerId) {
    candidateIds.add(ownerId);
  }

  const ids = [...candidateIds];
  if (ids.length === 0) return [];

  const { data: profiles, error: profErr } = await admin
    .from('profiles')
    .select('id, display_name, email, is_active')
    .in('id', ids);

  if (profErr) {
    console.error('meetings: failed to load recipient profiles:', profErr);
    return [];
  }

  const deduped = new Map<string, MeetingRecipient>();
  for (const p of profiles ?? []) {
    const row = p as {
      id: string;
      display_name: string | null;
      email: string | null;
      is_active: boolean | null;
    };
    if (row.is_active === false) continue;
    if (!deduped.has(row.id)) {
      deduped.set(row.id, {
        id: row.id,
        display_name: row.display_name,
        email: row.email,
      });
    }
  }

  return [...deduped.values()];
}

async function sendMeetingEmailsToRecipients(params: {
  recipients: MeetingRecipient[];
  projectId: string;
  projectName: string;
  topic: string;
  dateLabel: string;
  timeRangeLabel: string;
  durationMinutes: number;
  meetingLink: string;
  notes?: string | null;
  kind: 'scheduled_soon' | 'reminder_1day' | 'updated_soon';
}): Promise<void> {
  const projectUrl = `${appUrl()}/projects/${params.projectId}?tab=meetings`;
  const subjectPrefix =
    params.kind === 'reminder_1day'
      ? 'Meeting reminder'
      : params.kind === 'updated_soon'
        ? 'Meeting updated'
        : 'Meeting scheduled';
  const safeSubjectTopic = params.topic.replace(/[\r\n]+/g, ' ').trim();
  const safeSubjectProject = params.projectName.replace(/[\r\n]+/g, ' ').trim();
  const subject = `${subjectPrefix}: ${safeSubjectTopic} (${safeSubjectProject}) — ColabWithHasan`;

  // Sequential to respect Resend per-second rate limits (sendEmail retries automatically)
  for (const recipient of params.recipients) {
    const email = recipient.email?.trim();
    if (!email) continue;
    try {
      const result = await sendEmail({
        to: email,
        subject,
        html: meetingEmailHtml({
          recipientName: recipient.display_name,
          projectName: params.projectName,
          topic: params.topic,
          dateLabel: params.dateLabel,
          timeRangeLabel: params.timeRangeLabel,
          durationMinutes: params.durationMinutes,
          meetingLink: params.meetingLink,
          notes: params.notes,
          projectUrl,
          kind: params.kind,
        }),
      });
      if (result && 'error' in result && result.error) {
        console.error('meetings: email send error for', email, result.error);
      }
    } catch (err) {
      console.error('meetings: unexpected email exception for', email, err);
    }
  }
}

/**
 * When a project's permanent Google Meet link changes, notifies active collaborators + owner
 * in-app (when `sendInAppLinkNotice` is true) and immediately emails them with the new link
 * for any ongoing or soon-starting (`shouldSendImmediateMeetingEmail`) meetings — atomically
 * stamping `reminder_sent_at` where null so the daily cron does not send a duplicate email.
 */
async function notifyImmediateMeetingsForLinkChange(params: {
  bgAdmin: ReturnType<typeof createAdminClient>;
  projectId: string;
  projectName: string;
  ownerId: string;
  meetingLink: string;
  excludeMeetingId?: string;
  sendInAppLinkNotice: boolean;
  existingRecipients?: MeetingRecipient[];
}): Promise<void> {
  const nowMs = Date.now();
  const lookbackIso = new Date(nowMs - 12 * 60 * 60 * 1000).toISOString();

  const { data: candidateRows, error: upcomingErr } = await params.bgAdmin
    .from('project_meetings')
    .select('id, topic, notes, starts_at, duration_minutes, reminder_sent_at')
    .eq('project_id', params.projectId)
    .gt('starts_at', lookbackIso)
    .order('starts_at', { ascending: true })
    .limit(100);

  if (upcomingErr) {
    if (!isMissingMeetingsSchema(upcomingErr)) {
      console.error('meetings: active meetings check failed on link update:', upcomingErr);
    }
    return;
  }

  type CandidateMeetingRow = {
    id: string;
    topic: string;
    notes: string | null;
    starts_at: string;
    duration_minutes: number;
    reminder_sent_at: string | null;
  };

  const activeMeetings = ((candidateRows ?? []) as CandidateMeetingRow[]).filter((m) => {
    const mStart = new Date(m.starts_at).getTime();
    if (Number.isNaN(mStart)) return false;
    const mEnd = mStart + Math.max(5, Number(m.duration_minutes) || 60) * 60_000;
    return mEnd > nowMs;
  });

  if (activeMeetings.length === 0) return;

  const immediateMeetings = activeMeetings.filter((m) => {
    if (params.excludeMeetingId && m.id === params.excludeMeetingId) return false;
    const mStart = new Date(m.starts_at).getTime();
    const mEnd = mStart + Math.max(5, Number(m.duration_minutes) || 60) * 60_000;
    return shouldSendImmediateMeetingEmail(mStart, mEnd, nowMs);
  });

  if (!params.sendInAppLinkNotice && immediateMeetings.length === 0) return;

  const recipients =
    params.existingRecipients ??
    (await getActiveProjectRecipients(params.bgAdmin, params.projectId, params.ownerId));

  if (params.sendInAppLinkNotice) {
    for (const recipient of recipients) {
      await createInAppNotification({
        userId: recipient.id,
        type: 'meeting_updated',
        title: `Google Meet link updated: ${params.projectName}`,
        message: `The permanent Google Meet link for ${params.projectName} was updated. Use the new link for ongoing and upcoming meetings.`,
        projectId: params.projectId,
        email: false,
      });
    }
  }

  for (const meeting of immediateMeetings) {
    // Atomically stamp reminder_sent_at if still null so the daily cron will not double-email
    if (meeting.reminder_sent_at === null) {
      const { error: claimErr } = await params.bgAdmin
        .from('project_meetings')
        .update({ reminder_sent_at: new Date().toISOString() })
        .eq('id', meeting.id)
        .is('reminder_sent_at', null);

      if (claimErr) {
        console.error(
          'meetings: could not stamp reminder_sent_at on link update:',
          meeting.id,
          claimErr
        );
      }
    }

    const { dateLabel, timeRangeLabel } = formatMeetingDateTimeDhaka(
      meeting.starts_at,
      meeting.duration_minutes
    );
    await sendMeetingEmailsToRecipients({
      recipients,
      projectId: params.projectId,
      projectName: params.projectName,
      topic: meeting.topic,
      dateLabel,
      timeRangeLabel,
      durationMinutes: meeting.duration_minutes,
      meetingLink: params.meetingLink,
      notes: meeting.notes,
      kind: 'updated_soon',
    });
  }
}

// ---- Server Actions ----

export async function createMeeting(input: {
  projectId: string;
  topic: string;
  date: string;
  time: string;
  durationMinutes: number;
  meetingLink?: string;
  notes?: string | null;
}): Promise<{
  success?: true;
  meeting?: ProjectMeeting;
  meetingLink?: string;
  emailSentImmediately?: boolean;
  error?: string;
}> {
  const auth = await requireActiveOwner();
  if (auth.error !== undefined) return { error: auth.error };
  const { owner, admin } = auth;

  const validated = check(createMeetingSchema, input);
  if (validated.error !== undefined) return { error: validated.error };
  const data = validated.data;

  const startsAtIso = dhakaDateTimeToUtcIso(data.date, data.time);
  if (!startsAtIso) {
    return { error: 'Please enter a valid date and time in Bangladesh Standard Time.' };
  }

  const nowMs = Date.now();
  const startMs = new Date(startsAtIso).getTime();
  const endMs = startMs + data.durationMinutes * 60_000;
  if (endMs <= nowMs) {
    return {
      error: 'Cannot schedule a meeting that has already ended. Please pick an upcoming date and time.',
    };
  }

  const isImmediateEmail = shouldSendImmediateMeetingEmail(startMs, endMs, nowMs);

  try {
    const { data: projectData, error: projErr } = await admin
      .from('projects')
      .select('id, name, owner_id, archived_at, meeting_link')
      .eq('id', data.projectId)
      .maybeSingle();

    if (projErr) {
      if (isMissingMeetingsSchema(projErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: projErr.message };
    }

    const project = projectData as ProjectRow | null;
    if (!project) return { error: 'Project not found.' };
    if (project.archived_at) {
      return { error: 'Cannot schedule meetings for an archived project.' };
    }

    // Resolve and validate permanent Google Meet link
    let effectiveLink: string;
    let linkChanged = false;
    const rawIncomingLink = data.meetingLink?.trim() ?? '';
    if (rawIncomingLink.length > 0) {
      const normalized = normalizeGoogleMeetUrl(rawIncomingLink);
      if (normalized.error !== undefined) return { error: normalized.error };
      effectiveLink = normalized.url;

      if (effectiveLink !== project.meeting_link) {
        const { error: linkUpdateErr } = await admin
          .from('projects')
          .update({
            meeting_link: effectiveLink,
            updated_at: new Date().toISOString(),
          })
          .eq('id', project.id);

        if (linkUpdateErr) {
          if (isMissingMeetingsSchema(linkUpdateErr)) return { error: MISSING_SCHEMA_ERROR };
          return { error: linkUpdateErr.message };
        }
        linkChanged = true;
      }
    } else {
      const existingRaw = project.meeting_link?.trim() ?? '';
      if (!existingRaw) {
        return { error: 'Please provide a permanent Google Meet link for this project.' };
      }
      const existingNorm = normalizeGoogleMeetUrl(existingRaw);
      if (existingNorm.error !== undefined) {
        return { error: 'Please provide a permanent Google Meet link for this project.' };
      }
      effectiveLink = existingNorm.url;
    }

    const normalizedNotes = data.notes && data.notes.trim().length > 0 ? data.notes.trim() : null;

    const { data: insertedData, error: insertErr } = await admin
      .from('project_meetings')
      .insert({
        project_id: project.id,
        topic: data.topic,
        notes: normalizedNotes,
        starts_at: startsAtIso,
        duration_minutes: data.durationMinutes,
        reminder_sent_at: isImmediateEmail ? new Date().toISOString() : null,
        created_by: owner.id,
      })
      .select('*')
      .single();

    if (insertErr) {
      if (isMissingMeetingsSchema(insertErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: insertErr.message };
    }

    const meeting = insertedData as ProjectMeeting;

    after(async () => {
      try {
        const { dateLabel, timeRangeLabel, fullLabel } = formatMeetingDateTimeDhaka(
          meeting.starts_at,
          meeting.duration_minutes
        );

        await logActivity({
          projectId: project.id,
          actorId: owner.id,
          action: 'meeting_scheduled',
          summary: `scheduled meeting ${quoteTitle(meeting.topic)} for ${fullLabel}`,
        });

        const bgAdmin = createAdminClient();
        const recipients = await getActiveProjectRecipients(bgAdmin, project.id, project.owner_id);

        for (const recipient of recipients) {
          await createInAppNotification({
            userId: recipient.id,
            type: 'meeting_scheduled',
            title: `Meeting scheduled: ${meeting.topic}`,
            message: `${dateLabel} · ${timeRangeLabel} (${meeting.duration_minutes} min) — ${project.name}`,
            projectId: project.id,
            email: false,
          });
        }

        if (isImmediateEmail) {
          await sendMeetingEmailsToRecipients({
            recipients,
            projectId: project.id,
            projectName: project.name,
            topic: meeting.topic,
            dateLabel,
            timeRangeLabel,
            durationMinutes: meeting.duration_minutes,
            meetingLink: effectiveLink,
            notes: meeting.notes,
            kind: 'scheduled_soon',
          });
        }

        if (linkChanged) {
          await notifyImmediateMeetingsForLinkChange({
            bgAdmin,
            projectId: project.id,
            projectName: project.name,
            ownerId: project.owner_id,
            meetingLink: effectiveLink,
            excludeMeetingId: meeting.id,
            sendInAppLinkNotice: false,
            existingRecipients: recipients,
          });
        }
      } catch (err) {
        console.error('[meetings] after() failed:', err);
      }
    });

    revalidatePath(`/projects/${project.id}`);

    return {
      success: true,
      meeting,
      meetingLink: effectiveLink,
      emailSentImmediately: isImmediateEmail,
    };
  } catch (err) {
    console.error('createMeeting failed:', err);
    return { error: 'Failed to schedule meeting.' };
  }
}

export async function updateMeeting(input: {
  meetingId: string;
  topic: string;
  date: string;
  time: string;
  durationMinutes: number;
  meetingLink?: string;
  notes?: string | null;
}): Promise<{
  success?: true;
  meeting?: ProjectMeeting;
  meetingLink?: string;
  emailSentImmediately?: boolean;
  error?: string;
}> {
  const auth = await requireActiveOwner();
  if (auth.error !== undefined) return { error: auth.error };
  const { owner, admin } = auth;

  const validated = check(updateMeetingSchema, input);
  if (validated.error !== undefined) return { error: validated.error };
  const data = validated.data;

  const startsAtIso = dhakaDateTimeToUtcIso(data.date, data.time);
  if (!startsAtIso) {
    return { error: 'Please enter a valid date and time in Bangladesh Standard Time.' };
  }

  try {
    const { data: existingData, error: existingErr } = await admin
      .from('project_meetings')
      .select('*')
      .eq('id', data.meetingId)
      .maybeSingle();

    if (existingErr) {
      if (isMissingMeetingsSchema(existingErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: existingErr.message };
    }

    const existing = existingData as ProjectMeeting | null;
    if (!existing) return { error: 'Meeting not found.' };

    const { data: projectData, error: projErr } = await admin
      .from('projects')
      .select('id, name, owner_id, archived_at, meeting_link')
      .eq('id', existing.project_id)
      .maybeSingle();

    if (projErr) {
      if (isMissingMeetingsSchema(projErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: projErr.message };
    }

    const project = projectData as ProjectRow | null;
    if (!project) return { error: 'Project not found.' };
    if (project.archived_at) {
      return { error: 'Cannot update meetings for an archived project.' };
    }

    const nowMs = Date.now();
    const startMs = new Date(startsAtIso).getTime();
    const endMs = startMs + data.durationMinutes * 60_000;
    const oldStartMs = new Date(existing.starts_at).getTime();
    const isStillUpcomingOrOngoing = endMs > nowMs;

    // Resolve and validate Google Meet link BEFORE any database writes
    let effectiveLink = '';
    let shouldPersistNewLink = false;
    const rawIncomingLink = data.meetingLink?.trim() ?? '';

    if (rawIncomingLink.length > 0) {
      const normalized = normalizeGoogleMeetUrl(rawIncomingLink);
      if (normalized.error !== undefined) return { error: normalized.error };
      effectiveLink = normalized.url;
      shouldPersistNewLink = effectiveLink !== project.meeting_link;
    } else if (project.meeting_link?.trim()) {
      const existingNorm = normalizeGoogleMeetUrl(project.meeting_link);
      effectiveLink = existingNorm.url ?? '';
    }

    if (isStillUpcomingOrOngoing && !effectiveLink) {
      return { error: 'Please provide a valid Google Meet link for this project.' };
    }

    let linkChanged = false;
    if (shouldPersistNewLink) {
      const { error: linkUpdateErr } = await admin
        .from('projects')
        .update({
          meeting_link: effectiveLink,
          updated_at: new Date().toISOString(),
        })
        .eq('id', project.id);

      if (linkUpdateErr) {
        if (isMissingMeetingsSchema(linkUpdateErr)) return { error: MISSING_SCHEMA_ERROR };
        return { error: linkUpdateErr.message };
      }
      linkChanged = true;
    }

    const normalizedNotes = data.notes && data.notes.trim().length > 0 ? data.notes.trim() : null;
    const timeChanged = oldStartMs !== startMs || existing.duration_minutes !== data.durationMinutes;
    const topicChanged = existing.topic !== data.topic;
    const notesChanged = (existing.notes ?? null) !== normalizedNotes;
    const meaningfulChange = timeChanged || linkChanged || topicChanged;

    const needsImmediateEmail = shouldSendImmediateMeetingEmail(startMs, endMs, nowMs);

    let nextReminderSentAt: string | null = existing.reminder_sent_at;
    let emailSentImmediately = false;

    if (isStillUpcomingOrOngoing && !needsImmediateEmail) {
      // Far enough in the future that the daily cron will catch it: reset so cron sends the updated reminder
      nextReminderSentAt = null;
    } else if (
      needsImmediateEmail &&
      effectiveLink &&
      (meaningfulChange || notesChanged || !existing.reminder_sent_at)
    ) {
      emailSentImmediately = true;
      nextReminderSentAt = new Date().toISOString();
    }

    const { data: updatedData, error: updateErr } = await admin
      .from('project_meetings')
      .update({
        topic: data.topic,
        notes: normalizedNotes,
        starts_at: startsAtIso,
        duration_minutes: data.durationMinutes,
        reminder_sent_at: nextReminderSentAt,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .select('*')
      .single();

    if (updateErr) {
      if (isMissingMeetingsSchema(updateErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: updateErr.message };
    }

    const meeting = updatedData as ProjectMeeting;

    after(async () => {
      try {
        const { dateLabel, timeRangeLabel, fullLabel } = formatMeetingDateTimeDhaka(
          meeting.starts_at,
          meeting.duration_minutes
        );

        await logActivity({
          projectId: project.id,
          actorId: owner.id,
          action: 'meeting_updated',
          summary: `updated meeting ${quoteTitle(meeting.topic)} (${fullLabel})`,
        });

        const bgAdmin = createAdminClient();
        let recipients: MeetingRecipient[] | undefined;

        if (isStillUpcomingOrOngoing && (meaningfulChange || notesChanged || emailSentImmediately)) {
          recipients = await getActiveProjectRecipients(bgAdmin, project.id, project.owner_id);

          for (const recipient of recipients) {
            await createInAppNotification({
              userId: recipient.id,
              type: 'meeting_updated',
              title: `Meeting updated: ${meeting.topic}`,
              message: `${dateLabel} · ${timeRangeLabel} (${meeting.duration_minutes} min) — ${project.name}`,
              projectId: project.id,
              email: false,
            });
          }

          if (emailSentImmediately && effectiveLink) {
            await sendMeetingEmailsToRecipients({
              recipients,
              projectId: project.id,
              projectName: project.name,
              topic: meeting.topic,
              dateLabel,
              timeRangeLabel,
              durationMinutes: meeting.duration_minutes,
              meetingLink: effectiveLink,
              notes: meeting.notes,
              kind: 'updated_soon',
            });
          }
        }

        // If the project's permanent Meet link changed while editing this meeting,
        // immediately notify & email collaborators about any OTHER ongoing/immediate meeting too.
        if (linkChanged && effectiveLink) {
          await notifyImmediateMeetingsForLinkChange({
            bgAdmin,
            projectId: project.id,
            projectName: project.name,
            ownerId: project.owner_id,
            meetingLink: effectiveLink,
            excludeMeetingId: emailSentImmediately ? meeting.id : undefined,
            sendInAppLinkNotice: false,
            existingRecipients: recipients,
          });
        }
      } catch (err) {
        console.error('[meetings] after() failed:', err);
      }
    });

    revalidatePath(`/projects/${project.id}`);

    return {
      success: true,
      meeting,
      meetingLink: effectiveLink || undefined,
      emailSentImmediately,
    };
  } catch (err) {
    console.error('updateMeeting failed:', err);
    return { error: 'Failed to update meeting.' };
  }
}

export async function updateProjectMeetingLink(
  projectId: string,
  rawMeetingLink: string
): Promise<{ success?: true; meetingLink?: string; error?: string }> {
  const auth = await requireActiveOwner();
  if (auth.error !== undefined) return { error: auth.error };
  const { owner, admin } = auth;

  const validatedId = check(idSchema, projectId);
  if (validatedId.error !== undefined) return { error: validatedId.error };

  const normalized = normalizeGoogleMeetUrl(rawMeetingLink);
  if (normalized.error !== undefined) return { error: normalized.error };
  const nextLink = normalized.url;

  try {
    const { data: projectData, error: projErr } = await admin
      .from('projects')
      .select('id, name, owner_id, archived_at, meeting_link')
      .eq('id', validatedId.data)
      .maybeSingle();

    if (projErr) {
      if (isMissingMeetingsSchema(projErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: projErr.message };
    }

    const project = projectData as ProjectRow | null;
    if (!project) return { error: 'Project not found.' };
    if (project.archived_at) {
      return { error: 'Cannot update the meeting link for an archived project.' };
    }

    const linkChanged = project.meeting_link !== nextLink;

    const { error: updateErr } = await admin
      .from('projects')
      .update({
        meeting_link: nextLink,
        updated_at: new Date().toISOString(),
      })
      .eq('id', project.id);

    if (updateErr) {
      if (isMissingMeetingsSchema(updateErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: updateErr.message };
    }

    after(async () => {
      try {
        await logActivity({
          projectId: project.id,
          actorId: owner.id,
          action: 'project_updated',
          summary: `updated the Google Meet link for ${quoteTitle(project.name)}`,
        });

        if (!linkChanged) return;

        await notifyImmediateMeetingsForLinkChange({
          bgAdmin: createAdminClient(),
          projectId: project.id,
          projectName: project.name,
          ownerId: project.owner_id,
          meetingLink: nextLink,
          sendInAppLinkNotice: true,
        });
      } catch (err) {
        console.error('[meetings] after() failed:', err);
      }
    });

    revalidatePath(`/projects/${project.id}`);

    return { success: true, meetingLink: nextLink };
  } catch (err) {
    console.error('updateProjectMeetingLink failed:', err);
    return { error: 'Failed to update Google Meet link.' };
  }
}

export async function deleteMeeting(
  meetingId: string
): Promise<{ success?: true; error?: string }> {
  const auth = await requireActiveOwner();
  if (auth.error !== undefined) return { error: auth.error };
  const { owner, admin } = auth;

  const validatedId = check(idSchema, meetingId);
  if (validatedId.error !== undefined) return { error: validatedId.error };

  try {
    const { data: existingData, error: existingErr } = await admin
      .from('project_meetings')
      .select('id, project_id, topic')
      .eq('id', validatedId.data)
      .maybeSingle();

    if (existingErr) {
      if (isMissingMeetingsSchema(existingErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: existingErr.message };
    }

    const existing = existingData as { id: string; project_id: string; topic: string } | null;
    if (!existing) return { error: 'Meeting not found.' };

    const { data: projectData, error: projErr } = await admin
      .from('projects')
      .select('id, archived_at')
      .eq('id', existing.project_id)
      .maybeSingle();

    if (projErr) {
      return { error: projErr.message };
    }

    const project = projectData as { id: string; archived_at: string | null } | null;
    if (!project) return { error: 'Project not found.' };
    if (project.archived_at) {
      return { error: 'Cannot delete meetings in an archived project.' };
    }

    const { error: deleteErr } = await admin
      .from('project_meetings')
      .delete()
      .eq('id', existing.id);

    if (deleteErr) {
      if (isMissingMeetingsSchema(deleteErr)) return { error: MISSING_SCHEMA_ERROR };
      return { error: deleteErr.message };
    }

    after(async () => {
      try {
        await logActivity({
          projectId: existing.project_id,
          actorId: owner.id,
          action: 'meeting_deleted',
          summary: `removed meeting ${quoteTitle(existing.topic)}`,
        });
      } catch (err) {
        console.error('[meetings] after() failed:', err);
      }
    });

    revalidatePath(`/projects/${existing.project_id}`);

    return { success: true };
  } catch (err) {
    console.error('deleteMeeting failed:', err);
    return { error: 'Failed to delete meeting.' };
  }
}
