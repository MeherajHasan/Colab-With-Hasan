'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  CLIENT_SOFT_AUDIO_BYTES,
  extensionForAudioMime,
  MAX_AUDIO_BYTES,
  MAX_RECORDING_SECONDS,
  normalizeAudioMimeType,
  type DictationLanguageHint,
} from '@/lib/ai/transcribe-utils';

export type VoiceDictationStatus = 'idle' | 'recording' | 'transcribing';

export interface VoiceTranscriptPayload {
  text: string;
  rawText: string;
  language: string | null;
  polished: boolean;
  remainingQuota?: number;
}

export interface UseVoiceDictationOptions {
  /** Optional project ID so per-project `ai_enabled` privacy toggle is enforced. */
  projectId?: string | null;
  /** Disable starting new recordings (e.g. when parent input is disabled or AI is paused). */
  disabled?: boolean;
  /** Called with the polished transcript once transcription finishes. */
  onTranscript: (text: string, meta: VoiceTranscriptPayload) => void;
  /** Optional callback whenever remaining daily AI quota is returned by the server. */
  onQuotaUpdate?: (remaining: number) => void;
}

// Minimal local typing for browser Web Speech API (Chrome, Safari, Edge)
interface BrowserSpeechRecognitionAlternative {
  transcript: string;
}
interface BrowserSpeechRecognitionResult {
  isFinal: boolean;
  0?: BrowserSpeechRecognitionAlternative;
}
interface BrowserSpeechRecognitionEvent {
  resultIndex: number;
  results: ArrayLike<BrowserSpeechRecognitionResult>;
}
interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

const VOICE_START_EVENT = 'colab:voice-dictation-start';
const WAVEFORM_BAR_COUNT = 12;
const INITIAL_LEVELS = Array.from({ length: WAVEFORM_BAR_COUNT }, () => 0.18);
const MAX_SPEECH_RESTARTS = 6;

const FATAL_SPEECH_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'network',
  'language-not-supported',
]);

const PREFERRED_RECORDING_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

const SAFARI_RECORDING_MIMES = [
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/webm;codecs=opus',
  'audio/webm',
];

/**
 * Detects macOS Safari and all iOS/iPadOS WebKit browsers.
 * On WebKit/Safari, running `webkitSpeechRecognition` concurrently with
 * `getUserMedia` + `MediaRecorder` takes exclusive hardware audio-session
 * ownership and silently mutes the `MediaRecorder` track (causing Whisper
 * to receive pure silence and hallucinate "Thank you").
 */
function isWebKitSafariBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) return true;
  return (
    /AppleWebKit/i.test(ua) &&
    /Safari/i.test(ua) &&
    !/Chrome|Chromium|CriOS|Edg|EdgiOS|OPR|Firefox|FxiOS|Android/i.test(ua)
  );
}

function pickRecordingMimeType(preferSafariMp4: boolean): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = preferSafariMp4 ? SAFARI_RECORDING_MIMES : PREFERRED_RECORDING_MIMES;
  for (const candidate of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // ignore unsupported query
    }
  }
  return '';
}

function normalizeRecordedBlobMime(rawType: string | null | undefined, fallbackMime: string): string {
  const cleaned = (rawType || '').split(';')[0]?.trim().toLowerCase() ?? '';
  // Some WebKit/Safari versions tag audio-only MP4 MediaRecorder blobs as video/mp4
  if (cleaned === 'video/mp4') return 'audio/mp4';
  const valid = normalizeAudioMimeType(cleaned);
  if (valid) return valid;
  const fallbackValid = normalizeAudioMimeType(fallbackMime);
  return fallbackValid || 'audio/webm';
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function resolveSpeechRecognitionLang(hint: DictationLanguageHint): string {
  if (hint === 'bn') return 'bn-BD';
  if (hint === 'en') return 'en-US';
  if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('bn')) {
    return 'bn-BD';
  }
  return 'en-US';
}

