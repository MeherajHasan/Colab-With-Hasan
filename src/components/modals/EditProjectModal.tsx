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
import { editProject } from '@/app/actions/projects';
import { RichTextarea, FloatingInput, FloatingSelect } from '@/components/ui';
import { DomainPicker } from '@/components/projects/DomainPicker';
import { normalizeProjectDomains, type ResearchDomain } from '@/lib/domains';
import type { Project } from '@/lib/types';

const emptySubscribe = () => () => {};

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
  const titleId = useId();
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const initialDomains = normalizeProjectDomains(project.domains);
  const projectDomainsSyncKey = `${project.id}::${initialDomains.join('|')}`;
  const [domains, setDomains] = useState<ResearchDomain[]>(initialDomains);
  const [prevProjectSyncKey, setPrevProjectSyncKey] = useState<string>(
    projectDomainsSyncKey
  );

  if (projectDomainsSyncKey !== prevProjectSyncKey) {
    setPrevProjectSyncKey(projectDomainsSyncKey);
    setDomains(initialDomains);
  }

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

  async function onSubmit(values: EditProjectValues) {
    setError(null);
    const result = await editProject(project.id, {
      name: values.name,
      description: values.description,
      domains: normalizeProjectDomains(domains),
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
                Edit project
              </h2>
              <p className="font-serif text-sm text-slate">
                Update manuscript details, research domains, target venue, and publication status.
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
                      placeholder="Project description — Use toolbar or markdown to format, add lists, tables, etc."
                      minRows={3}
                      disabled={isSubmitting}
                      projectId={project.id}
                      enableVoice={project.ai_enabled !== false}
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

              <FloatingSelect label="Target venue *" {...register('targetVenue')}>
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
                type="url"
                label="LaTeX / Paper link *"
                error={errors.overleafLink?.message}
                {...register('overleafLink')}
              />

              <FloatingSelect label="Status" {...register('status')}>
                <option value="Ongoing">Ongoing</option>
                <option value="Submitted">Submitted</option>
                <option value="Accepted">Accepted</option>
                <option value="Rejected">Rejected</option>
                <option value="Revision">Revision</option>
                <option value="Published">Published</option>
              </FloatingSelect>

              <FloatingInput
                type="text"
                label={`${
                  currentStatus === 'Published'
                    ? 'Published venue name'
                    : currentStatus === 'Accepted'
                      ? 'Accepted venue name'
                      : currentStatus === 'Submitted'
                        ? 'Submitted venue name'
                        : currentStatus === 'Revision'
                          ? 'Revision venue name'
                          : currentStatus === 'Rejected'
                            ? 'Rejected venue name'
                            : 'Target venue name'
                } (optional)`}
                {...register('publishedVenueName')}
              />

              {['Accepted', 'Published'].includes(currentStatus) && (
                <FloatingInput
                  type="url"
                  label="Publication / DOI link"
                  {...register('publicationLink')}
                />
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
    </AnimatePresence>,
    document.body
  );
}
