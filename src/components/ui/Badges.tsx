type ProjectStatus =
  | 'Ongoing'
  | 'Submitted'
  | 'Accepted'
  | 'Rejected'
  | 'Revision'
  | 'Published';

type TargetVenue = 'A* Conference' | 'International Conference' | 'Journal';

const statusClassMap: Record<ProjectStatus, string> = {
  Ongoing: 'badge-ongoing',
  Submitted: 'badge-submitted',
  Accepted: 'badge-accepted',
  Rejected: 'badge-rejected',
  Revision: 'badge-revision',
  Published: 'badge-published',
};

interface StatusBadgeProps {
  status: ProjectStatus;
  className?: string;
}

export function StatusBadge({ status, className = '' }: StatusBadgeProps) {
  return (
    <span className={`badge ${statusClassMap[status]} ${className}`}>
      {status}
    </span>
  );
}

interface VenueBadgeProps {
  venue: TargetVenue | string;
  tier?: string | null;
  className?: string;
}

export function VenueBadge({ venue, tier, className = '' }: VenueBadgeProps) {
  let displayVenue = venue;
  if (venue === 'Journal') displayVenue = 'International Journals';
  else if (venue === 'International Conference') displayVenue = 'International Conferences';
  else if (venue === 'A* Conference') displayVenue = 'A* Conferences';

  const label = tier ? `${displayVenue} (${tier})` : displayVenue;
  return <span className={`badge badge-venue ${className}`}>{label}</span>;
}
