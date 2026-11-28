/**
 * Pure, dependency-free utilities for Voice-to-Text dictation (English & Bangla).
 * Shared safely across API routes, client UI hooks/components, and unit tests.
 */

/** 4 MB ceiling stays comfortably below Vercel's 4.5 MB serverless payload limit (~15 min at 32 kbps). */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
/** Soft client-side auto-stop ceiling so high-bitrate Safari AAC recordings never exceed MAX_AUDIO_BYTES. */
export const CLIENT_SOFT_AUDIO_BYTES = Math.floor(3.75 * 1024 * 1024);
export const MIN_AUDIO_BYTES = 100;
export const MAX_RECORDING_SECONDS = 180;

export type DictationLanguageHint = 'auto' | 'en' | 'bn';

export const ALLOWED_AUDIO_MIME_TYPES = new Set<string>([
  'audio/webm',
  'video/webm',
  'audio/mp4',
  'video/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/aac',
  'audio/x-aac',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
]);

const ALLOWED_MP4_MAJOR_BRANDS = new Set<string>([
  'M4A ',
  'M4B ',
  'mp41',
  'mp42',
  'isom',
  'iso2',
  'iso5',
  'iso6',
  'dash',
  'qt  ',
  '3gp4',
  '3gp5',
  'avc1',
  'mp4a',
  'f4a ',
]);

/**
 * Normalizes a browser or runtime MIME type (e.g. `audio/webm;codecs=opus`,
 * `video/webm`, or Safari `video/mp4`) to a canonical `audio/*` MIME string,
 * or returns `null` if not allowed.
 */
export function normalizeAudioMimeType(rawMime: string | null | undefined): string | null {
  if (!rawMime) return null;
  const base = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!base || !ALLOWED_AUDIO_MIME_TYPES.has(base)) return null;
  if (base === 'video/webm') return 'audio/webm';
  if (base === 'video/mp4') return 'audio/mp4';
  if (base === 'audio/x-aac') return 'audio/aac';
  return base;
}

/** Maps a validated base audio MIME type to a clean file extension for Groq Whisper. */
export function extensionForAudioMime(normalizedMime: string): string {
  switch (normalizedMime) {
    case 'audio/webm':
      return 'webm';
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
    case 'audio/aac':
      return 'm4a';
    case 'audio/mpeg':
    case 'audio/mp3':
      return 'mp3';
    case 'audio/ogg':
      return 'ogg';
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav';
    default:
      return 'webm';
  }
}

/**
 * Detects the authoritative audio container MIME directly from magic bytes.
 * Returns `null` for non-audio binaries (PDF, HEIC/AVIF, UTF-16LE text, HTML, etc.).
 */
export function detectAudioMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;

  // WebM / Matroska EBML header: 1A 45 DF A3
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return 'audio/webm';
  }

  // Ogg container ("OggS")
  if (
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return 'audio/ogg';
  }

  // WAV container ("RIFF" ... "WAVE")
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return 'audio/wav';
  }

  // ISO BMFF MP4 / M4A / QuickTime ("ftyp" at offset 4 with valid box size & audio/MP4 brand)
  if (bytes.byteLength >= 16) {
    const boxSize =
      ((bytes[0] << 24) >>> 0) + (bytes[1] << 16) + (bytes[2] << 8) + bytes[3];
    const hasFtyp =
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70;
    if (hasFtyp && boxSize >= 16 && boxSize <= bytes.byteLength) {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
      if (ALLOWED_MP4_MAJOR_BRANDS.has(brand)) {
        return 'audio/mp4';
      }
    }
  }

  // MP3 with ID3 tag ("ID3") or strict MPEG Layer III frame sync (rejects UTF-16LE BOM 0xFF 0xFE)
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return 'audio/mpeg';
  }
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    const validVersion = (bytes[1] & 0x18) !== 0x08;
    const isLayer3 = (bytes[1] & 0x06) === 0x02;
    const bitrateIdx = bytes[2] & 0xf0;
    const validBitrate = bitrateIdx !== 0x00 && bitrateIdx !== 0xf0;
    const validSampleRate = (bytes[2] & 0x0c) !== 0x0c;
    if (validVersion && isLayer3 && validBitrate && validSampleRate) {
      return 'audio/mpeg';
    }
  }

  // ADTS AAC stream header (0xFF 0xF1 or 0xFF 0xF9)
  if (bytes[0] === 0xff && (bytes[1] === 0xf1 || bytes[1] === 0xf9)) {
    const sampleRateIdx = (bytes[2] >> 2) & 0x0f;
    if (sampleRateIdx < 13) {
      return 'audio/mp4';
    }
  }

  return null;
}

