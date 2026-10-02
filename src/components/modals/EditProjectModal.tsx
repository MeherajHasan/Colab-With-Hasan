'use client';

import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2 } from 'lucide-react';
import { editProject } from '@/app/actions/projects';
import { useRouter } from 'next/navigation';
import { RichTextarea } from '@/components/ui';
import type { Project } from '@/lib/types';

const editProjectSchema = z.object({
  name: z.string().min(1, 'Project name is required.'),
  description: z.string().optional(),
  targetVenue: z.enum([
    'International Conferences',
    'International Journals',
    'A* Conferences',
    'A* Conference',
    'International Conference',
    'Journal',
  ]),
  journalTier: z.enum(['Q1', 'Q2', 'Q3', 'Q4', '']).optional(),
  overleafLink: z.string().url('Please enter a valid URL.'),
  status: z.enum([
    'Ongoing',
    'Submitted',
    'Accepted',
    'Rejected',
    'Revision',
    'Published',
  ]),
  publishedVenueName: z.string().optional(),
  publicationLink: z.string().url('Please enter a valid URL.').or(z.literal('')).optional(),
});

type EditProjectValues = z.infer<typeof editProjectSchema>;

interface EditProjectModalProps {
  project: Project;
  onClose: () => void;
}

export function EditProjectModal({ project, onClose }: EditProjectModalProps) {
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const initialJournalTier = (project.journal_tier as 'Q1' | 'Q2' | 'Q3' | 'Q4') || 
    (['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name || '') ? (project.published_venue_name as 'Q1' | 'Q2' | 'Q3' | 'Q4') : '');

  const initialVenueName =
    project.published_venue_name &&
    !['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name)
      ? project.published_venue_name
      : '';

  const {
    register,
    handleSubmit,
    control,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<EditProjectValues>({
    resolver: zodResolver(editProjectSchema),
    defaultValues: {
      name: project.name,
      description: project.description || '',
      targetVenue: project.target_venue,
      journalTier: initialJournalTier,
      overleafLink: project.overleaf_link,
      status: project.status,
      publishedVenueName: initialVenueName,
      publicationLink: project.publication_link || '',
    },
  });

  const currentStatus = watch('status');
  const showPublicationFields = ['Accepted', 'Published'].includes(currentStatus);

  async function onSubmit(values: EditProjectValues) {
    setError(null);
    const result = await editProject(project.id, {
      name: values.name,
      description: values.description,
      targetVenue: values.targetVenue,
      journalTier: values.journalTier,
      overleafLink: values.overleafLink,
      status: values.status,
      publishedVenueName: values.publishedVenueName,
      publicationLink: values.publicationLink,
    });

    if (result.error) {
      setError(result.error);
      return;
    }

    onClose();
    router.refresh();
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
          className="relative w-full max-w-lg bg-bg-secondary border border-border rounded-[var(--radius-lg)] p-6 shadow-xl max-h-[90vh] overflow-y-auto"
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
            Edit Project
          </h2>
          <p className="text-sm text-text-secondary mb-6">
            Update project details and status.
          </p>

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            {error && (
              <div className="rounded-[var(--radius)] bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-danger">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                Name *
              </label>
              <input type="text" {...register('name')} />
              {errors.name && (
                <p className="mt-1 text-xs text-danger">{errors.name.message}</p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                Description
              </label>
              <Controller
                name="description"
                control={control}
                render={({ field }) => (
                  <RichTextarea
                    value={field.value || ''}
                    onChange={field.onChange}
                    placeholder="Project description — Use toolbar or markdown to format, add lists, tables, etc."
                    minRows={3}
                  />
                )}
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                Target venue *
              </label>
              <select {...register('targetVenue')}>
                <option value="International Conferences">
                  International Conferences
                </option>
                <option value="International Journals">
                  International Journals
                </option>
                <option value="A* Conferences">A* Conferences</option>
              </select>
            </div>

            {['International Journals', 'Journal'].includes(watch('targetVenue')) && (
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1.5">
                  Journal Quartile
                </label>
                <select {...register('journalTier')}>
                  <option value="">Select quartile (optional)</option>
                  <option value="Q1">Q1 (Top 25%)</option>
                  <option value="Q2">Q2 (Top 25%–50%)</option>
                  <option value="Q3">Q3 (50%–75%)</option>
                  <option value="Q4">Q4 (Bottom 25%)</option>
                </select>
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                LaTeX / Paper link *
              </label>
              <input
                type="url"
                placeholder="https://... (e.g. TexPage, LaTeX)"
                {...register('overleafLink')}
              />
              {errors.overleafLink && (
                <p className="mt-1 text-xs text-danger">
                  {errors.overleafLink.message}
                </p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                Status
              </label>
              <select {...register('status')}>
                <option value="Ongoing">Ongoing</option>
                <option value="Submitted">Submitted</option>
                <option value="Accepted">Accepted</option>
                <option value="Rejected">Rejected</option>
                <option value="Revision">Revision</option>
                <option value="Published">Published</option>
              </select>
            </div>

            {/* Dynamic Venue Name based on status */}
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                {currentStatus === 'Published'
                  ? 'Published venue name'
                  : currentStatus === 'Accepted'
                  ? 'Accepted venue name'
                  : currentStatus === 'Submitted'
                  ? 'Submitted venue name'
                  : currentStatus === 'Revision'
                  ? 'Revision venue name'
                  : currentStatus === 'Rejected'
                  ? 'Rejected venue name'
                  : 'Target venue name'}{' '}
                (optional)
              </label>
              <input
                type="text"
                placeholder="e.g. IEEE Transactions on Medical Imaging, CVPR 2025"
                {...register('publishedVenueName')}
              />
            </div>

            {['Accepted', 'Published'].includes(currentStatus) && (
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1.5">
                  Publication / DOI link
                </label>
                <input
                  type="url"
                  placeholder="https://doi.org/... or paper URL"
                  {...register('publicationLink')}
                />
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
                    Saving…
                  </>
                ) : (
                  'Save Changes'
                )}
              </button>
            </div>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
