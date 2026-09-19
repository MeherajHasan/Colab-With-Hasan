'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2 } from 'lucide-react';
import { createUser } from '@/app/actions/auth';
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
  const [success, setSuccess] = useState(false);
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

    setSuccess(true);
    setTimeout(() => {
      onClose();
      router.refresh();
    }, 1500);
  }

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <motion.div
          className="absolute inset-0 bg-black/50 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={onClose}
        />

        <motion.div
          className="relative w-full max-w-md bg-bg-secondary border border-border rounded-[var(--radius-lg)] p-6 shadow-xl"
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.95 }}
          transition={{ duration: 0.15 }}
        >
          <button
            className="absolute top-4 right-4 btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>

          <h2 className="text-lg font-semibold text-text-primary mb-1">
            Add New User
          </h2>
          <p className="text-sm text-text-secondary mb-6">
            Create an account and send them an invite email with a setup code.
          </p>

          {success ? (
            <div className="text-center py-4">
              <p className="text-success font-medium">✓ Invite sent successfully!</p>
              <p className="text-sm text-text-secondary mt-1">
                They'll receive an email with a setup code.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
              {error && (
                <div className="rounded-[var(--radius)] bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-danger">
                  {error}
                </div>
              )}

              <div>
                <label
                  htmlFor="user-email"
                  className="block text-sm font-medium text-text-secondary mb-1.5"
                >
                  Email
                </label>
                <input
                  id="user-email"
                  type="email"
                  placeholder="collaborator@example.com"
                  {...register('email')}
                />
                {errors.email && (
                  <p className="mt-1 text-xs text-danger">{errors.email.message}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="user-name"
                  className="block text-sm font-medium text-text-secondary mb-1.5"
                >
                  Display name
                </label>
                <input
                  id="user-name"
                  type="text"
                  placeholder="e.g. Jane Smith"
                  {...register('displayName')}
                />
                {errors.displayName && (
                  <p className="mt-1 text-xs text-danger">
                    {errors.displayName.message}
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-3 pt-2">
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
                      Creating…
                    </>
                  ) : (
                    'Create & Send Invite'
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
