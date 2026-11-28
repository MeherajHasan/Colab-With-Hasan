'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { motion } from 'framer-motion';
import {
  ExternalLink,
  Plus,
  UserPlus,
  Archive,
  Trash2,
  Edit3,
  ChevronRight,
  ListChecks,
  History,
  Sparkles,
  Video,
  Calendar,
  CalendarPlus,
  Clock,
  Layers,
} from 'lucide-react';
import {
  StatusBadge,
  VenueBadge,
  ProgressBar,
  CollaboratorBadge,
  ConfirmDialog,
  FormattedText,
} from '@/components/ui';
import { LumiAvatar } from '@/components/ai/LumiAvatar';
import { AskLumiDrawer } from '@/components/ai/AskLumiDrawer';
import { CatchUpModal } from '@/components/ai/CatchUpModal';
import { PageTransition } from '@/components/layout/PageTransition';
import { TaskList } from '@/components/tasks/TaskList';
import { DynamicTaskBuilder } from '@/components/tasks/DynamicTaskBuilder';
import { TaskDetailPanel } from '@/components/tasks/TaskDetailPanel';
import { EditProjectModal } from '@/components/modals/EditProjectModal';
import { AddCollaboratorModal } from '@/components/modals/AddCollaboratorModal';
import { ActivityFeed } from '@/components/projects/ActivityFeed';
import { ProjectFilesSection } from '@/components/projects/ProjectFilesSection';
import { MeetingsPanel } from '@/components/meetings/MeetingsPanel';
import { MeetingModal } from '@/components/meetings/MeetingModal';
import {
  archiveProject,
  deleteProject,
  removeCollaborator,
} from '@/app/actions/projects';
import { listProjectResources } from '@/app/actions/project-files';
import { reorderTasks, toggleTaskSequential } from '@/app/actions/tasks';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import {
  ONE_DAY_MS,
  formatMeetingCountdown,
  formatMeetingDateTimeDhaka,
  getMeetingPhase,
  getNextMeetingBoundaryMs,
  normalizeGoogleMeetUrl,
} from '@/lib/meetings';
import {
  getAssigneeIds,
  getAssigneeRecords,
  hasUserCompleted,
  isSharedTask,
  isUserAssigned,
} from '@/lib/task-assignees';
import { normalizeProjectDomains } from '@/lib/domains';
import type {
  Profile,
  Project,
  ProjectFile,
  ProjectMeeting,
  StarredTaskAttachment,
  Task,
} from '@/lib/types';

const EMPTY_MEETINGS: ProjectMeeting[] = [];
const EMPTY_PROJECT_FILES: ProjectFile[] = [];
const EMPTY_STARRED_ATTACHMENTS: StarredTaskAttachment[] = [];

interface ProjectDetailContentProps {
  project: Project;
  members: Profile[];
  tasks: Task[];
  commentCountMap: Record<string, number>;
  currentUser: Profile;
  allUsers: Profile[];
  initialMeetings?: ProjectMeeting[];
  initialProjectFiles?: ProjectFile[];
  initialStarredAttachments?: StarredTaskAttachment[];
}

