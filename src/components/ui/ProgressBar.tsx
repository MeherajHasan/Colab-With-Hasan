interface ProgressBarProps {
  value: number;
  max: number;
  className?: string;
  showLabel?: boolean;
}

export function ProgressBar({
  value,
  max,
  className = '',
  showLabel = false,
}: ProgressBarProps) {
  const percentage = max > 0 ? Math.round((value / max) * 100) : 0;

  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <div className="progress-track flex-1">
        <div
          className="progress-fill"
          style={{ width: `${percentage}%` }}
          role="progressbar"
          aria-valuenow={value}
          aria-valuemin={0}
          aria-valuemax={max}
          aria-label={`${value} of ${max} completed`}
        />
      </div>
      {showLabel && (
        <span className="font-display tabular-nums text-xs text-slate whitespace-nowrap">
          {value}/{max}
        </span>
      )}
    </div>
  );
}
