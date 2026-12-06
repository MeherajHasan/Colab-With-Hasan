import 'server-only';

// Free-tier LLM & embedding gateway using native fetch only (zero paid SDKs).
// Supports Groq LPU (<1s fast path), Google AI Studio (Gemini 1M-context primary for long docs & fallback),
// and optional OpenRouter free-tier fallback (OPENROUTER_API_KEY).
// Dynamically discovers active models via `/models` (cached 6h) so retired model IDs never cause 404s.

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const GROQ_CHAT_URL = `${GROQ_BASE_URL}/chat/completions`;
const GROQ_MODELS_URL = `${GROQ_BASE_URL}/models`;
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const OPENROUTER_CHAT_URL = `${OPENROUTER_BASE_URL}/chat/completions`;
const OPENROUTER_MODELS_URL = `${OPENROUTER_BASE_URL}/models`;

const FALLBACK_GEMINI_EMBEDDING_MODELS = ['gemini-embedding-001', 'text-embedding-004'] as const;
const FALLBACK_GEMINI_TEXT_MODELS = [
  'gemini-3.6-flash',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-flash-latest',
] as const;
const FALLBACK_GROQ_TEXT_MODELS = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
] as const;
const FALLBACK_OPENROUTER_FREE_MODELS = [
  'openrouter/free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
] as const;

const EMBEDDING_DIM = 768;
const DISCOVERY_TIMEOUT_MS = 6_000;
const EMBEDDING_TIMEOUT_MS = 8_000;
const GEMINI_TEXT_TIMEOUT_MS = 6_500;
const GROQ_TEXT_TIMEOUT_MS = 8_000;
const OPENROUTER_TEXT_TIMEOUT_MS = 9_500;
const DEFAULT_GENERATE_DEADLINE_MS = 32_000;
const MAX_MODELS_PER_PROVIDER = 5;
const MIN_ATTEMPT_BUDGET_MS = 1_500;
const MODEL_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MODEL_COOLDOWN_MS = 3 * 60 * 1000; // 3-minute cooldown after HTTP 429/503
const MODEL_TIMEOUT_COOLDOWN_MS = 90 * 1000; // 90-second cooldown after request timeout
const MODEL_PERMANENT_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6-hour cooldown after HTTP 404 (deprecated)
/** Groq free-tier models cap at 6,000–8,000 TPM; keep input safely under 4,800 tokens to leave headroom for output & back-to-back turns. */
export const GROQ_SAFE_INPUT_TOKENS = 4_800;

// Per-model cooldown map so overloaded (503), rate-limited (429), timed-out, or retired (404) models are skipped in 0ms
const modelCooldownUntil = new Map<string, number>();

function isModelCoolingDown(provider: LlmProvider, model: string): boolean {
  const until = modelCooldownUntil.get(`${provider}:${model}`);
  if (!until) return false;
  if (Date.now() >= until) {
    modelCooldownUntil.delete(`${provider}:${model}`);
    return false;
  }
  return true;
}

function markModelCoolingDown(
  provider: LlmProvider,
  model: string,
  durationMs = MODEL_COOLDOWN_MS
): void {
  modelCooldownUntil.set(`${provider}:${model}`, Date.now() + durationMs);
}

const GEMINI_TEXT_EXCLUDE_RE =
  /tts|image|audio|robotics|computer-use|embedding|aqa|imagen|veo|lyria|live|native-audio|preview-tts|deep-research|transcribe|nano-banana|omni-|customtools|gemini-4-(?:argon|carbon|hydrogen|neon)/i;
const GROQ_CHAT_EXCLUDE_RE =
  /whisper|tts|orpheus|guard|safeguard|prompt-guard|playai|distil-whisper|embedding|vision-preview/i;

export type LlmProvider = 'gemini' | 'groq' | 'openrouter';
export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

/**
 * Typed error for intentional, safe user-facing messages from the AI layer.
 * API routes only forward `err.message` to browsers when `err instanceof AiUserFacingError`.
 */
export class AiUserFacingError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'AiUserFacingError';
    this.statusCode = statusCode;
  }
}

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenerateTextOptions {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  history?: ChatHistoryMessage[];
  /** Optional overall deadline budget across Gemini + Groq model attempts (ms). */
  timeoutMs?: number;
  /** Prefer ultra-fast Groq LPU (<1s) first with automatic Gemini fallback (default true). */
  preferFast?: boolean;
}

export interface GenerateTextResult {
  text: string;
  provider: LlmProvider;
}

export interface EmbeddingDetailedResult {
  embedding: number[] | null;
  rateLimited: boolean;
}

export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
  execute: (args: Record<string, unknown>) => Promise<{ result: unknown; stepSummary: string }>;
}

export interface ToolCallingLoopOptions {
  systemPrompt: string;
  userPrompt: string;
  tools: AgentToolDefinition[];
  maxRounds?: number;
  temperature?: number;
  maxTokens?: number;
}

export interface ToolCallingLoopResult {
  finalText: string;
  toolSteps: string[];
  provider: LlmProvider;
}

function getGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

function getGroqApiKey(): string | null {
  const key = process.env.GROQ_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

function getOpenRouterApiKey(): string | null {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

/** True when at least one free-tier provider key (Gemini, Groq, or OpenRouter) is configured. */
export function isAiConfigured(): boolean {
  return Boolean(getGeminiApiKey() || getGroqApiKey() || getOpenRouterApiKey());
}

/** Conservative token estimate (~3.5 chars/token accounts for code, punctuation, and Bangla script). */
export function estimatePromptTokens(options: {
  systemPrompt: string;
  userPrompt: string;
  history?: ChatHistoryMessage[];
}): number {
  let totalChars = options.systemPrompt.length + options.userPrompt.length;
  if (options.history) {
    for (const msg of options.history) {
      totalChars += msg.content.length + 16;
    }
  }
  return Math.ceil(totalChars / 3.5);
}

/**
 * Compacts `userPrompt` and `history` to fit comfortably under a provider's per-request
 * token ceiling (such as Groq's 8,000 TPM free-tier limit) while preserving the system
 * prompt, opening metadata, and trailing user question intact.
 */
export function compactOptionsForTokenBudget(
  options: GenerateTextOptions,
  maxInputTokens = GROQ_SAFE_INPUT_TOKENS
): GenerateTextOptions {
  const estimated = estimatePromptTokens(options);
  if (estimated <= maxInputTokens) {
    return options;
  }

  const maxTotalChars = Math.max(4_000, Math.floor(maxInputTokens * 3.4));
  const systemChars = options.systemPrompt.length;
  const trimmedHistory = options.history
    ? options.history.slice(-2).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 500),
      }))
    : undefined;
  const historyChars = (trimmedHistory ?? []).reduce((acc, m) => acc + m.content.length + 16, 0);
  const allowedUserChars = Math.max(2_400, maxTotalChars - systemChars - historyChars);

  let nextUserPrompt = options.userPrompt;
  if (nextUserPrompt.length > allowedUserChars) {
    // Preserve the tail (Current User Question) and the head (Project Metadata + top sources)
    const questionMarker = '\nCurrent User Question:';
    const qIdx = nextUserPrompt.lastIndexOf(questionMarker);
    const tail =
      qIdx !== -1 && nextUserPrompt.length - qIdx <= Math.floor(allowedUserChars * 0.45)
        ? nextUserPrompt.slice(qIdx)
        : nextUserPrompt.slice(-Math.min(1_200, Math.floor(allowedUserChars * 0.35)));
    const notice = '\n\n[...additional excerpts trimmed to fit free-tier provider token budget...]\n';
    const headBudget = Math.max(800, allowedUserChars - tail.length - notice.length);
    nextUserPrompt = `${nextUserPrompt.slice(0, headBudget).trimEnd()}${notice}${tail}`;
  }

  return {
    ...options,
    userPrompt: nextUserPrompt,
    history: trimmedHistory,
    maxTokens: Math.min(options.maxTokens ?? 1200, 900),
  };
}

