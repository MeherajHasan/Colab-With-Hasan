import React from 'react';

interface FormattedTextProps {
  content: string | null | undefined;
  className?: string;
}

interface InlineNode {
  type: 'text' | 'bold' | 'italic' | 'underline' | 'strikethrough' | 'code' | 'br' | 'link';
  value?: string;
  url?: string;
  children?: InlineNode[];
}

interface Block {
  type: 'p' | 'ul' | 'ol' | 'table';
  lines?: string[];
  items?: string[];
  headers?: string[];
  alignments?: ('left' | 'center' | 'right')[];
  rows?: string[][];
}

export function FormattedText({ content, className = '' }: FormattedTextProps) {
  if (!content || !content.trim()) {
    return null;
  }

  const blocks = parseBlocks(content);

  return (
    <div className={`space-y-2.5 text-sm leading-relaxed text-text-secondary ${className}`}>
      {blocks.map((block, bIdx) => {
        if (block.type === 'ul') {
          return (
            <ul key={bIdx} className="list-disc pl-5 space-y-1 my-1.5 text-text-secondary">
              {block.items?.map((item, iIdx) => (
                <li key={iIdx} className="leading-relaxed">
                  {renderInlineNodes(parseInline(item))}
                </li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol key={bIdx} className="list-decimal pl-5 space-y-1 my-1.5 text-text-secondary">
              {block.items?.map((item, iIdx) => (
                <li key={iIdx} className="leading-relaxed">
                  {renderInlineNodes(parseInline(item))}
                </li>
              ))}
            </ol>
          );
        }

        if (block.type === 'table') {
          return (
            <div
              key={bIdx}
              className="my-3 overflow-x-auto rounded-[var(--radius)] border border-border bg-bg-secondary/40 shadow-sm"
            >
              <table className="w-full text-left text-xs sm:text-sm border-collapse">
                <thead className="bg-bg-elevated/80 text-text-primary border-b border-border">
                  <tr>
                    {block.headers?.map((h, hIdx) => {
                      const align = block.alignments?.[hIdx] || 'left';
                      return (
                        <th
                          key={hIdx}
                          className={`py-2 px-3 font-semibold border-r border-border/40 last:border-r-0 ${
                            align === 'center'
                              ? 'text-center'
                              : align === 'right'
                              ? 'text-right'
                              : 'text-left'
                          }`}
                        >
                          {renderInlineNodes(parseInline(h))}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/30">
                  {block.rows?.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className="hover:bg-bg-elevated/30 transition-colors odd:bg-transparent even:bg-bg-elevated/15"
                    >
                      {row.map((cell, cIdx) => {
                        const align = block.alignments?.[cIdx] || 'left';
                        return (
                          <td
                            key={cIdx}
                            className={`py-2 px-3 border-r border-border/40 last:border-r-0 text-text-secondary ${
                              align === 'center'
                                ? 'text-center'
                                : align === 'right'
                                ? 'text-right'
                                : 'text-left'
                            }`}
                          >
                            {renderInlineNodes(parseInline(cell))}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        // Paragraph
        return (
          <p key={bIdx} className="leading-relaxed">
            {block.lines?.map((line, lIdx) => (
              <React.Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInlineNodes(parseInline(line))}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function isTableDelimiter(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|')) inner = inner.slice(0, -1);
  const cells = inner.split('|');
  if (cells.length === 0) return false;
  return cells.every((cell) => /^\s*:?-{2,}:?\s*$/.test(cell));
}

function parseTableLine(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((c) => c.trim());
}

function parseAlignments(delimiterLine: string): ('left' | 'center' | 'right')[] {
  const cells = parseTableLine(delimiterLine);
  return cells.map((cell) => {
    const trimmed = cell.trim();
    const leftColon = trimmed.startsWith(':');
    const rightColon = trimmed.endsWith(':');
    if (leftColon && rightColon) return 'center';
    if (rightColon) return 'right';
    return 'left';
  });
}

function parseBlocks(rawText: string): Block[] {
  // Normalize line endings
  const text = rawText.replace(/\r\n/g, '\n');

  // Split by 2 or more newlines (double enter creates separate paragraphs)
  const sections = text.split(/\n{2,}/);
  const blocks: Block[] = [];

  for (const section of sections) {
    const lines = section.split('\n');
    let currentList: { type: 'ul' | 'ol'; items: string[] } | null = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Check if this line is the start of a markdown table
      if (
        line.includes('|') &&
        i + 1 < lines.length &&
        isTableDelimiter(lines[i + 1])
      ) {
        if (currentList) {
          blocks.push(currentList);
          currentList = null;
        }

        const headers = parseTableLine(line);
        const alignments = parseAlignments(lines[i + 1]);
        const rows: string[][] = [];

        i += 2; // Move past header and delimiter line
        while (i < lines.length && lines[i].includes('|') && !isTableDelimiter(lines[i])) {
          const rowCells = parseTableLine(lines[i]);
          // Normalize row length to match header column count
          while (rowCells.length < headers.length) {
            rowCells.push('');
          }
          rows.push(rowCells.slice(0, headers.length));
          i++;
        }
        i--; // Step back one line as loop will increment

        blocks.push({
          type: 'table',
          headers,
          alignments,
          rows,
        });
        continue;
      }

      const ulMatch = line.match(/^\s*[-*•]\s+(.*)$/);
      const olMatch = line.match(/^\s*(\d+)[\.\)]\s+(.*)$/);

      if (ulMatch) {
        if (!currentList || currentList.type !== 'ul') {
          if (currentList) blocks.push(currentList);
          currentList = { type: 'ul', items: [] };
        }
        currentList.items.push(ulMatch[1]);
      } else if (olMatch) {
        if (!currentList || currentList.type !== 'ol') {
          if (currentList) blocks.push(currentList);
          currentList = { type: 'ol', items: [] };
        }
        currentList.items.push(olMatch[2]);
      } else {
        if (currentList) {
          blocks.push(currentList);
          currentList = null;
        }

        // Collect consecutive non-list, non-table lines within this section
        const pLines: string[] = [line];
        while (
          i + 1 < lines.length &&
          !lines[i + 1].match(/^\s*[-*•]\s+/) &&
          !lines[i + 1].match(/^\s*\d+[\.\)]\s+/) &&
          !(
            lines[i + 1].includes('|') &&
            i + 2 < lines.length &&
            isTableDelimiter(lines[i + 2])
          )
        ) {
          i++;
          pLines.push(lines[i]);
        }
        blocks.push({ type: 'p', lines: pLines });
      }
    }

    if (currentList) {
      blocks.push(currentList);
    }
  }

  return blocks;
}

function parseInline(text: string): InlineNode[] {
  if (!text) return [];

  // Match:
  // 1: `code`
  // 2-3: **bold**
  // 4-5: __bold__
  // 6-7: <b>bold</b> or <strong>bold</strong>
  // 8-9: *italic*
  // 10-11: _italic_
  // 12-13: <i>italic</i> or <em>italic</em>
  // 14-15: <u>underline</u> or <ins>underline</ins>
  // 16-17: ~~strike~~ or <del>strike</del>
  // 18: <br> or <br/>
  // 19-21: [label](url)
  // 22: https?://...
  const tokenRegex =
    /(`[^`]+`)|(\*\*([^*]+)\*\*)|(__([^_]+)__)|(<(?:b|strong)>([\s\S]*?)<\/(?:b|strong)>)|(\*([^*]+)\*)|(_([^_]+)_)|(<(?:i|em)>([\s\S]*?)<\/(?:i|em)>)|(<(?:u|ins)>([\s\S]*?)<\/(?:u|ins)>)|(~~([^~]+)~~|<del>([\s\S]*?)<\/del>)|(<br\s*\/?>)|(\[(.*?)\]\((https?:\/\/[^\s)]+)\))|(https?:\/\/[^\s]+)/gi;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const nodes: InlineNode[] = [];

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }

    const full = match[0];
    if (full.startsWith('`') && full.endsWith('`')) {
      nodes.push({ type: 'code', value: full.slice(1, -1) });
    } else if (full.startsWith('**') && full.endsWith('**')) {
      nodes.push({ type: 'bold', children: parseInline(full.slice(2, -2)) });
    } else if (full.startsWith('__') && full.endsWith('__')) {
      nodes.push({ type: 'bold', children: parseInline(full.slice(2, -2)) });
    } else if (/^<(?:b|strong)>/i.test(full)) {
      const inner = full.replace(/^<(?:b|strong)>/i, '').replace(/<\/(?:b|strong)>$/i, '');
      nodes.push({ type: 'bold', children: parseInline(inner) });
    } else if (full.startsWith('*') && full.endsWith('*')) {
      nodes.push({ type: 'italic', children: parseInline(full.slice(1, -1)) });
    } else if (full.startsWith('_') && full.endsWith('_')) {
      nodes.push({ type: 'italic', children: parseInline(full.slice(1, -1)) });
    } else if (/^<(?:i|em)>/i.test(full)) {
      const inner = full.replace(/^<(?:i|em)>/i, '').replace(/<\/(?:i|em)>$/i, '');
      nodes.push({ type: 'italic', children: parseInline(inner) });
    } else if (/^<(?:u|ins)>/i.test(full)) {
      const inner = full.replace(/^<(?:u|ins)>/i, '').replace(/<\/(?:u|ins)>$/i, '');
      nodes.push({ type: 'underline', children: parseInline(inner) });
    } else if (full.startsWith('~~') && full.endsWith('~~')) {
      nodes.push({ type: 'strikethrough', children: parseInline(full.slice(2, -2)) });
    } else if (/^<del>/i.test(full)) {
      const inner = full.replace(/^<del>/i, '').replace(/<\/del>$/i, '');
      nodes.push({ type: 'strikethrough', children: parseInline(inner) });
    } else if (/^<br\s*\/?>/i.test(full)) {
      nodes.push({ type: 'br' });
    } else if (match[19] !== undefined && match[20] !== undefined) {
      nodes.push({ type: 'link', value: match[20], url: match[21] });
    } else if (full.startsWith('http://') || full.startsWith('https://')) {
      nodes.push({ type: 'link', value: full, url: full });
    } else {
      nodes.push({ type: 'text', value: full });
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push({ type: 'text', value: text.slice(lastIndex) });
  }

  return nodes;
}

function renderInlineNodes(nodes: InlineNode[]): React.ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'bold':
        return (
          <strong key={index} className="font-semibold text-text-primary">
            {node.children ? renderInlineNodes(node.children) : null}
          </strong>
        );
      case 'italic':
        return (
          <em key={index} className="italic text-text-primary">
            {node.children ? renderInlineNodes(node.children) : null}
          </em>
        );
      case 'underline':
        return (
          <span key={index} className="underline underline-offset-2 decoration-accent/60">
            {node.children ? renderInlineNodes(node.children) : null}
          </span>
        );
      case 'strikethrough':
        return (
          <del key={index} className="line-through text-text-muted">
            {node.children ? renderInlineNodes(node.children) : null}
          </del>
        );
      case 'code':
        return (
          <code
            key={index}
            className="px-1.5 py-0.5 rounded bg-bg-elevated font-mono text-xs border border-border text-accent mx-0.5"
          >
            {node.value}
          </code>
        );
      case 'br':
        return <br key={index} />;
      case 'link':
        return (
          <a
            key={index}
            href={node.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-2 hover:text-accent/80 transition-colors"
          >
            {node.value}
          </a>
        );
      case 'text':
      default:
        return <React.Fragment key={index}>{node.value}</React.Fragment>;
    }
  });
}
