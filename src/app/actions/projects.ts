'use server';

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { createInAppNotification } from '@/lib/notify';
import { collectAttachmentPaths, removeAttachmentFiles } from '@/lib/attachment-files';
import { logActivity, quoteTitle } from '@/lib/activity';
import { removeUserFromTaskAssignees } from '@/lib/task-assignees-server';
import { check, idSchema, createProjectSchema, editProjectSchema } from '@/lib/validation';
import { normalizeProjectDomains } from '@/lib/domains';

// ---- Helpers ----

function isMissingDomainsColumn(
  error: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!error) return false;
  const message = (error.message ?? '').toLowerCase();
  if (!message.includes('domains')) return false;
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    message.includes('does not exist') ||
    message.includes('could not find')
  );
}

async function requireOwner() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error('Not authenticated.');

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  if (!profile || !profile.is_owner || profile.is_active === false) {
    throw new Error('Unauthorized: Owner access required.');
  }

  return { user, profile, supabase, admin };
}

/** Display names for the given profile ids, in the same order (for activity summaries). */
async function displayNames(admin: ReturnType<typeof createAdminClient>, ids: string[]) {
  if (ids.length === 0) return [];
  const { data } = await admin.from('profiles').select('id, display_name').in('id', ids);
  const byId = new Map((data || []).map((p) => [p.id as string, (p.display_name as string) || 'someone']));
  return ids.map((id) => byId.get(id) || 'someone');
}

