'use client';

import React, { useRef, useState } from 'react';
import { Bold, Italic, Underline, List, ListOrdered, Eye, Edit3 } from 'lucide-react';
import { FormattedText } from './FormattedText';

interface RichTextareaProps {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  minRows?: number;
  className?: string;
  disabled?: boolean;
}

export function RichTextarea({
  value,
  onChange,
  placeholder = 'Add a description…',
  minRows = 3,
  className = '',
  disabled = false,
}: RichTextareaProps) {
  const [isPreview, setIsPreview] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
      className={`rounded-[var(--radius)] border border-border bg-bg-secondary focus-within:border-accent focus-within:ring-1 focus-within:ring-accent transition-all overflow-hidden ${className}`}
    >
      {/* Menu / Toolbar */}
      <div className="flex items-center justify-between border-b border-border bg-bg-elevated/40 px-2 py-1.5 gap-1 select-none">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            title="Bold (Ctrl+B / Cmd+B)"
            disabled={disabled || isPreview}
            onClick={() => wrapSelection('**', '**', 'bold text')}
            className="p-1.5 rounded hover:bg-bg-elevated text-text-secondary hover:text-text-primary disabled:opacity-40 transition-colors"
          >
            <Bold size={14} />
          </button>
          <button
            type="button"
            title="Italic (Ctrl+I / Cmd+I)"
            disabled={disabled || isPreview}
            onClick={() => wrapSelection('*', '*', 'italic text')}
            className="p-1.5 rounded hover:bg-bg-elevated text-text-secondary hover:text-text-primary disabled:opacity-40 transition-colors"
          >
            <Italic size={14} />
          </button>
          <button
            type="button"
            title="Underline (Ctrl+U / Cmd+U)"
            disabled={disabled || isPreview}
            onClick={() => wrapSelection('<u>', '</u>', 'underlined text')}
            className="p-1.5 rounded hover:bg-bg-elevated text-text-secondary hover:text-text-primary disabled:opacity-40 transition-colors"
          >
            <Underline size={14} />
          </button>

          <div className="w-[1px] h-4 bg-border mx-1" />

          <button
            type="button"
            title="Bullet List"
            disabled={disabled || isPreview}
            onClick={() => toggleList('ul')}
            className="p-1.5 rounded hover:bg-bg-elevated text-text-secondary hover:text-text-primary disabled:opacity-40 transition-colors"
          >
            <List size={14} />
          </button>
          <button
            type="button"
            title="Numbered List"
            disabled={disabled || isPreview}
            onClick={() => toggleList('ol')}
            className="p-1.5 rounded hover:bg-bg-elevated text-text-secondary hover:text-text-primary disabled:opacity-40 transition-colors"
          >
            <ListOrdered size={14} />
          </button>
        </div>

        {/* Write / Preview Tab */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setIsPreview(!isPreview)}
            title={isPreview ? 'Back to Editor' : 'Preview formatted result'}
            className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded transition-colors ${
              isPreview
                ? 'bg-accent/20 text-accent font-medium'
                : 'text-text-secondary hover:text-text-primary hover:bg-bg-elevated'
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

      {/* Editor Content */}
      {isPreview ? (
        <div
          className="p-3 min-h-[90px] overflow-y-auto text-sm bg-bg-secondary/40"
          style={{ minHeight: `${Math.max(minRows * 24, 80)}px` }}
        >
          {value.trim() ? (
            <FormattedText content={value} />
          ) : (
            <span className="text-text-muted italic text-xs">Nothing to preview</span>
          )}
        </div>
      ) : (
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          rows={minRows}
          className="w-full bg-transparent p-3 text-sm text-text-primary placeholder:text-text-muted border-0 focus:outline-none focus:ring-0 resize-y"
          style={{ minHeight: `${Math.max(minRows * 24, 75)}px` }}
        />
      )}
    </div>
  );
}
