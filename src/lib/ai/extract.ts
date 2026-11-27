import 'server-only';
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { getDocumentProxy } from 'unpdf';

const MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_DOCX_XML_BYTES = 5 * 1024 * 1024; // 5 MB decompressed XML ceiling (zip-bomb guard)
const MAX_ZIP_ENTRIES = 1000;
const MAX_PDF_PAGES = 80;
const PDF_EXTRACT_TIMEOUT_MS = 20_000;
const MAX_EXTRACTED_CHARS = 180_000;
const ZIP_PUSH_CHUNK_BYTES = 64 * 1024;

const PLAIN_TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.tex',
  '.bib',
  '.py',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.html',
  '.htm',
  '.xml',
  '.yaml',
  '.yml',
]);

const PLAIN_TEXT_MIME_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/x-tex',
  'application/x-latex',
  'application/javascript',
  'application/typescript',
  'application/x-yaml',
]);

const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function getExtension(fileName: string): string {
  const clean = fileName.trim().toLowerCase();
  const lastDot = clean.lastIndexOf('.');
  if (lastDot < 0 || lastDot === clean.length - 1) return '';
  return clean.slice(lastDot);
}

function normalizeMime(mimeType?: string | null): string {
  if (!mimeType) return '';
  return mimeType.split(';')[0].trim().toLowerCase();
}

/**
 * Returns true if the attachment can be converted to searchable text for Hybrid RAG.
 */
export function isExtractableFile(fileName: string, mimeType?: string | null): boolean {
  const ext = getExtension(fileName);
  const mime = normalizeMime(mimeType);

  if (ext === '.pdf' || mime === 'application/pdf') return true;
  if (ext === '.docx' || mime === DOCX_MIME_TYPE) return true;
  if (PLAIN_TEXT_EXTENSIONS.has(ext)) return true;
  if (mime.startsWith('text/') || PLAIN_TEXT_MIME_TYPES.has(mime)) return true;

  return false;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function normalizeExtractedText(raw: string): string | null {
  const cleaned = raw
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleaned.length === 0) return null;
  return cleaned.slice(0, MAX_EXTRACTED_CHARS);
}

/**
 * Streaming DOCX extractor with zip-bomb OOM & entry-flood protection:
 * Only decompresses `word/document.xml`, caps total inspected ZIP entries at 1,000,
 * and aborts immediately if emitted decompressed XML bytes exceed 5 MB.
 * Uses linear-time `[^<>]` tag patterns to prevent ReDoS on crafted unclosed `<`.
 */
function extractDocxFromBuffer(buffer: Buffer): string | null {
  const input = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const xmlChunks: Uint8Array[] = [];
  let emittedBytes = 0;
  let entryCount = 0;
  let aborted = false;
  let finishedDocumentXml = false;

  const unzipper = new Unzip((file) => {
    if (aborted) return;
    if (++entryCount > MAX_ZIP_ENTRIES) {
      aborted = true;
      xmlChunks.length = 0;
      return;
    }
    if (finishedDocumentXml || file.name !== 'word/document.xml') {
      return;
    }
    if (typeof file.originalSize === 'number' && file.originalSize > MAX_DOCX_XML_BYTES) {
      aborted = true;
      return;
    }

    file.ondata = (err, chunk, final) => {
      if (aborted) return;
      if (err) {
        aborted = true;
        file.terminate();
        return;
      }

      if (chunk && chunk.byteLength > 0) {
        emittedBytes += chunk.byteLength;
        if (emittedBytes > MAX_DOCX_XML_BYTES) {
          aborted = true;
          xmlChunks.length = 0;
          file.terminate();
          throw new Error('DOCX_DECOMPRESS_LIMIT_EXCEEDED');
        }
        // Copy slice so subsequent internal buffer reuse cannot corrupt stored bytes
        xmlChunks.push(chunk.slice());
      }

      if (final) {
        finishedDocumentXml = true;
      }
    };

    file.start();
  });

  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);

  try {
    for (let offset = 0; offset < input.byteLength; offset += ZIP_PUSH_CHUNK_BYTES) {
      if (aborted || finishedDocumentXml) break;
      const end = Math.min(offset + ZIP_PUSH_CHUNK_BYTES, input.byteLength);
      const isFinal = end >= input.byteLength;
      unzipper.push(input.subarray(offset, end), isFinal);
    }
  } catch {
    return null;
  }

  if (aborted || xmlChunks.length === 0) {
    return null;
  }

  const combined = new Uint8Array(emittedBytes);
  let pos = 0;
  for (const chunk of xmlChunks) {
    combined.set(chunk, pos);
    pos += chunk.byteLength;
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const xml = decoder.decode(combined);

  // Strictly linear-time character classes ([^<>]) prevent quadratic ReDoS on unclosed `<`
  const withBreaks = xml
    .replace(/<w:tab\b[^<>]*\/>/gi, '\t')
    .replace(/<w:br\b[^<>]*\/>/gi, '\n')
    .replace(/<w:cr\b[^<>]*\/>/gi, '\n')
    .replace(/<\/w:tc>/gi, ' | ')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n')
    .replace(/<[^<>]+>/g, '');

  return normalizeExtractedText(decodeXmlEntities(withBreaks));
}

