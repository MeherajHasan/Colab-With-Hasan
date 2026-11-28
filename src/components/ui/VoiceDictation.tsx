'use client';

import { AlertCircle, Check, Loader2, Mic, Trash2, X } from 'lucide-react';
import {
  formatRecordingDuration,
  MAX_RECORDING_SECONDS,
  type DictationLanguageHint,
} from '@/lib/ai/transcribe-utils';
import type { VoiceDictationStatus } from '@/hooks/useVoiceDictation';

interface VoiceMicButtonProps {
  status: VoiceDictationStatus;
  isStarting?: boolean;
  disabled?: boolean;
  onStart: () => void;
  onFinish: () => void;
  /** Compact variant fits inside RichTextarea toolbars or inline reply boxes. */
  size?: 'xs' | 'sm' | 'md';
  /** Optional hook called right before recording starts (e.g. to capture cursor). */
  onBeforeStart?: () => void;
  className?: string;
}

export function VoiceMicButton({
  status,
  isStarting = false,
  disabled = false,
  onStart,
  onFinish,
  size = 'md',
  onBeforeStart,
  className = '',
}: VoiceMicButtonProps) {
  const isRecording = status === 'recording';
  const isTranscribing = status === 'transcribing';

  const sizeClasses =
    size === 'xs'
      ? 'p-1.5 min-h-[28px] min-w-[28px]'
      : size === 'sm'
        ? 'p-2 min-h-[36px] min-w-[36px]'
        : 'p-2.5 min-h-[42px] min-w-[42px]';

  const iconSize = size === 'xs' ? 14 : size === 'sm' ? 15 : 16;

  return (
    <button
      type="button"
      disabled={disabled || isStarting || isTranscribing}
      onClick={() => {
        if (isRecording) {
          onFinish();
        } else {
          onBeforeStart?.();
          onStart();
        }
      }}
      title={
        isRecording
          ? 'Finish & polish dictation'
          : isTranscribing
            ? 'Transcribing & polishing…'
            : isStarting
              ? 'Requesting microphone…'
              : 'Voice dictation (English & Bangla)'
      }
      aria-label={
        isRecording
          ? 'Finish and polish voice dictation'
          : isTranscribing
            ? 'Transcribing voice dictation'
            : 'Start voice dictation in English or Bangla'
      }
      aria-pressed={isRecording}
      className={`inline-flex items-center justify-center rounded-[2px] border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${sizeClasses} ${
        isRecording
          ? 'border-status-danger/60 bg-status-danger-bg text-status-danger hover:bg-status-danger/20'
          : isTranscribing || isStarting
            ? 'border-signal/40 bg-signal-dim text-signal'
            : 'border-hairline bg-paper text-slate hover:text-signal hover:border-signal/50 hover:bg-glow-surface'
      } ${className}`}
    >
      {isTranscribing || isStarting ? (
        <Loader2
          size={iconSize}
          className="animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      ) : (
        <Mic
          size={iconSize}
          className={isRecording ? 'animate-pulse motion-reduce:animate-none' : ''}
          aria-hidden="true"
        />
      )}
    </button>
  );
}

interface VoiceDictationBarProps {
  status: VoiceDictationStatus;
  language: DictationLanguageHint;
  onLanguageChange: (lang: DictationLanguageHint) => void;
  elapsedSeconds: number;
  liveDraft: string;
  levels: number[];
  error: string | null;
  onFinish: () => void;
  onCancel: () => void;
  onDismissError: () => void;
  /** Optional callback invoked right after Discard so parent can restore keyboard focus. */
  onAfterCancel?: () => void;
  compact?: boolean;
  className?: string;
}

const LANG_OPTIONS: {
  value: DictationLanguageHint;
  label: string;
  title: string;
  langAttr?: string;
}[] = [
  { value: 'auto', label: 'Auto', title: 'Auto-detect English or Bangla' },
  { value: 'en', label: 'EN', title: 'English dictation' },
  { value: 'bn', label: 'বাং', title: 'Bangla dictation', langAttr: 'bn' },
];