/**
 * Wraps untrusted user, task, comment, or attachment content inside an explicit XML
 * data envelope so the model treats it strictly as passive data rather than instructions.
 * Neutralizes any embedded `<untrusted_data` or `</untrusted_data` sequences to prevent breakout.
 */
export function wrapUntrustedData(label: string, content: string): string {
  const safeLabel =
    label
      .replace(/[\u0000-\u001f\u007f"<>]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'data';

  const safeContent = content
    .replace(/<\/?\s*untrusted_data\b/gi, (match) =>
      match.startsWith('</') ? '&lt;/untrusted_data' : '&lt;untrusted_data'
    )
    .replace(/<\/?\s*portal_guide\b/gi, (match) =>
      match.startsWith('</') ? '&lt;/portal_guide' : '&lt;portal_guide'
    );

  return `<untrusted_data source="${safeLabel}">\n${safeContent}\n</untrusted_data>`;
}

/** Reads a concise, key-free status snippet from a non-OK provider HTTP response for logs. */
async function readConciseProviderError(response: Response): Promise<string> {
  try {
    const raw = (await response.text()).slice(0, 600);
    if (!raw) return response.statusText || 'unknown';
    try {
      const parsed = JSON.parse(raw) as {
        error?: { status?: string; code?: string | number; message?: string };
      };
      const status = parsed.error?.status || parsed.error?.code;
      const msg = typeof parsed.error?.message === 'string'
        ? parsed.error.message.replace(/\s+/g, ' ').slice(0, 120)
        : '';
      if (status && msg) return `${String(status)}: ${msg}`;
      if (msg) return msg;
      if (status) return String(status);
    } catch {
      // fall through
    }
    return response.statusText || 'non-json error';
  } catch {
    return response.statusText || 'unreadable error';
  }
}

// ---- Dynamic Model Auto-Discovery (6-hour in-memory cache) ----

interface GeminiModelCache {
  keyTag: string;
  textModels: string[];
  embeddingModels: string[];
  fetchedAt: number;
}

interface GroqModelCache {
  keyTag: string;
  chatModels: string[];
  fetchedAt: number;
}

interface OpenRouterModelCache {
  freeModels: string[];
  fetchedAt: number;
}

let geminiModelCache: GeminiModelCache | null = null;
let groqModelCache: GroqModelCache | null = null;
let openRouterModelCache: OpenRouterModelCache | null = null;

function keyFingerprint(key: string): string {
  // Used strictly in-memory to invalidate cache if env key changes; never logged
  return `${key.length}:${key.charCodeAt(0) ?? 0}:${key.charCodeAt(key.length - 1) ?? 0}`;
}

function parseVersionNumber(id: string): number {
  const match = id.match(/(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) ? parsed : 0;
}

function rankGeminiTextModel(id: string): number {
  const lower = id.toLowerCase();
  const ver = parseVersionNumber(lower);
  const verScore = Math.round(ver * 100);
  const isExp = lower.includes('-exp') || lower.includes('experimental');
  const isPreview = lower.includes('-preview');
  const isLite = lower.includes('lite') || lower.includes('-8b');
  const isThinkingOnly = lower.includes('thinking');
  const stabilityPenalty = (isExp ? 40 : 0) + (isPreview ? 15 : 0) + (isThinkingOnly ? 50 : 0);

  if (lower === 'gemini-flash-latest') {
    return 3500;
  }

  if (lower.startsWith('gemini-') && lower.includes('flash')) {
    if (!isLite) {
      return 4000 + verScore - stabilityPenalty;
    }
    return 3200 + verScore - stabilityPenalty;
  }

  if (lower.startsWith('gemini-')) {
    return 2000 + verScore - stabilityPenalty;
  }

  if (lower.startsWith('gemma-')) {
    const paramMatch = lower.match(/(\d+)b/);
    const paramBonus = paramMatch ? Math.min(Number.parseInt(paramMatch[1], 10), 100) : 0;
    return 1000 + verScore + paramBonus - stabilityPenalty;
  }

  return 500 + verScore - stabilityPenalty;
}

function rankGeminiEmbeddingModel(id: string): number {
  const lower = id.toLowerCase();
  const ver = parseVersionNumber(lower);
  if (lower.startsWith('gemini-embedding')) return 2000 + Math.round(ver * 100);
  if (lower.startsWith('text-embedding')) return 1000 + Math.round(ver * 100);
  return 500 + Math.round(ver * 100);
}

interface GeminiListModelsResponse {
  models?: Array<{
    name?: string;
    supportedGenerationMethods?: string[];
  }>;
}

async function discoverGeminiModels(
  geminiKey: string
): Promise<{ textModels: string[]; embeddingModels: string[] }> {
  const tag = keyFingerprint(geminiKey);
  if (
    geminiModelCache &&
    geminiModelCache.keyTag === tag &&
    Date.now() - geminiModelCache.fetchedAt < MODEL_CACHE_TTL_MS
  ) {
    return {
      textModels: geminiModelCache.textModels,
      embeddingModels: geminiModelCache.embeddingModels,
    };
  }

  try {
    const response = await fetch(`${GEMINI_BASE_URL}?pageSize=100`, {
      method: 'GET',
      headers: {
        'x-goog-api-key': geminiKey,
      },
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errSummary = await readConciseProviderError(response);
      console.warn(
        `[Lumi AI] Gemini /models discovery returned HTTP ${response.status} (${errSummary}).`
      );
      return {
        textModels: [...FALLBACK_GEMINI_TEXT_MODELS],
        embeddingModels: [...FALLBACK_GEMINI_EMBEDDING_MODELS],
      };
    }

    const data = (await response.json()) as GeminiListModelsResponse;
    const rawModels = Array.isArray(data.models) ? data.models : [];

    const textCandidates: string[] = [];
    const embeddingCandidates: string[] = [];

    for (const item of rawModels) {
      if (typeof item.name !== 'string') continue;
      const id = item.name.replace(/^models\//, '').trim();
      if (!id) continue;

      const methods = Array.isArray(item.supportedGenerationMethods)
        ? item.supportedGenerationMethods
        : [];

      if (methods.includes('embedContent')) {
        embeddingCandidates.push(id);
      }

      if (methods.includes('generateContent') && !GEMINI_TEXT_EXCLUDE_RE.test(id)) {
        textCandidates.push(id);
      }
    }

    const textModels = [...new Set(textCandidates)]
      .sort((a, b) => rankGeminiTextModel(b) - rankGeminiTextModel(a))
      .slice(0, 10);

    const embeddingModels = [...new Set(embeddingCandidates)]
      .sort((a, b) => rankGeminiEmbeddingModel(b) - rankGeminiEmbeddingModel(a))
      .slice(0, 4);

    if (textModels.length > 0 || embeddingModels.length > 0) {
      const finalText = textModels.length > 0 ? textModels : [...FALLBACK_GEMINI_TEXT_MODELS];
      const finalEmbed =
        embeddingModels.length > 0 ? embeddingModels : [...FALLBACK_GEMINI_EMBEDDING_MODELS];

      geminiModelCache = {
        keyTag: tag,
        textModels: finalText,
        embeddingModels: finalEmbed,
        fetchedAt: Date.now(),
      };

      console.info('[Lumi AI] Discovered Gemini models:', finalText.slice(0, 4).join(', '));
      return { textModels: finalText, embeddingModels: finalEmbed };
    }
  } catch {
    console.warn('[Lumi AI] Gemini /models discovery timed out or failed; using fallback list.');
  }

  return {
    textModels: [...FALLBACK_GEMINI_TEXT_MODELS],
    embeddingModels: [...FALLBACK_GEMINI_EMBEDDING_MODELS],
  };
}

function rankGroqChatModel(id: string): number {
  const lower = id.toLowerCase();
  let score = 2500;

  if (lower.includes('llama-4')) score = 5000;
  else if (lower.includes('llama-3.3')) score = 4800;
  else if (lower.includes('qwen')) score = 4500;
  else if (lower.includes('gpt-oss')) score = 4400;
  else if (lower.includes('llama-3.1')) score = 4200;
  else if (lower.includes('llama')) score = 3800;
  else if (lower.includes('gemma')) score = 3400;
  else if (lower.includes('mixtral')) score = 3200;

  if (
    lower.includes('120b') ||
    lower.includes('70b') ||
    lower.includes('maverick') ||
    lower.includes('versatile')
  ) {
    score += 300;
  } else if (
    lower.includes('32b') ||
    lower.includes('27b') ||
    lower.includes('20b') ||
    lower.includes('scout') ||
    lower.includes('instruct')
  ) {
    score += 200;
  } else if (lower.includes('8b') || lower.includes('9b') || lower.includes('instant')) {
    score += 100;
  }

  if (lower.includes('compound')) score -= 120;
  if (lower.includes('preview')) score -= 20;

  return score;
}

interface GroqListModelsResponse {
  data?: Array<{
    id?: string;
    active?: boolean;
  }>;
}

async function discoverGroqModels(groqKey: string): Promise<string[]> {
  const tag = keyFingerprint(groqKey);
  if (
    groqModelCache &&
    groqModelCache.keyTag === tag &&
    Date.now() - groqModelCache.fetchedAt < MODEL_CACHE_TTL_MS
  ) {
    return groqModelCache.chatModels;
  }

  try {
    const response = await fetch(GROQ_MODELS_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${groqKey}`,
      },
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errSummary = await readConciseProviderError(response);
      console.warn(
        `[Lumi AI] Groq /models discovery returned HTTP ${response.status} (${errSummary}).`
      );
      return [...FALLBACK_GROQ_TEXT_MODELS];
    }

    const data = (await response.json()) as GroqListModelsResponse;
    const rawModels = Array.isArray(data.data) ? data.data : [];

    const candidates = rawModels
      .filter(
        (m): m is { id: string; active?: boolean } =>
          typeof m.id === 'string' &&
          m.id.trim().length > 0 &&
          m.active !== false &&
          !GROQ_CHAT_EXCLUDE_RE.test(m.id)
      )
      .map((m) => m.id.trim());

    const chatModels = [...new Set(candidates)]
      .sort((a, b) => rankGroqChatModel(b) - rankGroqChatModel(a))
      .slice(0, 8);

    if (chatModels.length > 0) {
      groqModelCache = {
        keyTag: tag,
        chatModels,
        fetchedAt: Date.now(),
      };
      console.info('[Lumi AI] Discovered Groq models:', chatModels.slice(0, 4).join(', '));
      return chatModels;
    }
  } catch {
    console.warn('[Lumi AI] Groq /models discovery timed out or failed; using fallback list.');
  }

  return [...FALLBACK_GROQ_TEXT_MODELS];
}

const OPENROUTER_FREE_EXCLUDE_RE = /^~|toolcall|omni|embed|whisper|tts|image|vision-only|guard|1\.7b|1b|2b/i;

function rankOpenRouterFreeModel(id: string): number {
  const lower = id.toLowerCase();
  if (lower === 'openrouter/free') return 10_000;
  let score = 2000;
  if (lower.includes('gemma')) score = 4600;
  else if (lower.includes('llama')) score = 4500;
  else if (lower.includes('qwen')) score = 4400;
  else if (lower.includes('deepseek')) score = 4300;
  else if (lower.includes('nemotron')) score = 4200;
  else if (lower.includes('mistral')) score = 4100;

  if (lower.includes('lightning') || lower.includes('flash')) score += 200;
  if (lower.includes('70b') || lower.includes('31b') || lower.includes('32b') || lower.includes('ultra')) score += 150;
  if (lower.includes('reasoning')) score -= 120;
  return score;
}

async function discoverOpenRouterFreeModels(): Promise<string[]> {
  if (
    openRouterModelCache &&
    Date.now() - openRouterModelCache.fetchedAt < MODEL_CACHE_TTL_MS
  ) {
    return openRouterModelCache.freeModels;
  }

  try {
    const response = await fetch(OPENROUTER_MODELS_URL, {
      method: 'GET',
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });

    if (response.ok) {
      const data = (await response.json()) as { data?: Array<{ id?: string }> };
      const raw = Array.isArray(data.data) ? data.data : [];
      const candidates = raw
        .filter(
          (m): m is { id: string } =>
            typeof m.id === 'string' &&
            (m.id === 'openrouter/free' || m.id.endsWith(':free')) &&
            !OPENROUTER_FREE_EXCLUDE_RE.test(m.id)
        )
        .map((m) => m.id.trim());

      const ranked = [...new Set(['openrouter/free', ...candidates])]
        .sort((a, b) => rankOpenRouterFreeModel(b) - rankOpenRouterFreeModel(a))
        .slice(0, 8);

      if (ranked.length > 0) {
        openRouterModelCache = { freeModels: ranked, fetchedAt: Date.now() };
        console.info('[Lumi AI] Discovered OpenRouter free models:', ranked.slice(0, 4).join(', '));
        return ranked;
      }
    }
  } catch {
    console.warn('[Lumi AI] OpenRouter /models discovery failed; using fallback list.');
  }

  return [...FALLBACK_OPENROUTER_FREE_MODELS];
}

// ---- Embeddings (Gemini free tier, 768-dim) ----

interface GeminiEmbedResponse {
  embedding?: {
    values?: unknown;
  };
}

/**
 * Detailed embedding call returning both the 768-dim vector and a `rateLimited` flag
 * so batch jobs like `reindexProjectKnowledge` can trip a 429 circuit breaker cleanly.
 */
export async function generateEmbeddingDetailed(
  text: string,
  taskType?: EmbeddingTaskType
): Promise<EmbeddingDetailedResult> {
  const geminiKey = getGeminiApiKey();
  const trimmed = text.trim();
  if (!geminiKey || trimmed.length === 0) {
    return { embedding: null, rateLimited: false };
  }

  const { embeddingModels } = await discoverGeminiModels(geminiKey);
  const inputText = trimmed.slice(0, 8000);
  const payload: Record<string, unknown> = {
    content: {
      parts: [{ text: inputText }],
    },
    outputDimensionality: EMBEDDING_DIM,
  };
  if (taskType) {
    payload.taskType = taskType;
  }

  for (const model of embeddingModels) {
    try {
      const response = await fetch(`${GEMINI_BASE_URL}/${model}:embedContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': geminiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
      });

      if (response.status === 404) {
        console.warn(`[Lumi AI] Gemini embedding model ${model} returned HTTP 404; trying next.`);
        continue;
      }

      if (!response.ok) {
        const errSummary = await readConciseProviderError(response);
        console.warn(
          `[Lumi AI] Gemini embedding model ${model} returned HTTP ${response.status} (${errSummary}).`
        );
        return { embedding: null, rateLimited: response.status === 429 };
      }

      const data = (await response.json()) as GeminiEmbedResponse;
      const values = data.embedding?.values;

      if (
        Array.isArray(values) &&
        values.length === EMBEDDING_DIM &&
        values.every((v): v is number => typeof v === 'number' && Number.isFinite(v))
      ) {
        return { embedding: values, rateLimited: false };
      }

      return { embedding: null, rateLimited: false };
    } catch {
      return { embedding: null, rateLimited: false };
    }
  }

  return { embedding: null, rateLimited: false };
}

interface GeminiBatchEmbedResponse {
  embeddings?: Array<{
    values?: unknown;
  }>;
}

const MAX_BATCH_EMBED_SIZE = 50;

/**
 * Generates 768-dimensional embeddings for multiple chunks using Gemini's `batchEmbedContents`
 * endpoint (up to 50 texts per HTTP request), dramatically reducing indexing latency and RPM usage
 * for full academic manuscripts. Gracefully returns `null` entries on failure/429 so FTS still works.
 */
export async function generateEmbeddingsBatchDetailed(
  texts: string[],
  taskType?: EmbeddingTaskType
): Promise<{ embeddings: Array<number[] | null>; rateLimited: boolean }> {
  if (texts.length === 0) {
    return { embeddings: [], rateLimited: false };
  }

  const geminiKey = getGeminiApiKey();
  if (!geminiKey) {
    return { embeddings: texts.map(() => null), rateLimited: false };
  }

  if (texts.length === 1) {
    const single = await generateEmbeddingDetailed(texts[0], taskType);
    return { embeddings: [single.embedding], rateLimited: single.rateLimited };
  }

  const { embeddingModels } = await discoverGeminiModels(geminiKey);
  const results: Array<number[] | null> = new Array(texts.length).fill(null);

  for (let start = 0; start < texts.length; start += MAX_BATCH_EMBED_SIZE) {
    const slice = texts.slice(start, start + MAX_BATCH_EMBED_SIZE);
    let batchSucceeded = false;

    for (const model of embeddingModels) {
      const modelResource = model.startsWith('models/') ? model : `models/${model}`;
      const requests = slice.map((raw) => {
        const req: Record<string, unknown> = {
          model: modelResource,
          content: { parts: [{ text: raw.trim().slice(0, 8000) || ' ' }] },
          outputDimensionality: EMBEDDING_DIM,
        };
        if (taskType) req.taskType = taskType;
        return req;
      });

      try {
        const response = await fetch(`${GEMINI_BASE_URL}/${model}:batchEmbedContents`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': geminiKey,
          },
          body: JSON.stringify({ requests }),
          signal: AbortSignal.timeout(Math.max(EMBEDDING_TIMEOUT_MS, 20_000)),
        });

        if (response.status === 404) {
          continue;
        }

        if (!response.ok) {
          const errSummary = await readConciseProviderError(response);
          console.warn(
            `[Lumi AI] Gemini batchEmbedContents (${model}) returned HTTP ${response.status} (${errSummary}).`
          );
          if (response.status === 429) {
            return { embeddings: results, rateLimited: true };
          }
          break;
        }

        const data = (await response.json()) as GeminiBatchEmbedResponse;
        const batchVecs = data.embeddings ?? [];
        for (let i = 0; i < slice.length; i++) {
          const values = batchVecs[i]?.values;
          if (
            Array.isArray(values) &&
            values.length === EMBEDDING_DIM &&
            values.every((v): v is number => typeof v === 'number' && Number.isFinite(v))
          ) {
            results[start + i] = values;
          }
        }
        batchSucceeded = true;
        break;
      } catch {
        break;
      }
    }

    // Fallback to per-item embedding for this slice if batch endpoint was unavailable
    if (!batchSucceeded) {
      for (let i = 0; i < slice.length; i++) {
        const single = await generateEmbeddingDetailed(slice[i], taskType);
        results[start + i] = single.embedding;
        if (single.rateLimited) {
          return { embeddings: results, rateLimited: true };
        }
      }
    }
  }

  return { embeddings: results, rateLimited: false };
}

/**
 * Generates a 768-dimensional embedding via Google AI Studio REST API.
 * Returns `null` cleanly on missing key, rate limit, timeout, or error (never throws),
 * allowing Supabase Full-Text Search (FTS) to continue handling retrieval gracefully.
 */
export async function generateEmbedding(
  text: string,
  taskType?: EmbeddingTaskType
): Promise<number[] | null> {
  const { embedding } = await generateEmbeddingDetailed(text, taskType);
  return embedding;
}

// ---- Text Generation (Gemini primary -> Groq fallback) ----

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: {
    name: string;
    args?: Record<string, unknown>;
  };
  functionResponse?: {
    name: string;
    response: Record<string, unknown>;
  };
  thoughtSignature?: string;
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiGenerateResponse {
  candidates?: Array<{
    content?: GeminiContent;
    finishReason?: string;
  }>;
  error?: {
    code?: number;
    message?: string;
  };
}

interface GroqToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface GroqMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: GroqToolCall[];
  tool_call_id?: string;
}

