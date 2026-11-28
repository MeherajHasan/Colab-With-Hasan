import { NextResponse } from 'next/server';
import { idSchema } from '@/lib/validation';
import { checkSameOriginCsrf, parseAiMultipartFormData } from '@/lib/ai/http';
import { AiUserFacingError } from '@/lib/ai/providers';
import {
  assertActiveAiUser,
  assertProjectAiAccess,
  checkQuota,
  DAILY_AI_QUOTA,
  recordAiUsage,
} from '@/lib/ai/quota';
import {
  isVoiceTranscriptionConfigured,
  transcribeAndPolishAudio,
} from '@/lib/ai/transcribe';
import {
  detectAudioMimeFromBytes,
  MAX_AUDIO_BYTES,
  MIN_AUDIO_BYTES,
  normalizeAudioMimeType,
  type DictationLanguageHint,
} from '@/lib/ai/transcribe-utils';

export const maxDuration = 30;

const MAX_MULTIPART_BODY_BYTES = MAX_AUDIO_BYTES + 128 * 1024;

function parseLanguageHint(value: FormDataEntryValue | null): DictationLanguageHint {
  if (typeof value !== 'string') return 'auto';
  const v = value.trim().toLowerCase();
  if (v === 'en' || v === 'bn') return v;
  return 'auto';
}

export async function POST(request: Request) {
  const csrfError = checkSameOriginCsrf(request);
  if (csrfError) {
    return csrfError;
  }

  // Authenticate caller and verify quota BEFORE buffering up to 4 MB of multipart audio
  const activeUser = await assertActiveAiUser();
  if (!activeUser.ok) {
    return NextResponse.json(
      { error: activeUser.error },
      { status: activeUser.status }
    );
  }

  if (!isVoiceTranscriptionConfigured()) {
    return NextResponse.json(
      { error: 'Voice dictation is not configured on this server yet.' },
      { status: 503 }
    );
  }

  const quota = await checkQuota(activeUser.admin, activeUser.userId);
  if (!quota.allowed) {
    return NextResponse.json(
      {
        error: `You have reached your daily Lumi AI limit (${DAILY_AI_QUOTA} requests per 24 hours). Please try again later.`,
      },
      { status: 429 }
    );
  }

  // Strictly bounded streaming multipart read (prevents chunked/spoofed memory DoS)
  const multipart = await parseAiMultipartFormData(request, MAX_MULTIPART_BODY_BYTES);
  if (multipart.response) {
    return multipart.response;
  }
  const { formData } = multipart;

  const rawProjectId = formData.get('projectId');
  let verifiedProjectId: string | null = null;

  if (rawProjectId !== null) {
    if (typeof rawProjectId !== 'string') {
      return NextResponse.json({ error: 'Invalid project ID.' }, { status: 400 });
    }
    const candidateId = rawProjectId.trim();
    if (candidateId.length > 0) {
      if (!idSchema.safeParse(candidateId).success) {
        return NextResponse.json({ error: 'Invalid project ID.' }, { status: 400 });
      }
      // Respect per-project membership & ai_enabled privacy toggle
      const projectAccess = await assertProjectAiAccess(candidateId, {
        requireOwner: false,
        requireAiEnabled: true,
      });
      if (!projectAccess.ok) {
        return NextResponse.json(
          { error: projectAccess.error },
          { status: projectAccess.status }
        );
      }
      verifiedProjectId = projectAccess.project.id;
    }
  }

  const audioEntry = formData.get('audio');
  if (!(audioEntry instanceof File)) {
    return NextResponse.json(
      { error: 'Missing audio recording.' },
      { status: 400 }
    );
  }

  if (audioEntry.size < MIN_AUDIO_BYTES) {
    return NextResponse.json(
      { error: 'Recording was too short. Please speak for a moment and try again.' },
      { status: 400 }
    );
  }

  if (audioEntry.size > MAX_AUDIO_BYTES) {
    return NextResponse.json(
      { error: 'Audio recording is too large (max 4 MB). Try a shorter dictation.' },
      { status: 413 }
    );
  }

  const rawDeclaredBase = (audioEntry.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
  const declaredAudioMime = normalizeAudioMimeType(audioEntry.type);
  const isGenericBinaryMime =
    rawDeclaredBase === '' || rawDeclaredBase === 'application/octet-stream';

  // Reject explicitly non-audio MIME types (e.g., text/plain, application/pdf, image/*)
  if (!declaredAudioMime && !isGenericBinaryMime) {
    return NextResponse.json(
      { error: 'Unsupported audio format. Please record using your browser microphone.' },
      { status: 415 }
    );
  }

  let audioBytes: Uint8Array;
  try {
    audioBytes = new Uint8Array(await audioEntry.arrayBuffer());
  } catch {
    return NextResponse.json(
      { error: 'Could not read audio recording.' },
      { status: 400 }
    );
  }

  if (audioBytes.byteLength < MIN_AUDIO_BYTES || audioBytes.byteLength > MAX_AUDIO_BYTES) {
    return NextResponse.json(
      { error: 'Invalid audio recording size.' },
      { status: 400 }
    );
  }

  // Use magic-byte container detection as the authoritative audio MIME so
  // browser/runtime MIME quirks (e.g. Safari/Bun rewriting .webm/.mp4 to video/*)
  // work seamlessly while still rejecting any disguised non-audio binary.
  const normalizedMime = detectAudioMimeFromBytes(audioBytes);
  if (!normalizedMime) {
    return NextResponse.json(
      { error: 'Unrecognized audio file format. Please try recording again.' },
      { status: 415 }
    );
  }

  const languageHint = parseLanguageHint(formData.get('language'));

  // Reserve/consume 1 quota unit upfront right before upstream Groq Whisper call
  // so concurrent bursts or silent/malformed payloads cannot drain free-tier Groq quota for free.
  await recordAiUsage(
    activeUser.admin,
    activeUser.userId,
    verifiedProjectId,
    'transcribe',
    'groq'
  );
  const remainingQuota = Math.max(0, quota.remaining - 1);

  try {
    const result = await transcribeAndPolishAudio({
      audioBytes,
      normalizedMime,
      languageHint,
    });

    return NextResponse.json({
      text: result.text,
      rawText: result.rawText,
      language: result.language,
      polished: result.polished,
      remainingQuota,
    });
  } catch (err) {
    if (err instanceof AiUserFacingError) {
      return NextResponse.json(
        { error: err.message, remainingQuota },
        { status: err.statusCode ?? 422 }
      );
    }
    console.error(
      '/api/ai/transcribe error:',
      err instanceof Error ? err.message : 'unknown error'
    );
    return NextResponse.json(
      { error: 'Voice transcription failed. Please try again.' },
      { status: 500 }
    );
  }
}