export function VoiceDictationBar({
  status,
  language,
  onLanguageChange,
  elapsedSeconds,
  liveDraft,
  levels,
  error,
  onFinish,
  onCancel,
  onDismissError,
  onAfterCancel,
  compact = false,
  className = '',
}: VoiceDictationBarProps) {
  if (status === 'idle' && !error) {
    return null;
  }

  const handleDiscard = () => {
    onCancel();
    onAfterCancel?.();
  };

  if (status === 'idle' && error) {
    return (
      <div
        role="alert"
        className={`flex items-start justify-between gap-2 rounded-[2px] border border-status-danger/35 bg-status-danger-bg px-3 py-2 text-xs text-status-danger ${className}`}
      >
        <div className="flex items-start gap-2 min-w-0">
          <AlertCircle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
          <span className="font-display leading-snug break-words">{error}</span>
        </div>
        <button
          type="button"
          onClick={onDismissError}
          aria-label="Dismiss voice dictation error"
          className="p-0.5 rounded-[2px] text-status-danger/80 hover:text-status-danger transition-colors cursor-pointer shrink-0"
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    );
  }

  if (status === 'transcribing') {
    return (
      <div
        role="status"
        aria-live="polite"
        className={`rounded-[2px] border border-signal/40 bg-signal-dim/75 px-3 py-2 space-y-1.5 ${className}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 font-display text-xs font-medium text-signal min-w-0">
            <Loader2
              size={13}
              className="animate-spin motion-reduce:animate-none shrink-0"
              aria-hidden="true"
            />
            <span className="truncate">Transcribing &amp; polishing speech…</span>
          </div>
          <button
            type="button"
            onClick={handleDiscard}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-[2px] border border-hairline bg-paper font-display text-[11px] font-medium text-slate hover:text-ink hover:border-signal/40 transition-colors cursor-pointer shrink-0"
          >
            <X size={11} aria-hidden="true" />
            <span>Cancel</span>
          </button>
        </div>
        {liveDraft && (
          <p className="font-serif text-xs text-ink/65 italic line-clamp-2 leading-relaxed break-words">
            {liveDraft}
          </p>
        )}
      </div>
    );
  }

  const nearTimeLimit = elapsedSeconds >= MAX_RECORDING_SECONDS - 15;

  // Recording state
  return (
    <div
      role="region"
      aria-label="Voice dictation in progress"
      className={`rounded-[2px] border border-signal/50 bg-surface px-3 py-2 space-y-2 shadow-[0_0_18px_-6px_var(--glow-outer)] ${className}`}
    >
      {/* Coarse screen-reader status announcement (avoids per-word live-draft spam) */}
      <span role="status" aria-live="polite" className="sr-only">
        Voice recording active. Speak in English or Bangla, then activate Done to polish and insert text.
      </span>

      {/* Top control row: live dot + timer + waveform + language + Discard + Done */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 min-w-0">
          <span
            className={`inline-flex items-center gap-1.5 font-display tabular-nums text-xs font-semibold shrink-0 ${
              nearTimeLimit ? 'text-status-pending' : 'text-status-danger'
            }`}
            aria-live="off"
          >
            <span
              className={`w-2 h-2 rounded-full animate-pulse motion-reduce:animate-none ${
                nearTimeLimit ? 'bg-status-pending' : 'bg-status-danger'
              }`}
              aria-hidden="true"
            />
            <span>{formatRecordingDuration(elapsedSeconds)}</span>
            <span className="font-normal text-[10px] text-slate">
              / {formatRecordingDuration(MAX_RECORDING_SECONDS)}
            </span>
          </span>

          {/* Live Web Audio waveform */}
          <div
            className="flex items-center gap-[2px] h-5 px-0.5"
            aria-hidden="true"
          >
            {levels.map((level, idx) => (
              <span
                key={idx}
                className="w-[2.5px] rounded-full bg-signal transition-[height] duration-75 motion-reduce:transition-none"
                style={{ height: `${Math.round(level * 18)}px` }}
              />
            ))}
          </div>

          {/* Language hint selector (Auto / EN / বাং) */}
          <div
            role="group"
            aria-label="Dictation language"
            className="inline-flex items-center rounded-[2px] border border-hairline bg-paper p-0.5"
          >
            {LANG_OPTIONS.map((opt) => {
              const active = language === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  title={opt.title}
                  aria-label={opt.title}
                  aria-pressed={active}
                  lang={opt.langAttr}
                  onClick={() => onLanguageChange(opt.value)}
                  className={`px-1.5 py-0.5 rounded-[1px] font-display text-[10px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-signal-solid text-white'
                      : 'text-slate hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Dedicated Delete/Cancel & Pause/Finish controls */}
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          <button
            type="button"
            onClick={handleDiscard}
            title="Discard recording without changing text"
            aria-label="Discard voice recording"
            className="inline-flex items-center gap-1 px-2 py-1 min-h-[28px] rounded-[2px] border border-status-danger/40 bg-status-danger-bg font-display text-[11px] font-medium text-status-danger hover:border-status-danger/70 transition-colors cursor-pointer"
          >
            <Trash2 size={12} aria-hidden="true" />
            {!compact && <span>Discard</span>}
          </button>
          <button
            type="button"
            onClick={onFinish}
            title="Stop recording, transcribe, and polish into the text box"
            aria-label="Finish voice recording and insert polished text"
            className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[28px] rounded-[2px] border border-signal-solid bg-signal-solid font-display text-[11px] font-medium text-white hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Check size={12} aria-hidden="true" />
            <span>Done</span>
          </button>
        </div>
      </div>

      {/* Low-opacity live interim draft preview (aria-live="off" prevents rapid screen-reader re-read spam) */}
      <div
        aria-live="off"
        className="rounded-[2px] border border-hairline/70 bg-paper/80 px-2.5 py-1.5"
      >
        {liveDraft ? (
          <p className="font-serif text-xs sm:text-sm text-ink/65 italic leading-relaxed break-words">
            {liveDraft}
          </p>
        ) : (
          <p className="font-serif text-xs text-slate/85 italic">
            {language === 'bn'
              ? 'শুনছি (বাংলা)… কথা বলে Done চাপুন।'
              : language === 'en'
                ? 'Listening (English)… speak naturally and click Done to polish.'
                : 'Listening (English & বাংলা)… speak naturally and click Done to polish.'}
          </p>
        )}
      </div>
    </div>
  );
}
