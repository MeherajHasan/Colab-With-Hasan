'use client';

import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2 } from 'lucide-react';
import { createProject } from '@/app/actions/projects';
import { useRouter } from 'next/navigation';
import { RichTextarea, FloatingInput, FloatingSelect } from '@/components/ui';
import type { Profile } from '@/lib/types';

const projectSchema = z.object({
  name: z.string().min(1, 'Project name is required.'),
  description: z.string().optional(),
  targetVenue: z.enum(
    [
      'International Conferences',
      'International Journals',
      'A* Conferences',
      'A* Conference',
      'International Conference',
      'Journal',
    ],
    {
      message: 'Please select a target venue.',
    }
  ),
  journalTier: z.enum(['Q1', 'Q2', 'Q3', 'Q4', '']).optional(),
  venueName: z.string().optional(),
  overleafLink: z.string().url('Please enter a valid URL.'),
  collaboratorIds: z.array(z.string()).optional(),
});

type ProjectValues = z.infer<typeof projectSchema>;

interface CreateProjectModalProps {
  onClose: () => void;
  existingUsers: Profile[];
}

export function CreateProjectModal({
  onClose,
  existingUsers,
}: CreateProjectModalProps) {
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
    setValue,
    watch,
  } = useForm<ProjectValues>({
    resolver: zodResolver(projectSchema),
    defaultValues: {
      collaboratorIds: [],
    },
  });

  const selectedCollaborators = watch('collaboratorIds') || [];

  function toggleCollaborator(userId: string) {
    const current = selectedCollaborators;
    if (current.includes(userId)) {
      setValue(
        'collaboratorIds',
        current.filter((id) => id !== userId)
      );
    } else {
      setValue('collaboratorIds', [...current, userId]);
    }
  }

  async function onSubmit(values: ProjectValues) {
    setError(null);
    const result = await createProject({
      name: values.name,
      description: values.description,
      targetVenue: values.targetVenue,
      journalTier: values.journalTier || undefined,
      venueName: values.venueName || undefined,
      overleafLink: values.overleafLink,
      collaboratorIds: values.collaboratorIds,
    });

    if (result.error) {
      setError(result.error);
      return;
    }

    onClose();
    if (result.projectId) {
      router.push(`/projects/${result.projectId}`);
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
          onClick={onClose}
        />

        <motion.div
          className="relative w-full max-w-lg bg-surface border border-hairline rounded-[2px] p-6 shadow-2xl max-h-[90vh] overflow-y-auto"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 6 }}
          transition={{ duration: 0.16 }}
        >
          <button
            type="button"
            className="absolute top-3.5 right-3.5 btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>

          <h2 className="font-display text-lg font-semibold text-ink mb-1">
            New research project
          </h2>
          <p className="font-serif text-sm text-slate mb-6">
            Configure a manuscript workspace, target venue, and initial collaborators.
          </p>

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
            {error && (
              <div className="rounded-[2px] bg-status-danger-bg border border-status-danger/30 px-3.5 py-2.5 font-display text-xs sm:text-sm text-status-danger">
                {error}
              </div>
            )}

            <FloatingInput
              type="text"
              label="Project name *"
              error={errors.name?.message}
              {...register('name')}
            />

            {/* Description */}
            <div>
              <label className="block font-display text-xs font-medium text-slate mb-1.5">
                Description
              </label>
              <Controller
                name="description"
                control={control}
                render={({ field }) => (
                  <RichTextarea
                    value={field.value || ''}
                    onChange={field.onChange}
                    placeholder="Brief description of the project (optional) — Use toolbar or markdown to format, add lists, tables, etc."
                    minRows={3}
                  />
                )}
              />
            </div>

            <FloatingSelect
              label="Target venue *"
              error={errors.targetVenue?.message}
              {...register('targetVenue')}
            >
              <option value="">Select a venue type</option>
              <option value="International Conferences">
                International Conferences
              </option>
              <option value="International Journals">
                International Journals
              </option>
              <option value="A* Conferences">A* Conferences</option>
            </FloatingSelect>

            {['International Journals', 'Journal'].includes(watch('targetVenue')) && (
              <FloatingSelect label="Journal quartile" {...register('journalTier')}>
                <option value="">Select quartile (optional)</option>
                <option value="Q1">Q1 (Top 25%)</option>
                <option value="Q2">Q2 (Top 25%–50%)</option>
                <option value="Q3">Q3 (50%–75%)</option>
                <option value="Q4">Q4 (Bottom 25%)</option>
              </FloatingSelect>
            )}

            <FloatingInput
              type="text"
              label="Target venue name (optional)"
              {...register('venueName')}
            />

            <FloatingInput
              type="url"
              label="LaTeX / Paper link *"
              error={errors.overleafLink?.message}
              {...register('overleafLink')}
            />

            {/* Collaborators (optional multi-select) */}
            {existingUsers.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1.5">
                  Add collaborators (optional)
                </label>
                <div className="space-y-1 max-h-40 overflow-y-auto bg-bg-primary rounded-[var(--radius)] border border-border p-2">
                  {existingUsers
                    .filter((u) => u.is_active)
                    .map((user) => (
                      <label
                        key={user.id}
                        className="flex items-center gap-2 px-2 py-1.5 rounded-[var(--radius-sm)] hover:bg-bg-elevated cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedCollaborators.includes(user.id)}
                          onChange={() => toggleCollaborator(user.id)}
                          className="rounded border-border"
                        />
                        <span className="text-sm text-text-primary">
                          {user.display_name}
                        </span>
                        <span className="text-xs text-text-muted">
                          {user.email}
                        </span>
                      </label>
                    ))}
                </div>
              </div>
            )}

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
                  'Create Project'
                )}
              </button>
            </div>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
