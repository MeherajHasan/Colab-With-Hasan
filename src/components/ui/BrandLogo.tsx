import { useId } from 'react';

interface BrandLogoProps {
  /** Compact icon-only mark vs horizontal extended lockup */
  variant?: 'horizontal' | 'mark';
  /** Pixel size of the square M▪ emblem */
  size?: number;
  className?: string;
}

/**
 * Architectural M▪ monogram + horizontal extended wordmark matching src/app/icon.svg.
 * Works cleanly in both Deep Midnight Navy dark mode and Glacial Mist-Blue light mode.
 */
export function BrandLogo({
  variant = 'horizontal',
  size = 34,
  className = '',
}: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const bgId = `brandBg-${uid}`;
  const lampId = `brandLamp-${uid}`;
  const borderId = `brandBorder-${uid}`;
  const letterId = `brandLetter-${uid}`;

  return (
    <div className={`inline-flex items-center gap-3 select-none ${className}`}>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 64 64"
        width={size}
        height={size}
        fill="none"
        aria-hidden="true"
        className="shrink-0 drop-shadow-[0_4px_12px_rgba(56,189,248,0.18)]"
      >
        <defs>
          <linearGradient id={bgId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#13233E" />
            <stop offset="55%" stopColor="#0B1426" />
            <stop offset="100%" stopColor="#060C18" />
          </linearGradient>
          <radialGradient id={lampId} cx="50%" cy="6%" r="58%">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.36" />
            <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={borderId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.78" />
            <stop offset="50%" stopColor="#38BDF8" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#7DD3FC" stopOpacity="0.58" />
          </linearGradient>
          <linearGradient id={letterId} x1="14" y1="16" x2="48" y2="48" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F8FCFF" />
            <stop offset="100%" stopColor="#D2E8F9" />
          </linearGradient>
        </defs>

        <rect
          x="2"
          y="2"
          width="60"
          height="60"
          rx="14"
          fill={`url(#${bgId})`}
          stroke={`url(#${borderId})`}
          strokeWidth="2"
        />
        <rect x="2" y="2" width="60" height="60" rx="14" fill={`url(#${lampId})`} />
        <rect x="19" y="3" width="26" height="2.2" rx="1.1" fill="#38BDF8" opacity="0.9" />
        <path
          d="M14.5 46V19.5C14.5 18.4 15.4 17.5 16.5 17.5H20.3C21.1 17.5 21.8 17.9 22.1 18.7L30.5 35.8L38.9 18.7C39.2 17.9 39.9 17.5 40.7 17.5H44.5C45.6 17.5 46.5 18.4 46.5 19.5V36.8H40.5V27.6L32.8 42.6C32.4 43.4 31.6 43.8 30.8 43.8H30.2C29.4 43.8 28.6 43.4 28.2 42.6L20.5 27.6V46H14.5Z"
          fill={`url(#${letterId})`}
        />
        <rect x="41.5" y="40.5" width="9" height="9" rx="2" fill="#38BDF8" />
      </svg>

      {variant === 'horizontal' && (
        <>
          <span aria-hidden="true" className="h-5 w-px bg-hairline shrink-0" />
          <div className="flex flex-col leading-none">
            <span className="font-display text-sm sm:text-[15px] font-semibold tracking-tight text-ink inline-flex items-center gap-1.5">
              <span>Collaborator Portal</span>
            </span>
            <span className="font-display text-[10px] uppercase tracking-[0.14em] text-slate mt-1">
              Research Workspace
            </span>
          </div>
        </>
      )}
    </div>
  );
}
