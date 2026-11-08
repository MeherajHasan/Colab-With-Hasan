import { Avatar } from './Avatar';

interface CollaboratorBadgeProps {
  name: string;
  email?: string;
  /** Profile picture URL; when set, the picture is shown instead of the initials */
  src?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

function getInitials(name: string): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

// Generate a deterministic but varied color from a name
function getAvatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 45%, 55%)`;
}

const sizeClasses = {
  sm: 'w-6 h-6 text-[10px]',
  md: 'w-8 h-8 text-xs',
  lg: 'w-10 h-10 text-sm',
};

export function CollaboratorBadge({
  name,
  email,
  size = 'md',
  className = '',
  src,
}: CollaboratorBadgeProps) {
  // Profile picture (falls back to the same initials circle if it fails to load)
  if (src) {
    return (
      <Avatar
        name={name}
        src={src}
        size={size}
        className={className}
        title={email ? `${name} (${email})` : name}
      />
    );
  }

  const initials = getInitials(name);
  const bgColor = getAvatarColor(name || email || '');

  return (
    <div
      className={`inline-flex items-center justify-center rounded-full font-medium text-white select-none ${sizeClasses[size]} ${className}`}
      style={{ backgroundColor: bgColor }}
      title={email ? `${name} (${email})` : name}
      aria-label={name}
    >
      {initials}
    </div>
  );
}