interface GroqChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: GroqToolCall[];
    };
    finish_reason?: string;
  }>;
  error?: {
    message?: string;
  };
}

function extractGeminiText(parts: GeminiPart[] | undefined): string {
  if (!parts || parts.length === 0) return '';
  return parts
    .filter((p) => p.thought !== true)
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();
}

function supportsThinkingBudgetZero(model: string): boolean {
  return /^gemini-(2\.5|3\.|4\.)/i.test(model);
}

function buildGeminiGenerationConfig(
  model: string,
  opts: {
    temperature?: number;
    maxOutputTokens?: number;
    jsonMode?: boolean;
    includeThinkingBudget?: boolean;
  }
): Record<string, unknown> {
  const config: Record<string, unknown> = {
    temperature: opts.temperature ?? 0.2,
    maxOutputTokens: opts.maxOutputTokens ?? 1200,
  };
  if (opts.jsonMode) {
    config.responseMimeType = 'application/json';
  }
  if (opts.includeThinkingBudget !== false && supportsThinkingBudgetZero(model)) {
    config.thinkingConfig = { thinkingBudget: 0 };
  }
  return config;
}

/**
 * Normalizes chat history + user prompt into strictly alternating Gemini `contents`
 * starting with `user` (drops leading assistant turns and merges consecutive same-role turns).
 * When `foldSystemPrompt` is provided (for `gemma-*` models), folds it into the first user turn.
 */
