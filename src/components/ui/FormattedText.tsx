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
  type: 'p' | 'ul' | 'ol';
  lines?: string[];
  items?: string[];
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

        // Collect consecutive non-list lines within this section
        const pLines: string[] = [line];
        while (
          i + 1 < lines.length &&
          !lines[i + 1].match(/^\s*[-*•]\s+/) &&
          !lines[i + 1].match(/^\s*\d+[\.\)]\s+/)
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