function listNames(names: string[]) {
  if (names.length <= 1) return names[0] || '';
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`;
}

// ---- Project Actions ----

export async function createProject(data: {
  name: string;
  description?: string;
  targetVenue: string;
  journalTier?: string;
  venueName?: string;
  overleafLink: string;
  collaboratorIds?: string[];
  domains?: string[];
}) {
  const input = check(createProjectSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;
  const normalizedDomains = normalizeProjectDomains(input.data.domains);

  try {
    const { user, profile, admin } = await requireOwner();

    const insertPayload: Record<string, any> = {
      name: data.name,
      description: data.description || null,
      target_venue: data.targetVenue,
      overleaf_link: data.overleafLink,
      owner_id: user.id,
      published_venue_name: data.venueName || null,
      domains: normalizedDomains,
    };

    if (data.journalTier) {
      insertPayload.journal_tier = data.journalTier;
    }

    let { data: project, error } = await admin
      .from('projects')
      .insert(insertPayload)
      .select()
      .single();

    for (let attempt = 0; attempt < 2 && error; attempt++) {
      if ('domains' in insertPayload && isMissingDomainsColumn(error)) {
        delete insertPayload.domains;
      } else if (
        'journal_tier' in insertPayload &&
        (error.message ?? '').toLowerCase().includes('journal_tier')
      ) {
        delete insertPayload.journal_tier;
        if (!insertPayload.published_venue_name && data.journalTier) {
          insertPayload.published_venue_name = data.journalTier;
        }
      } else {
        break;
      }

      const res = await admin.from('projects').insert(insertPayload).select().single();
      project = res.data;
      error = res.error;
    }

    if (error && error.message.includes('projects_target_venue_check')) {
      const fallbackVenueMap: Record<string, string> = {
        'International Conferences': 'International Conference',
        'International Journals': 'Journal',
        'A* Conferences': 'A* Conference',
      };
      if (fallbackVenueMap[insertPayload.target_venue]) {
        insertPayload.target_venue = fallbackVenueMap[insertPayload.target_venue];
        const res = await admin.from('projects').insert(insertPayload).select().single();
        project = res.data;
        error = res.error;
      }
    }

    if (error) return { error: error.message };

    after(() =>
      logActivity({
        projectId: project.id,
        actorId: user.id,
        action: 'project_created',
        summary: `created the project ${quoteTitle(project.name)}`,
      })
    );

    // Add collaborators if any
    if (data.collaboratorIds && data.collaboratorIds.length > 0) {
      const memberRows = data.collaboratorIds.map((userId) => ({
        project_id: project.id,
        user_id: userId,
      }));

      const { error: membersError } = await admin.from('project_members').insert(memberRows);
      const collaboratorIds = data.collaboratorIds;

      if (!membersError) {
        after(async () => {
          const names = await displayNames(
            admin,
            collaboratorIds.filter((id) => id !== user.id)
          );
          if (names.length === 0) return;
          await logActivity({
            projectId: project.id,
            actorId: user.id,
            action: 'member_added',
            summary: `added ${listNames(names)}`,
          });
        });
      }

      // Runs after the response is sent (next/server `after`) so the UI doesn't wait
      // on notifications/emails. Same recipients and content as before.
      after(async () => {
        try {
          // Send in-app notification to each added collaborator
          // All recipients in parallel (each also gets an email)
          await Promise.all(
            collaboratorIds
              .filter((collabId) => collabId !== user.id)
              .map((collabId) =>
                createInAppNotification({
                  userId: collabId,
                  type: 'project_added',
                  title: `Added to project: ${project.name}`,
                  message: `${profile.display_name} added you to "${project.name}".`,
                  projectId: project.id,
                })
              )
          );
        } catch (err) {
          console.error('Post-response createProject notification error:', err);
        }
      });
    }

    revalidatePath('/dashboard');
    return { success: true, projectId: project.id };
  } catch (err: any) {
    console.error('createProject error:', err);
    return { error: err.message || 'Failed to create project.' };
  }
}

/** Short phrases for the activity feed, e.g. 'changed status to "Submitted"'. */
function describeProjectChanges(previous: Record<string, unknown>, next: Record<string, unknown>) {
  const changed = (key: string) =>
    key in next && (next[key] ?? null) !== (previous[key] ?? null);
  const str = (key: string) => {
    const v = next[key];
    return typeof v === 'string' ? v : v == null ? '' : String(v);
  };
  const changes: string[] = [];
  if (changed('name')) changes.push(`renamed the project to ${quoteTitle(str('name'))}`);
  if (changed('status')) changes.push(`changed status to ${quoteTitle(str('status'))}`);
  if (changed('target_venue')) changes.push(`changed the target venue to ${quoteTitle(str('target_venue'))}`);
  if (changed('journal_tier'))
    changes.push(str('journal_tier') ? `set the journal tier to ${str('journal_tier')}` : 'removed the journal tier');
  if (changed('published_venue_name'))
    changes.push(
      str('published_venue_name')
        ? `set the venue name to ${quoteTitle(str('published_venue_name'))}`
        : 'removed the venue name'
    );
  if (changed('description')) changes.push('updated the description');
  if (changed('overleaf_link')) changes.push('updated the paper link');
  if (changed('publication_link'))
    changes.push(str('publication_link') ? 'updated the publication link' : 'removed the publication link');
  if ('domains' in next) {
    const prevDomains = normalizeProjectDomains(previous.domains);
    const nextDomains = normalizeProjectDomains(next.domains);
    const domainsChanged =
      prevDomains.length !== nextDomains.length ||
      prevDomains.some((domain, index) => domain !== nextDomains[index]);
    if (domainsChanged) {
      changes.push(
        nextDomains.length > 0
          ? 'updated the research domains'
          : 'cleared the research domains'
      );
    }
  }
  return changes;
}

export async function editProject(
  projectId: string,
  data: {
    name?: string;
    description?: string;
    targetVenue?: string;
    journalTier?: string;
    overleafLink?: string;
    status?: string;
    publishedVenueName?: string;
    publicationLink?: string;
    domains?: string[];
  }
) {
  if (check(idSchema, projectId).error) return { error: 'Invalid id.' };
  const input = check(editProjectSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;

  try {
    // Previous values (fetched alongside the permission check) to describe what changed
    const [{ profile, admin }, previousRes] = await Promise.all([
      requireOwner(),
      createAdminClient().from('projects').select('*').eq('id', projectId).maybeSingle(),
    ]);
    const previous = previousRes.data as Record<string, unknown> | null;
    if (!previous) return { error: 'Project not found.' };
    if (previous.archived_at != null) {
      return { error: 'Archived projects cannot be edited.' };
    }

    const updateData: Record<string, any> = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.description !== undefined) updateData.description = data.description || null;
    if (data.targetVenue !== undefined) updateData.target_venue = data.targetVenue;
    if (data.journalTier !== undefined) {
      updateData.journal_tier = data.journalTier || null;
    }
    if (data.overleafLink !== undefined) updateData.overleaf_link = data.overleafLink;
    if (data.status !== undefined) updateData.status = data.status;
    if (data.publishedVenueName !== undefined)
      updateData.published_venue_name = data.publishedVenueName || null;
    if (data.publicationLink !== undefined)
      updateData.publication_link = data.publicationLink || null;
    if (input.data.domains !== undefined) {
      updateData.domains = normalizeProjectDomains(input.data.domains);
    }

    let { error } = await admin
      .from('projects')
      .update(updateData)
      .eq('id', projectId);

    for (let attempt = 0; attempt < 2 && error; attempt++) {
      if ('domains' in updateData && isMissingDomainsColumn(error)) {
        delete updateData.domains;
        if (Object.keys(updateData).length === 0) {
          return {
            error:
              'Research domains are not enabled yet. Run the research domains SQL migration first.',
          };
        }
      } else if (
        'journal_tier' in updateData &&
        (error.message ?? '').toLowerCase().includes('journal_tier')
      ) {
        delete updateData.journal_tier;
        if (!updateData.published_venue_name && data.journalTier) {
          updateData.published_venue_name = data.journalTier;
        }
        if (Object.keys(updateData).length === 0) {
          break;
        }
      } else {
        break;
      }

      const res = await admin.from('projects').update(updateData).eq('id', projectId);
      error = res.error;
    }

    if (error && error.message.includes('projects_target_venue_check')) {
      const fallbackVenueMap: Record<string, string> = {
        'International Conferences': 'International Conference',
        'International Journals': 'Journal',
        'A* Conferences': 'A* Conference',
      };
      if (updateData.target_venue && fallbackVenueMap[updateData.target_venue]) {
        updateData.target_venue = fallbackVenueMap[updateData.target_venue];
        const res = await admin.from('projects').update(updateData).eq('id', projectId);
        error = res.error;
      }
    }

    if (error) return { error: error.message };

    // Activity entry describing what changed (skipped when nothing did)
    if (previous) {
      const changes = describeProjectChanges(previous, updateData);
      if (changes.length > 0) {
        after(() =>
          logActivity({
            projectId,
            actorId: profile.id,
            action: 'project_updated',
            summary:
              changes.length > 3
                ? `${changes.slice(0, 3).join(', ')} and made other changes`
                : changes.join(', '),
          })
        );
      }
    }

    // Runs after the response is sent (next/server `after`) so the UI doesn't wait
    // on notifications/emails. Same recipients and content as before.
    after(async () => {
      try {
        // Notify all collaborators of this project
        try {
          const { data: members } = await admin
            .from('project_members')
            .select('user_id')
            .eq('project_id', projectId);

          const projectName = data.name || (await admin.from('projects').select('name').eq('id', projectId).single()).data?.name || 'Project';

          if (members) {
            // All recipients in parallel (each also gets an email)
            await Promise.all(
              members
                .filter((member) => member.user_id !== profile.id)
                .map((member) =>
                  createInAppNotification({
                    userId: member.user_id,
                    type: 'project_updated',
                    title: `Project updated: ${projectName}`,
                    message: `${profile.display_name} updated the project details.`,
                    projectId,
                  })
                )
            );
          }
        } catch (notifErr) {
          console.error('Failed to notify project collaborators:', notifErr);
        }
      } catch (err) {
        console.error('Post-response editProject notification error:', err);
      }
    });

    revalidatePath(`/projects/${projectId}`);
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('editProject error:', err);
    return { error: err.message || 'Failed to update project.' };
  }
}

export async function addCollaborator(projectId: string, userId: string) {
  if (check(idSchema, projectId).error || check(idSchema, userId).error) return { error: 'Invalid id.' };

  try {
    const { profile, admin } = await requireOwner();

    const { data: activeProject } = await admin
      .from('projects')
      .select('id, archived_at')
      .eq('id', projectId)
      .maybeSingle();

    if (!activeProject || activeProject.archived_at !== null) {
      return { error: 'Cannot modify collaborators on an archived or missing project.' };
    }

    const { error } = await admin.from('project_members').insert({
      project_id: projectId,
      user_id: userId,
    });

    if (error) {
      if (error.message.includes('duplicate')) {
        return { error: 'This user is already a member of this project.' };
      }
      return { error: error.message };
    }

    after(async () => {
      const [name] = await displayNames(admin, [userId]);
      await logActivity({
        projectId,
        actorId: profile.id,
        action: 'member_added',
        summary: `added ${name}`,
      });
    });

    // Runs after the response is sent (next/server `after`) so the UI doesn't wait
    // on notifications/emails. Same recipients and content as before.
    after(async () => {
      try {
        // Send in-app notification to the added member
        try {
          const { data: proj } = await admin
            .from('projects')
            .select('name')
            .eq('id', projectId)
            .single();

          if (userId !== profile.id) {
            await createInAppNotification({
              userId,
              type: 'project_added',
              title: `Added to project: ${proj?.name || 'Project'}`,
              message: `${profile.display_name} added you to "${proj?.name || 'the project'}".`,
              projectId,
            });
          }
        } catch (notifErr) {
          console.error('Failed to notify added collaborator:', notifErr);
        }
      } catch (err) {
        console.error('Post-response addCollaborator notification error:', err);
      }
    });

    revalidatePath(`/projects/${projectId}`);
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('addCollaborator error:', err);
    return { error: err.message || 'Failed to add collaborator.' };
  }
}

export async function removeCollaborator(projectId: string, userId: string) {
  if (check(idSchema, projectId).error || check(idSchema, userId).error) return { error: 'Invalid id.' };

  try {
    const { profile, admin } = await requireOwner();

    const { data: activeProject } = await admin
      .from('projects')
      .select('id, archived_at')
      .eq('id', projectId)
      .maybeSingle();

    if (!activeProject || activeProject.archived_at !== null) {
      return { error: 'Cannot modify collaborators on an archived or missing project.' };
    }

    // Remove membership
    const { error: removeError } = await admin
      .from('project_members')
      .delete()
      .eq('project_id', projectId)
      .eq('user_id', userId);

    if (removeError) {
      return { error: removeError.message };
    }

    // Unassign their tasks (preserves shared tasks for remaining co-assignees; recomputes completion)
    await removeUserFromTaskAssignees(admin, userId, projectId);

    after(async () => {
      const [name] = await displayNames(admin, [userId]);
      await logActivity({
        projectId,
        actorId: profile.id,
        action: 'member_removed',
        summary: `removed ${name}`,
      });
    });

    // Let the removed member know (in-app only). This also refreshes their open
    // dashboard live, so the project disappears without a reload.
    after(async () => {
      try {
        if (userId === profile.id) return;
        const { data: proj } = await admin
          .from('projects')
          .select('name')
          .eq('id', projectId)
          .single();

        await createInAppNotification({
          userId,
          type: 'project_updated',
          title: `Removed from project: ${proj?.name || 'Project'}`,
          message: `${profile.display_name || 'The admin'} removed you from "${proj?.name || 'the project'}".`,
          // No project link: they can't open it any more
          projectId: null,
          email: false,
        });
      } catch (err) {
        console.error('Post-response removeCollaborator notification error:', err);
      }
    });

    revalidatePath(`/projects/${projectId}`);
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('removeCollaborator error:', err);
    return { error: err.message || 'Failed to remove collaborator.' };
  }
}

export async function archiveProject(projectId: string) {
  if (check(idSchema, projectId).error) return { error: 'Invalid id.' };

  try {
    const { profile, admin } = await requireOwner();

    const { error: archiveError } = await admin
      .from('projects')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', projectId);

    if (!archiveError) {
      after(() =>
        logActivity({
          projectId,
          actorId: profile.id,
          action: 'project_archived',
          summary: 'archived the project',
        })
      );
    }

    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('archiveProject error:', err);
    return { error: err.message || 'Failed to archive project.' };
  }
}

export async function unarchiveProject(projectId: string) {
  if (check(idSchema, projectId).error) return { error: 'Invalid id.' };

  try {
    const { profile, admin } = await requireOwner();

    const { error: unarchiveError } = await admin
      .from('projects')
      .update({ archived_at: null })
      .eq('id', projectId);

    if (!unarchiveError) {
      after(() =>
        logActivity({
          projectId,
          actorId: profile.id,
          action: 'project_unarchived',
          summary: 'restored the project from the archive',
        })
      );
    }

    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('unarchiveProject error:', err);
    return { error: err.message || 'Failed to unarchive project.' };
  }
}

export async function deleteProject(projectId: string) {
  if (check(idSchema, projectId).error) return { error: 'Invalid id.' };

  try {
    const { admin } = await requireOwner();

    // Collect all task attachments + direct project files (removed from Storage after the delete)
    const [attachmentPaths, projectFilesRes] = await Promise.all([
      collectAttachmentPaths(admin, { projectId }),
      admin.from('project_files').select('storage_path').eq('project_id', projectId),
    ]);
    const projectFilePaths =
      projectFilesRes.error || !projectFilesRes.data
        ? []
        : projectFilesRes.data
            .map((row) => row.storage_path)
            .filter((p): p is string => typeof p === 'string' && p.length > 0);
    const storagePathsToRemove = [...new Set([...attachmentPaths, ...projectFilePaths])];

    const { error } = await admin.from('projects').delete().eq('id', projectId);

    if (error) return { error: error.message };

    if (storagePathsToRemove.length) {
      after(() => removeAttachmentFiles(createAdminClient(), storagePathsToRemove));
    }

    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: unknown) {
    console.error('deleteProject error:', err);
    return { error: err instanceof Error ? err.message : 'Failed to delete project.' };
  }
}
