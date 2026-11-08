'use client';

import { useState } from 'react';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface AvatarProps {
  /** Person's name: used for the initials, the fallback color and the alt text */
  name: string;
  /** Profile picture URL; when missing (or it fails to load) the initials are shown */
  src?: string | null;
  size?: AvatarSize;
  className?: string;
  /** Tooltip; defaults to the name */
  title?: string;
}

const sizeClasses: Record<AvatarSize, string> = {
  xs: 'w-5 h-5 text-[9px]',
  sm: 'w-6 h-6 text-[10px]',
  md: 'w-8 h-8 text-xs',
  lg: 'w-10 h-10 text-sm',
  xl: 'w-20 h-20 text-2xl',
};

function getInitials(name: string): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return '?';
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

// Deterministic but varied color from a name (same formula as CollaboratorBadge)
function getAvatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 45%, 55%)`;
}

/** Round profile picture, or colored initials when there is no picture. */
export function Avatar({ name, src, size = 'md', className = '', title }: AvatarProps) {
  // Remember which URL failed so a new src gets a fresh try
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = !!src && src !== failedSrc;
  const base = `inline-flex shrink-0 items-center justify-center rounded-full overflow-hidden select-none ${sizeClasses[size]} ${className}`;

  if (showImage) {
    return (
      // Avatars come from Supabase storage; next/image would need remotePatterns config
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={name || 'Profile picture'}
        title={title ?? name}
        className={`${base} object-cover bg-bg-elevated`}
        onError={() => setFailedSrc(src)}
        referrerPolicy="no-referrer"
        loading="lazy"
        decoding="async"
      />
    );
  }

  return (
    <span
      className={`${base} font-medium text-white`}
      style={{ backgroundColor: getAvatarColor(name || '') }}
      title={title ?? name}
      role="img"
      aria-label={name || 'User'}
    >
      {getInitials(name)}
    </span>
  );
}
