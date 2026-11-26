'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bell,
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  Video,
  X,
  AlertCircle,
} from 'lucide-react';
import { createMeeting, updateMeeting } from '@/app/actions/meetings';
import {
  dhakaDateTimeToUtcIso,
  formatMeetingDateTimeDhaka,
  getDefaultDhakaParts,
  normalizeGoogleMeetUrl,
  shouldSendImmediateMeetingEmail,
  utcIsoToDhakaParts,
} from '@/lib/meetings';
import type { ProjectMeeting } from '@/lib/types';

export interface MeetingModalProps {
  projectId: string;
  projectName: string;
  existingMeetingLink: string | null | undefined;
  meeting?: ProjectMeeting | null;
  onClose: () => void;
  onSaved: (result: {
    meeting: ProjectMeeting;
    meetingLink?: string;
    emailSentImmediately?: boolean;
  }) => void;
}

const DURATION_PRESETS = [30, 45, 60, 90, 120] as const;
const MAX_TOPIC_LENGTH = 200;
const MAX_NOTES_LENGTH = 1000;

export function MeetingModal({
  projectId,
  projectName,
  existingMeetingLink,
  meeting,
  onClose,
  onSaved,
}: MeetingModalProps) {
  const isEditMode = Boolean(meeting);
  const formId = useId();
  const titleId = useId();
  const topicInputId = useId();
  const dateInputId = useId();
  const timeInputId = useId();
  const durationInputId = useId();
  const meetLinkInputId = useId();
  const notesInputId = useId();

  const initialParts = useMemo(() => {
    if (meeting) {
      return utcIsoToDhakaParts(meeting.starts_at);
    }
    return getDefaultDhakaParts();
  }, [meeting]);

  const [topic, setTopic] = useState(meeting?.topic ?? '');
  const [date, setDate] = useState(initialParts.date);
  const [time, setTime] = useState(meeting ? initialParts.time : '21:00');
  const [durationInput, setDurationInput] = useState(
    String(meeting?.duration_minutes ?? 60)
  );
  const [meetingLink, setMeetingLink] = useState(existingMeetingLink ?? '');
  const [meetingLinkTouched, setMeetingLinkTouched] = useState(false);
  const [notes, setNotes] = useState(meeting?.notes ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Keep email timing banner accurate while modal stays open
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  const handleClose = useCallback(() => {
    if (submitting) return;
    onClose();
  }, [onClose, submitting]);

  // Escape key & scroll lock
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [handleClose]);

  const parsedDuration = useMemo(() => {
    const num = Number(durationInput);
    if (!Number.isFinite(num)) return null;
    const rounded = Math.round(num);
    if (rounded < 5 || rounded > 720) return null;
    return rounded;
  }, [durationInput]);

  const selectedUtcIso = useMemo(
    () => dhakaDateTimeToUtcIso(date, time),
    [date, time]
  );

  const schedulePreview = useMemo(() => {
    if (!selectedUtcIso) return null;
    return formatMeetingDateTimeDhaka(selectedUtcIso, parsedDuration ?? 60);
  }, [selectedUtcIso, parsedDuration]);

  const meetLinkValidation = useMemo(() => {
    const trimmed = meetingLink.trim();
    if (!trimmed) {
      return { status: 'empty' as const, error: null, url: null };
    }
    const res = normalizeGoogleMeetUrl(trimmed);
    if (res.error) {
      return { status: 'invalid' as const, error: res.error, url: null };
    }
    return { status: 'valid' as const, error: null, url: res.url };
  }, [meetingLink]);

  const emailTimingState = useMemo(() => {
    if (!selectedUtcIso) return null;
    const startMs = new Date(selectedUtcIso).getTime();
    if (Number.isNaN(startMs)) return null;
    const dur = parsedDuration ?? 60;
    const endMs = startMs + dur * 60_000;

    if (endMs <= nowMs) {
      return 'past' as const;
    }
    if (shouldSendImmediateMeetingEmail(startMs, endMs, nowMs)) {
      return 'immediate' as const;
    }
    return 'scheduled' as const;
  }, [selectedUtcIso, parsedDuration, nowMs]);

  const isPastInCreateMode = !isEditMode && emailTimingState === 'past';

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const trimmedTopic = topic.trim();
    if (!trimmedTopic) {
      setError('Please enter a meeting topic.');
      return;
    }
    if (trimmedTopic.length > MAX_TOPIC_LENGTH) {
      setError(`Meeting topic must be ${MAX_TOPIC_LENGTH} characters or fewer.`);
      return;
    }

    if (!selectedUtcIso) {
      setError('Please select a valid date and start time in Bangladesh Time (BST).');
      return;
    }

    if (parsedDuration === null) {
      setError('Duration must be between 5 and 720 minutes.');
      return;
    }

    if (isPastInCreateMode) {
      setError(
        'Selected time has already ended in Bangladesh Time (BST). Please choose a current or future time.'
      );
      return;
    }

    const trimmedLink = meetingLink.trim();
    let normalizedLink: string | undefined;
    if (trimmedLink) {
      const check = normalizeGoogleMeetUrl(trimmedLink);
      if (check.error) {
        setMeetingLinkTouched(true);
        setError(check.error);
        return;
      }
      normalizedLink = check.url;
    } else if (!existingMeetingLink) {
      setMeetingLinkTouched(true);
      setError('Please enter a Google Meet link for this project.');
      return;
    }

    const trimmedNotes = notes.trim();
    if (trimmedNotes.length > MAX_NOTES_LENGTH) {
      setError(`Agenda / notes must be ${MAX_NOTES_LENGTH} characters or fewer.`);
      return;
    }

    setSubmitting(true);
    try {
      const result = meeting
        ? await updateMeeting({
            meetingId: meeting.id,
            topic: trimmedTopic,
            date,
            time,
            durationMinutes: parsedDuration,
            meetingLink: normalizedLink,
            notes: trimmedNotes || null,
          })
        : await createMeeting({
            projectId,
            topic: trimmedTopic,
            date,
            time,
            durationMinutes: parsedDuration,
            meetingLink: normalizedLink,
            notes: trimmedNotes || null,
          });

      if (result.error || !result.meeting) {
        setError(result.error || 'Could not save the meeting. Please try again.');
        return;
      }

      onSaved({
        meeting: result.meeting,
        meetingLink: result.meetingLink ?? normalizedLink,
        emailSentImmediately: result.emailSentImmediately,
      });
      onClose();
    } catch {
      setError('Something went wrong while saving the meeting. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[60] flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        {/* Backdrop scrim */}
        <motion.div
          className="absolute inset-0 bg-black/60 backdrop-blur-[3px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={handleClose}
        />

        {/* Modal panel */}
        <motion.div
          className="relative w-full max-w-lg max-h-[90svh] flex flex-col overflow-hidden rounded-[2px] border border-hairline bg-surface text-ink shadow-[0_24px_64px_-16px_rgba(0,0,0,0.65)]"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        >
          {/* Top signal lamp bar */}
          <div className="nav-lamp-bar h-[2px] w-full shrink-0" aria-hidden="true" />

          {/* Header */}
          <div className="flex items-start justify-between gap-3 px-5 sm:px-6 py-4 border-b border-hairline bg-paper/65 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Video size={16} className="text-signal shrink-0" />
                <h2
                  id={titleId}
                  className="font-display text-base sm:text-lg font-semibold text-ink truncate"
                >
                  {isEditMode ? 'Edit meeting' : 'Schedule meeting'}
                </h2>
              </div>
              <p className="font-serif text-xs sm:text-sm text-slate truncate mt-0.5">
                {projectName} · Bangladesh Time (BST · UTC+6)
              </p>
            </div>
            <button
              type="button"
              onClick={handleClose}
              disabled={submitting}
              className="btn btn-icon btn-ghost !min-h-[32px] !min-w-[32px] !p-1.5 shrink-0"
              aria-label="Close meeting dialog"
            >
              <X size={16} />
            </button>
          </div>

          {/* Scrollable Form Body */}
          <form
            id={formId}
            onSubmit={handleSubmit}
            className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-5"
            noValidate
          >
            {error && (
              <div
                role="alert"
                className="rounded-[2px] border border-status-danger/35 bg-status-danger-bg px-3.5 py-2.5 flex items-start gap-2.5 text-status-danger"
              >
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
                <span className="font-display text-xs sm:text-sm leading-snug">
                  {error}
                </span>
              </div>
            )}

            {/* Meeting Topic */}
            <div>
              <label
                htmlFor={topicInputId}
                className="block font-display text-xs font-medium text-slate mb-1.5"
              >
                Meeting topic <span className="text-signal">*</span>
              </label>
              <input
                id={topicInputId}
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="e.g. Weekly Experiments & Results Sync"
                maxLength={MAX_TOPIC_LENGTH}
                required
                autoFocus
                disabled={submitting}
              />
            </div>

            {/* Date & Start Time (BST) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label
                  htmlFor={dateInputId}
                  className="flex items-center gap-1.5 font-display text-xs font-medium text-slate mb-1.5"
                >
                  <Calendar size={12} className="text-signal" />
                  <span>Date</span>
                </label>
                <input
                  id={dateInputId}
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  disabled={submitting}
                  className="w-full rounded-[2px] border border-hairline bg-paper px-3 py-2.5 font-display text-sm tabular-nums text-ink transition-colors hover:border-signal/50 focus:border-signal focus:bg-glow-surface focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor={timeInputId}
                  className="flex items-center gap-1.5 font-display text-xs font-medium text-slate mb-1.5"
                >
                  <Clock size={12} className="text-signal" />
                  <span>Start time (BST)</span>
                </label>
                <input
                  id={timeInputId}
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  required
                  disabled={submitting}
                  className="w-full rounded-[2px] border border-hairline bg-paper px-3 py-2.5 font-display text-sm tabular-nums text-ink transition-colors hover:border-signal/50 focus:border-signal focus:bg-glow-surface focus:outline-none"
                />
              </div>
            </div>

            {/* Duration */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor={durationInputId}
                  className="font-display text-xs font-medium text-slate"
                >
                  Duration
                </label>
                {schedulePreview && (
                  <span className="font-display text-[11px] tabular-nums text-slate truncate">
                    {schedulePreview.dateLabel} · {schedulePreview.timeRangeLabel}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {DURATION_PRESETS.map((preset) => {
                    const active = parsedDuration === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        disabled={submitting}
                        onClick={() => setDurationInput(String(preset))}
                        className={`px-2.5 py-1.5 rounded-[2px] border font-display text-xs tabular-nums font-medium transition-colors cursor-pointer ${
                          active
                            ? 'border-signal bg-signal-dim text-signal'
                            : 'border-hairline bg-paper text-slate hover:border-signal/50 hover:text-ink'
                        }`}
                      >
                        {preset}m
                      </button>
                    );
                  })}
                </div>

                <div className="relative flex items-center w-28 ml-auto">
                  <input
                    id={durationInputId}
                    type="number"
                    min={5}
                    max={720}
                    step={5}
                    value={durationInput}
                    onChange={(e) => setDurationInput(e.target.value)}
                    disabled={submitting}
                    aria-label="Custom duration in minutes"
                    className="!py-1.5 !pl-2.5 !pr-10 !text-xs tabular-nums"
                  />
                  <span className="pointer-events-none absolute right-2.5 font-display text-[11px] text-slate">
                    min
                  </span>
                </div>
              </div>
            </div>

            {/* Permanent Google Meet Link */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor={meetLinkInputId}
                  className="font-display text-xs font-medium text-slate"
                >
                  Permanent Google Meet link <span className="text-signal">*</span>
                </label>
                {meetLinkValidation.status === 'valid' && (
                  <span className="inline-flex items-center gap-1 font-display text-[11px] text-status-published">
                    <CheckCircle2 size={12} />
                    <span>Valid Meet room</span>
                  </span>
                )}
              </div>

              <input
                id={meetLinkInputId}
                type="url"
                value={meetingLink}
                onChange={(e) => {
                  setMeetingLink(e.target.value);
                  if (!meetingLinkTouched) setMeetingLinkTouched(true);
                }}
                onBlur={() => setMeetingLinkTouched(true)}
                placeholder="https://meet.google.com/abc-defg-hij"
                disabled={submitting}
                aria-invalid={
                  meetingLinkTouched && meetLinkValidation.status === 'invalid'
                    ? true
                    : undefined
                }
                className={
                  meetingLinkTouched && meetLinkValidation.status === 'invalid'
                    ? '!border-status-danger/60'
                    : ''
                }
              />

              {meetingLinkTouched && meetLinkValidation.error ? (
                <p className="mt-1.5 font-display text-xs text-status-danger">
                  {meetLinkValidation.error}
                </p>
              ) : (
                <p className="mt-1.5 font-serif text-xs text-slate leading-relaxed">
                  {existingMeetingLink
                    ? "Reusing this project's permanent Google Meet link. Editing it updates the link for the whole project."
                    : "Saved as this project's permanent Google Meet link (modifiable anytime)."}
                </p>
              )}
            </div>

            {/* Agenda / Notes */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor={notesInputId}
                  className="font-display text-xs font-medium text-slate"
                >
                  Agenda / notes <span className="text-slate/70 font-normal">(optional)</span>
                </label>
                {notes.length > 0 && (
                  <span className="font-display text-[11px] tabular-nums text-slate">
                    {notes.length}/{MAX_NOTES_LENGTH}
                  </span>
                )}
              </div>
              <textarea
                id={notesInputId}
                rows={3}
                maxLength={MAX_NOTES_LENGTH}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Topics to cover, ablation results to review, or action items for the team…"
                disabled={submitting}
                className="resize-y min-h-[82px]"
              />
            </div>

            {/* Live Email Timing Indicator Banner */}
            {emailTimingState === 'immediate' && (
              <div className="rounded-[2px] border border-signal/35 bg-signal-dim/75 px-3.5 py-3 flex items-start gap-2.5">
                <Mail size={15} className="text-signal shrink-0 mt-0.5" />
                <p className="font-serif text-xs sm:text-[13px] text-ink leading-relaxed">
                  Starts within 24 hours — all project members (including you) will receive the
                  reminder email with the Meet link immediately.
                </p>
              </div>
            )}

            {emailTimingState === 'scheduled' && (
              <div className="rounded-[2px] border border-hairline bg-paper px-3.5 py-3 flex items-start gap-2.5">
                <Bell size={15} className="text-slate shrink-0 mt-0.5" />
                <p className="font-serif text-xs sm:text-[13px] text-slate leading-relaxed">
                  All project members will get an in-app notification now, and an automatic
                  reminder email 1 day before the meeting.
                </p>
              </div>
            )}

            {emailTimingState === 'past' && !isEditMode && (
              <div
                role="alert"
                className="rounded-[2px] border border-status-danger/35 bg-status-danger-bg px-3.5 py-3 flex items-start gap-2.5"
              >
                <AlertCircle size={15} className="text-status-danger shrink-0 mt-0.5" />
                <p className="font-serif text-xs sm:text-[13px] text-status-danger leading-relaxed">
                  This scheduled time has already ended in Bangladesh Time (BST). Please choose
                  a current or future start time to schedule a new meeting.
                </p>
              </div>
            )}

            {emailTimingState === 'past' && isEditMode && (
              <div className="rounded-[2px] border border-status-pending/35 bg-status-pending-bg/60 px-3.5 py-3 flex items-start gap-2.5">
                <AlertCircle size={15} className="text-status-pending shrink-0 mt-0.5" />
                <p className="font-serif text-xs sm:text-[13px] text-ink leading-relaxed">
                  This scheduled time has already ended in Bangladesh Time (BST) and will be
                  filed under Previous meetings.
                </p>
              </div>
            )}
          </form>

          {/* Pinned Footer */}
          <div className="shrink-0 flex items-center justify-end gap-2.5 px-5 sm:px-6 py-3.5 border-t border-hairline bg-paper/65">
            <button
              type="button"
              onClick={handleClose}
              disabled={submitting}
              className="btn btn-secondary btn-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              form={formId}
              disabled={submitting || isPastInCreateMode}
              className="btn btn-primary btn-sm"
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>{isEditMode ? 'Saving…' : 'Scheduling…'}</span>
                </>
              ) : (
                <span>{isEditMode ? 'Save changes' : 'Schedule meeting'}</span>
              )}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
}