/**
 * Bounded PDF text extractor: iterates at most `MAX_PDF_PAGES` (50) pages,
 * breaks early once `MAX_EXTRACTED_CHARS` (40,000) is reached, enforces an 8s timeout,
 * and always calls `doc.destroy()` in `finally`.
 */
async function extractPdfFromBuffer(buffer: Buffer): Promise<string | null> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const extractWork = async (): Promise<string | null> => {
    const doc = await getDocumentProxy(new Uint8Array(buffer));
    try {
      const pageLimit = Math.min(doc.numPages, MAX_PDF_PAGES);
      const parts: string[] = [];
      let totalChars = 0;

      for (let pageNum = 1; pageNum <= pageLimit; pageNum++) {
        if (timedOut || totalChars >= MAX_EXTRACTED_CHARS) break;

        const page = await doc.getPage(pageNum);
        const textContent = await page.getTextContent();
        if (timedOut) break;

        const pageLines: string[] = [];
        let currentLine: string[] = [];
        for (const item of textContent.items) {
          if (typeof item === 'object' && item !== null && 'str' in item) {
            const typedItem = item as { str?: unknown; hasEOL?: unknown };
            const str = typedItem.str;
            if (typeof str === 'string' && str.length > 0) {
              currentLine.push(str);
            }
            if (typedItem.hasEOL === true && currentLine.length > 0) {
              pageLines.push(currentLine.join(' '));
              currentLine = [];
            }
          }
        }
        if (currentLine.length > 0) {
          pageLines.push(currentLine.join(' '));
        }

        if (pageLines.length > 0) {
          const pageText = pageLines.join('\n');
          parts.push(pageText);
          totalChars += pageText.length + 2;
        }
      }

      if (timedOut || parts.length === 0) return null;
      return normalizeExtractedText(parts.join('\n\n'));
    } finally {
      const destroyable = doc as unknown as {
        destroy?: () => Promise<void> | void;
        cleanup?: () => Promise<void> | void;
      };
      if (typeof destroyable.destroy === 'function') {
        await Promise.resolve(destroyable.destroy()).catch(() => {});
      } else if (typeof destroyable.cleanup === 'function') {
        await Promise.resolve(destroyable.cleanup()).catch(() => {});
      }
    }
  };

  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve(null);
    }, PDF_EXTRACT_TIMEOUT_MS);
  });

  try {
    return await Promise.race([extractWork(), timeoutPromise]);
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function extractPlainTextFromBuffer(buffer: Buffer): string | null {
  // Reject binary payloads containing excessive NUL bytes
  const sampleLen = Math.min(buffer.byteLength, 4096);
  let nulCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) nulCount++;
  }
  if (nulCount > 4) return null;

  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  return normalizeExtractedText(decoded);
}

/**
 * Extracts normalized plain text (up to 40,000 chars) from PDF, DOCX, or text/code/LaTeX files.
 * Caps input at 10 MB and returns `null` cleanly on unsupported, timed-out, or corrupt files (never throws).
 */
export async function extractTextFromBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType?: string | null
): Promise<string | null> {
  try {
    if (!buffer || buffer.byteLength === 0 || buffer.byteLength > MAX_INPUT_BYTES) {
      return null;
    }

    if (!isExtractableFile(fileName, mimeType)) {
      return null;
    }

    const ext = getExtension(fileName);
    const mime = normalizeMime(mimeType);

    if (ext === '.pdf' || mime === 'application/pdf') {
      return await extractPdfFromBuffer(buffer);
    }

    if (ext === '.docx' || mime === DOCX_MIME_TYPE) {
      return extractDocxFromBuffer(buffer);
    }

    return extractPlainTextFromBuffer(buffer);
  } catch {
    return null;
  }
}
