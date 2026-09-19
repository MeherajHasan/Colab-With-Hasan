'use server';

import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { sendEmail, otpEmailHtml, taskAssignmentEmailHtml } from '@/lib/email';
import { revalidatePath } from 'next/cache';
import crypto from 'crypto';

// ---- Helpers ----

function generateOtp(): string {
  return crypto.randomInt(100000, 999999).toString();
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

  console.log(`[OTP] Invite OTP for ${data.email}: ${otp}`);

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

  console.log(`[OTP] Force password reset OTP for ${profile.email}: ${otp}`);

  await sendEmail({
    to: profile.email,
    subject: 'ColabWithHasan — Password Reset',
    html: otpEmailHtml(otp, 'password_reset'),
  });

  return { success: true, otp };
}

/**
 * Request password reset (self-triggered, FR4b)
 * Public — no auth required, takes only an email
 */
export async function requestPasswordReset(email: string) {
  const admin = createAdminClient();

  // Look up user — don't reveal whether the email exists
  const { data: profiles } = await admin
    .from('profiles')
    .select('id, email')
    .eq('email', email)
    .limit(1);

  // Always return success to prevent email enumeration
  if (!profiles || profiles.length === 0) {
    return { success: true };
  }

  const profile = profiles[0];

  // Rate limit: check for recent OTP (within last 2 minutes)
  const { data: recentOtps } = await admin
    .from('otp_codes')
    .select('id')
    .eq('user_id', profile.id)
    .gte('created_at', new Date(Date.now() - 2 * 60 * 1000).toISOString())
    .limit(1);

  if (recentOtps && recentOtps.length > 0) {
    return { success: true }; // Silently skip — they already have a recent code
  }

  const otp = generateOtp();
  const otpHash = hashOtp(otp);

  await admin.from('otp_codes').insert({
    user_id: profile.id,
    code_hash: otpHash,
    purpose: 'password_reset',
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });

  console.log(`[OTP] Self-requested password reset OTP for ${email}: ${otp}`);

  await sendEmail({
    to: email,
    subject: 'ColabWithHasan — Password Reset',
    html: otpEmailHtml(otp, 'password_reset'),
  });

  return { success: true };
}

/**
 * Verify OTP and set new password (used by both /set-password and /reset-password)
 */
export async function verifyOtpAndSetPassword(data: {
  email: string;
  otp: string;
  newPassword: string;
}) {
  const admin = createAdminClient();

  // Find the user
  const { data: profiles } = await admin
    .from('profiles')
    .select('id')
    .eq('email', data.email)
    .limit(1);

  if (!profiles || profiles.length === 0) {
    return { error: 'Invalid code or email.' };
  }

  const userId = profiles[0].id;
  const otpHash = hashOtp(data.otp);

  // Find matching OTP: correct hash, not used, not expired
  const { data: otpRecords } = await admin
    .from('otp_codes')
    .select('*')
    .eq('user_id', userId)
    .eq('code_hash', otpHash)
    .is('used_at', null)
    .gte('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(1);

  if (!otpRecords || otpRecords.length === 0) {
    return { error: 'Invalid or expired code. Please request a new one.' };
  }

  // Mark OTP as used
  await admin
    .from('otp_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('id', otpRecords[0].id);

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
  try {
    await requireOwner();
    const admin = createAdminClient();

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

    // 1. Unassign their tasks
    await Promise.all([
      admin.from('tasks').update({ assigned_to: null }).eq('assigned_to', userId),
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

    // 6. Delete profile row
    await admin.from('profiles').delete().eq('id', userId);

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
