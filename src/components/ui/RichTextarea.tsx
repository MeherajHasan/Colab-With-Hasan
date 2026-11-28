'use client';

import React, { useRef, useState, useEffect, useLayoutEffect, useCallback } from 'react';
import {
  Bold,
  Italic,
  Underline,
  List,
  ListOrdered,
  Eye,
  Edit3,
  Table,
  Plus,
  Minus,
  Trash2,
  ChevronDown,
} from 'lucide-react';
import { FormattedText } from './FormattedText';
import { BorderTrace } from './FloatingField';
import { VoiceDictationBar, VoiceMicButton } from './VoiceDictation';
import { useVoiceDictation } from '@/hooks/useVoiceDictation';
import { mergeDictatedText } from '@/lib/ai/transcribe-utils';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function findScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let parent = el?.parentElement ?? null;
  while (parent) {
    const { overflowY } = window.getComputedStyle(parent);
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      parent.scrollHeight > parent.clientHeight
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

interface RichTextareaProps {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  minRows?: number;
  className?: string;
  disabled?: boolean;
  /** Optional project ID so per-project AI privacy toggle is respected for voice dictation. */
  projectId?: string | null;
  /** Toggle Voice-to-Text dictation button in toolbar (default true). */
  enableVoice?: boolean;
}

export function RichTextarea({
  value,
  onChange,
  placeholder = 'Add a description…',
  minRows = 3,
  className = '',
  disabled = false,
  projectId = null,
  enableVoice = true,
}: RichTextareaProps) {
  const [isPreview, setIsPreview] = useState(false);
  const [showTableMenu, setShowTableMenu] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const tableMenuRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef(value);
  const cursorSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const lastMeasuredWidthRef = useRef<number>(0);

  const minHeightPx = Math.max(minRows * 24, 75);

  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;

    const scrollParent = findScrollableAncestor(el);
    const savedScrollTop = scrollParent?.scrollTop ?? 0;

    el.style.height = 'auto';
    const nextHeight = Math.max(minHeightPx, el.scrollHeight);
    el.style.height = `${nextHeight}px`;

    if (scrollParent) {
      scrollParent.scrollTop = savedScrollTop;
    }
  }, [minHeightPx]);

  useIsomorphicLayoutEffect(() => {
    if (!isPreview) {
      syncTextareaHeight();
    }
  }, [value, isPreview, syncTextareaHeight]);

  useEffect(() => {
    if (isPreview) return;
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    lastMeasuredWidthRef.current = el.clientWidth;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextWidth = Math.round(entry.contentRect.width);
      if (nextWidth !== lastMeasuredWidthRef.current && nextWidth > 0) {
        lastMeasuredWidthRef.current = nextWidth;
        syncTextareaHeight();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isPreview, syncTextareaHeight]);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  const captureTextareaCursor = () => {
    const el = textareaRef.current;
    if (el) {
      cursorSelectionRef.current = {
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
  };

  const voice = useVoiceDictation({
    projectId,
    disabled: disabled || isPreview || !enableVoice,
    onTranscript: (dictated) => {
      const sel = cursorSelectionRef.current;
      cursorSelectionRef.current = null;
      const { nextValue, nextCursor } = mergeDictatedText(
        valueRef.current,
        dictated,
        sel?.start,
        sel?.end
      );
      onChange(nextValue);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
  });

  // Close table menu when clicking outside
  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (tableMenuRef.current && !tableMenuRef.current.contains(e.target as Node)) {
        setShowTableMenu(false);
      }
    }
    if (showTableMenu) {
      document.addEventListener('mousedown', onMouseDown);
      return () => document.removeEventListener('mousedown', onMouseDown);
    }
  }, [showTableMenu]);

  // Helper to parse table structure surrounding the cursor
  const getTableInfo = () => {
    const textarea = textareaRef.current;
    if (!textarea) return null;
    const cursor = textarea.selectionStart;
    const lines = value.split('\n');

    let charCount = 0;
    let cursorLine = 0;
    for (let i = 0; i < lines.length; i++) {
      const nextChar = charCount + lines[i].length + 1;
      if (cursor >= charCount && cursor <= nextChar) {
        cursorLine = i;
        break;
      }
      charCount = nextChar;
    }

    if (!lines[cursorLine] || !lines[cursorLine].includes('|')) {
      return null;
    }

    let startLine = cursorLine;
    while (startLine > 0 && lines[startLine - 1].includes('|')) {
      startLine--;
    }

    let endLine = cursorLine;
    while (endLine < lines.length - 1 && lines[endLine + 1].includes('|')) {
      endLine++;
    }

    if (endLine - startLine < 1) {
      return null;
    }

    let delimLineIndex = -1;
    for (let i = startLine; i <= endLine; i++) {
      if (lines[i].includes('---')) {
        delimLineIndex = i;
        break;
      }
    }

    if (delimLineIndex === -1) {
      return null;
    }

    let lineStartPos = 0;
    for (let i = 0; i < cursorLine; i++) {
      lineStartPos += lines[i].length + 1;
    }
    const offsetInLine = Math.max(0, cursor - lineStartPos);
    const textBefore = lines[cursorLine].slice(0, offsetInLine);
    const pipeCount = (textBefore.match(/\|/g) || []).length;
    const colIndex = Math.max(0, lines[cursorLine].trim().startsWith('|') ? pipeCount - 1 : pipeCount);

    return {
      lines,
      startLine,
      endLine,
      cursorLine,
      delimLineIndex,
      colIndex,
    };
  };

  const handleInsertTable = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const cursor = textarea.selectionStart;
    const prefix = value.slice(0, cursor);
    const suffix = value.slice(cursor);

    const needsLeadingNewline = prefix.length > 0 && !prefix.endsWith('\n\n');
    const lead = needsLeadingNewline ? (prefix.endsWith('\n') ? '\n' : '\n\n') : '';
    const trail = suffix.startsWith('\n') ? '' : '\n';

    const tableTemplate = `${lead}| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| Item 1 | Item 2 | Item 3 |\n| Item 4 | Item 5 | Item 6 |${trail}`;

    const newText = prefix + tableTemplate + suffix;
    onChange(newText);
    setShowTableMenu(false);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        const pos = (prefix + tableTemplate).length;
        textareaRef.current.setSelectionRange(pos, pos);
      }
    });
  };

  const handleAddRow = () => {
    const info = getTableInfo();
    if (!info) {
      handleInsertTable();
      return;
    }

    const { lines, cursorLine, delimLineIndex, endLine } = info;
    const delim = lines[delimLineIndex];
    let rawDelim = delim.trim();
    if (rawDelim.startsWith('|')) rawDelim = rawDelim.slice(1);
    if (rawDelim.endsWith('|')) rawDelim = rawDelim.slice(0, -1);
    const colCount = Math.max(1, rawDelim.split('|').length);

    const newRowCells = Array(colCount).fill('Cell');
    const newRow = `| ${newRowCells.join(' | ')} |`;

    const insertIndex = cursorLine > delimLineIndex ? cursorLine + 1 : endLine + 1;
    lines.splice(insertIndex, 0, newRow);

    const newText = lines.join('\n');
    onChange(newText);
    setShowTableMenu(false);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        let pos = 0;
        for (let i = 0; i <= insertIndex; i++) {
          pos += lines[i].length + 1;
        }
        textareaRef.current.setSelectionRange(pos - 1, pos - 1);
      }
    });
  };

  const handleDeleteRow = () => {
    const info = getTableInfo();
    if (!info) return;

    const { lines, cursorLine, startLine, delimLineIndex } = info;
    // Don't delete header or delimiter line
    if (cursorLine === startLine || cursorLine === delimLineIndex) {
      return;
    }

    lines.splice(cursorLine, 1);
    const newText = lines.join('\n');
    onChange(newText);
    setShowTableMenu(false);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
      }
    });
  };

  const handleAddColumn = () => {
    const info = getTableInfo();
    if (!info) {
      handleInsertTable();
      return;
    }

    const { lines, startLine, endLine, delimLineIndex } = info;
    for (let i = startLine; i <= endLine; i++) {
      const line = lines[i].trim();
      if (i === startLine) {
        lines[i] = line.endsWith('|')
          ? `${line.slice(0, -1)} | New Col |`
          : `${line} | New Col |`;
      } else if (i === delimLineIndex) {
        lines[i] = line.endsWith('|')
          ? `${line.slice(0, -1)} | --- |`
          : `${line} | --- |`;
      } else {
        lines[i] = line.endsWith('|')
          ? `${line.slice(0, -1)} | Cell |`
          : `${line} | Cell |`;
      }
    }

    const newText = lines.join('\n');
    onChange(newText);
    setShowTableMenu(false);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
      }
    });
  };

  const handleDeleteColumn = () => {
    const info = getTableInfo();
    if (!info) return;

    const { lines, startLine, endLine, colIndex } = info;

    for (let i = startLine; i <= endLine; i++) {
      let raw = lines[i].trim();
      if (raw.startsWith('|')) raw = raw.slice(1);
      if (raw.endsWith('|')) raw = raw.slice(0, -1);
      const cells = raw.split('|');

      if (cells.length > 1) {
        const targetIndex = Math.min(colIndex, cells.length - 1);
        cells.splice(targetIndex, 1);
        lines[i] = `| ${cells.map((c) => c.trim()).join(' | ')} |`;
      }
    }

    const newText = lines.join('\n');
    onChange(newText);
    setShowTableMenu(false);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
      }
    });
  };

  // Helper to wrap or insert text around current selection
  const wrapSelection = (prefix: string, suffix: string, defaultText: string) => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = value.slice(start, end);

    let newText: string;
    let newStart: number;
    let newEnd: number;

    if (selected) {
      // If already wrapped, unwrap it
      if (selected.startsWith(prefix) && selected.endsWith(suffix) && selected.length >= prefix.length + suffix.length) {
        const unwrapped = selected.slice(prefix.length, selected.length - suffix.length);
        newText = value.slice(0, start) + unwrapped + value.slice(end);
        newStart = start;
        newEnd = start + unwrapped.length;
      } else {
        newText = value.slice(0, start) + prefix + selected + suffix + value.slice(end);
        newStart = start + prefix.length;
        newEnd = end + prefix.length;
      }
    } else {
      // Insert default sample text and select it
      newText = value.slice(0, start) + prefix + defaultText + suffix + value.slice(end);
      newStart = start + prefix.length;
      newEnd = start + prefix.length + defaultText.length;
    }

    onChange(newText);

    // Restore selection in next frame
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(newStart, newEnd);
      }
    });
  };

  // Helper to toggle bullet or ordered list prefixes on selected lines
  const toggleList = (type: 'ul' | 'ol') => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;

    // Find the boundaries of the full lines encompassing the selection
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = value.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = value.length;

    const selectedLinesText = value.slice(lineStart, lineEnd);
    const lines = selectedLinesText.split('\n');

    // Check if all lines already match this list type
    const isUl = lines.every((line) => /^\s*[-*•]\s+/.test(line));
    const isOl = lines.every((line) => /^\s*\d+[\.\)]\s+/.test(line));

    let modifiedLines: string[];

    if ((type === 'ul' && isUl) || (type === 'ol' && isOl)) {
      // Remove prefixes
      modifiedLines = lines.map((line) =>
        line.replace(/^\s*([-*•]|\d+[\.\)])\s+/, '')
      );
    } else {
      // Add prefixes
      modifiedLines = lines.map((line, idx) => {
        const clean = line.replace(/^\s*([-*•]|\d+[\.\)])\s+/, '');
        if (type === 'ul') {
          return `- ${clean}`;
        } else {
          return `${idx + 1}. ${clean}`;
        }
      });
    }

    const replacement = modifiedLines.join('\n');
    const newText = value.slice(0, lineStart) + replacement + value.slice(lineEnd);

    onChange(newText);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(lineStart, lineStart + replacement.length);
      }
    });
  };

  // Keyboard shortcut handler
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const isMeta = e.metaKey || e.ctrlKey;

    if (isMeta && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      wrapSelection('**', '**', 'bold text');
      return;
    }

    if (isMeta && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      wrapSelection('*', '*', 'italic text');
      return;
    }

    if (isMeta && e.key.toLowerCase() === 'u') {
      e.preventDefault();
      wrapSelection('<u>', '</u>', 'underlined text');
      return;
    }

    // Auto-continue list on Enter
    if (e.key === 'Enter' && !e.shiftKey) {
      const textarea = textareaRef.current;
      if (!textarea) return;

      const cursor = textarea.selectionStart;
      const lineStart = value.lastIndexOf('\n', cursor - 1) + 1;
      const currentLine = value.slice(lineStart, cursor);

      // Check if current line is an empty bullet item -> exit list
      if (/^\s*[-*•]\s*$/.test(currentLine)) {
        e.preventDefault();
        const newText = value.slice(0, lineStart) + value.slice(cursor);
        onChange(newText);
        requestAnimationFrame(() => {
          if (textareaRef.current) {
            textareaRef.current.setSelectionRange(lineStart, lineStart);
          }
        });
        return;
      }

      // Check if current line is an empty ordered item -> exit list
      if (/^\s*\d+[\.\)]\s*$/.test(currentLine)) {
        e.preventDefault();
        const newText = value.slice(0, lineStart) + value.slice(cursor);
        onChange(newText);
        requestAnimationFrame(() => {
          if (textareaRef.current) {
            textareaRef.current.setSelectionRange(lineStart, lineStart);
          }
        });
        return;
      }

      // Check if current line is a bullet item with content
      const ulMatch = currentLine.match(/^(\s*)[-*•]\s+(.*)$/);
      if (ulMatch) {
        e.preventDefault();
        const indent = ulMatch[1];
        const insertion = `\n${indent}- `;
        const newText = value.slice(0, cursor) + insertion + value.slice(cursor);
        onChange(newText);
        requestAnimationFrame(() => {
          if (textareaRef.current) {
            const nextPos = cursor + insertion.length;
            textareaRef.current.setSelectionRange(nextPos, nextPos);
          }
        });
        return;
      }

      // Check if current line is an ordered item with content
      const olMatch = currentLine.match(/^(\s*)(\d+)[\.\)]\s+(.*)$/);
      if (olMatch) {
        e.preventDefault();
        const indent = olMatch[1];
        const nextNum = parseInt(olMatch[2], 10) + 1;
        const insertion = `\n${indent}${nextNum}. `;
        const newText = value.slice(0, cursor) + insertion + value.slice(cursor);
        onChange(newText);
        requestAnimationFrame(() => {
          if (textareaRef.current) {
            const nextPos = cursor + insertion.length;
            textareaRef.current.setSelectionRange(nextPos, nextPos);
          }
        });
        return;
      }
    }
  };

  return (
    <div
      className={`outline-trace-box relative rounded-[2px] border border-hairline bg-paper focus-within:shadow-[0_0_22px_-4px_var(--glow-outer)] transition-shadow ${className}`}
    >
      <BorderTrace />
      {/* Menu / Toolbar */}
      <div className="flex flex-wrap items-center justify-between border-b border-hairline bg-surface px-2 py-1.5 gap-1.5 select-none rounded-t-[2px]">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            title="Bold (Ctrl+B / Cmd+B)"
            disabled={disabled || isPreview}
            onClick={() => wrapSelection('**', '**', 'bold text')}
            className="p-1.5 rounded-[2px] hover:bg-glow-surface text-slate hover:text-ink disabled:opacity-40 transition-colors"
          >
            <Bold size={14} />
          </button>
          <button
            type="button"
            title="Italic (Ctrl+I / Cmd+I)"
            disabled={disabled || isPreview}
            onClick={() => wrapSelection('*', '*', 'italic text')}
            className="p-1.5 rounded-[2px] hover:bg-glow-surface text-slate hover:text-ink disabled:opacity-40 transition-colors"
          >
            <Italic size={14} />
          </button>
          <button
            type="button"
            title="Underline (Ctrl+U / Cmd+U)"
            disabled={disabled || isPreview}
            onClick={() => wrapSelection('<u>', '</u>', 'underlined text')}
            className="p-1.5 rounded-[2px] hover:bg-glow-surface text-slate hover:text-ink disabled:opacity-40 transition-colors"
          >
            <Underline size={14} />
          </button>

          <div className="w-[1px] h-4 bg-hairline mx-1" />

          <button
            type="button"
            title="Bullet List"
            disabled={disabled || isPreview}
            onClick={() => toggleList('ul')}
            className="p-1.5 rounded-[2px] hover:bg-glow-surface text-slate hover:text-ink disabled:opacity-40 transition-colors"
          >
            <List size={14} />
          </button>
          <button
            type="button"
            title="Numbered List"
            disabled={disabled || isPreview}
            onClick={() => toggleList('ol')}
            className="p-1.5 rounded-[2px] hover:bg-glow-surface text-slate hover:text-ink disabled:opacity-40 transition-colors"
          >
            <ListOrdered size={14} />
          </button>

          <div className="w-[1px] h-4 bg-hairline mx-1" />

          {/* Table menu dropdown */}
          <div className="relative inline-block" ref={tableMenuRef}>
            <button
              type="button"
              title="Table tools (Insert, Add/Delete Row or Column)"
              disabled={disabled || isPreview}
              onClick={() => setShowTableMenu(!showTableMenu)}
              className={`p-1.5 rounded-[2px] transition-colors flex items-center gap-1 ${
                showTableMenu
                  ? 'bg-signal-dim text-signal font-medium'
                  : 'text-slate hover:text-ink hover:bg-glow-surface disabled:opacity-40'
              }`}
            >
              <Table size={14} />
              <ChevronDown size={10} className="text-slate" />
            </button>

            {showTableMenu && (
              <div className="absolute left-0 top-full mt-1.5 w-52 py-1.5 bg-surface border border-hairline rounded-[2px] shadow-xl z-30 font-display text-xs">
                <button
                  type="button"
                  onClick={handleInsertTable}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-glow-surface text-ink transition-colors"
                >
                  <Table size={13} className="text-signal" />
                  <span>Insert Table (3×3)</span>
                </button>
                <div className="h-[1px] bg-hairline my-1" />
                <button
                  type="button"
                  onClick={handleAddRow}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-glow-surface text-ink transition-colors"
                >
                  <Plus size={13} className="text-status-published" />
                  <span>Add Row Below</span>
                </button>
                <button
                  type="button"
                  onClick={handleDeleteRow}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-glow-surface text-slate hover:text-status-danger transition-colors"
                >
                  <Minus size={13} className="text-status-danger" />
                  <span>Delete Current Row</span>
                </button>
                <div className="h-[1px] bg-hairline my-1" />
                <button
                  type="button"
                  onClick={handleAddColumn}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-glow-surface text-ink transition-colors"
                >
                  <Plus size={13} className="text-status-published" />
                  <span>Add Column Right</span>
                </button>
                <button
                  type="button"
                  onClick={handleDeleteColumn}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-glow-surface text-slate hover:text-status-danger transition-colors"
                >
                  <Trash2 size={13} className="text-status-danger" />
                  <span>Delete Current Column</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Voice Dictation + Write / Preview Tab */}
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          {enableVoice && (
            <VoiceMicButton
              size="xs"
              status={voice.status}
              isStarting={voice.isStarting}
              disabled={disabled || isPreview}
              onStart={() => void voice.startRecording()}
              onFinish={voice.finishRecording}
            />
          )}
          <button
            type="button"
            disabled={voice.isRecording || voice.isTranscribing}
            onClick={() => setIsPreview(!isPreview)}
            title={
              voice.isRecording || voice.isTranscribing
                ? 'Finish or discard voice dictation before previewing'
                : isPreview
                  ? 'Back to Editor'
                  : 'Preview formatted result'
            }
            className={`flex items-center gap-1.5 font-display text-xs px-2 py-1 rounded-[2px] transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
              isPreview
                ? 'bg-signal-dim text-signal font-medium'
                : 'text-slate hover:text-ink hover:bg-glow-surface'
            }`}
          >
            {isPreview ? (
              <>
                <Edit3 size={12} />
                Edit
              </>
            ) : (
              <>
                <Eye size={12} />
                Preview
              </>
            )}
          </button>
        </div>
      </div>

      {/* Live voice dictation bar (waveform, timer, draft preview, Discard/Done) */}
      {enableVoice && (voice.status !== 'idle' || voice.error) && (
        <div className="px-2.5 pt-2.5 bg-paper">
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
            onAfterCancel={() => textareaRef.current?.focus()}
            compact
          />
        </div>
      )}

      {/* Editor Content */}
      {isPreview ? (
        <div
          className="p-3 min-h-[90px] overflow-y-auto text-sm bg-paper"
          style={{ minHeight: `${Math.max(minRows * 24, 80)}px` }}
        >
          {value.trim() ? (
            <FormattedText content={value} />
          ) : (
            <span className="font-serif text-slate italic text-xs">Nothing to preview</span>
          )}
        </div>
      ) : (
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            captureTextareaCursor();
          }}
          onSelect={captureTextareaCursor}
          onKeyUp={captureTextareaCursor}
          onMouseUp={captureTextareaCursor}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          rows={minRows}
          className="w-full bg-transparent! p-3 text-sm font-serif text-ink placeholder:text-slate border-0! focus:outline-none focus:ring-0! focus:shadow-none! resize-none overflow-hidden"
          style={{ minHeight: `${minHeightPx}px` }}
        />
      )}
    </div>
  );
}
