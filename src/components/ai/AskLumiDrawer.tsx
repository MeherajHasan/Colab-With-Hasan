'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  Send,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Loader2,
  CheckSquare,
  MessageSquare,
  Paperclip,
  ArrowUpRight,
  AlertCircle,
  Info,
  Sparkles,
  Trash2,
  Database,
} from 'lucide-react';
import { LumiAvatar } from '@/components/ai/LumiAvatar';
import { LumiMascot } from '@/components/ai/LumiMascot';
import { FormattedText, VoiceDictationBar, VoiceMicButton } from '@/components/ui';
import { useVoiceDictation } from '@/hooks/useVoiceDictation';
import { mergeDictatedText } from '@/lib/ai/transcribe-utils';
import {
  toggleProjectAiEnabled,
  getProjectAiStatus,
  getWorkspaceAiStatus,
} from '@/app/actions/ai';
import type { AiAskResponse, AiCitation, AiProviderName } from '@/lib/types';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: AiCitation[];
  provider?: AiProviderName;
  createdAt: string;
}

interface AskLumiDrawerProps {
  mode?: 'project' | 'workspace';
  userId?: string;
  projectId?: string;
  projectName?: string;
  initialAiEnabled?: boolean;
  isOwner: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectTask?: (taskId: string) => void;
  onNavigateCitation?: (citation: AiCitation) => void;
  showFloatingLauncher?: boolean;
}

const MAX_PERSISTED_MESSAGES = 40;

function readStoredMessages(storageKey: string): ChatMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is ChatMessage =>
          Boolean(m) &&
          typeof m === 'object' &&
          typeof m.id === 'string' &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string' &&
          typeof m.createdAt === 'string'
      )
      .slice(-MAX_PERSISTED_MESSAGES);
  } catch {
    return [];
  }
}

function writeStoredMessages(storageKey: string, messages: ChatMessage[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (messages.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(
        storageKey,
        JSON.stringify(messages.slice(-MAX_PERSISTED_MESSAGES))
      );
    }
  } catch {
    // Ignore storage quota / private-browsing errors
  }
}

const PROJECT_QUICK_PROMPTS = [
  "What's currently blocking progress?",
  'Summarize recent comments and decisions',
  'Which shared tasks still need sign-off?',
  'How do I complete tasks, upload files, or join meetings?',
] as const;

const WORKSPACE_QUICK_PROMPTS = [
  'What tasks are assigned to me and due soon?',
  'Summarize my projects and any current blockers',
  'List the key documents and files across my projects',
  'How do I use this portal, upload files, or join meetings?',
] as const;

const WORKSPACE_PORTAL_ONLY_PROMPTS = [
  'How do I use this portal?',
  'How do I upload my profile photo and change my password?',
  'How do I complete tasks, upload files, or join meetings?',
] as const;

const PROVIDER_LABELS: Record<AiProviderName, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  deterministic: 'Local Fallback',
};

function CitationIcon({ type }: { type: AiCitation['source_type'] }) {
  if (type === 'task') return <CheckSquare size={11} className="shrink-0 text-signal" />;
  if (type === 'comment') return <MessageSquare size={11} className="shrink-0 text-signal" />;
  return <Paperclip size={11} className="shrink-0 text-signal" />;
}

