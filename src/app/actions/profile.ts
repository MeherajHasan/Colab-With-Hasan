'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { check, LIMITS } from '@/lib/validation';

// Profile settings: display name, affiliation and profile picture.
// Browsers can't write to `profiles` directly (UPDATE is revoked), so every write here
// goes through the service-role client, always scoped to the signed-in user's own row.

const AVATAR_BUCKET = 'avatars';
const AVATAR_MAX_BYTES = 2 * 1024 * 1024; // 2 MB (the bucket enforces this too)
const AVATAR_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
} as const;
type AvatarType = keyof typeof AVATAR_TYPES;

const AFFILIATION_MAX = 200;

const updateProfileSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, 'Display name is required.')
    .max(LIMITS.displayName, `Display name is too long (max ${LIMITS.displayName} characters).`),
  affiliation: z
    .string()
    .trim()
    .max(AFFILIATION_MAX, `Affiliation is too long (max ${AFFILIATION_MAX} characters).`)
    .optional(),
});

const avatarUploadSchema = z.object({
  fileName: z.string().trim().min(1, 'File name is missing.').max(255, 'File name is too long.'),
  size: z
    .number()
    .int()
    .positive('The file is empty.')
    .max(AVATAR_MAX_BYTES, 'The picture is too large (max 2 MB).'),
  type: z.enum(Object.keys(AVATAR_TYPES) as [AvatarType, ...AvatarType[]], {
    error: 'Only PNG, JPEG, WebP or GIF pictures are allowed.',
  }),
});

/** `<userId>/<uuid>.<ext>` — exactly the shape createAvatarUpload hands out. */
const avatarPathSchema = z
  .string()
  .max(200, 'Invalid file path.')
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/i,
    'Invalid file path.'
  );

/** The signed-in, active user. Returns an error message instead when that's not the case. */
async function getSignedInUser(): Promise<{ userId: string; error?: undefined } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: 'You are not signed in.' };

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('id, is_active')
    .eq('id', user.id)
    .maybeSingle();
  if (!profile) return { error: 'Profile not found.' };
  if (!profile.is_active) return { error: 'This account is deactivated.' };

  return { userId: user.id };
}

/** Storage path of one of the user's own avatars, taken from its public URL (or null). */
function avatarPathFromUrl(url: string | null | undefined, userId: string): string | null {
  if (!url) return null;
  const marker = `/storage/v1/object/public/${AVATAR_BUCKET}/`;
  const index = url.indexOf(marker);
  if (index === -1) return null;
  const path = decodeURIComponent(url.slice(index + marker.length).split('?')[0]);
  return path.startsWith(`${userId}/`) && avatarPathSchema.safeParse(path).success ? path : null;
}

function revalidateProfile() {
  revalidatePath('/settings');
  revalidatePath('/', 'layout');
}

/** Change the signed-in user's display name and affiliation (empty affiliation = none). */
export async function updateProfile(data: { displayName: string; affiliation?: string }) {
  const input = check(updateProfileSchema, data);
  if (input.error !== undefined) return { error: input.error };

  const caller = await getSignedInUser();
  if (caller.error !== undefined) return { error: caller.error };

  const displayName = input.data.displayName;
  const affiliation = input.data.affiliation ? input.data.affiliation : null;

  const admin = createAdminClient();
  const { error } = await admin
    .from('profiles')
    .update({ display_name: displayName, affiliation })
    .eq('id', caller.userId);
  if (error) return { error: 'Could not save your profile. Please try again.' };

  revalidateProfile();
  return { success: true as const, displayName, affiliation };
}

/**
 * Step 1 of changing the profile picture: checks the file's size and type and returns a
 * one-time signed URL the browser uploads the file to directly (so the file never goes
 * through a server action).
 */
export async function createAvatarUpload(data: { fileName: string; size: number; type: string }) {
  const input = check(avatarUploadSchema, data);
  if (input.error !== undefined) return { error: input.error };

  const caller = await getSignedInUser();
  if (caller.error !== undefined) return { error: caller.error };

  const path = `${caller.userId}/${randomUUID()}.${AVATAR_TYPES[input.data.type]}`;
  const admin = createAdminClient();
  const { data: signed, error } = await admin.storage
    .from(AVATAR_BUCKET)
    .createSignedUploadUrl(path);
  if (error || !signed) return { error: 'Could not start the upload. Please try again.' };

  return { success: true as const, path: signed.path, token: signed.token };
}

/** Step 2: after the browser uploaded the file, make it the user's profile picture. */
export async function saveAvatar(path: string) {
  const input = check(avatarPathSchema, path);
  if (input.error !== undefined) return { error: input.error };

  const caller = await getSignedInUser();
  if (caller.error !== undefined) return { error: caller.error };
  if (!input.data.startsWith(`${caller.userId}/`)) return { error: 'Invalid file path.' };

  const admin = createAdminClient();
  const bucket = admin.storage.from(AVATAR_BUCKET);

  // Make sure the file really was uploaded
  const fileName = input.data.slice(caller.userId.length + 1);
  const { data: files } = await bucket.list(caller.userId, { search: fileName, limit: 10 });
  if (!files?.some((f) => f.name === fileName)) {
    return { error: 'The upload could not be found. Please try again.' };
  }

  const { data: current } = await admin
    .from('profiles')
    .select('avatar_url')
    .eq('id', caller.userId)
    .maybeSingle();

  const avatarUrl = bucket.getPublicUrl(input.data).data.publicUrl;
  const { error } = await admin
    .from('profiles')
    .update({ avatar_url: avatarUrl })
    .eq('id', caller.userId);
  if (error) {
    await bucket.remove([input.data]); // don't leave an unused file behind
    return { error: 'Could not save your profile picture. Please try again.' };
  }

  // Delete the previous picture (best effort)
  const previousPath = avatarPathFromUrl(current?.avatar_url, caller.userId);
  if (previousPath && previousPath !== input.data) {
    try {
      await bucket.remove([previousPath]);
    } catch {
      // ignore: an orphaned old file is harmless
    }
  }

  revalidateProfile();
  return { success: true as const, avatarUrl };
}

/** Remove the signed-in user's profile picture (falls back to initials). */
export async function removeAvatar() {
  const caller = await getSignedInUser();
  if (caller.error !== undefined) return { error: caller.error };

  const admin = createAdminClient();
  const { data: current } = await admin
    .from('profiles')
    .select('avatar_url')
    .eq('id', caller.userId)
    .maybeSingle();

  const { error } = await admin
    .from('profiles')
    .update({ avatar_url: null })
    .eq('id', caller.userId);
  if (error) return { error: 'Could not remove your profile picture. Please try again.' };

  const previousPath = avatarPathFromUrl(current?.avatar_url, caller.userId);
  if (previousPath) {
    try {
      await admin.storage.from(AVATAR_BUCKET).remove([previousPath]);
    } catch {
      // ignore
    }
  }

  revalidateProfile();
  return { success: true as const };
}
