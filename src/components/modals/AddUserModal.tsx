'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2, Copy, Check } from 'lucide-react';
import { createUser } from '@/app/actions/auth';
import { FloatingInput } from '@/components/ui';
import { useRouter } from 'next/navigation';

const addUserSchema = z.object({
  email: z.string().email('Please enter a valid email.'),
  displayName: z.string().min(1, 'Display name is required.'),
});

type AddUserValues = z.infer<typeof addUserSchema>;

interface AddUserModalProps {
  onClose: () => void;
}

export function AddUserModal({ onClose }: AddUserModalProps) {
  const [error, setError] = useState<string | null>(null);
  const [createdOtp, setCreatedOtp] = useState<string | null>(null);
  const [invitedEmail, setInvitedEmail] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const router = useRouter();

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<AddUserValues>({
    resolver: zodResolver(addUserSchema),
  });

  async function onSubmit(values: AddUserValues) {
    setError(null);
    const result = await createUser(values);

    if (result.error) {
      setError(result.error);
      return;
    }

    if (result.otp) {
      setCreatedOtp(result.otp);
      setInvitedEmail(values.email);
    } else {
      setTimeout(() => {
        onClose();
        router.refresh();
      }, 1500);
    }
  }

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <motion.div
          className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={() => {
            if (createdOtp) {
              onClose();
              router.refresh();
            } else {
              onClose();
            }
          }}
        />

        <motion.div
          className="relative w-full max-w-md bg-surface border border-hairline rounded-[2px] p-6 shadow-2xl"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 6 }}
          transition={{ duration: 0.16 }}
        >
          <div className="flex items-start justify-between gap-3 mb-6">
            <div className="min-w-0">
              <h2 className="font-display text-lg font-semibold text-ink mb-1">
                {createdOtp ? 'Invite created' : 'Add new researcher'}
              </h2>
              <p className="font-serif text-sm text-slate">
                {createdOtp
                  ? 'Share the setup code below with your collaborator.'
                  : 'Create an account and send them an invite email with a one-time setup code.'}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-icon btn-ghost shrink-0 -mt-1 -mr-1.5"
              onClick={() => {
                if (createdOtp) router.refresh();
                onClose();
              }}
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          {createdOtp ? (
            <div className="space-y-4 text-center py-2">
              <div className="w-11 h-11 rounded-[2px] border border-status-published/30 bg-status-published-bg text-status-published flex items-center justify-center mx-auto">
                <Check size={22} />
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-ink">
                  User created successfully
                </h3>
                <p className="font-serif text-xs text-slate mt-1">
                  Invite dispatched to{' '}
                  <span className="font-display text-ink font-medium">{invitedEmail}</span>.
                </p>
              </div>

              <div className="bg-paper border border-hairline rounded-[2px] p-4 text-left">
                <span className="font-display text-xs text-slate block mb-1.5">
                  One-time setup code (valid for 10 min)
                </span>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-2xl font-display tabular-nums font-semibold tracking-widest text-signal select-all">
                    {createdOtp}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      navigator.clipboard.writeText(createdOtp);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }}
                  >
                    {copied ? (
                      <Check size={14} className="text-status-published" />
                    ) : (
                      <Copy size={14} />
                    )}
                    <span>{copied ? 'Copied' : 'Copy code'}</span>
                  </button>
                </div>
                <p className="font-serif text-xs text-slate mt-2.5">
                  You can copy and share this code directly with your collaborator if they don&apos;t see the email immediately.
                </p>
              </div>

              <button
                type="button"
                className="btn btn-primary w-full"
                onClick={() => {
                  onClose();
                  router.refresh();
                }}
              >
                Done
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
              {error && (
                <div className="rounded-[2px] bg-status-danger-bg border border-status-danger/30 px-3.5 py-2.5 font-display text-xs sm:text-sm text-status-danger">
                  {error}
                </div>
              )}

              <FloatingInput
                id="user-email"
                type="email"
                label="Email address"
                error={errors.email?.message}
                {...register('email')}
              />

              <FloatingInput
                id="user-name"
                type="text"
                label="Display name"
                error={errors.displayName?.message}
                {...register('displayName')}
              />

              <div className="flex justify-end gap-2.5 pt-3 border-t border-hairline">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={onClose}
                  disabled={isSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      <span>Creating…</span>
                    </>
                  ) : (
                    'Create & send invite'
                  )}
                </button>
              </div>
            </form>
          )}
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
