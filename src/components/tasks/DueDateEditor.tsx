'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { editTask } from '@/app/actions/tasks';
import { DueDateBadge, dateInputClass } from './DueDateBadge';

interface DueDateEditorProps {
  taskId: string;
  dueDate: string | null | undefined;
  completed: boolean;
  canEdit: boolean;
  onChange?: (d: string | null) => void;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A typed date like "0002-11-12" is valid while the user is still typing the year. */
function isPlausible(value: string) {
  if (!DATE_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2100;
}

export function DueDateEditor({ taskId, dueDate, completed, canEdit, onChange }: DueDateEditorProps) {
  const initial = dueDate ?? null;
  // Last value confirmed by the server (or the prop), used to revert on failure
  const [saved, setSaved] = useState<string | null>(initial);
  // What the input shows (optimistic)
  const [draft, setDraft] = useState<string>(initial ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Follow the prop when it changes from outside (realtime update, another tab, …)
  const [prevProp, setPrevProp] = useState<string | null>(initial);
  if (prevProp !== initial) {
    setPrevProp(initial);
    setSaved(initial);
    setDraft(initial ?? '');
  }

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function commit(next: string | null) {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (next === saved) return;

    const previous = saved;
    setSaved(next);
    setDraft(next ?? '');
    setError(null);
    setSaving(true);
    onChange?.(next);

    const result = await editTask(taskId, { due_date: next });

    setSaving(false);
    if (result?.error) {
      setSaved(previous);
      setDraft(previous ?? '');
      onChange?.(previous);
      setError(result.error);
    }
  }

  function handleInput(value: string) {
    setDraft(value);
    setError(null);
    if (timer.current) clearTimeout(timer.current);
    // Pickers set a full date at once; typing produces partial dates, so wait a moment
    if (value === '' || isPlausible(value)) {
      timer.current = setTimeout(() => commit(value || null), 700);
    }
  }

  function handleBlur() {
    if (draft === '' || isPlausible(draft)) {
      commit(draft || null);
    } else {
      // Incomplete date typed: go back to the saved value
      setDraft(saved ?? '');
    }
  }

  const shownDate = isPlausible(draft) ? draft : saved;

  if (!canEdit) {
    return shownDate ? (
      <DueDateBadge dueDate={shownDate} completed={completed} />
    ) : (
      <span className="text-xs text-text-muted">No due date</span>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="date"
          aria-label="Due date"
          value={draft}
          onChange={(e) => handleInput(e.target.value)}
          onBlur={handleBlur}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleBlur();
            }
          }}
          className={dateInputClass}
        />
        {draft && (
          <button
            type="button"
            onClick={() => commit(null)}
            disabled={saving}
            className="btn btn-icon btn-ghost p-1 text-text-muted hover:text-danger"
            title="Remove due date"
            aria-label="Remove due date"
          >
            <X size={13} />
          </button>
        )}
        {saving ? (
          <Loader2 size={13} className="animate-spin text-text-muted" aria-label="Saving" />
        ) : (
          <DueDateBadge dueDate={shownDate} completed={completed} />
        )}
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
