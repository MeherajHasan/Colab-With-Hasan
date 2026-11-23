'use client';

import Image from 'next/image';

export type LumiAvatarSize = 'xs' | 'sm' | 'md' | 'lg';

const SIZE_MAP: Record<LumiAvatarSize, { px: number; cls: string }> = {
  xs: { px: 20, cls: 'w-5 h-5' },
  sm: { px: 28, cls: 'w-7 h-7' },
  md: { px: 36, cls: 'w-9 h-9' },
  lg: { px: 48, cls: 'w-12 h-12' },
};

export function LumiAvatar({
  size = 'sm',
  showPulse = false,
  className = '',
}: {
  size?: LumiAvatarSize;
  showPulse?: boolean;
  className?: string;
}) {
  const { px, cls } = SIZE_MAP[size];

  return (
    <span
      className={`relative inline-flex shrink-0 rounded-full overflow-hidden ring-1 ring-signal/50 bg-[#0B1220] shadow-[0_0_12px_rgba(56,189,248,0.22)] ${cls} ${className}`}
    >
      <Image
        src="/images/lumi-avatar.png"
        alt="Lumi AI Research Companion"
        width={px}
        height={px}
        className="w-full h-full object-cover"
        priority={size === 'lg'}
      />
      {showPulse && (
        <span
          aria-hidden="true"
          className="absolute bottom-0 right-0 w-2 h-2 rounded-full bg-signal ring-2 ring-paper animate-pulse"
        />
      )}
    </span>
  );
}
