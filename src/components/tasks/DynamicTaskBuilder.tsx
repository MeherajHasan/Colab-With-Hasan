'use client';

import { useForm, useFieldArray, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2, Plus, Trash2, ChevronDown, ChevronRight, AlertTriangle, Info } from 'lucide-react';
import { RichTextarea, CollaboratorBadge, FloatingInput, FloatingSelect } from '@/components/ui';
import { createTaskBatch } from '@/app/actions/tasks';
import { todayInDhaka, dateInputClass } from './DueDateBadge';
import type { Profile } from '@/lib/types';

const subtaskSchema = z.object({
  title: z.string().min(1, 'Task title is required.'),
  description: z.string().optional(),
});

const taskSchema = z.object({
  title: z.string().min(1, 'Task title is required.'),
  description: z.string().optional(),
  // Optional due date (YYYY-MM-DD from <input type="date">); empty string = none
  dueDate: z
    .string()
    .optional()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Pick a valid date.')
    .refine((v) => !v || v >= todayInDhaka(), "Due date can't be in the past."),
  subtasks: z.array(subtaskSchema).optional(),
});

const batchSchema = z.object({
  assignedTo: z.string().min(1, 'Please select a collaborator.'),
  isSequential: z.boolean(),
  tasks: z.array(taskSchema).min(1, 'Add at least one task.'),
});

type BatchValues = z.infer<typeof batchSchema>;

interface DynamicTaskBuilderProps {
  projectId: string;
  members: Profile[];
  currentUser: Profile;
  onClose: () => void;
  defaultAssigneeId?: string;
}

export function DynamicTaskBuilder({
  projectId,
  members,
  currentUser,
  onClose,
  defaultAssigneeId,
}: DynamicTaskBuilderProps) {
  const [error, setError] = useState<string | null>(null);
  const [expandedSubtasks, setExpandedSubtasks] = useState<Record<number, boolean>>({});

  const isOwner = currentUser.is_owner;
  const initialAssignee = isOwner ? defaultAssigneeId || '' : currentUser.id;

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
    watch,
  } = useForm<BatchValues>({
    resolver: zodResolver(batchSchema),
    defaultValues: {
      assignedTo: initialAssignee,
      isSequential: false,
      tasks: [{ title: '', description: '', dueDate: '', subtasks: [] }],
    },
  });

  const { fields, append, remove } = useFieldArray({
    control,
    name: 'tasks',
  });

  const taskCount = fields.length;

  async function onSubmit(values: BatchValues) {
    setError(null);
    const result = await createTaskBatch({
      projectId,
      assignedTo: isOwner ? values.assignedTo : currentUser.id,
      isSequential: values.isSequential,
      tasks: values.tasks.map((t) => ({
        title: t.title,
        description: t.description,
        dueDate: t.dueDate || undefined,
        subtasks: t.subtasks?.map((st) => ({
          title: st.title,
          description: st.description,
        })),
      })),
    });

    if (result.error) {
      setError(result.error);
      return;
    }

    onClose();
  }

  // Assignable members = all project members + owner
  const assignableMembers = members.filter((m) => m.is_active);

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
          className="relative w-full max-w-2xl bg-surface border border-hairline rounded-[2px] shadow-2xl max-h-[90vh] flex flex-col"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 6 }}
          transition={{ duration: 0.16 }}
        >
          {/* Header */}
          <div className="flex items-center justify-between p-6 pb-4 border-b border-hairline">
            <div>
              <h2 className="font-display text-lg font-semibold text-ink">
                {isOwner ? 'Task batch builder' : 'Add tasks for yourself'}
              </h2>
              <p className="font-serif text-sm text-slate mt-0.5">
                {isOwner
                  ? 'Add tasks dynamically — configure sequencing, subtasks, due dates, and assignee.'
                  : 'Open tasks assigned to yourself — add descriptions, subtasks, or set sequencing.'}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={onClose}
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          {/* Scrollable body */}
          <form
            onSubmit={handleSubmit(onSubmit)}
            className="flex flex-col flex-1 overflow-hidden"
          >
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {error && (
                <div className="rounded-[var(--radius)] bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-danger">
                  {error}
                </div>
              )}

              {/* Assignee + Sequencing controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <div>
                  {isOwner ? (
                    <FloatingSelect
                      label="Assign to *"
                      error={errors.assignedTo?.message}
                      {...register('assignedTo')}
                    >
                      <option value="">Select a team member</option>
                      {assignableMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.display_name} {m.is_owner ? '(Principal)' : ''}
                        </option>
                      ))}
                    </FloatingSelect>
                  ) : (
                    <div className="flex items-center gap-2.5 p-2.5 rounded-[2px] bg-paper border border-hairline">
                      <CollaboratorBadge name={currentUser.display_name} src={currentUser.avatar_url} size="sm" />
                      <div className="min-w-0">
                        <span className="font-display text-sm font-medium text-ink block truncate">
                          {currentUser.display_name}
                        </span>
                        <span className="font-display text-[11px] text-slate block">
                          Assigned to yourself
                        </span>
                      </div>
                      <input
                        type="hidden"
                        {...register('assignedTo')}
                        value={currentUser.id}
                      />
                    </div>
                  )}
                </div>

                <div>
                  <label className="flex items-center gap-3 p-2.5 rounded-[2px] bg-paper border border-hairline cursor-pointer">
                    <input
                      type="checkbox"
                      {...register('isSequential')}
                      className="rounded-[2px]"
                    />
                    <div>
                      <span className="font-display text-sm text-ink font-medium">
                        Sequential ordering
                      </span>
                      <p className="font-serif text-xs text-slate mt-0.5">
                        Each task unlocks only after the previous one is completed.
                      </p>
                    </div>
                  </label>
                </div>
              </div>

              {/* Info about sequential batches */}
              <div className="flex items-start gap-2 font-serif text-xs text-slate bg-paper rounded-[2px] px-3.5 py-2.5 border border-hairline">
                <Info size={14} className="text-signal shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Sequencing is configured per batch. Submit separate batches to mix sequential and independent tasks.
                </span>
              </div>

              {/* Task rows */}
              <div className="space-y-3">
                {fields.map((field, index) => (
                  <TaskBuilderRow
                    key={field.id}
                    index={index}
                    register={register}
                    control={control}
                    errors={errors}
                    onRemove={() => remove(index)}
                    canRemove={fields.length > 1}
                    expanded={expandedSubtasks[index] || false}
                    onToggleExpand={() =>
                      setExpandedSubtasks((prev) => ({
                        ...prev,
                        [index]: !prev[index],
                      }))
                    }
                  />
                ))}
              </div>

              {/* Add task button */}
              <button
                type="button"
                onClick={() => {
                  if (taskCount >= 50) return;
                  append({ title: '', description: '', dueDate: '', subtasks: [] });
                }}
                className="btn btn-secondary w-full"
                disabled={taskCount >= 50}
              >
                <Plus size={14} />
                Add another task
                {taskCount >= 50 && (
                  <span className="text-warning ml-2">(limit reached)</span>
                )}
              </button>

              {taskCount >= 40 && taskCount < 50 && (
                <div className="flex items-center gap-2 text-xs text-warning">
                  <AlertTriangle size={12} />
                  {50 - taskCount} task(s) remaining before the limit.
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex justify-end gap-3 p-6 pt-4 border-t border-border">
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
                    Creating {taskCount} task{taskCount !== 1 ? 's' : ''}…
                  </>
                ) : (
                  `Create ${taskCount} task${taskCount !== 1 ? 's' : ''}`
                )}
              </button>
            </div>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}