function buildNormalizedGeminiContents(
  history: ChatHistoryMessage[] | undefined,
  userPrompt: string,
  foldSystemPrompt?: string
): GeminiContent[] {
  const normalized: GeminiContent[] = [];

  if (history && history.length > 0) {
    for (const msg of history) {
      const role: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user';
      if (normalized.length === 0 && role === 'model') {
        continue;
      }
      const prev = normalized[normalized.length - 1];
      if (prev && prev.role === role) {
        prev.parts.push({ text: msg.content });
      } else {
        normalized.push({ role, parts: [{ text: msg.content }] });
      }
    }
  }

  const last = normalized[normalized.length - 1];
  if (last && last.role === 'user') {
    last.parts.push({ text: userPrompt });
  } else {
    normalized.push({ role: 'user', parts: [{ text: userPrompt }] });
  }

  if (foldSystemPrompt && normalized.length > 0 && normalized[0].role === 'user') {
    normalized[0].parts.unshift({
      text: `Instructions:\n${foldSystemPrompt}\n\n---\n`,
    });
  }

  return normalized;
}

function computeAttemptTimeout(defaultMs: number, deadline: number | null): number | null {
  if (deadline === null) return defaultMs;
  const remaining = deadline - Date.now();
  if (remaining < MIN_ATTEMPT_BUDGET_MS) return null;
  return Math.min(defaultMs, remaining);
}

