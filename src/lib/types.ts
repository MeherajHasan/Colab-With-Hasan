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
  | 'project_updated';

// ---- Database row types ----

export interface Profile {
  id: string;
  email: string;
  display_name: string;
  is_active: boolean;
  is_owner: boolean;
  created_at: string;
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
  created_at: string;
  updated_at: string;
}

export interface ProjectMember {
  id: string;
  project_id: string;
  user_id: string;
  added_at: string;
}

export interface Task {
  id: string;
  project_id: string;
  parent_task_id: string | null;
  assigned_to: string | null;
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
}

export interface Comment {
  id: string;
  task_id: string;
  user_id: string;
  body: string;
  parent_comment_id?: string | null;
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
