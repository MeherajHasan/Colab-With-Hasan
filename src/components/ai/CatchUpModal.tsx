'use client';

import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  RefreshCw,
  AlertTriangle,
  Link2,
  Users,
  CheckCircle2,
  ChevronRight,
  AlertCircle,
  MessageSquare,
  Paperclip,
  Loader2,
} from 'lucide-react';
import { LumiAvatar } from '@/components/ai/LumiAvatar';
import { FormattedText } from '@/components/ui';
import type { AiBottleneckItem, AiCatchupResponse, AiProviderName } from '@/lib/types';

interface CatchUpModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectName?: string;
  taskId?: string | null;
  taskTitle?: string | null;
  onSelectTask?: (taskId: string) => void;
}

const PROVIDER_LABELS: Record<AiProviderName, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  deterministic: 'Local Summary',
};

function BottleneckBadge({ kind }: { kind: AiBottleneckItem['kind'] }) {
  if (kind === 'overdue') {
    return (
      <span className="badge badge-rejected text-[10px]">
        <AlertTriangle size={10} />
        Overdue
      </span>
    );
  }
  if (kind === 'sequential_blocker') {
    return (
      <span className="badge badge-revision text-[10px]">
        <Link2 size={10} />
        Sequential blocker
      </span>
    );
  }
  return (
    <span className="badge badge-venue text-[10px]">
      <Users size={10} />
      Shared sign-off
    </span>
  );
}

interface FetchState {
  key: string | null;
  data: AiCatchupResponse | null;
  error: string | null;
}

