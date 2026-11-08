'use client';

import { useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  Loader2,
  CheckCircle,
  AlertCircle,
  Upload,
  Trash2,
  Eye,
  EyeOff,
  UserRound,
  KeyRound,
  ImageIcon,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { createClient } from '@/lib/supabase/client';
import { changePassword } from '@/app/actions/auth';
import {
  updateProfile,
  createAvatarUpload,
  saveAvatar,
  removeAvatar,
} from '@/app/actions/profile';

// Limits (the server and the storage bucket check these again)
const NAME_MAX = 100;
const AFFILIATION_MAX = 200;
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export interface SettingsProfile {
  display_name: string;
  email: string;
  affiliation: string | null;
  avatar_url: string | null;
  is_owner: boolean;
}

interface SettingsContentProps {
  profile: SettingsProfile;
  /** Preview mode (Supabase not configured): forms are shown but saving is disabled */
  preview?: boolean;
}

type Status = { kind: 'success' | 'error'; message: string } | null;

const PREVIEW_MESSAGE = 'Preview mode: connect Supabase to save changes.';

export function SettingsContent({ profile, preview = false }: SettingsContentProps) {
  return (
    <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-text-primary">Settings</h1>
        <p className="text-sm text-text-secondary mt-1">
          Manage how you appear to collaborators and keep your account secure.
        </p>
      </div>

      <div className="space-y-6">
        <AvatarSection profile={profile} preview={preview} />
        <ProfileSection profile={profile} preview={preview} />
        <PasswordSection preview={preview} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function SectionHeader({
  icon,
  title,
  description,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="flex items-start gap-3 mb-5">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-bg-elevated text-text-secondary border border-border">
        {icon}
      </div>
      <div>
        <h2 className="text-base font-semibold text-text-primary leading-tight">{title}</h2>
        <p className="text-sm text-text-secondary mt-0.5">{description}</p>
      </div>
    </div>
  );
}

function Notice({ status }: { status: Status }) {
  if (!status) return null;
  const isError = status.kind === 'error';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live="polite"
      className={`flex items-start gap-2 rounded-[var(--radius)] border px-4 py-3 text-sm ${
        isError
          ? 'bg-danger/10 border-danger/20 text-danger'
          : 'bg-success/10 border-success/20 text-success'
      }`}
    >
      {isError ? (
        <AlertCircle size={16} className="mt-0.5 shrink-0" />
      ) : (
        <CheckCircle size={16} className="mt-0.5 shrink-0" />
      )}
      <span>{status.message}</span>
    </div>
  );
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="mt-1 text-xs text-danger">{message}</p>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------
// Profile picture
// ---------------------------------------------------------------------------

function AvatarSection({ profile, preview }: { profile: SettingsProfile; preview: boolean }) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile.avatar_url);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  async function handleFile(file: File) {
    setStatus(null);
    setConfirmRemove(false);

    // Check in the browser first (the server and the bucket check again)
    if (!AVATAR_TYPES.includes(file.type)) {
      setStatus({ kind: 'error', message: 'Only PNG, JPEG, WebP or GIF pictures are allowed.' });
      return;
    }
    if (file.size <= 0) {
      setStatus({ kind: 'error', message: 'The file is empty.' });
      return;
    }
    if (file.size > AVATAR_MAX_BYTES) {
      setStatus({
        kind: 'error',
        message: `The picture is too large (${formatBytes(file.size)}). The limit is 2 MB.`,
      });
      return;
    }
    if (preview) {
      setStatus({ kind: 'error', message: PREVIEW_MESSAGE });
      return;
    }

    setBusy('upload');
    try {
      const upload = await createAvatarUpload({
        fileName: file.name,
        size: file.size,
        type: file.type,
      });
      if ('error' in upload && upload.error) {
        setStatus({ kind: 'error', message: upload.error });
        return;
      }
      if (!('path' in upload) || !upload.path || !upload.token) {
        setStatus({ kind: 'error', message: 'Could not start the upload. Please try again.' });
        return;
      }

      const { error: uploadError } = await createClient()
        .storage.from('avatars')
        .uploadToSignedUrl(upload.path, upload.token, file, { contentType: file.type });
      if (uploadError) {
        setStatus({ kind: 'error', message: 'Upload failed. Please try again.' });
        return;
      }

      const saved = await saveAvatar(upload.path);
      if ('error' in saved && saved.error) {
        setStatus({ kind: 'error', message: saved.error });
        return;
      }
      if ('avatarUrl' in saved && saved.avatarUrl) setAvatarUrl(saved.avatarUrl);
      setStatus({ kind: 'success', message: 'Profile picture updated.' });
    } catch {
      setStatus({ kind: 'error', message: 'Something went wrong. Please try again.' });
    } finally {
      setBusy(null);
    }
  }

  async function handleRemove() {
    setStatus(null);
    if (preview) {
      setConfirmRemove(false);
      setStatus({ kind: 'error', message: PREVIEW_MESSAGE });
      return;
    }
    setBusy('remove');
    try {
      const result = await removeAvatar();
      if ('error' in result && result.error) {
        setStatus({ kind: 'error', message: result.error });
        return;
      }
      setAvatarUrl(null);
      setStatus({ kind: 'success', message: 'Profile picture removed.' });
    } catch {
      setStatus({ kind: 'error', message: 'Something went wrong. Please try again.' });
    } finally {
      setBusy(null);
      setConfirmRemove(false);
    }
  }

  return (
    <section className="card" aria-labelledby="avatar-heading">
      <SectionHeader
        icon={<ImageIcon size={16} />}
        title="Profile picture"
        description="Shown next to your name across projects and tasks."
      />

      <div className="flex flex-col sm:flex-row sm:items-center gap-5">
        <div className="relative self-start">
          <Avatar name={profile.display_name} src={avatarUrl} size="xl" />
          {busy === 'upload' && (
            <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50">
              <Loader2 size={22} className="animate-spin text-white" />
            </div>
          )}
        </div>

        <div className="flex-1 space-y-3">
          <p className="text-xs text-text-muted" id="avatar-heading">
            PNG, JPEG, WebP or GIF, up to 2 MB. A square picture looks best.
          </p>

          <input
            ref={fileInputRef}
            type="file"
            accept={AVATAR_TYPES.join(',')}
            className="hidden"
            aria-label="Choose a profile picture"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ''; // allow picking the same file again
              if (file) void handleFile(file);
            }}
          />

          {confirmRemove ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-text-secondary">Remove your picture?</span>
              <button
                type="button"
                onClick={handleRemove}
                disabled={busy !== null}
                className="btn btn-danger btn-sm"
              >
                {busy === 'remove' ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    Removing…
                  </>
                ) : (
                  'Yes, remove'
                )}
              </button>
              <button
                type="button"
                onClick={() => setConfirmRemove(false)}
                disabled={busy !== null}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy !== null}
                className="btn btn-secondary btn-sm"
              >
                {busy === 'upload' ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    Uploading…
                  </>
                ) : (
                  <>
                    <Upload size={14} />
                    {avatarUrl ? 'Change picture' : 'Upload picture'}
                  </>
                )}
              </button>
              {avatarUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setStatus(null);
                    setConfirmRemove(true);
                  }}
                  disabled={busy !== null}
                  className="btn btn-ghost btn-sm text-text-muted hover:text-danger"
                >
                  <Trash2 size={14} />
                  Remove
                </button>
              )}
            </div>
          )}

          <Notice status={status} />
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Name + affiliation
// ---------------------------------------------------------------------------

const profileSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, 'Display name is required.')
    .max(NAME_MAX, `Display name is too long (max ${NAME_MAX} characters).`),
  affiliation: z
    .string()
    .trim()
    .max(AFFILIATION_MAX, `Affiliation is too long (max ${AFFILIATION_MAX} characters).`),
});
type ProfileValues = z.infer<typeof profileSchema>;

function ProfileSection({ profile, preview }: { profile: SettingsProfile; preview: boolean }) {
  const [status, setStatus] = useState<Status>(null);
  const form = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      displayName: profile.display_name,
      affiliation: profile.affiliation ?? '',
    },
  });
  const { errors, isSubmitting, isDirty } = form.formState;
  const nameLength = useWatch({ control: form.control, name: 'displayName' })?.length ?? 0;
  const affiliationLength = useWatch({ control: form.control, name: 'affiliation' })?.length ?? 0;

  async function onSubmit(values: ProfileValues) {
    setStatus(null);
    if (preview) {
      setStatus({ kind: 'error', message: PREVIEW_MESSAGE });
      return;
    }
    try {
      const result = await updateProfile({
        displayName: values.displayName,
        affiliation: values.affiliation,
      });
      if ('error' in result && result.error) {
        setStatus({ kind: 'error', message: result.error });
        return;
      }
      // Make the saved (trimmed) values the new baseline
      form.reset({
        displayName: 'displayName' in result ? result.displayName : values.displayName,
        affiliation: ('affiliation' in result ? result.affiliation : values.affiliation) ?? '',
      });
      setStatus({ kind: 'success', message: 'Profile saved.' });
    } catch {
      setStatus({ kind: 'error', message: 'Something went wrong. Please try again.' });
    }
  }

  return (
    <section className="card">
      <SectionHeader
        icon={<UserRound size={16} />}
        title="Profile"
        description="Your name and affiliation as collaborators see them."
      />

      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <div>
          <label htmlFor="settings-email" className="block text-sm font-medium text-text-secondary mb-1.5">
            Email
          </label>
          <input
            id="settings-email"
            type="email"
            value={profile.email}
            readOnly
            disabled
            className="opacity-70 cursor-not-allowed"
          />
          <p className="mt-1 text-xs text-text-muted">
            {profile.is_owner
              ? 'Your sign-in email can’t be changed here.'
              : 'Ask Hasan (the admin) if your email needs to change.'}
          </p>
        </div>

        <div>
          <div className="flex items-baseline justify-between mb-1.5">
            <label htmlFor="settings-name" className="block text-sm font-medium text-text-secondary">
              Display name
            </label>
            <span className={`text-xs ${nameLength > NAME_MAX ? 'text-danger' : 'text-text-muted'}`}>
              {nameLength}/{NAME_MAX}
            </span>
          </div>
          <input
            id="settings-name"
            type="text"
            autoComplete="name"
            placeholder="Your name"
            aria-invalid={!!errors.displayName}
            {...form.register('displayName')}
          />
          <FieldError message={errors.displayName?.message} />
        </div>

        <div>
          <div className="flex items-baseline justify-between mb-1.5">
            <label htmlFor="settings-affiliation" className="block text-sm font-medium text-text-secondary">
              Affiliation <span className="font-normal text-text-muted">(optional)</span>
            </label>
            <span
              className={`text-xs ${affiliationLength > AFFILIATION_MAX ? 'text-danger' : 'text-text-muted'}`}
            >
              {affiliationLength}/{AFFILIATION_MAX}
            </span>
          </div>
          <input
            id="settings-affiliation"
            type="text"
            autoComplete="organization"
            placeholder="e.g. AIUB or Samsung R&D Institute Bangladesh"
            aria-invalid={!!errors.affiliation}
            {...form.register('affiliation')}
          />
          <FieldError message={errors.affiliation?.message} />
        </div>

        <Notice status={status} />

        <div className="flex justify-end">
          <button type="submit" disabled={isSubmitting || !isDirty} className="btn btn-primary">
            {isSubmitting ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Saving…
              </>
            ) : (
              'Save profile'
            )}
          </button>
        </div>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Password