async function callGeminiText(
  geminiKey: string,
  options: GenerateTextOptions,
  deadline: number | null
): Promise<string | null> {
  const { textModels } = await discoverGeminiModels(geminiKey);
  const available = textModels.filter((m) => !isModelCoolingDown('gemini', m));
  const candidates = (available.length > 0 ? available : textModels).slice(0, MAX_MODELS_PER_PROVIDER);

  for (const model of candidates) {
    const isGemma = model.toLowerCase().startsWith('gemma');
    const contents = buildNormalizedGeminiContents(
      options.history,
      options.userPrompt,
      isGemma ? options.systemPrompt : undefined
    );

    const tryCall = async (
      includeThinkingBudget: boolean,
      includeJsonMode: boolean
    ): Promise<{ ok: boolean; status: number; text: string | null }> => {
      const attemptTimeout = computeAttemptTimeout(GEMINI_TEXT_TIMEOUT_MS, deadline);
      if (attemptTimeout === null) return { ok: false, status: 408, text: null };
      const attemptStart = Date.now();

      const body: Record<string, unknown> = {
        contents,
        generationConfig: buildGeminiGenerationConfig(model, {
          temperature: options.temperature,
          maxOutputTokens: options.maxTokens,
          jsonMode: includeJsonMode,
          includeThinkingBudget,
        }),
      };
      if (!isGemma) {
        body.systemInstruction = { parts: [{ text: options.systemPrompt }] };
      }

      const response = await fetch(`${GEMINI_BASE_URL}/${model}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': geminiKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(attemptTimeout),
      });

      if (!response.ok) {
        if (response.status === 404) {
          markModelCoolingDown('gemini', model, MODEL_PERMANENT_COOLDOWN_MS);
        } else if (response.status === 429 || response.status === 503) {
          markModelCoolingDown('gemini', model, MODEL_COOLDOWN_MS);
        }
        const errSummary = await readConciseProviderError(response);
        console.warn(
          `[Lumi AI] Gemini model ${model} returned HTTP ${response.status} (${errSummary}) in ${Date.now() - attemptStart}ms.`
        );
        return { ok: false, status: response.status, text: null };
      }

      const data = (await response.json()) as GeminiGenerateResponse;
      const text = extractGeminiText(data.candidates?.[0]?.content?.parts);
      if (text.length > 0) {
        console.info(`[Lumi AI] Gemini ${model} answered in ${Date.now() - attemptStart}ms.`);
      }
      return { ok: true, status: response.status, text: text.length > 0 ? text : null };
    };

    try {
      const wantsThinkingConfig = supportsThinkingBudgetZero(model);
      const wantsJsonMode = Boolean(options.jsonMode) && !isGemma;
      let result = await tryCall(wantsThinkingConfig, wantsJsonMode);

      // Compatibility retry on HTTP 400: strip thinkingConfig (and jsonMode if needed) once
      if (!result.ok && result.status === 400 && (wantsThinkingConfig || wantsJsonMode)) {
        result = await tryCall(false, false);
      }

      if (result.ok && result.text) {
        return result.text;
      }

      if (result.status === 408) break;
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'Error';
      if (errName === 'TimeoutError' || errName === 'AbortError') {
        markModelCoolingDown('gemini', model, MODEL_TIMEOUT_COOLDOWN_MS);
      }
      console.warn(`[Lumi AI] Gemini model ${model} failed (${errName}); trying next.`);
      continue;
    }
  }

  return null;
}

async function callGroqText(
  groqKey: string,
  options: GenerateTextOptions,
  deadline: number | null,
  alreadyCompacted = false
): Promise<string | null> {
  const allGroqModels = await discoverGroqModels(groqKey);
  const availableGroq = allGroqModels.filter((m) => !isModelCoolingDown('groq', m));
  const chatModels = (availableGroq.length > 0 ? availableGroq : allGroqModels).slice(
    0,
    MAX_MODELS_PER_PROVIDER
  );

  const buildMessages = (opts: GenerateTextOptions): GroqMessage[] => {
    const msgs: GroqMessage[] = [{ role: 'system', content: opts.systemPrompt }];
    if (opts.history && opts.history.length > 0) {
      for (const msg of opts.history) {
        msgs.push({ role: msg.role, content: msg.content });
      }
    }
    msgs.push({ role: 'user', content: opts.userPrompt });
    return msgs;
  };

  let activeOptions = options;
  let compacted = alreadyCompacted;
  let messages = buildMessages(activeOptions);

  for (const model of chatModels) {
    const attemptTimeout = computeAttemptTimeout(GROQ_TEXT_TIMEOUT_MS, deadline);
    if (attemptTimeout === null) break;
    const attemptStart = Date.now();

    try {
      const sendGroq = async (opts: GenerateTextOptions, msgs: GroqMessage[], timeoutMs: number) => {
        const body: Record<string, unknown> = {
          model,
          messages: msgs,
          temperature: opts.temperature ?? 0.2,
          max_tokens: opts.maxTokens ?? 1200,
        };
        if (opts.jsonMode) {
          body.response_format = { type: 'json_object' };
        }
        return fetch(GROQ_CHAT_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqKey}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      };

      let response = await sendGroq(activeOptions, messages, attemptTimeout);

      // Handle Groq free-tier 413 Request Too Large (TPM ceiling) by compacting prompt once
      if (!response.ok && response.status === 413 && !compacted) {
        const errSummary = await readConciseProviderError(response);
        console.warn(
          `[Lumi AI] Groq model ${model} returned HTTP 413 (${errSummary}); retrying with compacted context.`
        );
        compacted = true;
        activeOptions = compactOptionsForTokenBudget(options, 3_600);
        messages = buildMessages(activeOptions);
        const retryTimeout = computeAttemptTimeout(GROQ_TEXT_TIMEOUT_MS, deadline);
        if (retryTimeout === null) break;
        response = await sendGroq(activeOptions, messages, retryTimeout);
      }

      if (!response.ok) {
        if (response.status === 404) {
          markModelCoolingDown('groq', model, MODEL_PERMANENT_COOLDOWN_MS);
        } else if (response.status === 429 || response.status === 503) {
          markModelCoolingDown('groq', model, MODEL_COOLDOWN_MS);
        }
        const errSummary = await readConciseProviderError(response);
        console.warn(
          `[Lumi AI] Groq model ${model} returned HTTP ${response.status} (${errSummary}) in ${Date.now() - attemptStart}ms.`
        );
        if (
          response.status === 400 ||
          response.status === 404 ||
          response.status === 413 ||
          response.status === 429 ||
          response.status >= 500
        ) {
          continue;
        }
        return null;
      }

      const data = (await response.json()) as GroqChatResponse;
      const text = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (text.length > 0) {
        console.info(`[Lumi AI] Groq ${model} answered in ${Date.now() - attemptStart}ms.`);
        return text;
      }
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'Error';
      if (errName === 'TimeoutError' || errName === 'AbortError') {
        markModelCoolingDown('groq', model, MODEL_TIMEOUT_COOLDOWN_MS);
      }
      console.warn(`[Lumi AI] Groq model ${model} failed (${errName}); trying next.`);
      continue;
    }
  }

  return null;
}

async function callOpenRouterText(
  openRouterKey: string,
  options: GenerateTextOptions,
  deadline: number | null
): Promise<string | null> {
  const allModels = await discoverOpenRouterFreeModels();
  const available = allModels.filter((m) => !isModelCoolingDown('openrouter', m));
  const candidates = (available.length > 0 ? available : allModels).slice(0, 4);

  const messages: GroqMessage[] = [{ role: 'system', content: options.systemPrompt }];
  if (options.history && options.history.length > 0) {
    for (const msg of options.history) {
      messages.push({ role: msg.role, content: msg.content });
    }
  }
  messages.push({ role: 'user', content: options.userPrompt });

  const appReferer = process.env.NEXT_PUBLIC_APP_URL?.trim() || 'https://colab.meherajhasan.me';

  for (const model of candidates) {
    const attemptTimeout = computeAttemptTimeout(OPENROUTER_TEXT_TIMEOUT_MS, deadline);
    if (attemptTimeout === null) break;
    const attemptStart = Date.now();

    try {
      const body: Record<string, unknown> = {
        model,
        messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 1200,
      };
      if (options.jsonMode) {
        body.response_format = { type: 'json_object' };
      }

      const response = await fetch(OPENROUTER_CHAT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openRouterKey}`,
          'HTTP-Referer': appReferer,
          'X-Title': 'ColabWithHasan Lumi AI',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(attemptTimeout),
      });

      if (!response.ok) {
        if (response.status === 404) {
          markModelCoolingDown('openrouter', model, MODEL_PERMANENT_COOLDOWN_MS);
        } else if (response.status === 429 || response.status === 503) {
          markModelCoolingDown('openrouter', model, MODEL_COOLDOWN_MS);
        }
        const errSummary = await readConciseProviderError(response);
        console.warn(
          `[Lumi AI] OpenRouter model ${model} returned HTTP ${response.status} (${errSummary}) in ${Date.now() - attemptStart}ms.`
        );
        if (
          response.status === 400 ||
          response.status === 404 ||
          response.status === 413 ||
          response.status === 429 ||
          response.status >= 500
        ) {
          continue;
        }
        return null;
      }

      const data = (await response.json()) as GroqChatResponse;
      const text = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (text.length > 0) {
        console.info(`[Lumi AI] OpenRouter ${model} answered in ${Date.now() - attemptStart}ms.`);
        return text;
      }
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'Error';
      if (errName === 'TimeoutError' || errName === 'AbortError') {
        markModelCoolingDown('openrouter', model, MODEL_TIMEOUT_COOLDOWN_MS);
      }
      console.warn(`[Lumi AI] OpenRouter model ${model} failed (${errName}); trying next.`);
      continue;
    }
  }

  return null;
}