export function ProjectDetailContent({
  project,
  members,
  tasks,
  commentCountMap,
  currentUser,
  allUsers,
  initialMeetings = EMPTY_MEETINGS,
  initialProjectFiles = EMPTY_PROJECT_FILES,
  initialStarredAttachments = EMPTY_STARRED_ATTACHMENTS,
}: ProjectDetailContentProps) {
  const [taskList, setTaskList] = useState<Task[]>(tasks);
  const [prevTasksProp, setPrevTasksProp] = useState<Task[]>(tasks);
  const [meetings, setMeetings] = useState<ProjectMeeting[]>(initialMeetings);
  const [prevInitialMeetings, setPrevInitialMeetings] =
    useState<ProjectMeeting[]>(initialMeetings);
  const [projectFiles, setProjectFiles] = useState<ProjectFile[]>(initialProjectFiles);
  const [prevInitialProjectFiles, setPrevInitialProjectFiles] =
    useState<ProjectFile[]>(initialProjectFiles);
  const [starredAttachments, setStarredAttachments] = useState<StarredTaskAttachment[]>(
    initialStarredAttachments
  );
  const [prevInitialStarredAttachments, setPrevInitialStarredAttachments] = useState<
    StarredTaskAttachment[]
  >(initialStarredAttachments);
  const propMeetingLink = project.meeting_link ?? null;
  const [meetingLink, setMeetingLink] = useState<string | null>(propMeetingLink);
  const [prevPropMeetingLink, setPrevPropMeetingLink] =
    useState<string | null>(propMeetingLink);

  const [showTaskBuilder, setShowTaskBuilder] = useState(false);
  const [selectedAssigneeForBuilder, setSelectedAssigneeForBuilder] = useState<string | null>(null);
  const [showEditProject, setShowEditProject] = useState(false);
  const [showAddCollaborator, setShowAddCollaborator] = useState(false);
  const [showScheduleMeeting, setShowScheduleMeeting] = useState(false);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [removingMember, setRemovingMember] = useState<Profile | null>(null);
  const [showAskLumi, setShowAskLumi] = useState(false);
  const [showCatchUp, setShowCatchUp] = useState(false);
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [meetingFeedback, setMeetingFeedback] = useState<{
    id: number;
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  const safeMeetingLink = useMemo(
    () => (meetingLink ? (normalizeGoogleMeetUrl(meetingLink).url ?? null) : null),
    [meetingLink]
  );

  const router = useRouter();
  const searchParams = useSearchParams();

  const tabParam = searchParams.get('tab');
  const [view, setView] = useState<'tasks' | 'meetings' | 'activity'>(
    tabParam === 'meetings'
      ? 'meetings'
      : tabParam === 'activity'
        ? 'activity'
        : 'tasks'
  );
  const [prevTabParam, setPrevTabParam] = useState<string | null>(tabParam);

  if (tabParam !== prevTabParam) {
    setPrevTabParam(tabParam);
    if (tabParam === 'meetings' || tabParam === 'activity' || tabParam === 'tasks') {
      setView(tabParam);
    }
  }

  // Sync task list when server props refresh
  if (tasks !== prevTasksProp) {
    setPrevTasksProp(tasks);
    setTaskList(tasks);
    setSelectedTask((prev) => (prev ? tasks.find((t) => t.id === prev.id) || null : null));
  }

  // Sync meetings when server props refresh
  if (initialMeetings !== prevInitialMeetings) {
    setPrevInitialMeetings(initialMeetings);
    setMeetings(initialMeetings);
  }

  // Sync direct project files when server props refresh
  if (initialProjectFiles !== prevInitialProjectFiles) {
    setPrevInitialProjectFiles(initialProjectFiles);
    setProjectFiles(initialProjectFiles);
  }

  // Sync starred task attachment highlights when server props refresh
  if (initialStarredAttachments !== prevInitialStarredAttachments) {
    setPrevInitialStarredAttachments(initialStarredAttachments);
    setStarredAttachments(initialStarredAttachments);
  }

  // Sync permanent Meet link when server props refresh
  if (propMeetingLink !== prevPropMeetingLink) {
    setPrevPropMeetingLink(propMeetingLink);
    setMeetingLink(propMeetingLink);
  }

  // Auto-open task if navigated via notification link (?taskId=...)
  const taskIdParam = searchParams.get('taskId');
  const [handledTaskIdParam, setHandledTaskIdParam] = useState<string | null>(null);
  if (taskIdParam && taskIdParam !== handledTaskIdParam && taskList.length > 0) {
    const target = taskList.find((t) => t.id === taskIdParam);
    if (target) {
      setHandledTaskIdParam(taskIdParam);
      setSelectedTask(target);
    }
  }

  // Hydration-safe live clock for meeting phases & header quick strip
  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      setNowMs(Date.now());
    });
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // Schedule exact boundary flip timer (Upcoming -> Ongoing -> Previous)
  useEffect(() => {
    if (nowMs === null) return;
    const nextBoundary = getNextMeetingBoundaryMs(meetings, nowMs);
    if (nextBoundary === null) return;
    const delay = Math.max(150, nextBoundary - Date.now() + 150);
    if (delay > ONE_DAY_MS) return;
    const timeoutId = window.setTimeout(() => {
      setNowMs(Date.now());
    }, delay);
    return () => window.clearTimeout(timeoutId);
  }, [meetings, nowMs]);

  const selectView = useCallback((next: 'tasks' | 'meetings' | 'activity') => {
    setView(next);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      const currentTab = url.searchParams.get('tab');
      if (currentTab && currentTab !== next) {
        url.searchParams.delete('tab');
        const cleaned = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(null, '', cleaned);
      }
    }
  }, []);

  const handleClearMeetingFeedback = useCallback(() => {
    setMeetingFeedback(null);
  }, []);

  const { ongoingMeetings, upcomingMeetings } = useMemo(() => {
    if (nowMs === null) {
      return {
        ongoingMeetings: [] as ProjectMeeting[],
        upcomingMeetings: [] as ProjectMeeting[],
      };
    }

    const live: ProjectMeeting[] = [];
    const next: ProjectMeeting[] = [];

    for (const m of meetings) {
      const phase = getMeetingPhase(m.starts_at, m.duration_minutes, nowMs);
      if (phase === 'ongoing') {
        live.push(m);
      } else if (phase === 'upcoming') {
        next.push(m);
      }
    }

    live.sort((a, b) => {
      const aEnd =
        new Date(a.starts_at).getTime() +
        Math.max(5, a.duration_minutes || 60) * 60_000;
      const bEnd =
        new Date(b.starts_at).getTime() +
        Math.max(5, b.duration_minutes || 60) * 60_000;
      return aEnd - bEnd;
    });

    next.sort(
      (a, b) =>
        new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()
    );

    return { ongoingMeetings: live, upcomingMeetings: next };
  }, [meetings, nowMs]);

  const ongoingMeeting = ongoingMeetings[0] ?? null;
  const nextUpcomingMeeting = upcomingMeetings[0] ?? null;

  const handleMeetingSaved = (saved: ProjectMeeting, updatedLink?: string) => {
    setMeetings((prev) => {
      const exists = prev.some((m) => m.id === saved.id);
      if (exists) {
        return prev.map((m) => (m.id === saved.id ? saved : m));
      }
      return [...prev, saved];
    });
    if (updatedLink) {
      setMeetingLink(updatedLink);
    }
    setNowMs(Date.now());
  };

  const handleMeetingDeleted = (meetingId: string) => {
    setMeetings((prev) => prev.filter((m) => m.id !== meetingId));
    setNowMs(Date.now());
  };

  const handleUpdateTask = (taskId: string, updates: Partial<Task>) => {
    setTaskList((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, ...updates } : t))
    );
    setSelectedTask((prev) => (prev && prev.id === taskId ? { ...prev, ...updates } : prev));
  };

  const handleAttachmentStarToggled = useCallback(
    (attachment: StarredTaskAttachment, starred: boolean) => {
      setStarredAttachments((prev) => {
        if (starred) {
          return [attachment, ...prev.filter((item) => item.id !== attachment.id)];
        }
        return prev.filter((item) => item.id !== attachment.id);
      });
    },
    []
  );

  // Latest displayed task, meeting & file lists, readable from realtime callbacks without re-subscribing
  const taskListRef = useRef<Task[]>(taskList);
  useEffect(() => {
    taskListRef.current = taskList;
  }, [taskList]);

  const meetingsRef = useRef<ProjectMeeting[]>(meetings);
  useEffect(() => {
    meetingsRef.current = meetings;
  }, [meetings]);

  const projectFilesRef = useRef<ProjectFile[]>(projectFiles);
  useEffect(() => {
    projectFilesRef.current = projectFiles;
  }, [projectFiles]);

  const starredAttachmentsRef = useRef<StarredTaskAttachment[]>(starredAttachments);
  useEffect(() => {
    starredAttachmentsRef.current = starredAttachments;
  }, [starredAttachments]);

  // Real-time synchronization via Supabase channel.
  // Changes are collected for a short moment and the page refreshes once, and only if
  // the database differs from what is already on screen. This avoids re-loading the
  // whole page for our own edits (already shown) and for every row of a reorder,
  // while collaborators' changes still appear live.
  useEffect(() => {
    const supabase = createClient();
    type RowChange = { eventType: string; newRow: Partial<Task> | null; oldId: string | null };
    let pending: RowChange[] = [];
    // Set when a comment change affects the comment-count badges shown on this page
    let commentsChanged = false;
    // Set when the project's details or its member list changed
    let projectChanged = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const sameAsDisplayed = (c: RowChange) => {
      const list = taskListRef.current;
      if (c.eventType === 'DELETE') {
        return !!c.oldId && !list.some((t) => t.id === c.oldId);
      }
      const row = c.newRow;
      if (!row || !row.id) return false;
      const shown = list.find((t) => t.id === row.id);
      if (!shown) return false;
      return (
        shown.status === row.status &&
        shown.order_index === row.order_index &&
        (shown.assigned_to ?? null) === (row.assigned_to ?? null) &&
        shown.title === row.title &&
        (shown.description ?? '') === (row.description ?? '') &&
        shown.is_sequential === row.is_sequential &&
        (shown.parent_task_id ?? null) === (row.parent_task_id ?? null) &&
        (shown.completed_by ?? null) === (row.completed_by ?? null) &&
        (shown.due_date ?? null) === (row.due_date ?? null)
      );
    };

    const flush = () => {
      timer = null;
      const changes = pending;
      pending = [];
      const refreshForComments = commentsChanged || projectChanged;
      commentsChanged = false;
      projectChanged = false;
      if (refreshForComments || changes.some((c) => !sameAsDisplayed(c))) {
        router.refresh();
      }
    };

    const channel = supabase
      .channel(`project-sync-${project.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tasks',
          filter: `project_id=eq.${project.id}`,
        },
        (payload) => {
          pending.push({
            eventType: payload.eventType,
            newRow: (payload.new as Partial<Task>) || null,
            oldId: ((payload.old as Partial<Task>)?.id as string) || null,
          });
          if (timer) clearTimeout(timer);
          timer = setTimeout(flush, 600);
        }
      )
      // Supabase can't filter delete events (the filtered listener above never receives
      // them), so deleted tasks are caught here; sameAsDisplayed() ignores deletes of tasks
      // that aren't shown on this page.
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'tasks' },
        (payload) => {
          pending.push({
            eventType: 'DELETE',
            newRow: null,
            oldId: ((payload.old as Partial<Task>)?.id as string) || null,
          });
          if (timer) clearTimeout(timer);
          timer = setTimeout(flush, 600);
        }
      )
      .subscribe();

    // Separate channel for comments, so task updates keep working even if the comments
    // table isn't enabled for Realtime in Supabase.
    const commentsChannel = supabase
      .channel(`project-comments-${project.id}`)
      // Comment counts on task rows: a new comment by someone else on one of this project's
      // tasks, or a deleted comment (delete events can't be filtered), refreshes the counts.
      // Our own new comments are already counted by the server action's response.
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'comments' },
        (payload) => {
          const row = payload.new as { task_id?: string; user_id?: string } | null;
          if (!row?.task_id || row.user_id === currentUser.id) return;
          if (!taskListRef.current.some((t) => t.id === row.task_id)) return;
          commentsChanged = true;
          if (timer) clearTimeout(timer);
          timer = setTimeout(flush, 600);
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'comments' },
        () => {
          commentsChanged = true;
          if (timer) clearTimeout(timer);
          timer = setTimeout(flush, 600);
        }
      )
      .subscribe();

    // Project details and members (unfiltered: deletes can't be filtered, and Supabase only
    // sends rows this user may see). If the project is deleted while open, go to the dashboard,
    // which is where the person who deleted it ends up too.
    const scheduleProjectRefresh = () => {
      projectChanged = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, 600);
    };
    const projectChannel = supabase
      .channel(`project-meta-${project.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          if ((payload.old as { id?: string } | null)?.id === project.id) router.push('/dashboard');
          return;
        }
        const nextProject = payload.new as { id?: string; meeting_link?: string | null } | null;
        if (nextProject?.id === project.id) {
          if (Object.prototype.hasOwnProperty.call(nextProject, 'meeting_link')) {
            setMeetingLink(nextProject.meeting_link ?? null);
          }
          scheduleProjectRefresh();
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'project_members' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          // Only the row id is available for deletes, so refresh to be safe (removals are rare)
          scheduleProjectRefresh();
          return;
        }
        if ((payload.new as { project_id?: string } | null)?.project_id === project.id) scheduleProjectRefresh();
      })
      .subscribe();

    // Separate channel for multi-assignee sign-offs / reassignment updates
    const assigneesChannel = supabase
      .channel(`project-task-assignees-${project.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'task_assignees' }, (payload) => {
        const tid =
          ((payload.new as { task_id?: string } | null)?.task_id) ||
          ((payload.old as { task_id?: string } | null)?.task_id);
        if (tid && !taskListRef.current.some((t) => t.id === tid)) return;
        scheduleProjectRefresh();
      })
      .subscribe();

    // Separate channel for project meetings live sync
    const meetingsChannel = supabase
      .channel(`project-meetings-${project.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'project_meetings',
          filter: `project_id=eq.${project.id}`,
        },
        (payload) => {
          if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
            const row = payload.new as ProjectMeeting | null;
            if (row && row.id) {
              setMeetings((prev) => {
                const exists = prev.some((m) => m.id === row.id);
                return exists
                  ? prev.map((m) => (m.id === row.id ? row : m))
                  : [...prev, row];
              });
              setNowMs(Date.now());
            }
          }
          scheduleProjectRefresh();
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'project_meetings' },
        (payload) => {
          const oldRow = payload.old as { id?: string; project_id?: string } | null;
          const oldId = oldRow?.id;
          const belongsToThisProject =
            oldRow?.project_id === project.id ||
            Boolean(oldId && meetingsRef.current.some((m) => m.id === oldId));
          if (!belongsToThisProject) return;
          if (oldId) {
            setMeetings((prev) => prev.filter((m) => m.id !== oldId));
          }
          setNowMs(Date.now());
          scheduleProjectRefresh();
        }
      )
      .subscribe();

    // Separate channel for direct project files & starred task attachment highlights
    let disposed = false;
    let resourcesTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleResourcesRefresh = () => {
      if (resourcesTimer) clearTimeout(resourcesTimer);
      resourcesTimer = setTimeout(async () => {
        resourcesTimer = null;
        const res = await listProjectResources(project.id);
        if (disposed || 'error' in res) return;
        setProjectFiles(res.projectFiles);
        setStarredAttachments(res.starredAttachments);
      }, 250);
    };

    const resourcesChannel = supabase
      .channel(`project-resources-${project.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'project_files',
          filter: `project_id=eq.${project.id}`,
        },
        scheduleResourcesRefresh
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'project_files' },
        (payload) => {
          const oldRow = payload.old as { id?: string; project_id?: string } | null;
          const oldId = oldRow?.id;
          const belongsToThisProject =
            oldRow?.project_id === project.id ||
            Boolean(oldId && projectFilesRef.current.some((f) => f.id === oldId));
          if (belongsToThisProject) scheduleResourcesRefresh();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'task_attachments',
          filter: `project_id=eq.${project.id}`,
        },
        scheduleResourcesRefresh
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'task_attachments' },
        (payload) => {
          const oldRow = payload.old as { id?: string; project_id?: string } | null;
          const oldId = oldRow?.id;
          const belongsToThisProject =
            oldRow?.project_id === project.id ||
            Boolean(oldId && starredAttachmentsRef.current.some((a) => a.id === oldId));
          if (belongsToThisProject) scheduleResourcesRefresh();
        }
      )
      .subscribe();

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      if (resourcesTimer) clearTimeout(resourcesTimer);
      supabase.removeChannel(channel);
      supabase.removeChannel(commentsChannel);
      supabase.removeChannel(projectChannel);
      supabase.removeChannel(assigneesChannel);
      supabase.removeChannel(meetingsChannel);
      supabase.removeChannel(resourcesChannel);
    };
  }, [project.id, router, currentUser.id]);

  const handleToggleTask = (
    taskId: string,
    newStatus: 'pending' | 'completed',
    options?: { targetUserId?: string; overrideAll?: boolean }
  ) => {
    const nowIso = new Date().toISOString();

    setTaskList((prev) => {
      const target = prev.find((t) => t.id === taskId);
      if (!target) return prev;

      const records = getAssigneeRecords(target);
      const isShared = records.length > 1;
      const isCallerAssigned = records.some((r) => r.user_id === currentUser.id);
      const useOverrideAll =
        isShared &&
        currentUser.is_owner &&
        (options?.overrideAll === true || (!options?.targetUserId && !isCallerAssigned));

      let nextOverallStatus: 'pending' | 'completed' = newStatus;
      let nextAssignees = records;

      if (!isShared || useOverrideAll) {
        nextOverallStatus = newStatus;
        nextAssignees = records.map((r) => ({
          ...r,
          completed_at: newStatus === 'completed' ? nowIso : null,
          completed_by: newStatus === 'completed' ? currentUser.id : null,
        }));
      } else {
        const targetUid =
          currentUser.is_owner && options?.targetUserId
            ? options.targetUserId
            : currentUser.id;
        nextAssignees = records.map((r) =>
          r.user_id === targetUid
            ? {
                ...r,
                completed_at: newStatus === 'completed' ? nowIso : null,
                completed_by: newStatus === 'completed' ? currentUser.id : null,
              }
            : r
        );
        const allDone =
          nextAssignees.length > 0 && nextAssignees.every((r) => Boolean(r.completed_at));
        nextOverallStatus = allDone ? 'completed' : 'pending';
      }

      const revertedFromCompleted =
        target.status === 'completed' && nextOverallStatus === 'pending';

      const updated = prev.map((t) => {
        if (t.id === taskId) {
          return {
            ...t,
            status: nextOverallStatus,
            completed_at: nextOverallStatus === 'completed' ? nowIso : null,
            completed_by: nextOverallStatus === 'completed' ? currentUser.id : null,
            assignees: nextAssignees,
          };
        }
        // If overall status reverted from completed to pending on a sequential task, immediately revert downstream tasks + their sign-offs
        if (
          revertedFromCompleted &&
          target.is_sequential &&
          t.is_sequential &&
          t.parent_task_id === target.parent_task_id &&
          t.order_index > target.order_index
        ) {
          return {
            ...t,
            status: 'pending' as const,
            completed_at: null,
            completed_by: null,
            assignees: t.assignees
              ? t.assignees.map((a) => ({ ...a, completed_at: null, completed_by: null }))
              : t.assignees,
          };
        }
        return t;
      });

      const refreshedSelected = updated.find((t) => t.id === taskId);
      if (refreshedSelected) {
        setSelectedTask((sel) => (sel && sel.id === taskId ? refreshedSelected : sel));
      }

      return updated;
    });
  };

  const handleToggleSequential = async (taskId: string, isSequential: boolean) => {
    const previousTaskList = [...taskList];
    setTaskList((prev) =>
      prev.map((t) =>
        t.id === taskId || t.parent_task_id === taskId
          ? { ...t, is_sequential: isSequential }
          : t
      )
    );
    if (selectedTask && selectedTask.id === taskId) {
      setSelectedTask((prev) =>
        prev ? { ...prev, is_sequential: isSequential } : prev
      );
    }

    const res = await toggleTaskSequential(taskId, isSequential);
    if (res.error) {
      console.error('Failed to toggle sequential:', res.error);
      setTaskList(previousTaskList);
    }
    // No router.refresh() on success: the action's revalidatePath already sends the fresh page.
  };

  const handleReorderTasks = async ({
    draggedTaskId,
    targetTaskId,
    position = 'bottom',
    targetAssigneeId,
  }: {
    draggedTaskId: string;
    targetTaskId?: string;
    position?: 'top' | 'bottom';
    targetAssigneeId?: string | null;
  }) => {
    const draggedTask = taskList.find((t) => t.id === draggedTaskId);
    if (!draggedTask) return;

    const previousTaskList = [...taskList];

    let topLevel = taskList
      .filter((t) => !t.parent_task_id)
      .sort((a, b) => a.order_index - b.order_index);

    topLevel = topLevel.filter((t) => t.id !== draggedTaskId);

    let newAssignee = draggedTask.assigned_to;
    if (targetAssigneeId !== undefined) {
      newAssignee = targetAssigneeId;
    }

    const updatedDraggedTask: Task = {
      ...draggedTask,
      assigned_to: newAssignee,
    };

    if (targetTaskId) {
      const targetIdx = topLevel.findIndex((t) => t.id === targetTaskId);
      if (targetIdx !== -1) {
        const insertIdx = position === 'top' ? targetIdx : targetIdx + 1;
        topLevel.splice(insertIdx, 0, updatedDraggedTask);
      } else {
        topLevel.push(updatedDraggedTask);
      }
    } else {
      const lastAssigneeIdx = topLevel
        .map((t) => t.assigned_to)
        .lastIndexOf(newAssignee);
      if (lastAssigneeIdx !== -1) {
        topLevel.splice(lastAssigneeIdx + 1, 0, updatedDraggedTask);
      } else {
        topLevel.push(updatedDraggedTask);
      }
    }

    // Reassign consecutive order indices
    const reorderedTopLevel = topLevel.map((t, idx) => ({
      ...t,
      order_index: idx,
    }));

    const updatedTopLevelMap = new Map(
      reorderedTopLevel.map((t) => [t.id, t])
    );

    const nextTaskList = taskList.map((t) => {
      if (updatedTopLevelMap.has(t.id)) {
        return updatedTopLevelMap.get(t.id)!;
      }
      if (
        t.parent_task_id === draggedTaskId &&
        t.assigned_to !== newAssignee
      ) {
        return { ...t, assigned_to: newAssignee };
      }
      return t;
    });

    setTaskList(nextTaskList);
    if (selectedTask && selectedTask.id === draggedTaskId) {
      setSelectedTask((prev) =>
        prev ? { ...prev, assigned_to: newAssignee } : prev
      );
    }

    const changedUpdates: {
      id: string;
      order_index: number;
      assigned_to?: string | null;
    }[] = [];

    for (const t of nextTaskList) {
      const old = previousTaskList.find((o) => o.id === t.id);
      if (!old) continue;
      if (
        old.order_index !== t.order_index ||
        old.assigned_to !== t.assigned_to
      ) {
        changedUpdates.push({
          id: t.id,
          order_index: t.order_index,
          assigned_to: t.assigned_to,
        });
      }
    }

    if (changedUpdates.length === 0) return;

    const res = await reorderTasks(project.id, changedUpdates);
    if (res.error) {
      console.error('Failed to reorder tasks:', res.error);
      setTaskList(previousTaskList);
    }
    // No router.refresh() on success: the action's revalidatePath already sends the fresh page.
  };

  const isOwner = currentUser.is_owner;
  const isProjectMember = isOwner || members.some((m) => m.id === currentUser.id);

  // Group tasks by assignee using reactive taskList
  const topLevelTasks = taskList
    .filter((t) => !t.parent_task_id)
    .sort((a, b) => a.order_index - b.order_index);

  const subtaskMap: Record<string, Task[]> = {};
  taskList
    .filter((t) => t.parent_task_id)
    .forEach((t) => {
      if (!subtaskMap[t.parent_task_id!]) subtaskMap[t.parent_task_id!] = [];
      subtaskMap[t.parent_task_id!].push(t);
    });

  // Group top-level tasks:
  // - 2+ assignees -> dedicated 'shared' card at the top
  // - 1 assignee   -> that member's card
  // - 0 assignees  -> 'unassigned' card
  const tasksByAssignee: Record<string, Task[]> = {};
  const sharedTasks = topLevelTasks.filter((t) => isSharedTask(t));
  if (sharedTasks.length > 0) {
    tasksByAssignee['shared'] = sharedTasks;
  }

  const sortedMembers = [...members].sort((a, b) => {
    if (a.is_owner && !b.is_owner) return -1;
    if (!a.is_owner && b.is_owner) return 1;
    return (a.display_name || '').localeCompare(b.display_name || '');
  });

  sortedMembers.forEach((m) => {
    tasksByAssignee[m.id] = [];
  });

  topLevelTasks.forEach((t) => {
    if (isSharedTask(t)) return;
    const ids = getAssigneeIds(t);
    const key = ids[0] || 'unassigned';
    if (!tasksByAssignee[key]) tasksByAssignee[key] = [];
    tasksByAssignee[key].push(t);
  });

  if (tasksByAssignee['unassigned'] && tasksByAssignee['unassigned'].length === 0) {
    delete tasksByAssignee['unassigned'];
  }

  // Per-member progress (counts solo + shared tasks they belong to, using Model B individual sign-off)
  const memberProgress = members.map((m) => {
    const memberTasks = topLevelTasks.filter((t) => isUserAssigned(t, m.id));
    const completed = memberTasks.filter((t) => hasUserCompleted(t, m.id)).length;
    return { ...m, taskCount: memberTasks.length, completedCount: completed };
  });

  async function handleArchive() {
    await archiveProject(project.id);
    router.push('/dashboard');
  }

  async function handleDelete() {
    await deleteProject(project.id);
    router.push('/dashboard');
  }

  async function handleRemoveMember(member: Profile) {
    await removeCollaborator(project.id, member.id);
    setRemovingMember(null);
  }

  const totalTopLevel = topLevelTasks.length;
  const completedTopLevel = topLevelTasks.filter((t) => t.status === 'completed').length;
  const pendingTopLevel = totalTopLevel - completedTopLevel;
  const projectCompletionPct =
    totalTopLevel > 0 ? Math.round((completedTopLevel / totalTopLevel) * 100) : 0;
  const projectDomains = normalizeProjectDomains(project.domains);

  return (
    <PageTransition className="mx-auto max-w-6xl px-4 sm:px-6 xl:px-10 py-8 sm:py-10">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 font-display text-xs text-slate mb-5">
        <Link href="/dashboard" className="hover:text-signal transition-colors">
          Dashboard
        </Link>
        <ChevronRight size={13} />
        <span className="text-ink font-medium truncate">{project.name}</span>
      </nav>

      {/* Project header */}
      <header className="rounded-[2px] border border-hairline bg-surface p-5 sm:p-6 mb-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap mb-2.5">
              <span className="inline-flex items-center gap-1.5 font-display text-xs font-medium text-slate mr-1">
                <span aria-hidden="true" className="inline-block w-1.5 h-1.5 bg-signal" />
                <span>Manuscript workspace</span>
              </span>
              <StatusBadge status={project.status} />
              <VenueBadge
                venue={project.target_venue}
                tier={
                  project.journal_tier ||
                  ((project.target_venue === 'International Journals' ||
                    project.target_venue === 'Journal') &&
                  ['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name || '')
                    ? project.published_venue_name
                    : null)
                }
              />
            </div>

            <h1 className="font-display font-semibold text-ink tracking-tight leading-[1.15] text-[clamp(1.45rem,2.4vw,2rem)] mb-3">
              {project.name}
            </h1>

            {projectDomains.length > 0 && (
              <div
                role="group"
                aria-label="Research domains"
                className="flex items-center gap-1.5 flex-wrap mb-3.5"
              >
                <span className="inline-flex items-center gap-1 font-display text-[11px] font-medium text-slate mr-0.5">
                  <Layers size={12} className="text-signal shrink-0" aria-hidden="true" />
                  <span className="sr-only">Research domains:</span>
                </span>
                {projectDomains.map((domain) => (
                  <span
                    key={domain}
                    className="font-display text-[11px] font-medium px-2 py-0.5 rounded-[2px] border border-signal/25 bg-signal-dim/60 text-signal"
                  >
                    {domain}
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-3 border-t border-hairline text-sm">
              {/^https?:\/\//i.test(project.overleaf_link || '') && (
                <a
                  href={project.overleaf_link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-display text-xs sm:text-sm font-medium text-signal hover:underline"
                >
                  <ExternalLink size={14} />
                  <span>Open Paper / LaTeX</span>
                </a>
              )}

              {(() => {
                const statusPrefixMap: Record<string, string> = {
                  Ongoing: 'Targeting',
                  Submitted: 'Submitted to',
                  Revision: 'Revision for',
                  Accepted: 'Accepted in',
                  Published: 'Published in',
                  Rejected: 'Rejected from',
                };
                const isJournal =
                  project.target_venue === 'International Journals' ||
                  project.target_venue === 'Journal';
                const tier =
                  project.journal_tier ||
                  (isJournal &&
                  ['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name || '')
                    ? project.published_venue_name
                    : null);
                const customVenue =
                  project.published_venue_name &&
                  !['Q1', 'Q2', 'Q3', 'Q4'].includes(project.published_venue_name)
                    ? project.published_venue_name
                    : null;
                const venueDisplay =
                  customVenue ||
                  (isJournal && tier
                    ? `${project.target_venue} (${tier})`
                    : project.target_venue);

                return (
                  <span className="font-serif text-sm text-slate">
                    {statusPrefixMap[project.status] || 'Targeting'}:{' '}
                    <em className="text-ink not-italic font-medium">{venueDisplay}</em>
                    {project.publication_link &&
                      /^https?:\/\//i.test(project.publication_link) && (
                      <>
                        {' — '}
                        <a
                          href={project.publication_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-display text-xs sm:text-sm text-signal hover:underline"
                        >
                          {project.status === 'Published'
                            ? 'View publication →'
                            : 'View paper link →'}
                        </a>
                      </>
                    )}
                  </span>
                );
              })()}
            </div>
          </div>

          {isOwner && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowEditProject(true)}
              >
                <Edit3 size={14} />
                <span>Edit</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowArchiveConfirm(true)}
              >
                <Archive size={14} />
                <span>Archive</span>
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => setShowDeleteConfirm(true)}
              >
                <Trash2 size={14} />
                <span>Delete</span>
              </button>
            </div>
          )}
        </div>

        {/* Summary stat strip (non-clickable info cards with hover illumination) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5 pt-5 border-t border-hairline">
          <div className="stat-card cursor-default rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5">
            <div className="font-display text-[11px] font-medium text-slate">Completion</div>
            <div className="font-display tabular-nums text-xl font-semibold text-signal mt-0.5">
              {projectCompletionPct}%
            </div>
          </div>
          <div className="stat-card cursor-default rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5">
            <div className="font-display text-[11px] font-medium text-slate">Completed tasks</div>
            <div className="font-display tabular-nums text-xl font-semibold text-status-published mt-0.5">
              {completedTopLevel}
            </div>
          </div>
          <div className="stat-card cursor-default rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5">
            <div className="font-display text-[11px] font-medium text-slate">Remaining tasks</div>
            <div className="font-display tabular-nums text-xl font-semibold text-ink mt-0.5">
              {pendingTopLevel}
            </div>
          </div>
          <div className="stat-card cursor-default rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5">
            <div className="font-display text-[11px] font-medium text-slate">Team members</div>
            <div className="font-display tabular-nums text-xl font-semibold text-ink mt-0.5">
              {members.length}
            </div>
          </div>
        </div>
      </header>

      {/* Project Description / Overview & Files Card */}
      {(Boolean(project.description) ||
        projectFiles.length > 0 ||
        starredAttachments.length > 0 ||
        (isOwner && !project.archived_at)) && (
        <section
          aria-label="Project overview and files"
          className="rounded-[2px] border border-hairline bg-surface p-5 sm:p-6 mb-6"
        >
          {project.description && (
            <FormattedText content={project.description} />
          )}
          <ProjectFilesSection
            projectId={project.id}
            isOwner={isOwner}
            isArchived={Boolean(project.archived_at)}
            projectFiles={projectFiles}
            starredAttachments={starredAttachments}
            onProjectFilesChange={setProjectFiles}
            onStarredAttachmentsChange={setStarredAttachments}
            hasDescription={Boolean(project.description)}
            onOpenTask={(taskId) => {
              const target = taskList.find((t) => t.id === taskId);
              if (target) {
                selectView('tasks');
                setSelectedTask(target);
              }
            }}
          />
        </section>
      )}

      {/* Live / Next Meeting Quick Banner (visible immediately on project page) */}
      {nowMs !== null && ongoingMeeting && (
        <div className="group relative rounded-[2px] border border-status-published/55 bg-surface px-4 sm:px-5 py-3.5 mb-6 transition-all duration-200 hover:border-status-published hover:bg-glow-surface shadow-[0_0_24px_-8px_rgba(52,211,153,0.3)]">
          {safeMeetingLink ? (
            <a
              href={safeMeetingLink}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Join live meeting ${ongoingMeeting.topic} on Google Meet`}
              className="absolute inset-0 z-0 rounded-[2px]"
            />
          ) : (
            <button
              type="button"
              onClick={() => selectView('meetings')}
              aria-label={`View live meeting ${ongoingMeeting.topic}`}
              className="absolute inset-0 z-0 rounded-[2px] w-full h-full cursor-pointer"
            />
          )}

          <div className="relative z-10 pointer-events-none flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <span className="relative flex h-2.5 w-2.5 shrink-0 mt-1.5 sm:mt-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-status-published opacity-65" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-status-published" />
              </span>

              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-display text-xs font-semibold text-status-published">
                    Live meeting
                  </span>
                  <span className="font-display text-sm font-semibold text-ink truncate group-hover:text-signal transition-colors">
                    {ongoingMeeting.topic}
                  </span>
                  <span className="badge badge-published tabular-nums text-[11px]">
                    {formatMeetingCountdown(
                      ongoingMeeting.starts_at,
                      ongoingMeeting.duration_minutes,
                      nowMs
                    )}
                  </span>
                </div>
                <p className="font-display text-xs tabular-nums text-slate mt-0.5 flex items-center gap-1.5 flex-wrap">
                  <Clock size={12} className="text-signal shrink-0" />
                  <span>
                    {
                      formatMeetingDateTimeDhaka(
                        ongoingMeeting.starts_at,
                        ongoingMeeting.duration_minutes
                      ).timeRangeLabel
                    }
                  </span>
                  {safeMeetingLink && (
                    <span className="text-status-published font-medium">
                      · Click to join Google Meet
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {safeMeetingLink ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-status-published/45 bg-status-published-bg px-3 py-1.5 font-display text-xs font-semibold text-status-published group-hover:bg-[#047857] group-hover:text-white transition-colors">
                    <Video size={13} />
                    <span>Join Meet</span>
                    <ExternalLink size={12} />
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      selectView('meetings');
                    }}
                    className="pointer-events-auto btn btn-secondary btn-xs"
                  >
                    <span>View meetings</span>
                  </button>
                </>
              ) : (
                <span aria-hidden="true" className="btn btn-secondary btn-xs">
                  <span>View meetings</span>
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {nowMs !== null && !ongoingMeeting && nextUpcomingMeeting && (
        <div className="rounded-[2px] border border-hairline hover:border-signal/45 bg-surface px-4 sm:px-5 py-3 mb-6 transition-colors">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => selectView('meetings')}
              className="flex items-start sm:items-center gap-3 min-w-0 flex-1 text-left group cursor-pointer"
            >
              <div className="w-8 h-8 rounded-[2px] border border-signal/30 bg-signal-dim flex items-center justify-center text-signal shrink-0 mt-0.5 sm:mt-0">
                <Calendar size={15} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-display text-xs font-medium text-signal">
                    Next meeting
                  </span>
                  <span className="font-display text-sm font-semibold text-ink truncate group-hover:text-signal transition-colors">
                    {nextUpcomingMeeting.topic}
                  </span>
                  <span className="badge badge-venue tabular-nums text-[11px]">
                    {formatMeetingCountdown(
                      nextUpcomingMeeting.starts_at,
                      nextUpcomingMeeting.duration_minutes,
                      nowMs
                    )}
                  </span>
                </div>
                <p className="font-display text-xs tabular-nums text-slate mt-0.5">
                  {(() => {
                    const fmt = formatMeetingDateTimeDhaka(
                      nextUpcomingMeeting.starts_at,
                      nextUpcomingMeeting.duration_minutes
                    );
                    return `${fmt.dateLabel} · ${fmt.timeRangeLabel}`;
                  })()}
                </p>
              </div>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              {safeMeetingLink && (
                <a
                  href={safeMeetingLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secondary btn-xs"
                >
                  <ExternalLink size={12} />
                  <span>Open Meet</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => selectView('meetings')}
                className="btn btn-ghost btn-xs text-slate hover:text-signal"
              >
                <span>Meetings</span>
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Members + Progress */}
      <section className="card mb-6">
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 className="section-label !mb-0">Team members</h2>
          {isOwner && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowAddCollaborator(true)}
            >
              <UserPlus size={14} />
              <span>Add collaborator</span>
            </button>
          )}
        </div>

        <div className="space-y-2.5">
          {memberProgress.map((member) => (
            <div
              key={member.id}
              className="flex items-center gap-3 p-3 rounded-[2px] border border-hairline bg-paper"
            >
              <CollaboratorBadge
                name={member.display_name}
                src={member.avatar_url}
                size="md"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-display text-sm font-medium text-ink truncate">
                    {member.display_name}
                  </span>
                  {member.is_owner && (
                    <span className="badge badge-venue text-[10px]">Principal</span>
                  )}
                </div>
                <ProgressBar
                  value={member.completedCount}
                  max={member.taskCount}
                  showLabel
                  className="mt-1.5"
                />
              </div>
              {isOwner && !member.is_owner && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-slate hover:text-status-danger"
                  onClick={() => setRemovingMember(member)}
                >
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Tasks / Meetings / Activity switcher with layoutId highlight */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div
          role="tablist"
          aria-label="Project sections"
          className="inline-flex items-center gap-1 rounded-[2px] border border-hairline bg-surface p-1"
        >
          {(
            [
              { id: 'tasks', label: 'Tasks', icon: ListChecks },
              { id: 'meetings', label: 'Meetings', icon: Video },
              { id: 'activity', label: 'Activity', icon: History },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = view === id;
            const showLiveDot = id === 'meetings' && nowMs !== null && ongoingMeetings.length > 0;
            const upcomingCount =
              id === 'meetings' && nowMs !== null && !showLiveDot
                ? upcomingMeetings.length
                : 0;

            return (
              <button
                key={id}
                type="button"
                role="tab"
                id={`project-tab-${id}`}
                aria-selected={active}
                aria-controls={`project-panel-${id}`}
                onClick={() => selectView(id)}
                className={`relative inline-flex items-center gap-1.5 rounded-[2px] px-3.5 py-1.5 min-h-[36px] font-display text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
                  active ? 'text-white' : 'text-slate hover:text-ink'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="project-view-tab"
                    transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                    className="absolute inset-0 rounded-[2px] bg-signal-solid"
                  />
                )}
                <Icon size={14} className="relative z-10" />
                <span className="relative z-10">{label}</span>
                {showLiveDot && (
                  <span
                    aria-label="Meeting live now"
                    className="relative z-10 flex h-2 w-2 ml-0.5"
                  >
                    <span
                      className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                        active ? 'bg-emerald-300' : 'bg-status-published'
                      }`}
                    />
                    <span
                      className={`relative inline-flex rounded-full h-2 w-2 ${
                        active
                          ? 'bg-emerald-300 ring-1 ring-white/80'
                          : 'bg-status-published'
                      }`}
                    />
                  </span>
                )}
                {upcomingCount > 0 && (
                  <span
                    className={`relative z-10 ml-0.5 px-1.5 py-0.5 rounded-[2px] font-display text-[10px] leading-none tabular-nums ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-signal-dim text-signal'
                    }`}
                  >
                    {upcomingCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isProjectMember && (
            <>
              {isOwner && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm min-h-[38px]"
                  onClick={() => setShowScheduleMeeting(true)}
                  title="Schedule a Google Meet session in Bangladesh Time (BST)"
                >
                  <CalendarPlus size={14} className="text-signal" />
                  <span>Schedule meeting</span>
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm min-h-[38px]"
                onClick={() => setShowCatchUp(true)}
                title="Get a quick Lumi AI briefing of progress, blockers, and recent updates"
              >
                <Sparkles size={14} className="text-signal" />
                <span>Catch me up</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm min-h-[38px]"
                onClick={() => setShowAskLumi(true)}
                title="Ask Lumi questions grounded in this project's tasks, comments, and files"
              >
                <LumiAvatar size="xs" />
                <span>Ask Lumi</span>
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm min-h-[38px]"
                onClick={() => {
                  setSelectedAssigneeForBuilder(isOwner ? null : currentUser.id);
                  setShowTaskBuilder(true);
                }}
              >
                <Plus size={14} />
                <span>{isOwner ? 'Add tasks' : 'Add task'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {view === 'meetings' ? (
        <div role="tabpanel" id="project-panel-meetings" aria-labelledby="project-tab-meetings">
          <MeetingsPanel
            projectId={project.id}
            projectName={project.name}
            meetingLink={meetingLink}
            meetings={meetings}
            isOwner={isOwner}
            nowMs={nowMs}
            externalFeedback={meetingFeedback}
            onExternalFeedbackCleared={handleClearMeetingFeedback}
            onMeetingLinkUpdated={(newLink) => setMeetingLink(newLink)}
            onMeetingSaved={handleMeetingSaved}
            onMeetingDeleted={handleMeetingDeleted}
          />
        </div>
      ) : view === 'activity' ? (
        <div role="tabpanel" id="project-panel-activity" aria-labelledby="project-tab-activity">
          <ActivityFeed
            projectId={project.id}
            canOpenTask={(taskId) => taskList.some((t) => t.id === taskId)}
            onOpenTask={(taskId) => {
              const target = taskList.find((t) => t.id === taskId);
              if (target) setSelectedTask(target);
            }}
          />
        </div>
      ) : (
        <div role="tabpanel" id="project-panel-tasks" aria-labelledby="project-tab-tasks">
          {topLevelTasks.length > 0 ? (
            <TaskList
              tasksByAssignee={tasksByAssignee}
              subtaskMap={subtaskMap}
              members={members}
              currentUser={currentUser}
              commentCountMap={commentCountMap}
              onTaskClick={setSelectedTask}
              projectOwner={project.owner_id}
              onToggleTask={handleToggleTask}
              onToggleSequential={handleToggleSequential}
              onReorderTasks={handleReorderTasks}
              onOpenTaskBuilder={(assigneeId) => {
                setSelectedAssigneeForBuilder(assigneeId || (isOwner ? null : currentUser.id));
                setShowTaskBuilder(true);
              }}
            />
          ) : (
            <div className="card text-center py-12">
              <p className="text-text-muted text-lg mb-2">No tasks yet</p>
              <p className="text-text-muted text-sm mb-4">
                {isOwner
                  ? 'Use the Dynamic Task Builder to create tasks for your team.'
                  : isProjectMember
                    ? 'You can open a task for yourself or wait for your project owner to assign tasks.'
                    : 'Your project owner will assign tasks to you soon.'}
              </p>
              {isProjectMember && (
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    setSelectedAssigneeForBuilder(isOwner ? null : currentUser.id);
                    setShowTaskBuilder(true);
                  }}
                >
                  <Plus size={16} />
                  {isOwner ? 'Create Tasks' : 'Create Task'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Quick Schedule Meeting Modal (launched from workspace action bar) */}
      {showScheduleMeeting && isOwner && (
        <MeetingModal
          key="quick-schedule"
          projectId={project.id}
          projectName={project.name}
          existingMeetingLink={safeMeetingLink ?? meetingLink}
          onClose={() => setShowScheduleMeeting(false)}
          onSaved={({ meeting: saved, meetingLink: updatedLink, emailSentImmediately }) => {
            handleMeetingSaved(saved, updatedLink);
            setMeetingFeedback({
              id: Date.now(),
              kind: 'success',
              message: emailSentImmediately
                ? `"${saved.topic}" scheduled — reminder email with the Google Meet link sent to all project members.`
                : `"${saved.topic}" scheduled — members notified and automatic email reminder queued 1 day before.`,
            });
            selectView('meetings');
          }}
        />
      )}

      {/* Task Detail Panel (slide-over) */}
      {selectedTask && (
        <TaskDetailPanel
          key={selectedTask.id}
          task={selectedTask}
          subtasks={subtaskMap[selectedTask.id] || []}
          members={members}
          currentUser={currentUser}
          projectId={project.id}
          isArchived={Boolean(project.archived_at)}
          aiEnabled={project.ai_enabled !== false}
          onClose={() => setSelectedTask(null)}
          onUpdateTask={handleUpdateTask}
          onToggleTask={handleToggleTask}
          onToggleSequential={handleToggleSequential}
          onAttachmentStarToggled={handleAttachmentStarToggled}
        />
      )}

      {/* Dynamic Task Builder */}
      {showTaskBuilder && (
        <DynamicTaskBuilder
          projectId={project.id}
          members={members}
          currentUser={currentUser}
          defaultAssigneeId={selectedAssigneeForBuilder || undefined}
          aiEnabled={project.ai_enabled !== false}
          onClose={() => {
            setShowTaskBuilder(false);
            setSelectedAssigneeForBuilder(null);
          }}
        />
      )}

      {/* Edit Project Modal */}
      {showEditProject && (
        <EditProjectModal
          project={project}
          onClose={() => setShowEditProject(false)}
        />
      )}

      {/* Add Collaborator Modal */}
      {showAddCollaborator && (
        <AddCollaboratorModal
          projectId={project.id}
          currentMembers={members}
          allUsers={allUsers}
          onClose={() => setShowAddCollaborator(false)}
        />
      )}

      {/* Lumi AI Assistant Drawer + Floating Launcher */}
      {isProjectMember && (
        <>
          <AskLumiDrawer
            key={`lumi-project-${project.id}-${currentUser.id}`}
            userId={currentUser.id}
            projectId={project.id}
            projectName={project.name}
            initialAiEnabled={project.ai_enabled ?? true}
            isOwner={isOwner}
            open={showAskLumi}
            onOpenChange={setShowAskLumi}
            showFloatingLauncher={!selectedTask}
            onSelectTask={(taskId) => {
              const found = taskList.find((t) => t.id === taskId);
              if (found) setSelectedTask(found);
            }}
          />

          <CatchUpModal
            open={showCatchUp}
            onClose={() => setShowCatchUp(false)}
            projectId={project.id}
            projectName={project.name}
            onSelectTask={(taskId) => {
              const found = taskList.find((t) => t.id === taskId);
              if (found) setSelectedTask(found);
            }}
          />
        </>
      )}

      {/* Confirm Dialogs */}
      <ConfirmDialog
        open={showArchiveConfirm}
        onClose={() => setShowArchiveConfirm(false)}
        onConfirm={handleArchive}
        title="Archive project?"
        description="This project will be hidden from the active list. You can restore it later."
        confirmLabel="Archive"
        variant="warning"
      />

      <ConfirmDialog
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDelete}
        title="Delete project permanently?"
        description="This will permanently delete the project and all its tasks, subtasks, and comments. This action cannot be undone."
        confirmLabel="Delete permanently"
        variant="danger"
      />

      <ConfirmDialog
        open={!!removingMember}
        onClose={() => setRemovingMember(null)}
        onConfirm={() => removingMember && handleRemoveMember(removingMember)}
        title={`Remove ${removingMember?.display_name}?`}
        description="Their tasks will become unassigned and locked until you reassign them."
        confirmLabel="Remove"
        variant="warning"
      />
    </PageTransition>
  );
}
