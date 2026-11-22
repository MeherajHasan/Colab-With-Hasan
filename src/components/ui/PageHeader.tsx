import { ReactNode } from 'react';

export interface StatCardItem {
  label: string;
  value: string | number;
  hint?: string;
  accent?: 'default' | 'signal' | 'published' | 'active' | 'pending';
}

interface PageHeaderProps {
  sectionLabel: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  stats?: StatCardItem[];
  breadcrumb?: ReactNode;
}

const accentValueClass: Record<NonNullable<StatCardItem['accent']>, string> = {
  default: 'text-ink',
  signal: 'text-signal',
  published: 'text-status-published',
  active: 'text-status-active',
  pending: 'text-status-pending',
};

/**
 * Consistent scholarly editorial header for every internal portal page:
 * - Sentence-case section label with crisp signal square indicator
 * - Fluid Space Grotesk heading + Source Serif 4 description
 * - Optional action slot and flat-to-illuminated non-clickable summary stat cards
 */
export function PageHeader({
  sectionLabel,
  title,
  description,
  actions,
  stats,
  breadcrumb,
}: PageHeaderProps) {
  return (
    <header className="mb-8 pb-6 border-b border-hairline">
      {breadcrumb && <div className="mb-4">{breadcrumb}</div>}

      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-2 mb-2">
            <span
              aria-hidden="true"
              className="inline-block w-1.5 h-1.5 bg-signal shrink-0"
            />
            <span className="font-display text-xs font-medium text-slate">
              {sectionLabel}
            </span>
          </div>
          <h1 className="font-display font-semibold text-ink tracking-tight leading-[1.15] text-[clamp(1.6rem,2.6vw,2.25rem)]">
            {title}
          </h1>
          {description && (
            <p className="font-serif text-sm sm:text-[15px] text-slate mt-2 max-w-2xl leading-relaxed text-left sm:text-justify">
              {description}
            </p>
          )}
        </div>

        {actions && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {actions}
          </div>
        )}
      </div>

      {stats && stats.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-6">
          {stats.map((stat) => (
            <div
              key={stat.label}
              className="stat-card cursor-default rounded-[2px] border border-hairline bg-surface px-4 py-3.5"
            >
              <div className="font-display text-xs font-medium text-slate">
                {stat.label}
              </div>
              <div
                className={`font-display tabular-nums text-2xl font-semibold mt-1 leading-none ${
                  accentValueClass[stat.accent ?? 'default']
                }`}
              >
                {stat.value}
              </div>
              {stat.hint && (
                <div className="font-serif text-xs text-slate mt-1.5 truncate">
                  {stat.hint}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </header>
  );
}
