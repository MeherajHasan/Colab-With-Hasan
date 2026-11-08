'use server';

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { createInAppNotification } from '@/lib/notify';
import { check, idSchema, createProjectSchema, editProjectSchema } from '@/lib/validation';

// ---- Helpers ----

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

  if (!profile || !profile.is_owner) {
    throw new Error('Unauthorized: Owner access required.');
  }

  return { user, profile, supabase, admin };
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
}) {
  const input = check(createProjectSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;

  try {
    const { user, profile, admin } = await requireOwner();

    const insertPayload: Record<string, any> = {
      name: data.name,
      description: data.description || null,
      target_venue: data.targetVenue,
      overleaf_link: data.overleafLink,
      owner_id: user.id,
      published_venue_name: data.venueName || null,
    };

    if (data.journalTier) {
      insertPayload.journal_tier = data.journalTier;
    }

    let { data: project, error } = await admin
      .from('projects')
      .insert(insertPayload)
      .select()
      .single();

    if (error && error.message.includes('journal_tier')) {
      delete insertPayload.journal_tier;
      if (!insertPayload.published_venue_name && data.journalTier) {
        insertPayload.published_venue_name = data.journalTier;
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

    // Add collaborators if any
    if (data.collaboratorIds && data.collaboratorIds.length > 0) {
      const memberRows = data.collaboratorIds.map((userId) => ({
        project_id: project.id,
        user_id: userId,
      }));

      await admin.from('project_members').insert(memberRows);
      const collaboratorIds = data.collaboratorIds;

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
  }
) {
  if (check(idSchema, projectId).error) return { error: 'Invalid id.' };
  const input = check(editProjectSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;

  try {
    const { profile, admin } = await requireOwner();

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

    let { error } = await admin
      .from('projects')
      .update(updateData)
      .eq('id', projectId);

    if (error && error.message.includes('journal_tier')) {
      delete updateData.journal_tier;
      if (!updateData.published_venue_name && data.journalTier) {
        updateData.published_venue_name = data.journalTier;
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

    // Remove membership
    const { error: removeError } = await admin
      .from('project_members')
      .delete()
      .eq('project_id', projectId)
      .eq('user_id', userId);

    if (removeError) {
      return { error: removeError.message };
    }

    // Unassign their tasks (FR9a)
    await admin
      .from('tasks')
      .update({ assigned_to: null })
      .eq('project_id', projectId)
      .eq('assigned_to', userId);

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
    const { admin } = await requireOwner();

    await admin
      .from('projects')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', projectId);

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
    const { admin } = await requireOwner();

    await admin
      .from('projects')
      .update({ archived_at: null })
      .eq('id', projectId);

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

    const { error } = await admin.from('projects').delete().eq('id', projectId);

    if (error) return { error: error.message };

    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('deleteProject error:', err);
    return { error: err.message || 'Failed to delete project.' };
  }
}