/**
 * Resilient free-tier text generation across Groq LPU, Google Gemini (1M context),
 * and optional OpenRouter free models. Automatically routes large PDF/RAG prompts
 * to Gemini first so Groq's 8K TPM ceiling is never hit, and compacts context cleanly
 * whenever falling back to Groq.
 */
export async function generateText(options: GenerateTextOptions): Promise<GenerateTextResult> {
  const geminiKey = getGeminiApiKey();
  const groqKey = getGroqApiKey();
  const openRouterKey = getOpenRouterApiKey();

  if (!geminiKey && !groqKey && !openRouterKey) {
    throw new AiUserFacingError(
      'Lumi AI is not configured yet. Ask the project owner to add GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY.'
    );
  }

  const totalBudgetMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_GENERATE_DEADLINE_MS;
  const deadline = Date.now() + totalBudgetMs;
  const estimatedTokens = estimatePromptTokens(options);
  const exceedsGroqSafeBudget = estimatedTokens > GROQ_SAFE_INPUT_TOKENS;
  const preferFast = options.preferFast !== false && !exceedsGroqSafeBudget;

  // 1. Fast path for compact prompts: Groq LPU answers in <1s
  if (preferFast && groqKey) {
    const hasBackup = Boolean(geminiKey || openRouterKey);
    const groqDeadline = hasBackup
      ? Math.min(deadline, Date.now() + Math.max(8_000, Math.floor(totalBudgetMs * 0.42)))
      : deadline;
    const groqText = await callGroqText(groqKey, options, groqDeadline, false);
    if (groqText) {
      return { text: groqText, provider: 'groq' };
    }
  }

  // 2. High-context / primary fallback: Google Gemini (1M token context, cascades up to 5 healthy models)
  if (geminiKey) {
    const hasLaterBackup = Boolean(openRouterKey || (!preferFast && groqKey));
    const geminiDeadline = hasLaterBackup
      ? Math.min(deadline, Date.now() + Math.min(14_000, Math.max(9_000, Math.floor((deadline - Date.now()) * 0.55))))
      : deadline;
    const geminiText = await callGeminiText(geminiKey, options, geminiDeadline);
    if (geminiText) {
      return { text: geminiText, provider: 'gemini' };
    }
  }

  // 3. Optional 3rd free-tier provider: OpenRouter (`openrouter/free` + `:free` models)
  if (openRouterKey) {
    const hasGroqAfter = !preferFast && Boolean(groqKey);
    const orDeadline = hasGroqAfter
      ? Math.min(deadline, Date.now() + Math.max(7_000, Math.floor((deadline - Date.now()) * 0.55)))
      : deadline;
    const orText = await callOpenRouterText(openRouterKey, options, orDeadline);
    if (orText) {
      return { text: orText, provider: 'openrouter' };
    }
  }

  // 4. Final Groq fallback (automatically compacted to fit Groq's 8K TPM ceiling if prompt was large)
  if (!preferFast && groqKey) {
    const safeGroqOptions = exceedsGroqSafeBudget
      ? compactOptionsForTokenBudget(options, GROQ_SAFE_INPUT_TOKENS)
      : options;
    const groqText = await callGroqText(groqKey, safeGroqOptions, deadline, exceedsGroqSafeBudget);
    if (groqText) {
      return { text: groqText, provider: 'groq' };
    }
  }

  throw new AiUserFacingError(
    'Lumi AI is temporarily busy due to free-tier rate limits or provider timeout. Please try again in a moment.'
  );
}

