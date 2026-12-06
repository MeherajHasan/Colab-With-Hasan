// Shared types for the entire app — derived from database-schema.md

export type ProjectStatus =
  | 'Ongoing'
  | 'Submitted'
  | 'Accepted'
  | 'Rejected'
  | 'Revision'
  | 'Published';

export type TargetVenue =
  | 'International Conferences'
  | 'International Journals'
  | 'A* Conferences'
  | 'A* Conference'
  | 'International Conference'
  | 'Journal';

export type JournalTier = 'Q1' | 'Q2' | 'Q3' | 'Q4';

export type TaskStatus = 'pending' | 'completed';

export type OtpPurpose = 'password_reset' | 'invite_setup';

export type NotificationType =
  | 'task_assigned'
  | 'task_reassigned'
  | 'task_completed'
  | 'task_reopened'
  | 'task_updated'
  | 'new_comment'
  | 'project_added'
  | 'project_updated'
  | 'task_due_soon'
  | 'meeting_scheduled'
  | 'meeting_reminder'
  | 'meeting_updated';

// ---- Database row types ----

export interface Profile {
  id: string;
  email: string;
  display_name: string;
  is_active: boolean;
  is_owner: boolean;
  created_at: string;
  /** University / company, shown next to the name (optional) */
  affiliation?: string | null;
  /** Public URL of the profile picture (Supabase storage "avatars" bucket) */
  avatar_url?: string | null;
}

