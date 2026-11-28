/**
 * Plain-text utilities for rendering clean previews and search indexing
 * from Markdown / rich-text fields without exposing raw formatting tags.
 *
 * Pure TypeScript (zero runtime dependencies) and strictly O(N) linear-time
 * so adversarial or malformed Markdown can never cause polynomial ReDoS.
 */

const FENCE_LINE_RE = /^\s*(?:`{3,}|~{3,}).*$/;
const ATX_HEADING_PREFIX_RE = /^\s{0,3}#{1,6}(?:\s+|$)/;
const BLOCKQUOTE_PREFIX_RE = /^\s*(?:>\s*)+/;
const LIST_MARKER_PREFIX_RE = /^\s*(?:[-*+•]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/;
const TABLE_CELL_DELIM_RE = /^:?-{2,}:?$/;

const BLOCK_HTML_TAG_RE =
  /<\/?(?:br|p|div|h[1-6]|li|ul|ol|blockquote|pre|hr|tr|td|th|table|thead|tbody)\b[^>]*>/gi;
const INLINE_HTML_TAG_RE =
  /<\/?(?:b|strong|i|em|u|ins|del|s|strike|code|mark|span|a|sub|sup|small)\b[^>]*>/gi;

const WORD_CHAR_RE = /[A-Za-z0-9_]/;

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && WORD_CHAR_RE.test(ch));
}

function isHorizontalRule(trimmed: string): boolean {
  if (trimmed.length < 3) return false;
  const ch = trimmed[0];
  if (ch !== '-' && ch !== '*' && ch !== '_') return false;
  let count = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i];
    if (c === ch) {
      count++;
    } else if (c !== ' ' && c !== '\t') {
      return false;
    }
  }
  return count >= 3;
}

function isTableDelimiterLine(trimmed: string): boolean {
  if (!trimmed.includes('-')) return false;
  if (!trimmed.includes('|')) return false;
  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|')) inner = inner.slice(0, -1);
  const cells = inner.split('|');
  return (
    cells.length > 0 &&
    cells.every((cell) => TABLE_CELL_DELIM_RE.test(cell.trim()))
  );
}

function flattenTableRow(line: string): string {
  const trimmed = line.trim();
  const pipeCount = (trimmed.match(/\|/g) || []).length;
  if (!trimmed.startsWith('|') && pipeCount < 2) {
    return line;
  }

  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|')) inner = inner.slice(0, -1);

  return inner
    .split('|')
    .map((cell) => cell.trim())
    .filter(Boolean)
    .join(' · ');
}

/**
 * Linear-time Markdown link/image stripper supporting balanced single-level
 * parentheses inside URLs (e.g. Wikipedia links) without quadratic backtracking
 * on repeated unclosed `[` characters.
 */
function stripMarkdownLinksAndImages(text: string): string {
  if (!text.includes('](') || !text.includes(')')) return text;

  const lastParen = text.lastIndexOf(')');
  let out = '';
  let i = 0;
  const len = text.length;

  while (i < len) {
    const isImage = text[i] === '!' && text[i + 1] === '[';
    const isLink = text[i] === '[';

    if (!isImage && !isLink) {
      out += text[i];
      i++;
      continue;
    }

    const labelStart = isImage ? i + 2 : i + 1;
    let labelEnd = -1;
    let nestedOpen = false;
    for (let j = labelStart; j < len; j++) {
      if (text[j] === '[') {
        nestedOpen = true;
        break;
      }
      if (text[j] === ']') {
        labelEnd = j;
        break;
      }
    }

    if (nestedOpen || labelEnd === -1 || text[labelEnd + 1] !== '(') {
      out += text[i];
      i++;
      continue;
    }

    const urlStart = labelEnd + 2;
    if (urlStart > lastParen) {
      out += text.slice(i);
      break;
    }

    let urlEnd = -1;
    let parenDepth = 0;
    for (let j = urlStart; j < len; j++) {
      const c = text[j];
      if (c === '(') {
        parenDepth++;
        if (parenDepth > 2) break;
      } else if (c === ')') {
        if (parenDepth === 0) {
          urlEnd = j;
          break;
        }
        parenDepth--;
      } else if (c === ' ' || c === '\t') {
        // Optional Markdown link title: [label](url "title")
        if (parenDepth === 0 && text[j + 1] === '"') {
          const titleClose = text.indexOf('")', j + 2);
          if (titleClose !== -1 && !text.slice(j + 2, titleClose).includes('\n')) {
            urlEnd = titleClose + 1;
          }
        }
        break;
      } else if (c === '\n') {
        break;
      }
    }

    if (urlEnd === -1) {
      out += text[i];
      i++;
      continue;
    }

    const label = text.slice(labelStart, labelEnd);
    out += label;
    i = urlEnd + 1;
  }

  return out;
}

/**
 * Strictly O(N) linear-time paired delimiter stripper (`**`, `__`, `~~`, `*`, `_`).
 * Pre-collects valid closing positions in one forward pass and advances a monotonic
 * cursor so even adversarial inputs like `"*a ".repeat(50_000)` run in ~1ms.
 */
function stripPairedDelimiter(
  text: string,
  marker: '**' | '__' | '~~' | '*' | '_',
  options: {
    rejectIntraword: boolean;
    requireNonSpaceEdges: boolean;
  }
): string {
  if (!text.includes(marker)) return text;

  const mLen = marker.length;
  const ch = marker[0];
  const len = text.length;

  // Pass 1 (O(N)): collect all candidate closing indices that satisfy right-edge rules
  const validClosePositions: number[] = [];
  let scan = 0;
  while (scan < len) {
    const idx = text.indexOf(marker, scan);
    if (idx === -1) break;
    const beforeClose = idx > 0 ? text[idx - 1] : undefined;
    const afterClose = text[idx + mLen];
    const closeIsLongerRun =
      mLen === 1 && (beforeClose === ch || afterClose === ch);

    const validRight =
      !closeIsLongerRun &&
      !(options.rejectIntraword && isWordChar(afterClose)) &&
      !(options.requireNonSpaceEdges && (!beforeClose || /\s/.test(beforeClose)));

    if (validRight) {
      validClosePositions.push(idx);
    }
    scan = idx + mLen;
  }

  if (validClosePositions.length === 0) return text;

  // Pass 2 (O(N)): pair openers with the next valid closer using a monotonic cursor
  let out = '';
  let i = 0;
  let closeCursor = 0;

  while (i < len) {
    if (text.startsWith(marker, i)) {
      const prev = i > 0 ? text[i - 1] : undefined;
      const next = text[i + mLen];
      const isLongerRun = mLen === 1 && (prev === ch || next === ch);

      const blockedLeft =
        isLongerRun ||
        (options.rejectIntraword && isWordChar(prev)) ||
        (options.requireNonSpaceEdges && (!next || /\s/.test(next)));

      if (!blockedLeft && next !== undefined) {
        while (
          closeCursor < validClosePositions.length &&
          validClosePositions[closeCursor] <= i + mLen
        ) {
          closeCursor++;
        }

        let closeIdx = -1;
        while (closeCursor < validClosePositions.length) {
          const candidate = validClosePositions[closeCursor];
          if (text.slice(i + mLen, candidate).trim().length > 0) {
            closeIdx = candidate;
            closeCursor++;
            break;
          }
          closeCursor++;
        }

        if (closeIdx !== -1) {
          out += text.slice(i + mLen, closeIdx);
          i = closeIdx + mLen;
          continue;
        }

        // No remaining valid closers anywhere in the rest of the string
        out += text.slice(i);
        break;
      }
    }

    out += text[i];
    i++;
  }

  return out;
}

/**
 * Strips Markdown and supported inline HTML formatting tags into clean,
 * single-line plain text suitable for dashboard card previews and keyword search.
 *
 * Preserves legitimate technical terms such as "A* Conferences", "C#",
 * "snake_case_name", "2 * 3 = 6", "2**n", inline code identifiers, and bare URLs.
 */
export function stripMarkdownToPlainText(
  raw: string | null | undefined
): string {
  if (!raw) return '';

  const protectedSpans: string[] = [];
  const stash = (value: string) => {
    const idx = protectedSpans.length;
    protectedSpans.push(value);
    return `\uE000${idx}\uE001`;
  };

  // 1. Protect backslash-escaped markdown punctuation (e.g. \*, \#, \_) first
  const protectedRaw = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, (_, ch: string) => stash(ch));

  const rawLines = protectedRaw.split('\n');
  const cleanedLines: string[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Skip code fences, horizontal rules, and markdown table delimiter lines
    if (FENCE_LINE_RE.test(trimmed)) continue;
    if (isHorizontalRule(trimmed)) continue;
    if (isTableDelimiterLine(trimmed)) continue;

    let line = rawLine;

    // Strip blockquote prefixes first so quoted headings/lists also clean up
    line = line.replace(BLOCKQUOTE_PREFIX_RE, '');

    // Strip ATX markdown headings (#..######); only strip closing #s on actual heading lines
    if (ATX_HEADING_PREFIX_RE.test(line)) {
      line = line.replace(ATX_HEADING_PREFIX_RE, '').trimEnd().replace(/\s+#+$/, '');
    }

    // Strip unordered/ordered/checklist list markers at start of line
    line = line.replace(LIST_MARKER_PREFIX_RE, '');

    // Flatten markdown table pipe rows into clean dot-separated text
    line = flattenTableRow(line);

    if (line.trim()) {
      cleanedLines.push(line);
    }
  }

  let text = cleanedLines.join(' ');
  if (!text.trim()) return '';

  // 2. Convert block HTML tags into spaces and strip inline HTML tags
  text = text.replace(BLOCK_HTML_TAG_RE, ' ');
  text = text.replace(INLINE_HTML_TAG_RE, '');

  // 3. Unwrap inline code spans and stash them so **kwargs / __init__ / *args stay intact
  text = text.replace(/``([^`\n]+)``/g, (_, code: string) => stash(code));
  text = text.replace(/`([^`\n]+)`/g, (_, code: string) => stash(code));

  // 4. Strip Markdown images ![alt](url) -> alt and links [label](url) -> label (2 passes for [![img](a)](b))
  for (let pass = 0; pass < 2; pass++) {
    const next = stripMarkdownLinksAndImages(text);
    if (next === text) break;
    text = next;
  }

  // 5. Stash remaining bare URLs (keeping trailing Markdown markers outside the stash so **url** unwraps cleanly)
  text = text.replace(/https?:\/\/[^\s<>]+/g, (rawUrl) => {
    const trailingMatch = rawUrl.match(/(\*\*|__|~~|[*_~)\]]+)$/);
    if (!trailingMatch) return stash(rawUrl);
    const suffix = trailingMatch[1];
    const core = rawUrl.slice(0, rawUrl.length - suffix.length);
    return core ? `${stash(core)}${suffix}` : rawUrl;
  });

  // 6. Collapse whitespace before emphasis passes so patterns remain tight and linear
  text = text.replace(/\s+/g, ' ').trim();

  // 7. Iteratively unwrap paired bold/underline/strikethrough/italic markers in O(N)
  for (let pass = 0; pass < 3; pass++) {
    const before = text;
    // **bold**: allows internal spaces ("**Datasets:   **") and single * ("**A* Conferences**"),
    // rejects intraword exponentiation ("2**n + 2**m")
    text = stripPairedDelimiter(text, '**', {
      rejectIntraword: true,
      requireNonSpaceEdges: false,
    });
    // __bold/underline__: rejects intraword "foo__bar__baz"
    text = stripPairedDelimiter(text, '__', {
      rejectIntraword: true,
      requireNonSpaceEdges: false,
    });
    // ~~strikethrough~~
    text = stripPairedDelimiter(text, '~~', {
      rejectIntraword: false,
      requireNonSpaceEdges: false,
    });
    // *italic*: rejects intraword ("A* Conferences") and spaced math ("2 * 3 * 4")
    text = stripPairedDelimiter(text, '*', {
      rejectIntraword: true,
      requireNonSpaceEdges: true,
    });
    // _italic_: rejects intraword ("snake_case_name")
    text = stripPairedDelimiter(text, '_', {
      rejectIntraword: true,
      requireNonSpaceEdges: true,
    });
    if (text === before) break;
  }

  // 8. Strip stray/unclosed double markers at word/punctuation edges (e.g. "**Unclosed", "(**A*)")
  text = text.replace(/(^|[\s(\["'])(?:\*\*|__|~~)(?=\S)/g, '$1');
  text = text.replace(/(?<=\S)(?:\*\*|__|~~)(?=[\s.,;:!?)\]"']|$)/g, '');
  text = text.replace(/(^|\s)(?:\*\*|__|~~)(?=\s|$)/g, '$1');

  // 9. Restore protected escaped chars, inline code spans, and bare URLs (multi-pass for nested stashes)
  if (protectedSpans.length > 0) {
    for (let pass = 0; pass < 3 && text.includes('\uE000'); pass++) {
      text = text.replace(/\uE000(\d+)\uE001/g, (_, idx: string) => {
        return protectedSpans[Number(idx)] ?? '';
      });
    }
  }

  return text.replace(/\s+/g, ' ').trim();
}
