'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Check } from 'lucide-react';

export function SetupBanner() {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const envSnippet = `# In .env.local:
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key`;

  const copySnippet = () => {
    navigator.clipboard.writeText(envSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="bg-signal-dim border-b border-signal/30 px-4 py-2 text-sm text-ink">
      <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-block h-1.5 w-1.5 bg-signal shrink-0" />
          <p className="font-display text-xs sm:text-[13px] font-medium">
            <span className="font-semibold text-signal">Preview mode:</span>{' '}
            Viewing sample research data. Supabase is not configured in{' '}
            <code className="bg-surface px-1.5 py-0.5 rounded-[2px] text-xs border border-hairline">
              .env.local
            </code>
            .
          </p>
        </div>
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="inline-flex items-center gap-1 font-display text-xs text-signal hover:underline font-medium self-start sm:self-auto"
        >
          {expanded ? 'Hide setup help' : 'How to connect Supabase'}
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {expanded && (
        <div className="max-w-7xl mx-auto mt-3 pt-3 border-t border-signal/20 text-xs text-slate font-serif">
          <p className="mb-2">
            To connect your live database and enable real user accounts, tasks, and notifications:
          </p>
          <ol className="list-decimal list-inside space-y-1 mb-3">
            <li>Open your Supabase project dashboard → Project Settings → API.</li>
            <li>
              Run the schema script at{' '}
              <code className="bg-surface px-1 py-0.5 rounded-[2px] border border-hairline font-mono text-ink">
                supabase-schema.sql
              </code>{' '}
              in your Supabase SQL Editor.
            </li>
            <li>
              Copy your Project URL and keys into{' '}
              <code className="bg-surface px-1 py-0.5 rounded-[2px] border border-hairline font-mono text-ink">
                .env.local
              </code>
              :
            </li>
          </ol>
          <div className="relative bg-surface rounded-[2px] border border-hairline p-3 font-mono text-xs text-ink">
            <button
              type="button"
              onClick={copySnippet}
              className="absolute right-2 top-2 p-1.5 rounded-[2px] hover:bg-glow-surface text-slate hover:text-ink border border-transparent hover:border-hairline transition-colors"
              title="Copy snippet"
            >
              {copied ? (
                <Check size={14} className="text-status-published" />
              ) : (
                <Copy size={14} />
              )}
            </button>
            <pre className="overflow-x-auto whitespace-pre">{envSnippet}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