/**
 * Lightweight magic-byte signature verification so non-audio files masquerading
 * with an `audio/*` Content-Type (including PDFs, HEIC/AVIF images, and UTF-16LE
 * text files) are rejected before reaching upstream Whisper.
 */
export function isPlausibleAudioBuffer(
  bytes: Uint8Array,
  normalizedMime: string
): boolean {
  const detected = detectAudioMimeFromBytes(bytes);
  if (!detected) return false;

  switch (normalizedMime) {
    case 'audio/webm':
      return detected === 'audio/webm';
    case 'audio/ogg':
      return detected === 'audio/ogg';
    case 'audio/wav':
    case 'audio/x-wav':
      return detected === 'audio/wav';
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
    case 'audio/aac':
      return detected === 'audio/mp4';
    case 'audio/mpeg':
    case 'audio/mp3':
      return detected === 'audio/mpeg';
    default:
      return false;
  }
}

export interface WhisperSegmentMeta {
  no_speech_prob?: number;
  avg_logprob?: number;
}

const KNOWN_SILENCE_HALLUCINATIONS = new Set([
  'thank you',
  'thanks for watching',
  'thank you for watching',
  'you',
  'bye',
  'সাবস্ক্রাইব করুন',
  'ধন্যবাদ',
]);

/**
 * Detects classic Whisper silent-audio hallucinations (e.g., "Thank you!" or
 * "Thanks for watching!" emitted on pure silence) using both `no_speech_prob`
 * and `avg_logprob` so legitimate soft short Bangla/English words are preserved.
 */
export function isLikelyWhisperHallucination(
  text: string,
  segments?: readonly WhisperSegmentMeta[]
): boolean {
  const cleaned = text.trim();
  if (!cleaned) return true;

  if (segments && segments.length > 0) {
    const withNoSpeech = segments.filter(
      (s): s is WhisperSegmentMeta & { no_speech_prob: number } =>
        typeof s.no_speech_prob === 'number'
    );

    if (withNoSpeech.length > 0) {
      const allPureSilence = withNoSpeech.every(
        (s) =>
          s.no_speech_prob >= 0.92 ||
          (s.no_speech_prob >= 0.78 &&
            typeof s.avg_logprob === 'number' &&
            s.avg_logprob <= -0.9)
      );
      if (allPureSilence) {
        return true;
      }

      const avgNoSpeech =
        withNoSpeech.reduce((sum, s) => sum + s.no_speech_prob, 0) /
        withNoSpeech.length;

      const withLogprob = segments.filter(
        (s): s is WhisperSegmentMeta & { avg_logprob: number } =>
          typeof s.avg_logprob === 'number'
      );
      const avgLogprob =
        withLogprob.length > 0
          ? withLogprob.reduce((sum, s) => sum + s.avg_logprob, 0) / withLogprob.length
          : 0;

      const normalizedPhrase = cleaned
        .toLowerCase()
        .replace(/[.!?।…]+$/g, '')
        .trim();

      if (
        KNOWN_SILENCE_HALLUCINATIONS.has(normalizedPhrase) &&
        (avgNoSpeech >= 0.45 || (avgNoSpeech >= 0.3 && avgLogprob <= -0.65))
      ) {
        return true;
      }
    }
  }

  return false;
}