// ---------------------------------------------------------------------------

const passwordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'Enter your current password.')
      .max(72, 'Password is too long.'),
    newPassword: z
      .string()
      .min(8, 'Password must be at least 8 characters.')
      .max(72, 'Password is too long (max 72 characters).'),
    confirmPassword: z.string().min(1, 'Please confirm your new password.'),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: "Passwords don't match.",
    path: ['confirmPassword'],
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    message: 'The new password must be different from the current one.',
    path: ['newPassword'],
  });
type PasswordValues = z.infer<typeof passwordSchema>;

function PasswordSection({ preview }: { preview: boolean }) {
  const [status, setStatus] = useState<Status>(null);
  const [show, setShow] = useState(false);
  const form = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });
  const { errors, isSubmitting } = form.formState;

  async function onSubmit(values: PasswordValues) {
    setStatus(null);
    if (preview) {
      setStatus({ kind: 'error', message: PREVIEW_MESSAGE });
      return;
    }
    try {
      const result = await changePassword({
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      });
      if (result.error) {
        setStatus({ kind: 'error', message: result.error });
        if (result.error.toLowerCase().includes('current password')) {
          form.setFocus('currentPassword');
        }
        return;
      }
      form.reset({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setShow(false);
      setStatus({ kind: 'success', message: 'Password changed. Use your new password next time you sign in.' });
    } catch {
      setStatus({ kind: 'error', message: 'Could not change your password. Please sign in again and retry.' });
    }
  }

  const inputType = show ? 'text' : 'password';

  return (
    <section className="card">
      <SectionHeader
        icon={<KeyRound size={16} />}
        title="Change password"
        description="Enter your current password to confirm it's you."
      />

      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <div>
          <label htmlFor="current-password" className="block text-sm font-medium text-text-secondary mb-1.5">
            Current password
          </label>
          <input
            id="current-password"
            type={inputType}
            autoComplete="current-password"
            aria-invalid={!!errors.currentPassword}
            {...form.register('currentPassword')}
          />
          <FieldError message={errors.currentPassword?.message} />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="new-password" className="block text-sm font-medium text-text-secondary mb-1.5">
              New password
            </label>
            <input
              id="new-password"
              type={inputType}
              autoComplete="new-password"
              placeholder="At least 8 characters"
              aria-invalid={!!errors.newPassword}
              {...form.register('newPassword')}
            />
            <FieldError message={errors.newPassword?.message} />
          </div>

          <div>
            <label htmlFor="confirm-password" className="block text-sm font-medium text-text-secondary mb-1.5">
              Confirm new password
            </label>
            <input
              id="confirm-password"
              type={inputType}
              autoComplete="new-password"
              placeholder="Re-enter the new password"
              aria-invalid={!!errors.confirmPassword}
              {...form.register('confirmPassword')}
            />
            <FieldError message={errors.confirmPassword?.message} />
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-text-primary transition-colors"
          aria-pressed={show}
        >
          {show ? <EyeOff size={14} /> : <Eye size={14} />}
          {show ? 'Hide passwords' : 'Show passwords'}
        </button>

        <Notice status={status} />

        <div className="flex justify-end">
          <button type="submit" disabled={isSubmitting} className="btn btn-primary">
            {isSubmitting ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Changing password…
              </>
            ) : (
              'Change password'
            )}
          </button>
        </div>
      </form>
    </section>
  );
}
