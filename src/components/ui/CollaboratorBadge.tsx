interface CollaboratorBadgeProps {
  name: string;
  email?: string;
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
}: CollaboratorBadgeProps) {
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
