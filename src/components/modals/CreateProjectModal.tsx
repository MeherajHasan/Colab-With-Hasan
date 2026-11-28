'use client';

import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  useCallback,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2 } from 'lucide-react';
import { createProject } from '@/app/actions/projects';
import { useRouter } from 'next/navigation';
import { RichTextarea, FloatingInput, FloatingSelect } from '@/components/ui';
import { DomainPicker } from '@/components/projects/DomainPicker';
import { normalizeProjectDomains, type ResearchDomain } from '@/lib/domains';
import type { Profile } from '@/lib/types';

const emptySubscribe = () => () => {};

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
  const [domains, setDomains] = useState<ResearchDomain[]>([]);
  const titleId = useId();
  const router = useRouter();
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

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

  const handleClose = useCallback(() => {
    if (isSubmitting) return;
    onClose();
  }, [isSubmitting, onClose]);

  useEffect(() => {
    if (!isClient) return;
    const prevOverflow = document.body.style.overflow;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        handleClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [isClient, handleClose]);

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
      domains: normalizeProjectDomains(domains),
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

  if (!isClient) return null;

  return createPortal(
    <AnimatePresence>
      <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
        <motion.div
          className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={handleClose}
        />

        <motion.div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="relative w-full max-w-lg bg-surface border border-hairline rounded-[2px] shadow-2xl max-h-[90vh] flex flex-col overflow-hidden"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 6 }}
          transition={{ duration: 0.16 }}
        >
          <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 shrink-0 border-b border-hairline">
            <div className="min-w-0">
              <h2
                id={titleId}
                className="font-display text-lg font-semibold text-ink mb-1"
              >
                New research project
              </h2>
              <p className="font-serif text-sm text-slate">
                Configure a manuscript workspace, research domains, target venue, and initial collaborators.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-icon btn-ghost shrink-0 -mt-1 -mr-1.5"
              onClick={handleClose}
              disabled={isSubmitting}
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          <form
            onSubmit={handleSubmit(onSubmit)}
            className="flex flex-col flex-1 min-h-0"
          >
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-5">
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
                      disabled={isSubmitting}
                    />
                  )}
                />
              </div>

              {/* Research domains */}
              <DomainPicker
                value={domains}
                onChange={setDomains}
                disabled={isSubmitting}
              />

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
            </div>

            <div className="flex justify-end gap-3 px-6 py-4 shrink-0 border-t border-hairline bg-surface">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleClose}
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
    </AnimatePresence>,
    document.body
  );
}