export function useVoiceDictation({
  projectId,
  disabled = false,
  onTranscript,
  onQuotaUpdate,
}: UseVoiceDictationOptions) {
  const instanceId = useId();
  const [status, setStatus] = useState<VoiceDictationStatus>('idle');
  const [isStarting, setIsStarting] = useState(false);
  const [language, setLanguageState] = useState<DictationLanguageHint>('auto');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [liveDraft, setLiveDraft] = useState('');
  const [levels, setLevels] = useState<number[]>(INITIAL_LEVELS);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const startingRef = useRef(false);
  const disabledRef = useRef(disabled);
  const sessionIdRef = useRef(0);
  const statusRef = useRef<VoiceDictationStatus>('idle');
  const languageRef = useRef<DictationLanguageHint>('auto');
  const onTranscriptRef = useRef(onTranscript);
  const onQuotaUpdateRef = useRef(onQuotaUpdate);
  const projectIdRef = useRef(projectId);

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const preferredMimeRef = useRef<string>('audio/webm');
  const chunksRef = useRef<Blob[]>([]);
  const recordedBytesRef = useRef<number>(0);
  const stopIntentRef = useRef<'finish' | 'cancel'>('cancel');
  const abortControllerRef = useRef<AbortController | null>(null);
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Web Audio waveform & input-level refs
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const lastWaveTickRef = useRef<number>(0);
  const peakRmsRef = useRef<number>(0);
  const runningSampleFramesRef = useRef<number>(0);

  // Web Speech live interim preview refs
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const finalDraftRef = useRef<string>('');
  const recognitionActiveRef = useRef<boolean>(false);
  const speechRestartCountRef = useRef<number>(0);
  const speechRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    disabledRef.current = disabled;
  }, [disabled]);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    onQuotaUpdateRef.current = onQuotaUpdate;
  }, [onQuotaUpdate]);

  useEffect(() => {
    projectIdRef.current = projectId;
  }, [projectId]);

  const updateStatus = useCallback((next: VoiceDictationStatus) => {
    statusRef.current = next;
    if (mountedRef.current) {
      setStatus(next);
    }
  }, []);

  const stopWaveform = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const ctx = audioContextRef.current;
    audioContextRef.current = null;
    if (ctx) {
      void ctx.close().catch(() => {});
    }
    if (mountedRef.current) {
      setLevels(INITIAL_LEVELS);
    }
  }, []);

  const stopSpeechPreview = useCallback(() => {
    recognitionActiveRef.current = false;
    if (speechRestartTimerRef.current !== null) {
      clearTimeout(speechRestartTimerRef.current);
      speechRestartTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // ignore
      }
    }
  }, []);

  const stopTimer = useCallback(() => {
    if (timerIntervalRef.current !== null) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
  }, []);

  const releaseMediaTracks = useCallback(() => {
    const stream = mediaStreamRef.current;
    mediaStreamRef.current = null;
    if (stream) {
      stream.getTracks().forEach((track) => {
        track.onended = null;
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
    }
  }, []);

  const startSpeechPreview = useCallback(
    (initialHint: DictationLanguageHint, mySession: number) => {
      const launch = (hint: DictationLanguageHint) => {
        const Ctor = getSpeechRecognitionCtor();
        if (!Ctor || !mountedRef.current || sessionIdRef.current !== mySession) return;

        stopSpeechPreview();
        try {
          const rec = new Ctor();
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = resolveSpeechRecognitionLang(hint);

          let fatalErrorOccurred = false;

          rec.onresult = (event: BrowserSpeechRecognitionEvent) => {
            if (!recognitionActiveRef.current || sessionIdRef.current !== mySession) return;
            let interim = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
              const result = event.results[i];
              const segment = result?.[0]?.transcript ?? '';
              if (!segment) continue;
              if (result.isFinal) {
                const trimmed = segment.trim();
                if (trimmed && !finalDraftRef.current.endsWith(trimmed)) {
                  finalDraftRef.current = finalDraftRef.current
                    ? `${finalDraftRef.current.trimEnd()} ${trimmed}`
                    : trimmed;
                }
              } else {
                interim += segment;
              }
            }
            const combined = [finalDraftRef.current, interim.trim()]
              .filter(Boolean)
              .join(' ')
              .trim();
            if (mountedRef.current) {
              setLiveDraft(combined);
            }
          };

          rec.onerror = (event: { error?: string }) => {
            const code = event?.error ?? '';
            // Stop preview cleanly on permanent errors (Brave network block, Safari dictation off, etc.)
            if (FATAL_SPEECH_ERRORS.has(code)) {
              fatalErrorOccurred = true;
              recognitionActiveRef.current = false;
            }
          };

          rec.onend = () => {
            if (
              fatalErrorOccurred ||
              !recognitionActiveRef.current ||
              statusRef.current !== 'recording' ||
              sessionIdRef.current !== mySession
            ) {
              return;
            }
            if (speechRestartCountRef.current >= MAX_SPEECH_RESTARTS) {
              recognitionActiveRef.current = false;
              return;
            }
            speechRestartCountRef.current += 1;
            // Back off 250ms and spin up a fresh instance to avoid tight CPU/chime loops
            speechRestartTimerRef.current = setTimeout(() => {
              speechRestartTimerRef.current = null;
              if (
                mountedRef.current &&
                recognitionActiveRef.current &&
                statusRef.current === 'recording' &&
                sessionIdRef.current === mySession
              ) {
                launch(languageRef.current);
              }
            }, 250);
          };

          recognitionRef.current = rec;
          recognitionActiveRef.current = true;
          rec.start();
        } catch {
          recognitionActiveRef.current = false;
        }
      };

      launch(initialHint);
    },
    [stopSpeechPreview]
  );

  const startWaveform = useCallback(
    (stream: MediaStream, mySession: number, existingCtx?: AudioContext | null) => {
      if (typeof window === 'undefined') return;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx && !existingCtx) return;

      try {
        const ctx = existingCtx || new AudioCtx!();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);
        audioContextRef.current = ctx;

        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const timeData = new Uint8Array(analyser.fftSize);
        peakRmsRef.current = 0;
        runningSampleFramesRef.current = 0;

        const tick = (now: number) => {
          if (
            !mountedRef.current ||
            !audioContextRef.current ||
            statusRef.current !== 'recording' ||
            sessionIdRef.current !== mySession
          ) {
            return;
          }
          if (now - lastWaveTickRef.current >= 55) {
            lastWaveTickRef.current = now;
            analyser.getByteFrequencyData(freqData);
            analyser.getByteTimeDomainData(timeData);

            // Compute true time-domain RMS amplitude to detect dead/muted mic inputs
            let sumSq = 0;
            for (let i = 0; i < timeData.length; i++) {
              const centered = (timeData[i] - 128) / 128;
              sumSq += centered * centered;
            }
            const rms = Math.sqrt(sumSq / timeData.length);
            if (ctx.state === 'running') {
              runningSampleFramesRef.current += 1;
              if (rms > peakRmsRef.current) {
                peakRmsRef.current = rms;
              }
            }

            const nextBars: number[] = [];
            const usableBins = Math.max(WAVEFORM_BAR_COUNT, Math.min(freqData.length, 24));
            const step = usableBins / WAVEFORM_BAR_COUNT;
            for (let i = 0; i < WAVEFORM_BAR_COUNT; i++) {
              const binIndex = Math.min(freqData.length - 1, Math.floor(i * step));
              const normalized = (freqData[binIndex] ?? 0) / 255;
              const boost = Math.max(normalized, Math.min(1, rms * 3.2));
              nextBars.push(Math.max(0.16, Math.min(1, 0.16 + boost * 0.92)));
            }
            setLevels(nextBars);
          }
          rafIdRef.current = requestAnimationFrame(tick);
        };

        rafIdRef.current = requestAnimationFrame(tick);
      } catch {
        if (existingCtx && audioContextRef.current !== existingCtx) {
          void existingCtx.close().catch(() => {});
        }
        // Fallback gracefully if Web Audio is unavailable
      }
    },
    []
  );

  const uploadAndTranscribe = useCallback(
    async (rawBlob: Blob, mySession: number) => {
      if (!mountedRef.current || sessionIdRef.current !== mySession) return;

      if (rawBlob.size < 100) {
        updateStatus('idle');
        setLiveDraft('');
        setElapsedSeconds(0);
        setError('Recording was too short. Please speak for a moment and click Done.');
        return;
      }

      if (rawBlob.size > MAX_AUDIO_BYTES) {
        updateStatus('idle');
        setLiveDraft('');
        setElapsedSeconds(0);
        setError('Recording exceeded the 4 MB limit. Try a shorter dictation.');
        return;
      }

      // If Web Audio was actively running and captured pure digital silence for the entire
      // recording, alert the user immediately instead of sending silence to Whisper.
      if (runningSampleFramesRef.current >= 10 && peakRmsRef.current < 0.0015) {
        updateStatus('idle');
        setLiveDraft('');
        setElapsedSeconds(0);
        setError(
          'No microphone sound was captured. Check that your mic is unmuted and selected in system settings, then try again.'
        );
        return;
      }

      const normalizedMime = normalizeRecordedBlobMime(
        rawBlob.type,
        preferredMimeRef.current
      );
      const ext = extensionForAudioMime(normalizedMime);
      // Re-wrap if Safari emitted empty type or video/mp4 so server receives clean audio/* MIME
      const uploadBlob =
        rawBlob.type.split(';')[0]?.trim().toLowerCase() === normalizedMime
          ? rawBlob
          : new Blob([rawBlob], { type: normalizedMime });

      const formData = new FormData();
      formData.append('audio', uploadBlob, `dictation.${ext}`);
      formData.append('language', languageRef.current);
      if (projectIdRef.current) {
        formData.append('projectId', projectIdRef.current);
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const response = await fetch('/api/ai/transcribe', {
          method: 'POST',
          body: formData,
          signal: controller.signal,
        });

        const payload = (await response.json().catch(() => ({}))) as {
          text?: string;
          rawText?: string;
          language?: string | null;
          polished?: boolean;
          remainingQuota?: number;
          error?: string;
        };

        if (!mountedRef.current || sessionIdRef.current !== mySession) return;

        if (typeof payload.remainingQuota === 'number') {
          onQuotaUpdateRef.current?.(payload.remainingQuota);
        }

        if (!response.ok) {
          throw new Error(
            payload.error || 'Could not transcribe that recording. Please try again.'
          );
        }

        const finalText = typeof payload.text === 'string' ? payload.text.trim() : '';
        if (!finalText) {
          throw new Error('No clear speech was detected. Please try again.');
        }

        setError(null);
        setLiveDraft('');
        setElapsedSeconds(0);
        updateStatus('idle');
        onTranscriptRef.current(finalText, {
          text: finalText,
          rawText: typeof payload.rawText === 'string' ? payload.rawText : finalText,
          language: payload.language ?? null,
          polished: Boolean(payload.polished),
          remainingQuota: payload.remainingQuota,
        });
      } catch (err) {
        if (!mountedRef.current || sessionIdRef.current !== mySession) return;
        if (err instanceof Error && err.name === 'AbortError') {
          setLiveDraft('');
          setElapsedSeconds(0);
          updateStatus('idle');
          return;
        }
        setLiveDraft('');
        setElapsedSeconds(0);
        updateStatus('idle');
        setError(
          err instanceof Error
            ? err.message
            : 'Voice transcription failed. Please try again.'
        );
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [updateStatus]
  );

  const cancelRecording = useCallback(() => {
    sessionIdRef.current += 1;
    startingRef.current = false;
    stopIntentRef.current = 'cancel';
    stopTimer();
    stopWaveform();
    stopSpeechPreview();

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    chunksRef.current = [];
    recordedBytesRef.current = 0;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }

    releaseMediaTracks();
    finalDraftRef.current = '';
    if (mountedRef.current) {
      setIsStarting(false);
      setLiveDraft('');
      setElapsedSeconds(0);
      setError(null);
    }
    updateStatus('idle');
  }, [releaseMediaTracks, stopSpeechPreview, stopTimer, stopWaveform, updateStatus]);

  const finishRecording = useCallback(() => {
    if (statusRef.current !== 'recording') return;

    const mySession = sessionIdRef.current;
    stopIntentRef.current = 'finish';
    stopTimer();
    stopWaveform();
    stopSpeechPreview();
    updateStatus('transcribing');

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        chunksRef.current = [];
        recordedBytesRef.current = 0;
        mediaRecorderRef.current = null;
        releaseMediaTracks();
        if (mountedRef.current) {
          setLiveDraft('');
          setElapsedSeconds(0);
          setError('Could not finalize recording. Please try again.');
        }
        updateStatus('idle');
      }
    } else {
      const recordedChunks = chunksRef.current;
      chunksRef.current = [];
      recordedBytesRef.current = 0;
      mediaRecorderRef.current = null;
      releaseMediaTracks();
      const fallbackMime = normalizeRecordedBlobMime(
        recordedChunks[0]?.type,
        preferredMimeRef.current
      );
      const fallbackBlob = new Blob(recordedChunks, { type: fallbackMime });
      void uploadAndTranscribe(fallbackBlob, mySession);
    }
  }, [
    releaseMediaTracks,
    stopSpeechPreview,
    stopTimer,
    stopWaveform,
    updateStatus,
    uploadAndTranscribe,
  ]);

  const startRecording = useCallback(async () => {
    if (disabledRef.current || startingRef.current || statusRef.current !== 'idle') {
      return;
    }
    setError(null);

    if (
      typeof window === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError(
        'Voice recording is not supported in this browser. Try Chrome, Safari, Edge, or Brave over HTTPS.'
      );
      return;
    }

    startingRef.current = true;
    setIsStarting(true);
    const mySession = ++sessionIdRef.current;

    // Cancel any other active recording on the page so only one mic is open
    window.dispatchEvent(
      new CustomEvent(VOICE_START_EVENT, { detail: { instanceId } })
    );

    // Pre-create AudioContext synchronously during the user click gesture so
    // Safari unlocks it immediately instead of suspending it after async getUserMedia.
    let prewarmedAudioCtx: AudioContext | null = null;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        prewarmedAudioCtx = new AudioCtx();
      }
    } catch {
      prewarmedAudioCtx = null;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      if (prewarmedAudioCtx) {
        void prewarmedAudioCtx.close().catch(() => {});
      }
      startingRef.current = false;
      if (mountedRef.current) setIsStarting(false);
      if (!mountedRef.current || sessionIdRef.current !== mySession) return;

      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setError(
          'Microphone permission was denied. Allow microphone access in your browser settings and try again.'
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setError('No microphone was found on this device.');
      } else if (errName === 'NotReadableError') {
        setError('Your microphone is busy in another app. Close it and try again.');
      } else {
        setError('Could not access your microphone. Please check browser permissions.');
      }
      return;
    }

    startingRef.current = false;
    if (mountedRef.current) setIsStarting(false);

    // Guard against unmount, cancel, disable, or another box starting while permission prompt was open
    if (
      !mountedRef.current ||
      disabledRef.current ||
      sessionIdRef.current !== mySession
    ) {
      if (prewarmedAudioCtx) {
        void prewarmedAudioCtx.close().catch(() => {});
      }
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      return;
    }

    mediaStreamRef.current = stream;
    chunksRef.current = [];
    recordedBytesRef.current = 0;
    finalDraftRef.current = '';
    speechRestartCountRef.current = 0;
    peakRmsRef.current = 0;
    runningSampleFramesRef.current = 0;
    setLiveDraft('');
    setElapsedSeconds(0);
    stopIntentRef.current = 'cancel';

    const isSafari = isWebKitSafariBrowser();
    const preferredMime = pickRecordingMimeType(isSafari);
    preferredMimeRef.current = preferredMime || (isSafari ? 'audio/mp4' : 'audio/webm');

    let recorder: MediaRecorder;
    try {
      // On Safari/WebKit, let CoreAudio/AVFoundation pick its native AAC bitrate
      // (forcing 32 kbps on MP4/AAC can produce corrupted or silent frames).
      if (isSafari) {
        recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);
      } else {
        recorder = preferredMime
          ? new MediaRecorder(stream, {
              mimeType: preferredMime,
              audioBitsPerSecond: 48_000,
            })
          : new MediaRecorder(stream, { audioBitsPerSecond: 48_000 });
      }
    } catch {
      try {
        recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);
      } catch {
        if (prewarmedAudioCtx) {
          void prewarmedAudioCtx.close().catch(() => {});
        }
        releaseMediaTracks();
        setError('Could not start audio recorder in this browser.');
        return;
      }
    }

    mediaRecorderRef.current = recorder;

    // Detect USB/Bluetooth mic disconnect or revoked permission mid-recording
    const primaryAudioTrack = stream.getAudioTracks()[0];
    if (primaryAudioTrack) {
      primaryAudioTrack.onended = () => {
        if (
          mountedRef.current &&
          mediaStreamRef.current === stream &&
          statusRef.current === 'recording' &&
          sessionIdRef.current === mySession
        ) {
          cancelRecording();
          setError('Microphone was disconnected during recording.');
        }
      };
    }

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
        recordedBytesRef.current += event.data.size;
        // Proactively finish before exceeding 4 MB (especially on Safari where AAC bitrate may be higher)
        if (
          recordedBytesRef.current >= CLIENT_SOFT_AUDIO_BYTES &&
          statusRef.current === 'recording' &&
          sessionIdRef.current === mySession
        ) {
          finishRecording();
        }
      }
    };

    recorder.onstop = () => {
      const recordedChunks = chunksRef.current;
      chunksRef.current = [];
      recordedBytesRef.current = 0;
      mediaRecorderRef.current = null;
      releaseMediaTracks();

      if (stopIntentRef.current !== 'finish' || sessionIdRef.current !== mySession) {
        return;
      }

      const blobType = normalizeRecordedBlobMime(
        recorder.mimeType || recordedChunks[0]?.type,
        preferredMimeRef.current
      );
      const audioBlob = new Blob(recordedChunks, { type: blobType });
      void uploadAndTranscribe(audioBlob, mySession);
    };

    recorder.onerror = () => {
      if (sessionIdRef.current !== mySession) return;
      cancelRecording();
      setError('Recording was interrupted. Please try again.');
    };

    const isMp4Container = normalizeRecordedBlobMime(
      recorder.mimeType || preferredMime,
      preferredMimeRef.current
    ) === 'audio/mp4';

    try {
      // Safari MP4 containers are cleaner without short timeslice fragmentation;
      // WebM/OGG stream smoothly at 1000ms intervals so byte-cap enforcement stays accurate.
      if (isSafari || isMp4Container) {
        recorder.start();
      } else {
        recorder.start(1000);
      }
    } catch {
      if (prewarmedAudioCtx) {
        void prewarmedAudioCtx.close().catch(() => {});
      }
      releaseMediaTracks();
      mediaRecorderRef.current = null;
      setError('Could not start microphone capture. Please try again.');
      return;
    }

    updateStatus('recording');
    startWaveform(stream, mySession, prewarmedAudioCtx);
    // On macOS/iOS Safari, starting webkitSpeechRecognition alongside MediaRecorder
    // steals the hardware audio session and mutes MediaRecorder. Keep live preview
    // enabled on Chromium/Edge while keeping Safari's audio track 100% unmuted.
    if (!isSafari) {
      startSpeechPreview(languageRef.current, mySession);
    }

    const startedAt = Date.now();
    timerIntervalRef.current = setInterval(() => {
      if (sessionIdRef.current !== mySession) return;
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setElapsedSeconds(elapsed);
      if (elapsed >= MAX_RECORDING_SECONDS) {
        finishRecording();
      }
    }, 500);
  }, [
    cancelRecording,
    finishRecording,
    instanceId,
    releaseMediaTracks,
    startSpeechPreview,
    startWaveform,
    updateStatus,
    uploadAndTranscribe,
  ]);

  const setLanguage = useCallback(
    (next: DictationLanguageHint) => {
      languageRef.current = next;
      setLanguageState(next);
      if (statusRef.current === 'recording' && !isWebKitSafariBrowser()) {
        const mySession = sessionIdRef.current;
        speechRestartCountRef.current = 0;
        stopSpeechPreview();
        // Wait 150ms so Chrome releases the prior Web Speech session before starting the new lang
        speechRestartTimerRef.current = setTimeout(() => {
          speechRestartTimerRef.current = null;
          if (
            mountedRef.current &&
            statusRef.current === 'recording' &&
            sessionIdRef.current === mySession
          ) {
            startSpeechPreview(next, mySession);
          }
        }, 150);
      }
    },
    [startSpeechPreview, stopSpeechPreview]
  );

  // Cancel ONLY active/starting microphone capture if another box starts recording
  // (never abort another box's already-finished 'transcribing' request!)
  useEffect(() => {
    function handleOtherStart(e: Event) {
      const detail = (e as CustomEvent<{ instanceId?: string }>).detail;
      if (
        detail?.instanceId &&
        detail.instanceId !== instanceId &&
        (startingRef.current || statusRef.current === 'recording')
      ) {
        cancelRecording();
      }
    }
    window.addEventListener(VOICE_START_EVENT, handleOtherStart);
    return () => window.removeEventListener(VOICE_START_EVENT, handleOtherStart);
  }, [cancelRecording, instanceId]);

  // Cancel cleanly if parent becomes disabled (drawer closed, AI toggled off, form submitted, Preview mode)
  useEffect(() => {
    if (
      disabled &&
      (startingRef.current ||
        statusRef.current === 'recording' ||
        statusRef.current === 'transcribing')
    ) {
      cancelRecording();
    }
  }, [cancelRecording, disabled]);

  // Always release microphone tracks, AudioContext, and timers on unmount
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      sessionIdRef.current += 1;
      startingRef.current = false;
      stopIntentRef.current = 'cancel';
      if (timerIntervalRef.current !== null) clearInterval(timerIntervalRef.current);
      if (speechRestartTimerRef.current !== null) clearTimeout(speechRestartTimerRef.current);
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
      if (audioContextRef.current) void audioContextRef.current.close().catch(() => {});
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
      }
      if (abortControllerRef.current) abortControllerRef.current.abort();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => {
          t.onended = null;
          try {
            t.stop();
          } catch {
            // ignore
          }
        });
      }
    };
  }, []);

  return {
    status,
    isStarting,
    isRecording: status === 'recording',
    isTranscribing: status === 'transcribing',
    language,
    setLanguage,
    elapsedSeconds,
    liveDraft,
    levels,
    error,
    clearError: useCallback(() => setError(null), []),
    startRecording,
    finishRecording,
    cancelRecording,
  };
}
