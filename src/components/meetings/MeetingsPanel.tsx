'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CalendarPlus,
  Check,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  History,
  Link2,
  Loader2,
  MailCheck,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ui';
import { MeetingModal } from '@/components/meetings/MeetingModal';
import {
  deleteMeeting,
  updateProjectMeetingLink,
} from '@/app/actions/meetings';
import {
  ONE_DAY_MS,
  formatMeetingCountdown,
  formatMeetingDateTimeDhaka,
  getMeetingPhase,
  getNextMeetingBoundaryMs,
  normalizeGoogleMeetUrl,
} from '@/lib/meetings';
import type { ProjectMeeting } from '@/lib/types';

export interface MeetingsPanelProps {
  projectId: string;
  projectName: string;
  meetingLink: string | null | undefined;
  meetings: ProjectMeeting[];
  isOwner: boolean;
  /** Optional shared live clock from parent to avoid duplicate timers and tab-switch flash */
  nowMs?: number | null;
  /** Optional feedback message triggered outside the panel (e.g. top-bar schedule CTA) */
  externalFeedback?: {
    id: number;
    kind: 'success' | 'error';
    message: string;
  } | null;
  onExternalFeedbackCleared?: () => void;
  onMeetingLinkUpdated: (newLink: string) => void;
  onMeetingSaved: (meeting: ProjectMeeting, newLink?: string) => void;
  onMeetingDeleted: (meetingId: string) => void;
}

function formatDisplayMeetUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export function MeetingsPanel({
  projectId,
  projectName,
  meetingLink,
  meetings,
  isOwner,
  nowMs: propNowMs,
  externalFeedback = null,
  onExternalFeedbackCleared,
  onMeetingLinkUpdated,
  onMeetingSaved,
  onMeetingDeleted,
}: MeetingsPanelProps) {
  const hasExternalClock = propNowMs !== undefined;
  // Fallback SSR hydration-safe live clock when parent does not provide `nowMs`
  const [localNowMs, setLocalNowMs] = useState<number | null>(null);
  const nowMs = hasExternalClock ? propNowMs : localNowMs;

  // Safe validated Google Meet href for all anchor tags
  const safeMeetingLink = useMemo(
    () => (meetingLink ? (normalizeGoogleMeetUrl(meetingLink).url ?? null) : null),
    [meetingLink]
  );

  // Permanent Meet link bar state
  const [copiedLink, setCopiedLink] = useState(false);
  const [editingLink, setEditingLink] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [savingLink, setSavingLink] = useState(false);

  // Modal & delete confirmation state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState<ProjectMeeting | null>(null);
  const [deletingMeeting, setDeletingMeeting] = useState<ProjectMeeting | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(
    externalFeedback
      ? { kind: externalFeedback.kind, message: externalFeedback.message }
      : null
  );
  const [lastExternalFeedbackId, setLastExternalFeedbackId] = useState<number | null>(
    externalFeedback ? externalFeedback.id : null
  );

  if (externalFeedback && externalFeedback.id !== lastExternalFeedbackId) {
    setLastExternalFeedbackId(externalFeedback.id);
    setActionFeedback({
      kind: externalFeedback.kind,
      message: externalFeedback.message,
    });
  }

  // Fallback clock: only active when parent does not supply `nowMs`
  useEffect(() => {
    if (hasExternalClock) return;
    const rafId = window.requestAnimationFrame(() => {
      setLocalNowMs(Date.now());
    });
    const intervalId = window.setInterval(() => {
      setLocalNowMs(Date.now());
    }, 15_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        setLocalNowMs(Date.now());
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [hasExternalClock]);

  // Fallback exact boundary timer: only active when parent does not supply `nowMs`
  useEffect(() => {
    if (hasExternalClock || localNowMs === null) return;
    const nextBoundary = getNextMeetingBoundaryMs(meetings, localNowMs);
    if (nextBoundary === null) return;
    const delay = Math.max(150, nextBoundary - Date.now() + 150);
    if (delay > ONE_DAY_MS) return;
    const timeoutId = window.setTimeout(() => {
      setLocalNowMs(Date.now());
    }, delay);
    return () => window.clearTimeout(timeoutId);
  }, [hasExternalClock, meetings, localNowMs]);

  // Auto-clear feedback banner after 6s
  useEffect(() => {
    if (!actionFeedback) return;
    const id = window.setTimeout(() => {
      setActionFeedback(null);
      onExternalFeedbackCleared?.();
    }, 6000);
    return () => window.clearTimeout(id);
  }, [actionFeedback, onExternalFeedbackCleared]);

  // Dynamically partition meetings into ongoing / upcoming / previous
  const { ongoing, upcoming, previous } = useMemo(() => {
    if (nowMs === null) {
      return {
        ongoing: [] as ProjectMeeting[],
        upcoming: [] as ProjectMeeting[],
        previous: [] as ProjectMeeting[],
      };
    }

    const ongoingList: ProjectMeeting[] = [];
    const upcomingList: ProjectMeeting[] = [];
    const previousList: ProjectMeeting[] = [];

    for (const meeting of meetings) {
      const phase = getMeetingPhase(
        meeting.starts_at,
        meeting.duration_minutes,
        nowMs
      );
      if (phase === 'ongoing') {
        ongoingList.push(meeting);
      } else if (phase === 'upcoming') {
        upcomingList.push(meeting);
      } else {
        previousList.push(meeting);
      }
    }

    // Ongoing: soonest ending first
    ongoingList.sort((a, b) => {
      const aEnd =
        new Date(a.starts_at).getTime() +
        Math.max(5, a.duration_minutes || 60) * 60_000;
      const bEnd =
        new Date(b.starts_at).getTime() +
        Math.max(5, b.duration_minutes || 60) * 60_000;
      return aEnd - bEnd;
    });

    // Upcoming: soonest starting first
    upcomingList.sort(
      (a, b) =>
        new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()
    );

    // Previous: most recent first
    previousList.sort(
      (a, b) =>
        new Date(b.starts_at).getTime() - new Date(a.starts_at).getTime()
    );

    return {
      ongoing: ongoingList,
      upcoming: upcomingList,
      previous: previousList,
    };
  }, [meetings, nowMs]);

  async function handleCopyLink() {
    if (!safeMeetingLink) return;
    try {
      await navigator.clipboard.writeText(safeMeetingLink);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setActionFeedback({
        kind: 'error',
        message: 'Could not copy to clipboard. You can open the Meet link directly.',
      });
    }
  }

  function startEditingLink() {
    setLinkDraft(safeMeetingLink ?? meetingLink ?? '');
    setLinkError(null);
    setEditingLink(true);
  }

  function cancelEditingLink() {
    setEditingLink(false);
    setLinkError(null);
  }

  async function handleSaveLink(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLinkError(null);

    const validated = normalizeGoogleMeetUrl(linkDraft);
    if (!validated.url) {
      setLinkError(validated.error ?? 'Please enter a valid Google Meet link.');
      return;
    }

    setSavingLink(true);
    try {
      const result = await updateProjectMeetingLink(projectId, validated.url);
      if (result.error) {
        setLinkError(result.error);
        return;
      }
      const nextUrl = result.meetingLink ?? validated.url;
      onMeetingLinkUpdated(nextUrl);
      setEditingLink(false);
      setActionFeedback({
        kind: 'success',
        message: 'Permanent Google Meet link updated for this project.',
      });
    } catch {
      setLinkError('Could not update the Google Meet link. Please try again.');
    } finally {
      setSavingLink(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingMeeting) return;
    setIsDeleting(true);
    try {
      const res = await deleteMeeting(deletingMeeting.id);
      if (res.error) {
        setActionFeedback({ kind: 'error', message: res.error });
        return;
      }
      onMeetingDeleted(deletingMeeting.id);
      setActionFeedback({
        kind: 'success',
        message: `Removed "${deletingMeeting.topic}".`,
      });
      setDeletingMeeting(null);
    } catch {
      setActionFeedback({
        kind: 'error',
        message: 'Could not delete the meeting. Please try again.',
      });
    } finally {
      setIsDeleting(false);
    }
  }

  const waitingForClock = nowMs === null && meetings.length > 0;

  return (
    <div className="space-y-6">
      {/* Feedback toast banner */}
      {actionFeedback && (
        <div
          role={actionFeedback.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-[2px] border px-4 py-3 flex items-center justify-between gap-3 ${
            actionFeedback.kind === 'error'
              ? 'border-status-danger/35 bg-status-danger-bg text-status-danger'
              : 'border-signal/35 bg-signal-dim/75 text-ink'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {actionFeedback.kind === 'success' && (
              <MailCheck size={15} className="text-signal shrink-0" />
            )}
            <p className="font-display text-xs sm:text-sm leading-snug">
              {actionFeedback.message}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setActionFeedback(null);
              onExternalFeedbackCleared?.();
            }}
            className="btn btn-icon btn-ghost !min-h-[28px] !min-w-[28px] !p-1 shrink-0"
            aria-label="Dismiss message"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Permanent Google Meet Room Strip */}
      <section
        aria-label="Permanent Google Meet room"
        className="rounded-[2px] border border-hairline bg-surface p-4 sm:p-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0 flex-1">
            <div className="w-9 h-9 rounded-[2px] border border-signal/30 bg-signal-dim flex items-center justify-center text-signal shrink-0 mt-0.5">
              <Video size={17} />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-display text-sm font-semibold text-ink">
                  Permanent Google Meet room
                </h2>
                <span className="badge badge-ongoing text-[11px]">
                  Bangladesh Time (BST)
                </span>
              </div>

              {editingLink ? (
                <form
                  onSubmit={handleSaveLink}
                  className="mt-2.5 space-y-2 max-w-xl"
                  noValidate
                >
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <input
                      type="url"
                      value={linkDraft}
                      onChange={(e) => {
                        setLinkDraft(e.target.value);
                        if (linkError) setLinkError(null);
                      }}
                      placeholder="https://meet.google.com/abc-defg-hij"
                      disabled={savingLink}
                      autoFocus
                      aria-label="Permanent Google Meet URL"
                      className={`!py-2 !text-xs sm:!text-sm flex-1 ${
                        linkError ? '!border-status-danger/60' : ''
                      }`}
                    />
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="submit"
                        disabled={savingLink}
                        className="btn btn-primary btn-sm"
                      >
                        {savingLink ? (
                          <>
                            <Loader2 size={13} className="animate-spin" />
                            <span>Saving…</span>
                          </>
                        ) : (
                          <span>Save link</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={cancelEditingLink}
                        disabled={savingLink}
                        className="btn btn-secondary btn-sm"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                  {linkError && (
                    <p className="font-display text-xs text-status-danger">
                      {linkError}
                    </p>
                  )}
                </form>
              ) : safeMeetingLink ? (
                <div className="mt-1 flex items-center gap-2 flex-wrap">
                  <a
                    href={safeMeetingLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-display text-xs sm:text-sm text-signal hover:underline truncate max-w-full inline-flex items-center gap-1.5"
                  >
                    <Link2 size={13} className="shrink-0" />
                    <span className="truncate">{formatDisplayMeetUrl(safeMeetingLink)}</span>
                  </a>
                </div>
              ) : (
                <p className="font-serif text-sm text-slate mt-1">
                  No Google Meet link set yet.
                  {isOwner
                    ? ' Add one here or when scheduling your first meeting.'
                    : ' The project owner will share the Meet room once scheduled.'}
                </p>
              )}
            </div>
          </div>

          {/* Right actions */}
          {!editingLink && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {safeMeetingLink && (
                <>
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="btn btn-secondary btn-sm"
                  >
                    {copiedLink ? (
                      <>
                        <Check size={14} className="text-status-published" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy size={14} />
                        <span>Copy link</span>
                      </>
                    )}
                  </button>
                  <a
                    href={safeMeetingLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary btn-sm"
                  >
                    <ExternalLink size={14} />
                    <span>Open Meet</span>
                  </a>
                </>
              )}

              {isOwner && (
                <>
                  <button
                    type="button"
                    onClick={startEditingLink}
                    className="btn btn-ghost btn-sm"
                  >
                    <Edit3 size={14} />
                    <span>{safeMeetingLink ? 'Edit link' : 'Add Meet link'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="btn btn-primary btn-sm"
                  >
                    <CalendarPlus size={14} />
                    <span>Schedule meeting</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {waitingForClock ? (
        <div
          aria-busy="true"
          className="rounded-[2px] border border-hairline bg-surface p-6 space-y-3 animate-pulse"
        >
          <div className="h-4 w-36 bg-hairline/70 rounded-[2px]" />
          <div className="h-16 w-full bg-paper rounded-[2px] border border-hairline/60" />
        </div>
      ) : (
        <>
          {/* Section 1 — Ongoing Now (shown prominently whenever active) */}
          {ongoing.length > 0 && nowMs !== null && (
            <section aria-label="Ongoing meetings">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h3 className="inline-flex items-center gap-2 font-display text-sm font-medium text-status-published">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-status-published opacity-65" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-status-published" />
                  </span>
                  <span>Ongoing now</span>
                </h3>
                <span className="font-display text-xs text-slate">
                  {safeMeetingLink
                    ? 'Click card to join Google Meet'
                    : 'Session currently in progress'}
                </span>
              </div>

              <div className="space-y-3">
                {ongoing.map((meeting) => {
                  const formatted = formatMeetingDateTimeDhaka(
                    meeting.starts_at,
                    meeting.duration_minutes
                  );
                  const liveStatus = formatMeetingCountdown(
                    meeting.starts_at,
                    meeting.duration_minutes,
                    nowMs
                  );

                  return (
                    <article
                      key={meeting.id}
                      className={`group relative rounded-[2px] border border-status-published/50 bg-surface p-4 sm:p-5 transition-all duration-200 ${
                        safeMeetingLink
                          ? 'hover:border-status-published hover:bg-glow-surface hover:-translate-y-0.5 shadow-[0_0_28px_-8px_rgba(52,211,153,0.28)]'
                          : ''
                      }`}
                    >
                      {/* Stretched accessible anchor covering the ongoing card */}
                      {safeMeetingLink && (
                        <a
                          href={safeMeetingLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Join ongoing meeting ${meeting.topic} on Google Meet`}
                          className="absolute inset-0 z-0 rounded-[2px]"
                        />
                      )}

                      <div className="relative z-10 pointer-events-none flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-status-published/35 bg-status-published-bg px-2 py-0.5 font-display text-xs font-medium tabular-nums text-status-published">
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 rounded-full bg-status-published animate-pulse"
                              />
                              <span>{liveStatus}</span>
                            </span>
                            <span className="font-display text-xs tabular-nums text-slate">
                              {meeting.duration_minutes} min
                            </span>
                          </div>

                          <h4
                            className={`font-display text-base sm:text-lg font-semibold text-ink ${
                              safeMeetingLink ? 'group-hover:text-signal transition-colors' : ''
                            }`}
                          >
                            {meeting.topic}
                          </h4>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-display text-xs sm:text-sm text-slate">
                            <span className="inline-flex items-center gap-1.5">
                              <Calendar size={13} className="text-signal shrink-0" />
                              <span>{formatted.dateLabel}</span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 tabular-nums">
                              <Clock size={13} className="text-signal shrink-0" />
                              <span>{formatted.timeRangeLabel}</span>
                            </span>
                          </div>

                          {meeting.notes && (
                            <p className="font-serif text-sm text-slate leading-relaxed whitespace-pre-line pt-1 max-w-2xl">
                              {meeting.notes}
                            </p>
                          )}
                        </div>

                        <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2.5 shrink-0">
                          {safeMeetingLink ? (
                            <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-status-published/45 bg-status-published-bg px-3.5 py-2 font-display text-xs sm:text-sm font-semibold text-status-published group-hover:bg-[#047857] group-hover:text-white transition-colors">
                              <Video size={14} />
                              <span>Join Google Meet</span>
                              <ExternalLink size={13} />
                            </span>
                          ) : (
                            <span className="badge badge-ongoing text-xs">
                              No Meet link set
                            </span>
                          )}

                          {isOwner && (
                            <div className="pointer-events-auto flex items-center gap-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingMeeting(meeting);
                                }}
                                className="btn btn-icon btn-ghost !min-h-[32px] !min-w-[32px] !p-1.5 bg-surface/90 border border-hairline/70"
                                title="Edit meeting"
                                aria-label={`Edit ${meeting.topic}`}
                              >
                                <Edit3 size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeletingMeeting(meeting);
                                }}
                                className="btn btn-icon btn-ghost !min-h-[32px] !min-w-[32px] !p-1.5 bg-surface/90 border border-hairline/70 hover:!text-status-danger hover:!border-status-danger/40"
                                title="Delete meeting"
                                aria-label={`Delete ${meeting.topic}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {/* Section 2 — Upcoming Meetings (always shown) */}
          <section aria-label="Upcoming meetings">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="section-label !mb-0">
                <span>Upcoming meetings</span>
                {upcoming.length > 0 && (
                  <span className="badge badge-venue tabular-nums text-[11px] ml-1">
                    {upcoming.length}
                  </span>
                )}
              </h3>
            </div>

            {upcoming.length > 0 && nowMs !== null ? (
              <div className="space-y-3">
                {upcoming.map((meeting) => {
                  const formatted = formatMeetingDateTimeDhaka(
                    meeting.starts_at,
                    meeting.duration_minutes
                  );
                  const countdown = formatMeetingCountdown(
                    meeting.starts_at,
                    meeting.duration_minutes,
                    nowMs
                  );

                  return (
                    <article
                      key={meeting.id}
                      className="rounded-[2px] border border-hairline bg-surface p-4 sm:p-5 transition-colors hover:border-signal/45"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3.5">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="badge badge-venue tabular-nums">
                              {countdown}
                            </span>
                            <span className="font-display text-xs tabular-nums text-slate">
                              {meeting.duration_minutes} min
                            </span>
                          </div>

                          <h4 className="font-display text-base font-semibold text-ink leading-snug">
                            {meeting.topic}
                          </h4>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-display text-xs sm:text-sm text-slate">
                            <span className="inline-flex items-center gap-1.5">
                              <Calendar size={13} className="text-signal shrink-0" />
                              <span>{formatted.dateLabel}</span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 tabular-nums">
                              <Clock size={13} className="text-signal shrink-0" />
                              <span>{formatted.timeRangeLabel}</span>
                            </span>
                          </div>

                          {meeting.notes && (
                            <p className="font-serif text-sm text-slate leading-relaxed whitespace-pre-line pt-2 mt-2 border-t border-hairline/70 max-w-2xl">
                              {meeting.notes}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {safeMeetingLink && (
                            <a
                              href={safeMeetingLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-secondary btn-sm"
                            >
                              <ExternalLink size={13} />
                              <span>Open Meet</span>
                            </a>
                          )}

                          {isOwner && (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditingMeeting(meeting)}
                                className="btn btn-icon btn-ghost !min-h-[34px] !min-w-[34px] !p-1.5"
                                title="Edit meeting"
                                aria-label={`Edit ${meeting.topic}`}
                              >
                                <Edit3 size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingMeeting(meeting)}
                                className="btn btn-icon btn-ghost !min-h-[34px] !min-w-[34px] !p-1.5 hover:!text-status-danger"
                                title="Delete meeting"
                                aria-label={`Delete ${meeting.topic}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-[2px] border border-hairline bg-surface px-6 py-9 text-center">
                <div className="mx-auto mb-3 w-10 h-10 rounded-[2px] border border-hairline bg-paper flex items-center justify-center text-slate">
                  <Calendar size={18} />
                </div>
                <p className="font-display text-sm sm:text-base font-medium text-ink">
                  No upcoming meetings scheduled
                </p>
                <p className="font-serif text-sm text-slate max-w-md mx-auto mt-1">
                  {isOwner
                    ? 'Schedule a research sync in Bangladesh Time (BST). Team members receive automatic reminders before the call.'
                    : 'When the project owner schedules a sync, it will appear here with a live countdown and Google Meet link.'}
                </p>
                {isOwner && (
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="btn btn-primary btn-sm mt-4"
                  >
                    <CalendarPlus size={14} />
                    <span>Schedule meeting</span>
                  </button>
                )}
              </div>
            )}
          </section>

          {/* Section 3 — Previous Meetings (always shown) */}
          <section aria-label="Previous meetings">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="section-label !mb-0">
                <span>Previous meetings</span>
                {previous.length > 0 && (
                  <span className="badge badge-ongoing tabular-nums text-[11px] ml-1">
                    {previous.length}
                  </span>
                )}
              </h3>
            </div>

            {previous.length > 0 && nowMs !== null ? (
              <div className="space-y-2.5">
                {previous.map((meeting) => {
                  const formatted = formatMeetingDateTimeDhaka(
                    meeting.starts_at,
                    meeting.duration_minutes
                  );
                  const endedLabel = formatMeetingCountdown(
                    meeting.starts_at,
                    meeting.duration_minutes,
                    nowMs
                  );

                  return (
                    <article
                      key={meeting.id}
                      className="rounded-[2px] border border-hairline bg-paper/75 p-4 transition-colors hover:border-hairline"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="font-display text-sm sm:text-base font-medium text-ink/85 leading-snug">
                              {meeting.topic}
                            </h4>
                            <span className="badge badge-ongoing tabular-nums text-[11px]">
                              {endedLabel}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-display text-xs text-slate">
                            <span className="inline-flex items-center gap-1.5">
                              <Calendar size={12} className="shrink-0" />
                              <span>{formatted.dateLabel}</span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 tabular-nums">
                              <Clock size={12} className="shrink-0" />
                              <span>{formatted.timeRangeLabel}</span>
                            </span>
                            <span className="tabular-nums">
                              {meeting.duration_minutes} min
                            </span>
                          </div>

                          {meeting.notes && (
                            <p className="font-serif text-sm text-slate/90 leading-relaxed whitespace-pre-line pt-1.5 max-w-2xl">
                              {meeting.notes}
                            </p>
                          )}
                        </div>

                        {isOwner && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => setEditingMeeting(meeting)}
                              className="btn btn-icon btn-ghost !min-h-[32px] !min-w-[32px] !p-1.5"
                              title="Edit meeting"
                              aria-label={`Edit ${meeting.topic}`}
                            >
                              <Edit3 size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeletingMeeting(meeting)}
                              className="btn btn-icon btn-ghost !min-h-[32px] !min-w-[32px] !p-1.5 hover:!text-status-danger"
                              title="Delete meeting"
                              aria-label={`Delete ${meeting.topic}`}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-[2px] border border-hairline bg-surface/60 px-6 py-8 text-center">
                <div className="mx-auto mb-2.5 w-9 h-9 rounded-[2px] border border-hairline bg-paper flex items-center justify-center text-slate">
                  <History size={16} />
                </div>
                <p className="font-display text-sm font-medium text-ink">
                  No previous meetings yet
                </p>
                <p className="font-serif text-sm text-slate max-w-md mx-auto mt-1">
                  Completed meetings will appear here automatically once their scheduled time ends.
                </p>
              </div>
            )}
          </section>
        </>
      )}

      {/* Create / Edit Meeting Modal */}
      {(showCreateModal || editingMeeting) && (
        <MeetingModal
          key={editingMeeting?.id ?? 'new'}
          projectId={projectId}
          projectName={projectName}
          existingMeetingLink={safeMeetingLink ?? meetingLink}
          meeting={editingMeeting}
          onClose={() => {
            setShowCreateModal(false);
            setEditingMeeting(null);
          }}
          onSaved={({ meeting: saved, meetingLink: updatedLink, emailSentImmediately }) => {
            onMeetingSaved(saved, updatedLink);
            setActionFeedback({
              kind: 'success',
              message: emailSentImmediately
                ? `"${saved.topic}" saved — reminder email with the Google Meet link sent to all project members.`
                : editingMeeting
                  ? `"${saved.topic}" updated.`
                  : `"${saved.topic}" scheduled — members notified and reminder queued 1 day before.`,
            });
          }}
        />
      )}

      {/* Delete Meeting Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deletingMeeting)}
        onClose={() => {
          if (!isDeleting) setDeletingMeeting(null);
        }}
        onConfirm={handleConfirmDelete}
        title={deletingMeeting ? `Delete "${deletingMeeting.topic}"?` : 'Delete meeting?'}
        description="This scheduled meeting will be removed from the project calendar for all team members."
        confirmLabel="Delete meeting"
        variant="danger"
        loading={isDeleting}
      />
    </div>
  );
}
