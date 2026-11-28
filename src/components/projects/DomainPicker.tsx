'use client';

import { useId, useMemo, useState } from 'react';
import { Check, Layers, Search, X } from 'lucide-react';
import {
  MAX_PROJECT_DOMAINS,
  RESEARCH_DOMAIN_GROUPS,
  normalizeProjectDomains,
  type ResearchDomain,
} from '@/lib/domains';

export interface DomainPickerProps {
  value: ResearchDomain[];
  onChange: (next: ResearchDomain[]) => void;
  disabled?: boolean;
}

export function DomainPicker({
  value,
  onChange,
  disabled = false,
}: DomainPickerProps) {
  const [query, setQuery] = useState('');
  const searchId = useId();

  const selectedDomains = useMemo(() => normalizeProjectDomains(value), [value]);
  const selectedSet = useMemo(
    () => new Set<ResearchDomain>(selectedDomains),
    [selectedDomains]
  );
  const atLimit = selectedDomains.length >= MAX_PROJECT_DOMAINS;

  const filteredGroups = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return RESEARCH_DOMAIN_GROUPS;
    return RESEARCH_DOMAIN_GROUPS.map((group) => ({
      ...group,
      domains: group.domains.filter((domain) =>
        domain.toLowerCase().includes(trimmed)
      ),
    })).filter((group) => group.domains.length > 0);
  }, [query]);

  const matchingDomains = useMemo(
    () => filteredGroups.flatMap((group) => group.domains),
    [filteredGroups]
  );

  function toggleDomain(domain: ResearchDomain) {
    if (disabled) return;
    if (selectedSet.has(domain)) {
      onChange(
        normalizeProjectDomains(selectedDomains.filter((item) => item !== domain))
      );
      return;
    }
    if (atLimit) return;
    onChange(normalizeProjectDomains([...selectedDomains, domain]));
  }

  function handleClearAll() {
    if (disabled || selectedDomains.length === 0) return;
    onChange([]);
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (matchingDomains.length === 1) {
        const onlyMatch = matchingDomains[0];
        if (selectedSet.has(onlyMatch) || !atLimit) {
          toggleDomain(onlyMatch);
          setQuery('');
        }
      }
      return;
    }
    if (e.key === 'Escape' && query.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setQuery('');
    }
  }

  return (
    <div className="space-y-2.5">
      {/* Header row */}
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={searchId}
          className="inline-flex items-center gap-1.5 font-display text-xs font-medium text-slate"
        >
          <Layers size={13} className="text-signal shrink-0" aria-hidden="true" />
          <span>Research domains (optional)</span>
        </label>

        <div className="flex items-center gap-2.5">
          <span
            className={`font-display tabular-nums text-[11px] font-medium ${
              selectedDomains.length > 0 ? 'text-signal' : 'text-slate'
            }`}
          >
            {selectedDomains.length} / {MAX_PROJECT_DOMAINS}
          </span>
          {selectedDomains.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              disabled={disabled}
              className="font-display text-[11px] font-medium text-slate hover:text-ink underline-offset-2 hover:underline transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Selected chips row */}
      {selectedDomains.length > 0 && (
        <div
          aria-label="Selected research domains"
          className="flex flex-wrap gap-1.5"
        >
          {selectedDomains.map((domain) => (
            <span
              key={domain}
              className="bg-signal-dim/60 border border-signal/40 text-signal font-display text-[11px] font-medium px-2 py-0.5 rounded-[2px] inline-flex items-center gap-1"
            >
              <span>{domain}</span>
              <button
                type="button"
                onClick={() => toggleDomain(domain)}
                disabled={disabled}
                aria-label={`Remove ${domain}`}
                className="inline-flex items-center justify-center rounded-[2px] p-0.5 text-signal/80 hover:text-signal hover:bg-signal/15 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Accessible limit notice */}
      {atLimit && (
        <p
          role="status"
          aria-live="polite"
          className="font-display text-[11px] text-slate"
        >
          Maximum {MAX_PROJECT_DOMAINS} domains selected — remove one to choose another.
        </p>
      )}

      {/* Quick search box */}
      <div className="relative">
        <Search
          size={13}
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate"
        />
        <input
          id={searchId}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          disabled={disabled}
          placeholder="Search domains (e.g. Medical AI, QML, Time Series, RAG)…"
          className="w-full rounded-[2px] border border-hairline bg-paper !pl-8 !pr-8 !py-1.5 font-display !text-xs text-ink placeholder:text-slate/75 focus:outline-none focus:border-signal transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        />
        {query.length > 0 && (
          <button
            type="button"
            onClick={() => setQuery('')}
            disabled={disabled}
            aria-label="Clear domain search"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-[2px] text-slate hover:text-ink transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <X size={13} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Grouped domain chips container */}
      <div
        role="group"
        aria-label="Research domain catalog"
        className="max-h-52 overflow-y-auto rounded-[2px] border border-hairline bg-paper/70 p-2.5 space-y-3"
      >
        {filteredGroups.length === 0 ? (
          <p className="py-4 text-center font-serif text-xs text-slate">
            No matching domains
          </p>
        ) : (
          filteredGroups.map((group) => (
            <div key={group.label}>
              <div className="font-display text-[10px] font-semibold uppercase tracking-[0.06em] text-slate mb-1.5">
                {group.label}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {group.domains.map((domain) => {
                  const selected = selectedSet.has(domain);
                  const chipDisabled = disabled || (!selected && atLimit);
                  return (
                    <button
                      key={domain}
                      type="button"
                      aria-pressed={selected}
                      disabled={chipDisabled}
                      title={
                        !selected && atLimit
                          ? `Maximum of ${MAX_PROJECT_DOMAINS} domains reached`
                          : undefined
                      }
                      onClick={() => toggleDomain(domain)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-[2px] border font-display text-[11px] font-medium transition-colors ${
                        selected
                          ? 'bg-signal-solid text-white border-signal-solid cursor-pointer'
                          : chipDisabled
                            ? 'bg-surface text-slate border-hairline opacity-45 cursor-not-allowed'
                            : 'bg-surface text-slate border-hairline hover:text-ink hover:border-signal/50 cursor-pointer'
                      }`}
                    >
                      {selected && (
                        <Check size={11} className="shrink-0" aria-hidden="true" />
                      )}
                      <span>{domain}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