export function CatchUpModal({
  open,
  onClose,
  projectId,
  projectName,
  taskId = null,
  taskTitle = null,
  onSelectTask,
}: CatchUpModalProps) {
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [fetchState, setFetchState] = useState<FetchState>({
    key: null,
    data: null,
    error: null,
  });

  const requestKey = open ? `${projectId}:${taskId ?? 'project'}:${refreshNonce}` : null;
  const isLoading = Boolean(requestKey && fetchState.key !== requestKey);
  const data = fetchState.key === requestKey ? fetchState.data : null;
  const error = fetchState.key === requestKey ? fetchState.error : null;

  useEffect(() => {
    if (!requestKey) return;
    let cancelled = false;

    async function loadBriefing() {
      try {
        const res = await fetch('/api/ai/catchup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId,
            taskId: taskId ?? null,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as Partial<AiCatchupResponse> & {
          error?: string;
        };

        if (cancelled) return;

        if (!res.ok || payload.error || !payload.metrics) {
          setFetchState({
            key: requestKey,
            data: null,
            error: payload.error || 'Could not generate a briefing right now. Please try again.',
          });
          return;
        }

        setFetchState({
          key: requestKey,
          data: payload as AiCatchupResponse,
          error: null,
        });
      } catch {
        if (cancelled) return;
        setFetchState({
          key: requestKey,
          data: null,
          error: 'Network error contacting Lumi. Please check your connection and retry.',
        });
      }
    }

    void loadBriefing();
    return () => {
      cancelled = true;
    };
  }, [projectId, requestKey, taskId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const handleSelectBottleneck = (targetTaskId: string) => {
    if (!onSelectTask) return;
    onClose();
    onSelectTask(targetTaskId);
  };

  const metrics = data?.metrics;
  const completionPct =
    metrics && metrics.totalTasks > 0
      ? Math.round((metrics.completedTasks / metrics.totalTasks) * 100)
      : 0;

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={taskId ? 'Lumi Task Summary' : 'Lumi Catch Me Up Briefing'}
        >
          {/* Backdrop */}
          <motion.div
            className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={onClose}
          />

          {/* Modal panel */}
          <motion.div
            className="relative w-full max-w-2xl bg-surface border border-hairline rounded-[2px] shadow-2xl max-h-[88vh] flex flex-col"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-hairline bg-paper/70">
              <div className="flex items-center gap-3 min-w-0">
                <LumiAvatar size="md" showPulse={isLoading} />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="font-display text-base sm:text-lg font-semibold text-ink">
                      {taskId ? 'Task Thread Briefing' : 'Catch Me Up'}
                    </h2>
                    {data?.provider && (
                      <span className="badge badge-venue text-[10px]">
                        {PROVIDER_LABELS[data.provider]}
                      </span>
                    )}
                    {typeof data?.remainingQuota === 'number' && (
                      <span className="badge badge-ongoing font-display tabular-nums text-[10px]">
                        {data.remainingQuota} left
                      </span>
                    )}
                  </div>
                  <p className="font-serif text-xs sm:text-sm text-slate truncate mt-0.5">
                    {taskTitle || projectName || 'Lumi research workspace briefing'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setRefreshNonce((n) => n + 1)}
                  disabled={isLoading}
                  title="Refresh briefing"
                  className="btn btn-secondary btn-xs"
                >
                  <RefreshCw size={12} className={isLoading ? 'animate-spin text-signal' : ''} />
                  <span className="hidden sm:inline">Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-icon btn-ghost !min-h-[32px] !min-w-[32px] !p-1.5"
                  aria-label="Close modal"
                >
                  <X size={17} />
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {isLoading ? (
                <div className="py-12 flex flex-col items-center justify-center text-center">
                  <LumiAvatar size="lg" showPulse className="mb-4" />
                  <div className="inline-flex items-center gap-2 font-display text-sm font-medium text-ink">
                    <Loader2 size={15} className="animate-spin text-signal" />
                    <span>
                      {taskId
                        ? 'Lumi is summarizing this task thread and attached context…'
                        : 'Lumi is reviewing project progress, comments, and blockers…'}
                    </span>
                  </div>
                  <p className="font-serif text-xs text-slate mt-1.5">
                    Computing deterministic metrics and synthesizing key highlights.
                  </p>
                </div>
              ) : error ? (
                <div className="rounded-[2px] border border-status-danger/35 bg-status-danger-bg p-4 flex items-start gap-3">
                  <AlertCircle size={18} className="text-status-danger shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="font-display text-sm font-semibold text-status-danger">
                      Briefing unavailable
                    </p>
                    <p className="font-serif text-sm text-status-danger/90 mt-1">{error}</p>
                    <button
                      type="button"
                      onClick={() => setRefreshNonce((n) => n + 1)}
                      className="btn btn-secondary btn-xs mt-3"
                    >
                      <RefreshCw size={12} />
                      <span>Try again</span>
                    </button>
                  </div>
                </div>
              ) : data && metrics ? (
                <>
                  {/* Top 4 compact tabular-nums metrics strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5">
                      <div className="font-display text-[11px] font-medium text-slate">
                        Progress
                      </div>
                      <div className="flex items-baseline gap-1.5 mt-0.5">
                        <span className="font-display tabular-nums text-lg font-semibold text-signal">
                          {metrics.completedTasks}/{metrics.totalTasks}
                        </span>
                        <span className="font-display tabular-nums text-[11px] text-slate">
                          ({completionPct}%)
                        </span>
                      </div>
                    </div>

                    <div className="rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5">
                      <div className="font-display text-[11px] font-medium text-slate">
                        Overdue
                      </div>
                      <div
                        className={`font-display tabular-nums text-lg font-semibold mt-0.5 ${
                          metrics.overdueCount > 0 ? 'text-status-danger' : 'text-ink'
                        }`}
                      >
                        {metrics.overdueCount}
                      </div>
                    </div>

                    <div className="rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5">
                      <div className="font-display text-[11px] font-medium text-slate">
                        Sequential blockers
                      </div>
                      <div
                        className={`font-display tabular-nums text-lg font-semibold mt-0.5 ${
                          metrics.sequentialBlockerCount > 0 ? 'text-status-pending' : 'text-ink'
                        }`}
                      >
                        {metrics.sequentialBlockerCount}
                      </div>
                    </div>

                    <div className="rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5">
                      <div className="font-display text-[11px] font-medium text-slate">
                        Pending shared sign-offs
                      </div>
                      <div
                        className={`font-display tabular-nums text-lg font-semibold mt-0.5 ${
                          metrics.pendingSharedCount > 0 ? 'text-signal' : 'text-ink'
                        }`}
                      >
                        {metrics.pendingSharedCount}
                      </div>
                    </div>
                  </div>

                  {/* Lumi Executive Summary + Highlights */}
                  <div className="rounded-[2px] border border-hairline border-l-2 border-l-signal/70 bg-paper p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <LumiAvatar size="sm" />
                        <span className="font-display text-sm font-semibold text-ink">
                          Lumi&apos;s Briefing
                        </span>
                      </div>
                      <span className="badge badge-venue text-[10px]">
                        {PROVIDER_LABELS[data.provider]}
                      </span>
                    </div>

                    <FormattedText content={data.summary} className="!text-left text-ink" />

                    {data.highlights && data.highlights.length > 0 && (
                      <div className="pt-2.5 border-t border-hairline/80 space-y-1.5">
                        <div className="font-display text-xs font-medium text-slate">
                          Key highlights
                        </div>
                        <ul className="space-y-1.5">
                          {data.highlights.map((item, idx) => (
                            <li
                              key={idx}
                              className="flex items-start gap-2.5 font-serif text-sm text-ink leading-relaxed"
                            >
                              <span
                                aria-hidden="true"
                                className="w-1.5 h-1.5 bg-signal shrink-0 mt-2"
                              />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  {/* Deterministic Bottlenecks */}
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2.5">
                      <span className="section-label !mb-0">
                        Bottlenecks ({metrics.bottlenecks.length})
                      </span>
                      <div className="flex items-center gap-3 font-display text-[11px] text-slate tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare size={11} className="text-signal" />
                          {metrics.recentCommentCount} recent comments
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Paperclip size={11} className="text-signal" />
                          {metrics.recentAttachmentCount} recent files
                        </span>
                      </div>
                    </div>

                    {metrics.bottlenecks.length === 0 ? (
                      <div className="flex items-center gap-2.5 rounded-[2px] border border-hairline bg-paper px-4 py-3 font-serif text-sm text-slate">
                        <CheckCircle2 size={16} className="text-status-published shrink-0" />
                        <span>
                          No overdue tasks, sequential blockers, or pending shared sign-offs detected.
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {metrics.bottlenecks.map((item, idx) => {
                          const clickable = Boolean(onSelectTask && item.taskId);
                          const rowContent = (
                            <>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <BottleneckBadge kind={item.kind} />
                                  <span className="font-display text-sm font-medium text-ink truncate">
                                    {item.title}
                                  </span>
                                </div>
                                <p className="font-serif text-xs text-slate mt-1 leading-relaxed">
                                  {item.detail}
                                </p>
                              </div>
                              {clickable && (
                                <ChevronRight
                                  size={15}
                                  className="text-slate group-hover:text-signal shrink-0 transition-colors"
                                />
                              )}
                            </>
                          );

                          return clickable ? (
                            <button
                              key={`${item.taskId}-${item.kind}-${idx}`}
                              type="button"
                              onClick={() => handleSelectBottleneck(item.taskId)}
                              className="w-full flex items-center justify-between gap-3 rounded-[2px] border border-hairline bg-paper hover:border-signal/60 hover:bg-glow-surface px-3.5 py-2.5 text-left transition-colors cursor-pointer group"
                            >
                              {rowContent}
                            </button>
                          ) : (
                            <div
                              key={`${item.taskId}-${item.kind}-${idx}`}
                              className="w-full flex items-center justify-between gap-3 rounded-[2px] border border-hairline bg-paper px-3.5 py-2.5"
                            >
                              {rowContent}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2.5 px-6 py-3.5 border-t border-hairline bg-paper/50">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setRefreshNonce((n) => n + 1)}
                disabled={isLoading}
              >
                <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
                <span>Refresh</span>
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
                Done
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