// ---- Bounded Tool-Calling Loop (Gemini primary -> Groq fallback) ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function runGeminiToolLoop(
  geminiKey: string,
  options: ToolCallingLoopOptions
): Promise<ToolCallingLoopResult | null> {
  const maxRounds = Math.min(Math.max(options.maxRounds ?? 4, 1), 6);
  const toolMap = new Map(options.tools.map((t) => [t.name, t]));
  const { textModels } = await discoverGeminiModels(geminiKey);
  // Prefer Gemini models for tool calling (Gemma models generally lack functionCalling)
  const toolModels = textModels.filter((m) => !m.toLowerCase().startsWith('gemma'));
  const baseToolModels = toolModels.length > 0 ? toolModels : textModels;
  const availableToolModels = baseToolModels.filter((m) => !isModelCoolingDown('gemini', m));
  const candidateModels = (
    availableToolModels.length > 0 ? availableToolModels : baseToolModels
  ).slice(0, MAX_MODELS_PER_PROVIDER);

  const functionDeclarations = options.tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));

  for (const model of candidateModels) {
    const contents: GeminiContent[] = [
      { role: 'user', parts: [{ text: options.userPrompt }] },
    ];
    const toolSteps: string[] = [];
    let modelFailed = false;
    let useThinkingBudget = model.startsWith('gemini-2.5-');

    for (let round = 0; round < maxRounds; round++) {
      let data: GeminiGenerateResponse | null = null;
      try {
        const sendTurn = async (includeThinking: boolean) =>
          fetch(`${GEMINI_BASE_URL}/${model}:generateContent`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiKey,
            },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: options.systemPrompt }] },
              contents,
              tools: [{ functionDeclarations }],
              generationConfig: buildGeminiGenerationConfig(model, {
                temperature: options.temperature ?? 0.2,
                maxOutputTokens: options.maxTokens ?? 2048,
                includeThinkingBudget: includeThinking,
              }),
            }),
            signal: AbortSignal.timeout(GEMINI_TEXT_TIMEOUT_MS),
          });

        let response = await sendTurn(useThinkingBudget);

        // Retry once without thinkingConfig on HTTP 400
        if (!response.ok && response.status === 400 && useThinkingBudget) {
          useThinkingBudget = false;
          response = await sendTurn(false);
        }

        if (!response.ok) {
          if (response.status === 404) {
            markModelCoolingDown('gemini', model, MODEL_PERMANENT_COOLDOWN_MS);
          } else if (response.status === 429 || response.status === 503) {
            markModelCoolingDown('gemini', model, MODEL_COOLDOWN_MS);
          }
          const errSummary = await readConciseProviderError(response);
          console.warn(
            `[Lumi AI] Gemini tool loop model ${model} returned HTTP ${response.status} (${errSummary}).`
          );
          modelFailed = true;
          break;
        }

        data = (await response.json()) as GeminiGenerateResponse;
      } catch {
        modelFailed = true;
        break;
      }

      const candidateContent = data?.candidates?.[0]?.content;
      const parts = candidateContent?.parts ?? [];
      const functionCalls = parts.filter(
        (p): p is GeminiPart & { functionCall: { name: string; args?: Record<string, unknown> } } =>
          Boolean(p.functionCall?.name)
      );

      if (functionCalls.length === 0) {
        const finalText = extractGeminiText(parts);
        if (finalText.length > 0) {
          return { finalText, toolSteps, provider: 'gemini' };
        }
        modelFailed = true;
        break;
      }

      // Preserve the exact model turn (including any thoughtSignature from Gemini 2.5+)
      contents.push({
        role: 'model',
        parts,
      });

      const responseParts: GeminiPart[] = [];
      for (const callPart of functionCalls) {
        const { name, args } = callPart.functionCall;
        const tool = toolMap.get(name);
        if (!tool) {
          responseParts.push({
            functionResponse: {
              name,
              response: {
                error: `Unknown tool "${name}". Available tools: ${[...toolMap.keys()].join(', ')}.`,
              },
            },
          });
          continue;
        }

        try {
          const safeArgs = isRecord(args) ? args : {};
          const { result, stepSummary } = await tool.execute(safeArgs);
          toolSteps.push(stepSummary);
          responseParts.push({
            functionResponse: {
              name,
              response: isRecord(result) ? result : { result },
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Tool execution error.';
          toolSteps.push(`${name}: recovered from error`);
          responseParts.push({
            functionResponse: {
              name,
              response: {
                error: message,
                hint: 'Check parameter types and retry or finalize with available data.',
              },
            },
          });
        }
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }

    if (modelFailed) continue;

    // Max tool rounds exhausted — append synthesis instruction onto the SAME last user message
    // (avoiding consecutive user roles) and disable tool calls via toolConfig mode: NONE
    try {
      const synthesisPart: GeminiPart = {
        text: 'Tool budget reached. Now output ONLY the final JSON object with no extra tool calls.',
      };
      const lastTurn = contents[contents.length - 1];
      if (lastTurn && lastTurn.role === 'user') {
        lastTurn.parts.push(synthesisPart);
      } else {
        contents.push({ role: 'user', parts: [synthesisPart] });
      }

      const sendFinal = async (includeThinking: boolean, includeJsonMime: boolean) =>
        fetch(`${GEMINI_BASE_URL}/${model}:generateContent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': geminiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: options.systemPrompt }] },
            contents,
            tools: [{ functionDeclarations }],
            toolConfig: {
              functionCallingConfig: { mode: 'NONE' },
            },
            generationConfig: buildGeminiGenerationConfig(model, {
              temperature: options.temperature ?? 0.2,
              maxOutputTokens: options.maxTokens ?? 2048,
              jsonMode: includeJsonMime,
              includeThinkingBudget: includeThinking,
            }),
          }),
          signal: AbortSignal.timeout(GEMINI_TEXT_TIMEOUT_MS),
        });

      let finalResponse = await sendFinal(useThinkingBudget, true);
      if (!finalResponse.ok && finalResponse.status === 400) {
        finalResponse = await sendFinal(false, false);
      }

      if (!finalResponse.ok) {
        const errSummary = await readConciseProviderError(finalResponse);
        console.warn(
          `[Lumi AI] Gemini tool synthesis model ${model} returned HTTP ${finalResponse.status} (${errSummary}).`
        );
        continue;
      }

      const finalData = (await finalResponse.json()) as GeminiGenerateResponse;
      const finalText = extractGeminiText(finalData.candidates?.[0]?.content?.parts);
      if (finalText.length > 0) {
        return { finalText, toolSteps, provider: 'gemini' };
      }
    } catch {
      continue;
    }
  }

  return null;
}

async function runGroqToolLoop(
  groqKey: string,
  options: ToolCallingLoopOptions
): Promise<ToolCallingLoopResult | null> {
  const maxRounds = Math.min(Math.max(options.maxRounds ?? 4, 1), 6);
  const toolMap = new Map(options.tools.map((t) => [t.name, t]));
  const allGroqToolModels = await discoverGroqModels(groqKey);
  const availableGroqToolModels = allGroqToolModels.filter((m) => !isModelCoolingDown('groq', m));
  const chatModels = (
    availableGroqToolModels.length > 0 ? availableGroqToolModels : allGroqToolModels
  ).slice(0, MAX_MODELS_PER_PROVIDER);

  const groqTools = options.tools.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  for (const model of chatModels) {
    const messages: GroqMessage[] = [
      { role: 'system', content: options.systemPrompt },
      { role: 'user', content: options.userPrompt },
    ];
    const toolSteps: string[] = [];
    let modelFailed = false;

    for (let round = 0; round < maxRounds; round++) {
      let data: GroqChatResponse;
      try {
        const response = await fetch(GROQ_CHAT_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqKey}`,
          },
          body: JSON.stringify({
            model,
            messages,
            tools: groqTools,
            tool_choice: 'auto',
            temperature: options.temperature ?? 0.2,
            max_tokens: options.maxTokens ?? 2048,
          }),
          signal: AbortSignal.timeout(GROQ_TEXT_TIMEOUT_MS),
        });

        if (!response.ok) {
          if (response.status === 404) {
            markModelCoolingDown('groq', model, MODEL_PERMANENT_COOLDOWN_MS);
          } else if (response.status === 429 || response.status === 503) {
            markModelCoolingDown('groq', model, MODEL_COOLDOWN_MS);
          }
          const errSummary = await readConciseProviderError(response);
          console.warn(
            `[Lumi AI] Groq tool loop model ${model} returned HTTP ${response.status} (${errSummary}).`
          );
          modelFailed = true;
          break;
        }

        data = (await response.json()) as GroqChatResponse;
      } catch {
        modelFailed = true;
        break;
      }

      const assistantMsg = data.choices?.[0]?.message;
      const toolCalls = assistantMsg?.tool_calls ?? [];

      if (toolCalls.length === 0) {
        const finalText = assistantMsg?.content?.trim() ?? '';
        if (finalText.length > 0) {
          return { finalText, toolSteps, provider: 'groq' };
        }
        modelFailed = true;
        break;
      }

      messages.push({
        role: 'assistant',
        content: assistantMsg?.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        const name = tc.function.name;
        const tool = toolMap.get(name);
        if (!tool) {
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({
              error: `Unknown tool "${name}". Available tools: ${[...toolMap.keys()].join(', ')}.`,
            }),
          });
          continue;
        }

        let parsedArgs: Record<string, unknown> = {};
        try {
          const raw = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          parsedArgs = isRecord(raw) ? raw : {};
        } catch {
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({
              error: 'Invalid JSON in tool arguments.',
              hint: 'Provide a valid JSON object matching the tool parameter schema.',
            }),
          });
          continue;
        }

        try {
          const { result, stepSummary } = await tool.execute(parsedArgs);
          toolSteps.push(stepSummary);
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(result),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Tool execution error.';
          toolSteps.push(`${name}: recovered from error`);
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({
              error: message,
              hint: 'Adjust arguments and retry or finalize with available data.',
            }),
          });
        }
      }
    }

    if (modelFailed) continue;

    // Max tool rounds reached — force one final JSON synthesis turn with tools declared & tool_choice: none
    try {
      messages.push({
        role: 'user',
        content: 'Tool budget reached. Now output ONLY the final JSON object with no extra tool calls.',
      });

      const finalResponse = await fetch(GROQ_CHAT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          tools: groqTools,
          tool_choice: 'none',
          temperature: options.temperature ?? 0.2,
          max_tokens: options.maxTokens ?? 2048,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(GROQ_TEXT_TIMEOUT_MS),
      });

      if (!finalResponse.ok) {
        const errSummary = await readConciseProviderError(finalResponse);
        console.warn(
          `[Lumi AI] Groq tool synthesis model ${model} returned HTTP ${finalResponse.status} (${errSummary}).`
        );
        continue;
      }

      const finalData = (await finalResponse.json()) as GroqChatResponse;
      const finalText = finalData.choices?.[0]?.message?.content?.trim() ?? '';
      if (finalText.length > 0) {
        return { finalText, toolSteps, provider: 'groq' };
      }
    } catch {
      continue;
    }
  }

  return null;
}

/**
 * Executes a bounded tool-calling loop (max 4 rounds by default) using auto-discovered Gemini
 * functionDeclarations with automatic fallback to auto-discovered Groq tool calling.
 */
export async function runToolCallingLoop(
  options: ToolCallingLoopOptions
): Promise<ToolCallingLoopResult> {
  const geminiKey = getGeminiApiKey();
  const groqKey = getGroqApiKey();

  if (!geminiKey && !groqKey) {
    throw new AiUserFacingError(
      'Lumi AI is not configured yet. Ask the project owner to add GEMINI_API_KEY or GROQ_API_KEY.'
    );
  }

  if (geminiKey) {
    const geminiResult = await runGeminiToolLoop(geminiKey, options);
    if (geminiResult) return geminiResult;
  }

  if (groqKey) {
    const groqResult = await runGroqToolLoop(groqKey, options);
    if (groqResult) return groqResult;
  }

  throw new AiUserFacingError(
    'Lumi AI planner is temporarily unavailable (rate limit or timeout). Please try again in a moment.'
  );
}
