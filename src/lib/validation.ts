import 'server-only';
import { z } from 'zod';
import {
  RESEARCH_DOMAIN_SET,
  MAX_PROJECT_DOMAINS,
  normalizeProjectDomains,
} from '@/lib/domains';

// Server-side input checks for server actions.
// Server actions are public HTTP endpoints: anyone signed in (or anyone, for the auth ones)
// can call them with any payload, bypassing the browser forms. These schemas make sure
// every action only ever sees well-formed input of a sane size.

/** Database ids (UUID-shaped). */
export const idSchema = z.guid('Invalid id.');

/** http(s) links only: rejects javascript:, data: and other schemes before they reach an href. */
export const httpUrl = z
  .string()
  .trim()
  .max(2000, 'Link is too long.')
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
      return false;
    }
  }, 'Please enter a valid http(s) link.');

/** Same as httpUrl, but an empty string (= "no link") is allowed too. */
export const optionalHttpUrl = z
  .string()
  .trim()
  .max(2000, 'Link is too long.')
  .refine((value) => value === '' || httpUrl.safeParse(value).success, 'Please enter a valid http(s) link.');

const text = (max: number, label: string) =>
  z.string().trim().max(max, `${label} is too long (max ${max} characters).`);

const requiredText = (max: number, label: string) =>
  text(max, label).min(1, `${label} is required.`);

export const LIMITS = {
  projectName: 200,
  projectDescription: 5000,
  venue: 200,
  taskTitle: 300,
  taskDescription: 10000,
  comment: 10000,
  displayName: 100,
  tasksPerBatch: 100,
  subtasksPerTask: 100,
  collaboratorsPerProject: 100,
} as const;

// ---- Auth ----

export const emailSchema = z.string().trim().max(254, 'Email is too long.').email('Please enter a valid email.');
export const newPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(72, 'Password is too long (max 72 characters).'); // Supabase's limit

export const createUserSchema = z.object({
  email: emailSchema,
  displayName: requiredText(LIMITS.displayName, 'Display name'),
});

export const verifyOtpSchema = z.object({
  email: emailSchema,
  otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.'),
  newPassword: newPasswordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(72, 'Password is too long.'),
  newPassword: newPasswordSchema,
});

// ---- Projects ----

const journalTier = z.enum(['Q1', 'Q2', 'Q3', 'Q4', '']);

export const projectDomainsSchema = z
  .array(z.string().trim().min(1, 'One or more selected research domains are invalid.'))
  .max(50, 'Too many research domains provided.')
  .refine(
    (arr) => arr.every((d) => RESEARCH_DOMAIN_SET.has(d)),
    'One or more selected research domains are invalid.'
  )
  .refine(
    (arr) => new Set(arr).size <= MAX_PROJECT_DOMAINS,
    `Select at most ${MAX_PROJECT_DOMAINS} research domains.`
  )
  .transform((arr) => normalizeProjectDomains(arr));

export const createProjectSchema = z.object({
  name: requiredText(LIMITS.projectName, 'Project name'),
  description: text(LIMITS.projectDescription, 'Description').optional(),
  targetVenue: requiredText(LIMITS.venue, 'Target venue'),
  journalTier: journalTier.optional(),
  venueName: text(LIMITS.venue, 'Venue name').optional(),
  overleafLink: httpUrl,
  collaboratorIds: z.array(idSchema).max(LIMITS.collaboratorsPerProject).optional(),
  domains: projectDomainsSchema.optional().default([]),
});

export const editProjectSchema = z.object({
  name: requiredText(LIMITS.projectName, 'Project name').optional(),
  description: text(LIMITS.projectDescription, 'Description').optional(),
  targetVenue: requiredText(LIMITS.venue, 'Target venue').optional(),
  journalTier: journalTier.optional(),
  overleafLink: httpUrl.optional(),
  status: z.enum(['Ongoing', 'Submitted', 'Accepted', 'Rejected', 'Revision', 'Published']).optional(),
  publishedVenueName: text(LIMITS.venue, 'Venue name').optional(),
  publicationLink: optionalHttpUrl.optional(),
  domains: projectDomainsSchema.optional(),
});

// ---- Tasks ----

/** A calendar date YYYY-MM-DD, or null to clear it. */
export const dueDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date.')
  .refine((v) => {
    // Real calendar date only (no Feb 31) within a sane range
    const d = new Date(`${v}T00:00:00Z`);
    const year = Number(v.slice(0, 4));
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && year >= 2000 && year <= 2100;
  }, 'Invalid date.')
  .nullable();

const subtaskInput = z.object({
  title: requiredText(LIMITS.taskTitle, 'Subtask title'),
  description: text(LIMITS.taskDescription, 'Subtask description').optional(),
});

export const createTaskBatchSchema = z
  .object({
    projectId: idSchema,
    assignedTo: idSchema.optional(),
    assigneeIds: z
      .array(idSchema)
      .min(1, 'Please select at least one collaborator.')
      .max(LIMITS.collaboratorsPerProject, 'Too many assignees.')
      .optional(),
    isSequential: z.boolean(),
    tasks: z
      .array(
        z.object({
          title: requiredText(LIMITS.taskTitle, 'Task title'),
          description: text(LIMITS.taskDescription, 'Task description').optional(),
          dueDate: dueDateSchema.optional(),
          subtasks: z.array(subtaskInput).max(LIMITS.subtasksPerTask, 'Too many subtasks.').optional(),
        })
      )
      .min(1, 'Add at least one task.')
      .max(LIMITS.tasksPerBatch, 'Too many tasks at once.'),
  })
  .refine((v) => Boolean(v.assignedTo || (v.assigneeIds && v.assigneeIds.length > 0)), {
    message: 'Please select at least one collaborator.',
    path: ['assigneeIds'],
  });

export const updateTaskAssigneesSchema = z.object({
  assigneeIds: z
    .array(idSchema)
    .min(1, 'Select at least one collaborator.')
    .max(LIMITS.collaboratorsPerProject, 'Too many assignees.'),
});

export const editTaskSchema = z.object({
  title: requiredText(LIMITS.taskTitle, 'Task title').optional(),
  description: text(LIMITS.taskDescription, 'Task description').optional(),
  is_sequential: z.boolean().optional(),
  due_date: dueDateSchema.optional(),
});

export const taskStatusSchema = z.enum(['pending', 'completed']);

export const reorderTasksSchema = z
  .array(
    z.object({
      id: idSchema,
      order_index: z.number().int().min(0).max(100000),
      assigned_to: idSchema.nullable().optional(),
    })
  )
  .max(1000);

export const commentBodySchema = requiredText(LIMITS.comment, 'Comment');

// ---- Helper ----

/**
 * Validates a value. Returns the parsed (trimmed) data, or the first problem as a
 * short message that the action can return as `{ error }`.
 */
export function check<T>(
  schema: z.ZodType<T>,
  value: unknown
): { data: T; error?: undefined } | { data?: undefined; error: string } {
  const result = schema.safeParse(value);
  if (result.success) return { data: result.data };
  return { error: result.error.issues[0]?.message || 'Invalid input.' };
}