export function AskLumiDrawer({
  mode = 'project',
  userId,
  projectId,
  projectName,
  initialAiEnabled = true,
  isOwner,
  open,
  onOpenChange,
  onSelectTask,
  onNavigateCitation,
  showFloatingLauncher = true,
}: AskLumiDrawerProps) {
  const isWorkspace = mode === 'workspace';
  const storageKey = `lumi-chat:v1:${userId || 'anon'}:${isWorkspace ? 'workspace' : `project:${projectId || 'unknown'}`}`;

  const [aiEnabled, setAiEnabled] = useState<boolean>(initialAiEnabled);
  const [workspaceProjectCount, setWorkspaceProjectCount] = useState<number | null>(null);
  const [workspaceDisabledCount, setWorkspaceDisabledCount] = useState<number>(0);
  const [chunkCount, setChunkCount] = useState<number | null>(null);
  const [isConfigured, setIsConfigured] = useState<boolean>(true);
  const [remainingQuota, setRemainingQuota] = useState<number | null>(null);
  const [lastProvider, setLastProvider] = useState<AiProviderName | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>(() => readStoredMessages(storageKey));
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [togglingAi, setTogglingAi] = useState(false);
  const [launcherHovered, setLauncherHovered] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{
    tone: 'info' | 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  // Persist conversation in localStorage so closing/reopening Lumi or switching pages keeps the chat
  useEffect(() => {
    writeStoredMessages(storageKey, messages);
  }, [storageKey, messages]);

  const handleDeleteChat = useCallback(() => {
    setMessages([]);
    setLastProvider(null);
    setStatusNotice({
      tone: 'info',
      text: 'Chat deleted. Started a new conversation with Lumi.',
    });
    writeStoredMessages(storageKey, []);
    setTimeout(() => inputRef.current?.focus(), 50);
  }, [storageKey]);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const inputValueRef = useRef(input);
  const inputCursorRef = useRef<{ start: number; end: number } | null>(null);

  useEffect(() => {
    inputValueRef.current = input;
  }, [input]);

  const effectiveAiEnabled = isWorkspace ? true : aiEnabled;
  const isWorkspacePortalOnly = isWorkspace && workspaceProjectCount === 0;

  const voice = useVoiceDictation({
    projectId: isWorkspace ? null : projectId ?? null,
    disabled: !open || !effectiveAiEnabled || sending,
    onQuotaUpdate: setRemainingQuota,
    onTranscript: (dictated) => {
      const sel = inputCursorRef.current;
      inputCursorRef.current = null;
      const { nextValue, nextCursor } = mergeDictatedText(
        inputValueRef.current,
        dictated,
        sel?.start,
        sel?.end
      );
      setInput(nextValue);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
  });

  const captureInputCursor = () => {
    const el = inputRef.current;
    if (el) {
      inputCursorRef.current = {
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
  };

  // Clear stale voice errors when drawer closes
  useEffect(() => {
    if (!open) {
      voice.clearError();
      inputCursorRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Load AI status when drawer opens (async only — no synchronous setState in effect)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function loadStatus() {
      try {
        if (isWorkspace) {
          const status = await getWorkspaceAiStatus();
          if (cancelled) return;
          if (status.error) {
            setStatusNotice({ tone: 'warning', text: status.error });
            return;
          }
          setWorkspaceProjectCount(status.projectCount);
          setWorkspaceDisabledCount(status.disabledProjectCount);
          setChunkCount(status.chunkCount);
          setIsConfigured(status.isConfigured);
          setRemainingQuota(status.remainingQuota);
        } else if (projectId) {
          const status = await getProjectAiStatus(projectId);
          if (cancelled) return;
          setAiEnabled(status.aiEnabled);
          setChunkCount(status.chunkCount);
          setIsConfigured(status.isConfigured);
          setRemainingQuota(status.remainingQuota);
        }
      } catch {
        // Non-fatal if status endpoint/migration isn't ready yet
      }
    }

    void loadStatus();
    return () => {
      cancelled = true;
    };
  }, [open, isWorkspace, projectId]);

  // Escape key closes drawer
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  // Smooth scroll to latest message
  useEffect(() => {
    if (!open) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [open, messages, sending]);

  const handleToggleAi = useCallback(async () => {
    if (isWorkspace || !projectId || !isOwner || togglingAi) return;
    const nextEnabled = !aiEnabled;
    setTogglingAi(true);
    setStatusNotice(null);

    try {
      const res = await toggleProjectAiEnabled(projectId, nextEnabled);
      if (res.error) {
        setStatusNotice({ tone: 'error', text: res.error });
      } else {
        setAiEnabled(nextEnabled);
        if (!nextEnabled) {
          setChunkCount(0);
          setStatusNotice({
            tone: 'info',
            text: 'Lumi AI paused and project search index purged.',
          });
        } else {
          setStatusNotice({
            tone: 'success',
            text: 'Lumi AI enabled. Click Sync Knowledge to index tasks, comments, and files.',
          });
        }
      }
    } catch {
      setStatusNotice({
        tone: 'error',
        text: 'Could not update project AI privacy setting.',
      });
    } finally {
      setTogglingAi(false);
    }
  }, [aiEnabled, isOwner, isWorkspace, projectId, togglingAi]);

  const handleReindex = useCallback(async () => {
    if (isWorkspace || !projectId || !aiEnabled || reindexing) return;
    setReindexing(true);
    setStatusNotice(null);

    try {
      const res = await fetch('/api/ai/reindex', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        tasksIndexed?: number;
        commentsIndexed?: number;
        attachmentsIndexed?: number;
        totalChunks?: number;
        remainingQuota?: number;
        error?: string;
      };

      if (!res.ok || payload.error) {
        setStatusNotice({
          tone: 'error',
          text: payload.error || 'Failed to sync project knowledge.',
        });
        return;
      }

      const total = payload.totalChunks ?? 0;
      setChunkCount(total);
      if (typeof payload.remainingQuota === 'number') {
        setRemainingQuota(payload.remainingQuota);
      }
      setStatusNotice({
        tone: 'success',
        text: `Synced ${total} knowledge chunks (${payload.tasksIndexed ?? 0} tasks, ${payload.commentsIndexed ?? 0} comments, ${payload.attachmentsIndexed ?? 0} files).`,
      });
    } catch {
      setStatusNotice({
        tone: 'error',
        text: 'Network error while syncing project knowledge.',
      });
    } finally {
      setReindexing(false);
    }
  }, [aiEnabled, isWorkspace, projectId, reindexing]);

  const handleSend = useCallback(
    async (overrideQuestion?: string) => {
      const question = (overrideQuestion ?? input).trim();
      if (!question || sending || !effectiveAiEnabled || (!isWorkspace && !projectId)) return;

      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: question,
        createdAt: new Date().toISOString(),
      };

      const historyPayload = messages.slice(-8).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 1900),
      }));

      setMessages((prev) => [...prev, userMsg]);
      if (!overrideQuestion) setInput('');
      setSending(true);
      setStatusNotice(null);

      try {
        const endpoint = isWorkspace ? '/api/ai/workspace-ask' : '/api/ai/ask';
        const body = isWorkspace
          ? { question, history: historyPayload }
          : { projectId, question, history: historyPayload };

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

        const payload = (await res.json().catch(() => ({}))) as Partial<AiAskResponse> & {
          error?: string;
        };

        if (!res.ok || payload.error) {
          setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
          if (!overrideQuestion) setInput(question);
          setStatusNotice({
            tone: res.status === 429 ? 'warning' : 'error',
            text: payload.error || 'Lumi could not answer right now. Please try again.',
          });
          return;
        }

        const assistantMsg: ChatMessage = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: payload.answer || 'I could not find relevant details for that question.',
          citations: payload.citations || [],
          provider: payload.provider,
          createdAt: new Date().toISOString(),
        };

        setMessages((prev) => [...prev, assistantMsg]);
        if (payload.provider) setLastProvider(payload.provider);
        if (typeof payload.indexedChunkCount === 'number') {
          setChunkCount(payload.indexedChunkCount);
        }
        if (typeof payload.remainingQuota === 'number') {
          setRemainingQuota(payload.remainingQuota);
        }
      } catch {
        setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
        if (!overrideQuestion) setInput(question);
        setStatusNotice({
          tone: 'error',
          text: 'Network error contacting Lumi. Please check your connection and try again.',
        });
      } finally {
        setSending(false);
        inputRef.current?.focus();
      }
    },
    [effectiveAiEnabled, input, isWorkspace, messages, projectId, sending]
  );

  const handleCitationClick = (citation: AiCitation) => {
    if (onNavigateCitation && (citation.project_id || citation.task_id)) {
      onOpenChange(false);
      onNavigateCitation(citation);
      return;
    }
    if (!citation.task_id || !onSelectTask) return;
    onOpenChange(false);
    onSelectTask(citation.task_id);
  };

  const quickPrompts = isWorkspacePortalOnly
    ? WORKSPACE_PORTAL_ONLY_PROMPTS
    : isWorkspace
      ? WORKSPACE_QUICK_PROMPTS
      : PROJECT_QUICK_PROMPTS;

  return (
    <>
      {/* Optional Floating Lumi FAB Launcher with live waving owl mascot */}
      <AnimatePresence>
        {showFloatingLauncher && !open && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 12, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.94 }}
            whileHover={{ y: -2, scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onMouseEnter={() => setLauncherHovered(true)}
            onMouseLeave={() => setLauncherHovered(false)}
            onFocus={() => setLauncherHovered(true)}
            onBlur={() => setLauncherHovered(false)}
            onClick={() => onOpenChange(true)}
            aria-label="Open Ask Lumi AI assistant"
            className="group fixed bottom-4 right-4 sm:bottom-5 sm:right-5 z-40 inline-flex items-center gap-2 sm:gap-2.5 rounded-full border border-signal/55 bg-surface/95 backdrop-blur-md pl-1.5 pr-3 sm:pr-4 py-1 sm:py-1.5 text-ink shadow-[0_12px_30px_-6px_var(--glow-outer)] hover:border-signal hover:bg-glow-surface transition-colors cursor-pointer"
          >
            <span className="sm:hidden">
              <LumiMascot size={34} hovered={launcherHovered} />
            </span>
            <span className="hidden sm:inline-flex">
              <LumiMascot size={40} hovered={launcherHovered} />
            </span>
            <span className="flex flex-col items-start leading-tight">
              <span className="font-display text-xs sm:text-sm font-semibold tracking-tight text-ink group-hover:text-signal transition-colors">
                Ask Lumi
              </span>
              <span className="hidden sm:inline font-display text-[10px] text-slate">
                {launcherHovered ? 'Hi! Need a hand?' : isWorkspace ? 'Workspace AI' : 'Project AI'}
              </span>
            </span>
          </motion.button>
        )}
      </AnimatePresence>

      {/* Slide-over Drawer */}
      <AnimatePresence>
        {open && (
          <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Ask Lumi Research Assistant">
            {/* Backdrop */}
            <motion.div
              className="absolute inset-0 bg-black/55 backdrop-blur-[2px]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              onClick={() => onOpenChange(false)}
            />

            {/* Right Panel */}
            <motion.div
              className="relative w-full max-w-lg bg-surface border-l border-hairline shadow-2xl flex flex-col h-full"
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', stiffness: 380, damping: 36 }}
            >
              {/* Header */}
              <div className="px-5 py-4 border-b border-hairline bg-paper/70 space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <LumiAvatar size="md" showPulse={effectiveAiEnabled && sending} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="font-display text-base font-semibold text-ink">Lumi</h2>
                        {lastProvider && (
                          <span className="badge badge-venue text-[10px]">
                            {PROVIDER_LABELS[lastProvider]}
                          </span>
                        )}
                        {isWorkspace && workspaceProjectCount !== null && (
                          <span className="badge badge-ongoing font-display tabular-nums text-[10px]">
                            {workspaceProjectCount > 0
                              ? `${workspaceProjectCount} project${workspaceProjectCount === 1 ? '' : 's'}`
                              : 'Portal Help'}
                          </span>
                        )}
                        {remainingQuota !== null && (
                          <span
                            title="Remaining daily AI requests"
                            className="badge badge-ongoing font-display tabular-nums text-[10px]"
                          >
                            {remainingQuota} left
                          </span>
                        )}
                      </div>
                      <p className="font-display text-[11px] text-slate truncate">
                        {isWorkspace
                          ? 'Workspace Assistant · Projects, Docs & Portal Help'
                          : 'Research Assistant · Project Knowledge & Portal Help'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isWorkspace && aiEnabled && (
                      <button
                        type="button"
                        onClick={handleReindex}
                        disabled={reindexing}
                        title="Sync Knowledge: re-index project tasks, comments, and attached files"
                        className="btn btn-secondary btn-xs"
                      >
                        <RefreshCw
                          size={12}
                          className={reindexing ? 'animate-spin text-signal' : ''}
                        />
                        <span className="hidden sm:inline">
                          {reindexing ? 'Syncing…' : 'Sync'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn btn-icon btn-ghost !min-h-[32px] !min-w-[32px] !p-1.5"
                      onClick={() => onOpenChange(false)}
                      aria-label="Close Ask Lumi drawer"
                    >
                      <X size={17} />
                    </button>
                  </div>
                </div>

                {/* Metadata + Owner Privacy Toggle Bar */}
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-hairline/70">
                  <div className="flex items-center gap-2 text-[11px] font-display text-slate min-w-0">
                    <Database size={12} className="text-signal shrink-0" />
                    <span className="truncate">
                      {isWorkspace
                        ? workspaceProjectCount === 0
                          ? 'Portal help guide active'
                          : chunkCount !== null
                            ? `${chunkCount} indexed chunk${chunkCount === 1 ? '' : 's'}${workspaceDisabledCount > 0 ? ` · ${workspaceDisabledCount} paused` : ''}`
                            : 'All assigned projects & portal help'
                        : !aiEnabled
                          ? 'Index paused'
                          : chunkCount !== null
                            ? `${chunkCount} indexed chunk${chunkCount === 1 ? '' : 's'}`
                            : projectName}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {messages.length > 0 && (
                      <button
                        type="button"
                        onClick={handleDeleteChat}
                        disabled={sending}
                        title="Delete this chat and start a new conversation"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-[2px] font-display text-[11px] text-status-danger border border-status-danger/30 hover:border-status-danger/60 hover:bg-status-danger-bg transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 size={11} />
                        <span>Delete chat</span>
                      </button>
                    )}

                    {!isWorkspace && isOwner && (
                      <button
                        type="button"
                        onClick={handleToggleAi}
                        disabled={togglingAi}
                        title={
                          aiEnabled
                            ? 'Disable Lumi AI for this project and purge its search index for sensitive manuscripts'
                            : 'Re-enable Lumi AI indexing and assistant features for this project'
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[2px] border font-display text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                          aiEnabled
                            ? 'border-signal/40 bg-signal-dim text-signal hover:border-signal'
                            : 'border-hairline bg-paper text-slate hover:text-ink hover:border-signal/40'
                        }`}
                      >
                        {togglingAi ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : aiEnabled ? (
                          <ShieldCheck size={12} />
                        ) : (
                          <ShieldOff size={12} />
                        )}
                        <span>{aiEnabled ? 'AI: On' : 'AI: Off'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Status / Feedback Notice Banner */}
              {statusNotice && (
                <div
                  className={`mx-5 mt-3 flex items-start justify-between gap-2.5 rounded-[2px] border px-3.5 py-2.5 text-xs ${
                    statusNotice.tone === 'error'
                      ? 'bg-status-danger-bg border-status-danger/35 text-status-danger'
                      : statusNotice.tone === 'warning'
                        ? 'bg-status-pending-bg border-status-pending/35 text-status-pending'
                        : statusNotice.tone === 'success'
                          ? 'bg-status-published-bg border-status-published/35 text-status-published'
                          : 'bg-signal-dim border-signal/35 text-signal'
                  }`}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertCircle size={14} className="shrink-0 mt-0.5" />
                    <span className="font-display leading-snug">{statusNotice.text}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStatusNotice(null)}
                    className="shrink-0 opacity-75 hover:opacity-100 cursor-pointer"
                    aria-label="Dismiss notice"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              {/* Unconfigured API key soft notice */}
              {effectiveAiEnabled && !isConfigured && (
                <div className="mx-5 mt-3 flex items-start gap-2 rounded-[2px] border border-status-pending/35 bg-status-pending-bg px-3.5 py-2.5 text-xs text-status-pending">
                  <AlertCircle size={14} className="shrink-0 mt-0.5" />
                  <span className="font-serif leading-relaxed">
                    Free Gemini/Groq API keys are not configured in this environment yet. Lumi will fall back to local retrieval summaries where available.
                  </span>
                </div>
              )}

              {/* Workspace Portal-Help-Only Info Banner (non-blocking) */}
              {isWorkspacePortalOnly && (
                <div className="mx-5 mt-3 flex items-start gap-2 rounded-[2px] border border-signal/35 bg-signal-dim px-3.5 py-2.5 text-xs text-signal">
                  <Info size={14} className="shrink-0 mt-0.5" />
                  <span className="font-display leading-snug">
                    {workspaceDisabledCount > 0
                      ? `Project search is paused on ${workspaceDisabledCount} project${workspaceDisabledCount === 1 ? '' : 's'} — you can still ask Lumi step-by-step questions about how to use the portal.`
                      : 'No assigned projects yet — ask Lumi step-by-step questions about how to use any feature of the portal while you get started.'}
                  </span>
                </div>
              )}

              {/* Main Body */}
              {!effectiveAiEnabled ? (
                <div className="flex-1 flex flex-col items-center justify-center px-6 py-10 text-center">
                  <div className="w-12 h-12 rounded-[2px] border border-hairline bg-paper flex items-center justify-center text-slate mb-4">
                    <ShieldOff size={22} />
                  </div>
                  <h3 className="font-display text-base font-semibold text-ink mb-2">
                    Lumi AI is paused for this manuscript
                  </h3>
                  <p className="font-serif text-sm text-slate max-w-sm leading-relaxed mb-5">
                    AI knowledge indexing and retrieval are turned off for{' '}
                    <span className="text-ink font-medium">{projectName}</span> to keep sensitive
                    manuscript data private. Any previously indexed chunks have been purged.
                  </p>
                  {isOwner ? (
                    <button
                      type="button"
                      onClick={handleToggleAi}
                      disabled={togglingAi}
                      className="btn btn-primary btn-sm"
                    >
                      {togglingAi ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <ShieldCheck size={14} />
                      )}
                      <span>Enable Lumi AI</span>
                    </button>
                  ) : (
                    <span className="badge badge-ongoing text-xs">
                      Only the Principal can re-enable AI for this project
                    </span>
                  )}
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                  {messages.length === 0 ? (
                    <div className="py-6 flex flex-col items-center text-center">
                      <LumiMascot size={72} className="mb-3.5" />
                      <h3 className="font-display text-base font-semibold text-ink mb-1.5">
                        {isWorkspacePortalOnly
                          ? 'Ask Lumi how to use the portal'
                          : isWorkspace
                            ? 'Ask Lumi across your projects'
                            : `Ask Lumi about ${projectName || 'this project'}`}
                      </h3>
                      <p className="font-serif text-sm text-slate max-w-sm leading-relaxed mb-6">
                        {isWorkspacePortalOnly
                          ? 'Ask step-by-step questions about settings, profile photos, passwords, tasks, files, meetings, and more.'
                          : isWorkspace
                            ? 'Lumi searches your assigned projects, tasks, comments, and attached documents — and gives step-by-step guides for any portal feature.'
                            : "Lumi searches your project's tasks, threaded comments, and attached files — and answers how-to questions about portal features."}
                      </p>

                      <div className="w-full space-y-2 text-left">
                        <span className="section-label !mb-1">Suggested questions</span>
                        {quickPrompts.map((prompt) => (
                          <button
                            key={prompt}
                            type="button"
                            onClick={() => void handleSend(prompt)}
                            disabled={sending}
                            className="w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-[2px] border border-hairline bg-paper hover:border-signal/60 hover:bg-glow-surface text-left transition-colors cursor-pointer group"
                          >
                            <span className="flex items-start gap-2 min-w-0">
                              <Sparkles size={13} className="text-signal shrink-0 mt-0.5" />
                              <span className="font-display text-xs sm:text-sm text-ink leading-snug">
                                {prompt}
                              </span>
                            </span>
                            <ArrowUpRight
                              size={13}
                              className="text-slate group-hover:text-signal shrink-0 transition-colors"
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <>
                      {messages.map((msg) =>
                        msg.role === 'user' ? (
                          <div key={msg.id} className="flex justify-end">
                            <div className="max-w-[85%] rounded-[2px] border border-signal/35 bg-signal-dim px-3.5 py-2.5 text-sm text-ink font-serif leading-relaxed whitespace-pre-wrap">
                              {msg.content}
                            </div>
                          </div>
                        ) : (
                          <div key={msg.id} className="flex items-start gap-2.5">
                            <LumiAvatar size="xs" className="mt-1" />
                            <div className="flex-1 min-w-0 rounded-[2px] border border-hairline border-l-2 border-l-signal/60 bg-paper px-3.5 py-3 space-y-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-display text-xs font-semibold text-ink">
                                    Lumi
                                  </span>
                                  {msg.provider && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded-[2px] font-display text-[10px] font-medium bg-signal-dim text-signal border border-signal/30">
                                      {PROVIDER_LABELS[msg.provider]}
                                    </span>
                                  )}
                                </div>
                                <span className="font-display text-[10px] text-slate tabular-nums">
                                  {new Date(msg.createdAt).toLocaleTimeString('en-US', {
                                    hour: 'numeric',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </div>

                              <FormattedText
                                content={msg.content}
                                className="!text-left text-ink"
                              />

                              {msg.citations && msg.citations.length > 0 && (
                                <div className="pt-2 border-t border-hairline/80 space-y-1.5">
                                  <div className="font-display text-[10px] font-medium text-slate">
                                    Sources ({msg.citations.length})
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {msg.citations.map((cit, idx) => {
                                      const clickable = Boolean(
                                        (onNavigateCitation && (cit.project_id || cit.task_id)) ||
                                          (cit.task_id && onSelectTask)
                                      );
                                      const showProjectPrefix = Boolean(
                                        isWorkspace &&
                                          cit.project_name &&
                                          !cit.label
                                            .toLowerCase()
                                            .includes(cit.project_name.toLowerCase())
                                      );
                                      return clickable ? (
                                        <button
                                          key={`${cit.source_id}-${idx}`}
                                          type="button"
                                          title={cit.excerpt || cit.label}
                                          onClick={() => handleCitationClick(cit)}
                                          className="inline-flex items-center gap-1.5 max-w-full px-2 py-1 rounded-[2px] border border-signal/35 bg-surface hover:bg-signal-dim hover:border-signal text-left transition-colors cursor-pointer group"
                                        >
                                          <span className="font-display tabular-nums text-[10px] font-semibold text-signal shrink-0">
                                            [{idx + 1}]
                                          </span>
                                          <CitationIcon type={cit.source_type} />
                                          {showProjectPrefix && (
                                            <span className="font-display text-[10px] text-slate truncate max-w-[110px] shrink-0">
                                              {cit.project_name} ·
                                            </span>
                                          )}
                                          <span className="font-display text-[11px] font-medium text-ink truncate max-w-[200px]">
                                            {cit.label}
                                          </span>
                                          <ArrowUpRight
                                            size={11}
                                            className="text-slate group-hover:text-signal shrink-0"
                                          />
                                        </button>
                                      ) : (
                                        <span
                                          key={`${cit.source_id}-${idx}`}
                                          title={cit.excerpt || cit.label}
                                          className="inline-flex items-center gap-1.5 max-w-full px-2 py-1 rounded-[2px] border border-hairline bg-surface text-slate"
                                        >
                                          <span className="font-display tabular-nums text-[10px] font-semibold text-signal shrink-0">
                                            [{idx + 1}]
                                          </span>
                                          <CitationIcon type={cit.source_type} />
                                          {showProjectPrefix && (
                                            <span className="font-display text-[10px] text-slate/80 truncate max-w-[110px] shrink-0">
                                              {cit.project_name} ·
                                            </span>
                                          )}
                                          <span className="font-display text-[11px] truncate max-w-[200px]">
                                            {cit.label}
                                          </span>
                                        </span>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      )}

                      {sending && (
                        <div className="flex items-start gap-2.5">
                          <LumiAvatar size="xs" showPulse className="mt-1" />
                          <div className="inline-flex items-center gap-2 rounded-[2px] border border-signal/30 bg-signal-dim/40 px-3.5 py-2.5 font-display text-xs text-signal">
                            <Loader2 size={13} className="animate-spin" />
                            <span>
                              {isWorkspacePortalOnly
                                ? 'Lumi is preparing your guide…'
                                : isWorkspace
                                  ? 'Lumi is searching across your projects…'
                                  : 'Lumi is searching project knowledge…'}
                            </span>
                          </div>
                        </div>
                      )}
                      <div ref={messagesEndRef} />
                    </>
                  )}
                </div>
              )}

              {/* Bottom Input Bar */}
              <div className="p-4 border-t border-hairline bg-paper/70 space-y-2">
                <VoiceDictationBar
                  status={voice.status}
                  language={voice.language}
                  onLanguageChange={voice.setLanguage}
                  elapsedSeconds={voice.elapsedSeconds}
                  liveDraft={voice.liveDraft}
                  levels={voice.levels}
                  error={voice.error}
                  onFinish={voice.finishRecording}
                  onCancel={voice.cancelRecording}
                  onDismissError={voice.clearError}
                  onAfterCancel={() => inputRef.current?.focus()}
                  compact
                />
                <div className="flex items-end gap-2">
                  <textarea
                    ref={inputRef}
                    rows={2}
                    value={input}
                    disabled={!effectiveAiEnabled || sending}
                    onChange={(e) => {
                      setInput(e.target.value);
                      captureInputCursor();
                    }}
                    onSelect={captureInputCursor}
                    onKeyUp={captureInputCursor}
                    onMouseUp={captureInputCursor}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    placeholder={
                      effectiveAiEnabled
                        ? isWorkspacePortalOnly
                          ? 'Ask how to use any portal feature (settings, passwords, tasks, files, meetings)…'
                          : isWorkspace
                            ? 'Ask about your projects, tasks, files — or how to use any feature…'
                            : 'Ask about tasks, discussions, files — or how to use a feature…'
                        : isOwner
                          ? 'Enable Lumi AI above to ask questions…'
                          : 'Lumi AI is paused by the Principal for this project…'
                    }
                    className="flex-1 min-w-0 text-sm resize-none disabled:opacity-55"
                  />
                  <VoiceMicButton
                    size="md"
                    status={voice.status}
                    isStarting={voice.isStarting}
                    disabled={!effectiveAiEnabled || sending}
                    onStart={() => void voice.startRecording()}
                    onFinish={voice.finishRecording}
                    className="shrink-0"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={!effectiveAiEnabled || sending || !input.trim()}
                    className="btn btn-primary btn-sm shrink-0 min-h-[42px]"
                    aria-label="Send question to Lumi"
                  >
                    {sending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
                  </button>
                </div>
                <p className="font-display text-[11px] text-slate flex items-center justify-between gap-2">
                  <span>
                    {isWorkspacePortalOnly
                      ? 'Grounded in the ColabWithHasan portal help guide'
                      : isWorkspace
                        ? 'Grounded in your projects & portal help guide'
                        : 'Grounded in project knowledge & portal help guide'}
                  </span>
                  <span className="hidden sm:inline">Enter to send · Shift+Enter newline</span>
                </p>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