export interface Project {
  id: string;
  name: string;
  description: string | null;
  target_venue: TargetVenue;
  journal_tier?: JournalTier | string | null;
  overleaf_link: string;
  status: ProjectStatus;
  published_venue_name: string | null;
  publication_link: string | null;
  owner_id: string;
  archived_at: string | null;
  /** Predefined AI/ML research domains tagged on this project */
  domains?: string[];
  /** Permanent (Owner-modifiable) Google Meet link shared across all meetings in this project */
  meeting_link?: string | null;
  /** Whether Lumi AI indexing & assistant features are enabled for this project (default true) */
  ai_enabled?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProjectMeeting {
  id: string;
  project_id: string;
  topic: string;
  notes: string | null;
  /** UTC ISO timestamp; UI displays & edits in Asia/Dhaka (Bangladesh Standard Time, UTC+6) */
  starts_at: string;
  duration_minutes: number;
  reminder_sent_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectMember {
  id: string;
  project_id: string;
  user_id: string;
  added_at: string;
}

export interface TaskAssignee {
  task_id: string;
  user_id: string;
  assigned_at: string;
  completed_at: string | null;
  completed_by: string | null;
}

export interface Task {
  id: string;
  project_id: string;
  parent_task_id: string | null;
  assigned_to: string | null;
  /** All assignees on this task (1 for solo tasks, 2+ for shared tasks). Falls back to assigned_to when omitted. */
  assignees?: TaskAssignee[];
  created_by?: string | null;
  title: string;
  description: string | null;
  is_sequential: boolean;
  order_index: number;
  status: TaskStatus;
  completed_at: string | null;
  completed_by: string | null;
  created_at: string;
  updated_at: string;
  /** Due date as YYYY-MM-DD (no time), or null */
  due_date?: string | null;
  /** When the "due tomorrow" reminder was sent (so it's sent only once) */
  due_reminder_sent_at?: string | null;
}

export interface Comment {
  id: string;
  task_id: string;
  user_id: string;
  body: string;
  parent_comment_id?: string | null;
  /** True when authored by Lumi AI in response to an @lumi / @bot mention */
  is_ai?: boolean;
  created_at: string;
  updated_at: string;
}

export interface OtpCode {
  id: string;
  user_id: string;
  code_hash: string;
  purpose: OtpPurpose;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface Notification {
  id: string;
  user_id: string;
  type: NotificationType;
  title: string;
  message: string | null;
  project_id: string | null;
  task_id: string | null;
  read_at: string | null;
  created_at: string;
}

export interface TaskAttachment {
  id: string;
  task_id: string;
  project_id: string;
  uploaded_by: string | null;
  file_name: string;
  storage_path: string;
  size_bytes: number;
  mime_type: string | null;
  created_at: string;
  /** True when highlighted/starred into the project description by the Owner */
  is_starred?: boolean;
  starred_at?: string | null;
  starred_by?: string | null;
}

export interface ProjectFile {
  id: string;
  project_id: string;
  uploaded_by: string | null;
  file_name: string;
  storage_path: string;
  size_bytes: number;
  mime_type: string | null;
  created_at: string;
  uploader_name?: string | null;
}

export interface StarredTaskAttachment extends TaskAttachment {
  uploader_name: string | null;
  task_title: string;
}

/** What happened, for the per-project activity history. */
export type ActivityAction =
  | 'project_created'
  | 'project_updated'
  | 'project_archived'
  | 'project_unarchived'
  | 'member_added'
  | 'member_removed'
  | 'task_created'
  | 'task_edited'
  | 'task_completed'
  | 'task_reopened'
  | 'task_reassigned'
  | 'task_deleted'
  | 'task_reset'
  | 'task_due_date_changed'
  | 'comment_added'
  | 'attachment_added'
  | 'attachment_removed'
  | 'attachment_starred'
  | 'attachment_unstarred'
  | 'project_file_added'
  | 'project_file_removed'
  | 'meeting_scheduled'
  | 'meeting_updated'
  | 'meeting_deleted';

export interface ActivityEntry {
  id: string;
  project_id: string;
  actor_id: string | null;
  action: ActivityAction;
  task_id: string | null;
  /** Human-readable, e.g. 'completed "Write the introduction"' (shown after the actor's name) */
  summary: string;
  created_at: string;
}

// ---- Extended types (with joins) ----

export interface TaskWithSubtasks extends Task {
  subtasks: Task[];
  comment_count: number;
}

export interface ProjectWithMembers extends Project {
  members: Profile[];
  task_count: number;
  completed_task_count: number;
}

export interface ProjectWithMemberProgress extends Project {
  members: (Profile & {
    task_count: number;
    completed_task_count: number;
  })[];
  total_task_count: number;
  total_completed_count: number;
}

// ---- Lumi AI / RAG / Agentic Planner types ----

export type AiProviderName = 'gemini' | 'groq' | 'openrouter' | 'deterministic';

export interface AiCitation {
  source_type: 'task' | 'comment' | 'attachment';
  source_id: string;
  task_id: string | null;
  project_id?: string | null;
  project_name?: string | null;
  label: string;
  excerpt: string;
}

export interface AiAskResponse {
  answer: string;
  citations: AiCitation[];
  provider: AiProviderName;
  indexedChunkCount: number;
  remainingQuota: number;
}

export interface AiPlannedSubtask {
  title: string;
  description?: string;
}

export interface AiPlannedTask {
  title: string;
  description?: string;
  assigneeIds: string[];
  is_sequential: boolean;
  due_date?: string | null;
  subtasks: AiPlannedSubtask[];
}

export interface AiPlanResponse {
  summary: string;
  rationale: string;
  tasks: AiPlannedTask[];
  toolSteps: string[];
  provider: AiProviderName;
  remainingQuota: number;
}

export interface AiBottleneckItem {
  taskId: string;
  title: string;
  kind: 'overdue' | 'sequential_blocker' | 'shared_pending';
  detail: string;
}

export interface AiCatchupMetrics {
  totalTasks: number;
  completedTasks: number;
  overdueCount: number;
  sequentialBlockerCount: number;
  pendingSharedCount: number;
  recentCommentCount: number;
  recentAttachmentCount: number;
  bottlenecks: AiBottleneckItem[];
}

export interface AiCatchupResponse {
  summary: string;
  highlights: string[];
  metrics: AiCatchupMetrics;
  provider: AiProviderName;
  remainingQuota: number;
}
