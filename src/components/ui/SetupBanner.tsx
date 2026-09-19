'use client';

import { useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Copy, Check } from 'lucide-react';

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
    <div className="bg-accent/10 border-b border-accent/20 px-4 py-2 text-sm text-text-primary">
      <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-2 w-2 rounded-full bg-accent animate-pulse" />
          <p className="text-xs sm:text-sm font-medium">
            <span className="font-semibold text-accent">Preview Mode:</span> Viewing sample research data. Supabase is not configured yet in <code className="bg-bg-card px-1.5 py-0.5 rounded text-xs border border-border">.env.local</code>.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <button
            onClick={() => setExpanded(!expanded)}
            className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
          >
            {expanded ? 'Hide Setup Help' : 'How to connect Supabase'}
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="max-w-7xl mx-auto mt-3 pt-3 border-t border-accent/15 text-xs text-text-secondary">
          <p className="mb-2">
            To connect your live database and enable real user accounts, tasks, and notifications:
          </p>
          <ol className="list-decimal list-inside space-y-1 mb-3">
            <li>Open your Supabase project dashboard → Project Settings → API.</li>
            <li>Run the schema script located at <code className="bg-bg-card px-1 py-0.5 rounded border border-border">supabase-schema.sql</code> in your Supabase SQL Editor.</li>
            <li>Copy your Project URL and anon key into <code className="bg-bg-card px-1 py-0.5 rounded border border-border">.env.local</code>:</li>
          </ol>
          <div className="relative bg-bg-card rounded-md border border-border p-3 font-mono text-xs text-text-primary">
            <button
              onClick={copySnippet}
              className="absolute right-2 top-2 p-1 rounded hover:bg-border/50 text-text-muted hover:text-text-primary"
              title="Copy snippet"
            >
              {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
            </button>
            <pre className="overflow-x-auto whitespace-pre">{envSnippet}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