// ---- Individual task builder row ----

function TaskBuilderRow({
  index,
  register,
  control,
  errors,
  onRemove,
  canRemove,
  expanded,
  onToggleExpand,
}: {
  index: number;
  register: any;
  control: any;
  errors: any;
  onRemove: () => void;
  canRemove: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  const {
    fields: subtaskFields,
    append: appendSubtask,
    remove: removeSubtask,
  } = useFieldArray({
    control,
    name: `tasks.${index}.subtasks`,
  });

  return (
    <div className="rounded-[2px] border border-hairline bg-paper p-4">
      <div className="flex items-start gap-3">
        {/* Task number */}
        <span className="shrink-0 w-6 h-6 rounded-[2px] border border-hairline bg-surface font-display tabular-nums text-slate text-xs flex items-center justify-center mt-2">
          {index + 1}
        </span>

        <div className="flex-1 space-y-3.5">
          {/* Title */}
          <FloatingInput
            type="text"
            surface="paper"
            label={`Task ${index + 1} title *`}
            error={errors?.tasks?.[index]?.title?.message}
            {...register(`tasks.${index}.title`)}
          />

          {/* Description */}
          <Controller
            control={control}
            name={`tasks.${index}.description`}
            render={({ field }) => (
              <RichTextarea
                value={field.value || ''}
                onChange={field.onChange}
                placeholder="Description (optional)"
                minRows={2}
              />
            )}
          />

          {/* Due date (optional) */}
          <div>
            <label className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              <span>Due date</span>
              <input
                type="date"
                min={todayInDhaka()}
                className={dateInputClass}
                {...register(`tasks.${index}.dueDate`)}
              />
              <span className="text-text-muted">(optional)</span>
            </label>
            {errors?.tasks?.[index]?.dueDate && (
              <p className="mt-1 text-xs text-danger">
                {errors.tasks[index].dueDate.message}
              </p>
            )}
          </div>

          {/* Subtask toggle */}
          <div>
            <button
              type="button"
              onClick={onToggleExpand}
              className="flex items-center gap-1 text-xs text-accent hover:underline"
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {subtaskFields.length > 0
                ? `${subtaskFields.length} subtask(s)`
                : 'Add subtasks'}
            </button>

            {expanded && (
              <div className="mt-2 ml-4 space-y-2 border-l-2 border-border pl-3">
                {subtaskFields.map((sf, si) => (
                  <div key={sf.id} className="flex items-center gap-2">
                    <FloatingInput
                      type="text"
                      surface="paper"
                      label={`Subtask ${si + 1}`}
                      className="text-sm !min-h-[40px] !py-2"
                      {...register(`tasks.${index}.subtasks.${si}.title`)}
                    />
                    <button
                      type="button"
                      onClick={() => removeSubtask(si)}
                      className="btn btn-icon btn-ghost p-1 text-slate hover:text-status-danger shrink-0"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => appendSubtask({ title: '', description: '' })}
                  className="text-xs text-accent hover:underline flex items-center gap-1"
                >
                  <Plus size={10} />
                  Add subtask
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Remove task */}
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="btn btn-icon btn-ghost text-text-muted hover:text-danger flex-shrink-0"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
    </div>
  );
}
