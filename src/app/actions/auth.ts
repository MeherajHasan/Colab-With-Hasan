'use server';

import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { sendEmail, otpEmailHtml, taskAssignmentEmailHtml } from '@/lib/email';
import { revalidatePath } from 'next/cache';
import crypto from 'crypto';
import { removeAvatarFiles } from '@/lib/attachment-files';
import { removeUserFromTaskAssignees } from '@/lib/task-assignees-server';
import {
  check,
  idSchema,
  createUserSchema,
  verifyOtpSchema,
  changePasswordSchema,
} from '@/lib/validation';

// ---- Helpers ----

function generateOtp(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashOtp(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

async function getCallerProfile() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error('Not authenticated.');

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  if (!profile) throw new Error('Profile not found.');
  if (profile.is_active === false) throw new Error('Account is deactivated.');
  return profile;
}

async function requireOwner() {
  const profile = await getCallerProfile();
  if (!profile.is_owner) {
    throw new Error('Unauthorized: Owner access required.');
  }
  return profile;
}

// ---- Auth Actions ----

/**
 * Create a new user account (Owner only, FR1/FR6a)
 * - Creates auth user with a random placeholder password
 * - Creates profile row
 * - Generates OTP, emails it via Resend
 */
export async function createUser(data: {
  email: string;
  displayName: string;
}) {
  const input = check(createUserSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;

  await requireOwner();
  const admin = createAdminClient();

  // Create auth user with a random password (never shown to anyone)
  const randomPassword = crypto.randomBytes(32).toString('hex');
  const { data: authUser, error: createError } =
    await admin.auth.admin.createUser({
      email: data.email,
      password: randomPassword,
      email_confirm: true, // Skip email verification since Owner vouches
      user_metadata: { display_name: data.displayName },
    });

  if (createError) {
    if (createError.message.includes('already been registered')) {
      return { error: 'A user with this email already exists.' };
    }
    return { error: createError.message };
  }

  // Profile row is auto-created by the DB trigger (handle_new_user),
  // but let's ensure display_name is set
  await admin
    .from('profiles')
    .update({ display_name: data.displayName })
    .eq('id', authUser.user.id);

  // Generate OTP and send invite email
  const otp = generateOtp();
  const otpHash = hashOtp(otp);

  await admin.from('otp_codes').insert({
    user_id: authUser.user.id,
    code_hash: otpHash,
    purpose: 'invite_setup',
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(), // 10 min
  });

  if (process.env.NODE_ENV === 'development') {
    console.log(`[OTP] Invite OTP generated for ${data.email}`);
  }

  await sendEmail({
    to: data.email,
    subject: 'Welcome to ColabWithHasan — Set Your Password',
    html: otpEmailHtml(otp, 'invite_setup'),
  });

  return { success: true, userId: authUser.user.id, otp };
}

/**
 * Force password reset for a user (Owner-triggered, FR4a)
 */
export async function forcePasswordReset(userId: string) {
  if (check(idSchema, userId).error) return { error: 'Invalid id.' };

  await requireOwner();
  const admin = createAdminClient();

  // Look up the user's email
  const { data: profile } = await admin
    .from('profiles')
    .select('email')
    .eq('id', userId)
    .single();

  if (!profile) return { error: 'User not found.' };

  // Generate OTP
  const otp = generateOtp();
  const otpHash = hashOtp(otp);

  await admin.from('otp_codes').insert({
    user_id: userId,
    code_hash: otpHash,
    purpose: 'password_reset',
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });

  // Invalidate current sessions by updating password to random
  const randomPassword = crypto.randomBytes(32).toString('hex');
  await admin.auth.admin.updateUserById(userId, { password: randomPassword });

  if (process.env.NODE_ENV === 'development') {
    console.log(`[OTP] Force password reset OTP generated for ${profile.email}`);
  }

  await sendEmail({
    to: profile.email,
    subject: 'ColabWithHasan — Password Reset',
    html: otpEmailHtml(otp, 'password_reset'),
  });

  return { success: true, otp };
}

/** Wrong guesses allowed before a code stops working (brute-force protection). */
const MAX_OTP_ATTEMPTS = 5;

/** Seconds a user must wait between self-requested reset codes. Matches the form's countdown. */
const RESET_CODE_COOLDOWN_SECONDS = 60;

/**
 * Reset codes a user can request per 24 hours. With 5 guesses per code this caps
 * guessing at 25 tries a day, so requesting fresh codes can't be used to brute-force.
 */
const RESET_CODES_PER_DAY = 5;

/**
 * Finds a profile by email (as typed or lowercased, surrounding spaces ignored),
 * since the address may have been typed differently from how it was stored.
 */
async function findProfileByEmail(
  admin: ReturnType<typeof createAdminClient>,
  email: string,
  columns: string
) {
  // Exact matches only (no LIKE patterns, so nothing in the input can act as a wildcard):
  // first as typed, then lowercased.
  const typed = String(email ?? '').trim();
  if (!typed || typed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) return null;
  type Row = { id: string; email: string; is_active?: boolean };
  for (const candidate of new Set([typed, typed.toLowerCase()])) {
    const { data } = await admin.from('profiles').select(columns).eq('email', candidate).limit(1);
    const row = data?.[0] as unknown as Row | undefined;
    if (row) return row;
  }
  return null;
}

export type RequestPasswordResetResult =
  | { success: true; retryAfter: number }
  | { notRegistered: true }
  | { deactivated: true }
  | { rateLimited: true; retryAfter: number }
  | { error: string };

/**
 * Request password reset (self-triggered, FR4b)
 * Public — no auth required, takes only an email.
 * The app is invite-only, so it tells the user when an email isn't registered
 * (instead of pretending a code was sent) and no email is sent in that case.
 */
export async function requestPasswordReset(email: string): Promise<RequestPasswordResetResult> {
  const admin = createAdminClient();

  const profile = await findProfileByEmail(admin, email, 'id, email, is_active');
  if (!profile) {
    return { notRegistered: true };
  }
  if (profile.is_active === false) {
    return { deactivated: true };
  }

  // Rate limit: one code per user per cooldown window
  const { data: recentOtps } = await admin
    .from('otp_codes')
    .select('created_at')
    .eq('user_id', profile.id)
    .gte('created_at', new Date(Date.now() - RESET_CODE_COOLDOWN_SECONDS * 1000).toISOString())
    .order('created_at', { ascending: false })
    .limit(1);

  // Daily cap (see RESET_CODES_PER_DAY)
  const { count: codesToday } = await admin
    .from('otp_codes')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', profile.id)
    .eq('purpose', 'password_reset')
    .gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());

  if ((codesToday ?? 0) >= RESET_CODES_PER_DAY) {
    return {
      error: 'Too many codes requested today. Try again tomorrow, or ask Hasan (the admin) to reset your password.',
    };
  }

  if (recentOtps && recentOtps.length > 0) {
    const elapsed = (Date.now() - new Date(recentOtps[0].created_at).getTime()) / 1000;
    const retryAfter = Math.min(
      RESET_CODE_COOLDOWN_SECONDS,
      Math.max(1, Math.ceil(RESET_CODE_COOLDOWN_SECONDS - elapsed))
    );
    return { rateLimited: true, retryAfter };
  }

  const otp = generateOtp();
  const otpHash = hashOtp(otp);

  const { data: inserted, error: insertError } = await admin
    .from('otp_codes')
    .insert({
      user_id: profile.id,
      code_hash: otpHash,
      purpose: 'password_reset',
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    })
    .select('id')
    .single();
  if (insertError || !inserted) {
    console.error('requestPasswordReset: could not store code:', insertError);
    return { error: 'Could not send the code. Please try again.' };
  }

  const result = await sendEmail({
    to: profile.email,
    subject: 'ColabWithHasan — Password Reset',
    html: otpEmailHtml(otp, 'password_reset'),
  });
  if (result && 'error' in result && result.error) {
    console.error('requestPasswordReset: email not sent:', result.error);
    // Drop the unsent code so the user can retry right away instead of being rate-limited
    await admin.from('otp_codes').delete().eq('id', inserted.id);
    return { error: 'Could not send the code email. Please try again in a minute.' };
  }

  return { success: true, retryAfter: RESET_CODE_COOLDOWN_SECONDS };
}

/**
 * Verify OTP and set new password (used by both /set-password and /reset-password)
 */
export async function verifyOtpAndSetPassword(data: {
  email: string;
  otp: string;
  newPassword: string;
}) {
  const input = check(verifyOtpSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;

  const admin = createAdminClient();

  // Find the user
  const profile = await findProfileByEmail(admin, data.email, 'id, is_active');

  if (!profile || profile.is_active === false) {
    return { error: 'Invalid code or email.' };
  }

  const userId = profile.id;
  const otpHash = hashOtp(data.otp);

  // Check the code and count the attempt in one database step (consume_otp, see
  // supabase/migrations/2026-11-08-otp-attempt-limit.sql). After 5 wrong guesses the
  // user's codes stop working, so a 6-digit code can't be brute-forced.
  const { data: accepted, error: consumeError } = await admin.rpc('consume_otp', {
    p_user_id: userId,
    p_code_hash: otpHash,
    p_max_attempts: MAX_OTP_ATTEMPTS,
  });

  if (consumeError) {
    // Function not installed yet (migration not run): fall back to the plain check
    if (consumeError.code !== 'PGRST202') {
      console.error('verifyOtpAndSetPassword: consume_otp failed:', consumeError);
      return { error: 'Could not verify the code. Please try again.' };
    }

    const { data: otpRecords } = await admin
      .from('otp_codes')
      .select('id')
      .eq('user_id', userId)
      .eq('code_hash', otpHash)
      .is('used_at', null)
      .gte('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(1);

    if (!otpRecords || otpRecords.length === 0) {
      return { error: 'Invalid or expired code. Please request a new one.' };
    }

    await admin
      .from('otp_codes')
      .update({ used_at: new Date().toISOString() })
      .eq('id', otpRecords[0].id);
  } else if (!accepted) {
    return {
      error: `Invalid or expired code. After ${MAX_OTP_ATTEMPTS} wrong tries the code stops working, so request a new one if needed.`,
    };
  }

  // Set the new password
  const { error: updateError } = await admin.auth.admin.updateUserById(
    userId,
    { password: data.newPassword }
  );

  if (updateError) {
    return { error: updateError.message };
  }

  return { success: true };
}

/**
 * Deactivate a user account (Owner only, FR5)
 */
export async function deactivateUser(userId: string) {
  if (check(idSchema, userId).error) return { error: 'Invalid id.' };

  try {
    const caller = await requireOwner();
    if (userId === caller.id) {
      return { error: 'You cannot deactivate your own owner account.' };
    }
    const admin = createAdminClient();
    const { data: target } = await admin
      .from('profiles')
      .select('id, is_owner')
      .eq('id', userId)
      .maybeSingle();

    if (!target) return { error: 'User not found.' };
    if (target.is_owner) {
      return { error: 'Owner accounts cannot be deactivated.' };
    }

    await admin
      .from('profiles')
      .update({ is_active: false })
      .eq('id', userId);

    await admin.auth.admin.updateUserById(userId, {
      ban_duration: '876000h',
    });

    revalidatePath('/admin/users');
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('deactivateUser error:', err);
    return { error: err.message || 'Failed to deactivate user.' };
  }
}

/**
 * Reactivate a user account (Owner only, FR5)
 */
export async function reactivateUser(userId: string) {
  if (check(idSchema, userId).error) return { error: 'Invalid id.' };

  try {
    await requireOwner();
    const admin = createAdminClient();

    await admin
      .from('profiles')
      .update({ is_active: true })
      .eq('id', userId);

    await admin.auth.admin.updateUserById(userId, {
      ban_duration: 'none',
    });

    revalidatePath('/admin/users');
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('reactivateUser error:', err);
    return { error: err.message || 'Failed to reactivate user.' };
  }
}

/**
 * Permanently delete a user (Owner only)
 */
export async function deleteUser(userId: string) {
  if (check(idSchema, userId).error) return { error: 'Invalid id.' };

  try {
    const caller = await requireOwner();
    const admin = createAdminClient();

    if (caller.id === userId) {
      return { error: 'You cannot delete the owner account.' };
    }

    const { data: targetProfile } = await admin
      .from('profiles')
      .select('is_owner')
      .eq('id', userId)
      .single();

    if (targetProfile?.is_owner) {
      return { error: 'Cannot delete an owner account.' };
    }

    // 1. Unassign their tasks (preserves shared tasks for remaining co-assignees)
    await Promise.all([
      removeUserFromTaskAssignees(admin, userId),
      admin.from('tasks').update({ completed_by: null }).eq('completed_by', userId),
    ]);

    // 2. Delete comments authored by this user
    await admin.from('comments').delete().eq('user_id', userId);

    // 3. Delete notifications
    await admin.from('notifications').delete().eq('user_id', userId);

    // 4. Delete project memberships
    await admin.from('project_members').delete().eq('user_id', userId);

    // 5. Delete OTP codes
    await admin.from('otp_codes').delete().eq('user_id', userId);

    // 6. Delete profile row (and their profile pictures in Storage)
    await admin.from('profiles').delete().eq('id', userId);
    await removeAvatarFiles(admin, userId);

    // 7. Delete from Supabase Auth
    const { error: authError } = await admin.auth.admin.deleteUser(userId);
    if (authError) {
      console.warn('Auth deleteUser warning:', authError.message);
    }

    revalidatePath('/admin/users');
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err: any) {
    console.error('deleteUser error:', err);
    return { error: err.message || 'Failed to delete user.' };
  }
}

/**
 * Self password change (FR3) — requires current password re-auth
 */
export async function changePassword(data: {
  currentPassword: string;
  newPassword: string;
}) {
  const input = check(changePasswordSchema, data);
  if (input.error !== undefined) return { error: input.error };
  data = input.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.email) throw new Error('Not authenticated.');

  // Re-authenticate with current password first
  const { error: signInError } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: data.currentPassword,
  });

  if (signInError) {
    return { error: 'Current password is incorrect.' };
  }

  // Now update the password
  const { error: updateError } = await supabase.auth.updateUser({
    password: data.newPassword,
  });

  if (updateError) {
    return { error: updateError.message };
  }

  return { success: true };
}