const PREAMBLE_RE =
  /^(?:(?:here(?:'s| is)\s+(?:the\s+)?)?(?:polished|cleaned|corrected|revised)\s+(?:text|transcript|version)\s*:\s*)/i;
const BENGALI_CHAR_RE = /[\u0980-\u09FF]/g;

/**
 * Strips accidental LLM code fences, quotes, or preambles and enforces strict
 * length and Bengali-script preservation guards so polishing can never truncate,
 * translate Bangla to English/Banglish, or answer a dictated question.
 */
export function sanitizePolishedTranscript(
  polished: string | null | undefined,
  fallbackRaw: string
): { text: string; polished: boolean } {
  const cleanRaw = fallbackRaw.replace(/\s+/g, ' ').trim();
  if (!polished) {
    return { text: cleanRaw, polished: false };
  }

  let candidate = polished.trim();

  // Strip wrapping markdown code fence if emitted
  const fenceMatch = candidate.match(/^```(?:\w+)?\n([\s\S]*?)\n```$/);
  if (fenceMatch) {
    candidate = fenceMatch[1].trim();
  }

  candidate = candidate.replace(PREAMBLE_RE, '').trim();

  // Strip a single wrapping pair of quotes only when quotes don't appear internally
  if (candidate.length >= 2) {
    if (candidate.startsWith('"') && candidate.endsWith('"')) {
      const inner = candidate.slice(1, -1).trim();
      if (inner.length > 0 && !inner.includes('"')) {
        candidate = inner;
      }
    } else if (candidate.startsWith('“') && candidate.endsWith('”')) {
      const inner = candidate.slice(1, -1).trim();
      if (inner.length > 0 && !inner.includes('“') && !inner.includes('”')) {
        candidate = inner;
      }
    }
  }

  candidate = candidate.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  if (!candidate) {
    return { text: cleanRaw, polished: false };
  }

  // Minimum-length floor: reject silent truncation or short LLM refusals
  if (cleanRaw.length >= 40 && candidate.length < cleanRaw.length * 0.45) {
    return { text: cleanRaw, polished: false };
  }

  // Upper-length guard: prevent LLM from answering a short dictated question
  const maxReasonableLen = Math.max(Math.ceil(cleanRaw.length * 1.8) + 35, 80);
  if (candidate.length > maxReasonableLen) {
    return { text: cleanRaw, polished: false };
  }

  // Deterministic Bengali-script preservation guard (prevents Bangla -> English/Banglish drift)
  const rawBengaliCount = cleanRaw.match(BENGALI_CHAR_RE)?.length ?? 0;
  if (rawBengaliCount >= 3) {
    const candidateBengaliCount = candidate.match(BENGALI_CHAR_RE)?.length ?? 0;
    if (candidateBengaliCount === 0 || candidateBengaliCount < rawBengaliCount * 0.35) {
      return { text: cleanRaw, polished: false };
    }
  }

  return { text: candidate, polished: true };
}

/**
 * Inserts or appends dictated text into an existing textarea value with smart
 * spacing so existing content is preserved cleanly.
 */
export function mergeDictatedText(
  existing: string,
  dictated: string,
  selectionStart?: number | null,
  selectionEnd?: number | null
): { nextValue: string; nextCursor: number } {
  const cleanDictated = dictated.trim();
  if (!cleanDictated) {
    const pos = typeof selectionEnd === 'number' ? selectionEnd : existing.length;
    return { nextValue: existing, nextCursor: pos };
  }

  const start =
    typeof selectionStart === 'number' &&
    selectionStart >= 0 &&
    selectionStart <= existing.length
      ? selectionStart
      : existing.length;
  const end =
    typeof selectionEnd === 'number' &&
    selectionEnd >= start &&
    selectionEnd <= existing.length
      ? selectionEnd
      : start;

  const before = existing.slice(0, start);
  const after = existing.slice(end);

  const needsLeadingSpace = before.length > 0 && !/[\s(\[{'"“]$/.test(before);
  const needsTrailingSpace = after.length > 0 && !/^[\s.,;:!?)\]}'"”।]/.test(after);

  const inserted = `${needsLeadingSpace ? ' ' : ''}${cleanDictated}${needsTrailingSpace ? ' ' : ''}`;
  const nextValue = `${before}${inserted}${after}`;
  const nextCursor = before.length + (needsLeadingSpace ? 1 : 0) + cleanDictated.length;

  return { nextValue, nextCursor };
}

/** Formats elapsed recording seconds as M:SS (e.g., 0:07, 1:42). */
export function formatRecordingDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
