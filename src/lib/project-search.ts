import { normalizeProjectDomains } from '@/lib/domains';
import { stripMarkdownToPlainText } from '@/lib/text';
import type { ProjectStatus, TargetVenue } from '@/lib/types';

export type ProjectSearchField =
  | 'title'
  | 'venue'
  | 'domain'
  | 'collaborator'
  | 'description'
  | 'status';

export interface SearchableProjectMember {
  id: string;
  display_name: string;
  email?: string | null;
}

export interface SearchableProject {
  id: string;
  name: string;
  description: string | null;
  domains?: readonly string[] | null;
  target_venue: TargetVenue;
  journal_tier?: string | null;
  published_venue_name?: string | null;
  status: ProjectStatus;
  members: readonly SearchableProjectMember[];
  /** Optional Principal / Owner display name so collaborators can also search by lead name */
  ownerName?: string | null;
}

export interface ProjectSearchMatchHint {
  label: string;
  value: string;
}

export interface ProjectSearchMatch {
  matches: boolean;
  score: number;
  matchedFields: ProjectSearchField[];
  matchHint: ProjectSearchMatchHint | null;
}

export interface ProjectSearchOptions {
  /**
   * Only enable for Owners so collaborator views do not index co-member emails.
   * Defaults to false.
   */
  includeMemberEmails?: boolean;
}

export interface IndexedProjectSearchEntry {
  project: SearchableProject;
  plainDescription: string;
  normalizedTitle: string;
  titleHaystack: string;
  explicitVenue: string | null;
  explicitVenueHaystack: string;
  effectiveTier: string | null;
  venueHaystack: string;
  domainEntries: { domain: string; haystack: string }[];
  collaboratorEntries: { label: string; haystack: string }[];
  descriptionHaystack: string;
  statusHaystack: string;
}

const MAX_QUERY_TOKENS = 20;
const LEGACY_TIERS = new Set(['Q1', 'Q2', 'Q3', 'Q4']);
const EDGE_PUNCT_RE = /^[,.;:()[\]"{}]+|[,.;:()[\]"{}]+$/g;
const QUARTILE_TOKEN_RE = /^q[1-4]$/;

function isAsciiAlphaNum(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

function containsWithBoundary(
  haystack: string,
  needle: string,
  requireLeftBoundary: boolean,
  requireRightBoundary: boolean
): boolean {
  if (!haystack || !needle) return false;
  if (!requireLeftBoundary && !requireRightBoundary) {
    return haystack.includes(needle);
  }
  let pos = 0;
  const maxStart = haystack.length - needle.length;
  while (pos <= maxStart) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) return false;
    const leftOk = !requireLeftBoundary || !isAsciiAlphaNum(haystack[idx - 1]);
    const rightOk =
      !requireRightBoundary ||
      !isAsciiAlphaNum(haystack[idx + needle.length]);
    if (leftOk && rightOk) return true;
    pos = idx + 1;
  }
  return false;
}

/**
 * Fold accents/diacritics and lowercase for case- and diacritic-insensitive search.
 */
export function normalizeSearchText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Produces a dual-form haystack (raw normalized + punctuation/hyphen-spaced)
 * so queries like "resnet 50" match "ResNet-50" while "a*" still matches "A*".
 */
function buildSearchHaystack(raw: string): string {
  const normalized = normalizeSearchText(raw);
  const spaced = normalized.replace(/[-_/.,:;()|]+/g, ' ').replace(/\s+/g, ' ');
  return spaced === normalized ? normalized : `${normalized} ${spaced}`;
}

function haystackMatchesToken(haystack: string, token: string): boolean {
  if (!haystack || !token) return false;

  // Enforce whole-word boundaries on journal quartiles (q1-q4) so "q2" does not
  // falsely match inside "RQ2", and word-start boundaries on short tokens (<= 3 chars)
  // so "fl" / "ai" / "dr" match real terms/prefixes instead of "workflows" or "domain".
  const isQuartile = QUARTILE_TOKEN_RE.test(token);
  const startsWithAlphaNum = isAsciiAlphaNum(token[0]);
  const requireLeft = isQuartile || (token.length <= 3 && startsWithAlphaNum);
  const requireRight = isQuartile;

  if (containsWithBoundary(haystack, token, requireLeft, requireRight)) {
    return true;
  }

  // Symmetry: allow hyphen/slash queries ("resnet-50") to match spaced text ("ResNet 50")
  const spacedToken = token.replace(/[-_/]+/g, ' ').trim();
  if (
    spacedToken &&
    spacedToken !== token &&
    containsWithBoundary(haystack, spacedToken, requireLeft, requireRight)
  ) {
    return true;
  }
  return false;
}

/**
 * Splits a raw user query into normalized, punctuation-trimmed, deduplicated tokens.
 */
export function tokenizeSearchQuery(query: string): string[] {
  const normalized = normalizeSearchText(query).trim();
  if (!normalized) return [];

  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const rawPart of normalized.split(/\s+/)) {
    const trimmed = rawPart.replace(EDGE_PUNCT_RE, '');
    const part = trimmed || rawPart;
    if (!part || seen.has(part)) continue;
    seen.add(part);
    tokens.push(part);
    if (tokens.length >= MAX_QUERY_TOKENS) break;
  }
  return tokens;
}

function isJournalVenue(targetVenue: TargetVenue): boolean {
  return (
    targetVenue === 'International Journals' || targetVenue === 'Journal'
  );
}

function getEffectiveJournalTier(project: SearchableProject): string | null {
  if (!isJournalVenue(project.target_venue)) {
    return null;
  }

  if (project.journal_tier && project.journal_tier.trim()) {
    return project.journal_tier.trim();
  }
  if (
    project.published_venue_name &&
    LEGACY_TIERS.has(project.published_venue_name.trim())
  ) {
    return project.published_venue_name.trim();
  }
  return null;
}

function getExplicitVenueName(project: SearchableProject): string | null {
  const raw = project.published_venue_name?.trim() || '';
  if (!raw) return null;
  if (isJournalVenue(project.target_venue) && LEGACY_TIERS.has(raw)) {
    return null;
  }
  return raw;
}

function buildVenueAliases(project: SearchableProject): string[] {
  const parts: string[] = [project.target_venue];
  const tier = getEffectiveJournalTier(project);
  const explicitVenue = getExplicitVenueName(project);

  if (explicitVenue) parts.push(explicitVenue);
  if (tier) parts.push(tier, `journal ${tier}`);

  const isJournal = isJournalVenue(project.target_venue);
  const isAStar =
    project.target_venue === 'A* Conferences' ||
    project.target_venue === 'A* Conference';
  const isIntlConf =
    project.target_venue === 'International Conferences' ||
    project.target_venue === 'International Conference';

  if (isJournal) {
    parts.push('journal', 'journals');
  }
  if (isAStar) {
    parts.push('a*', 'a-star', 'astar', 'conference', 'conferences', 'conf');
  } else if (isIntlConf) {
    parts.push('conference', 'conferences', 'conf');
  }

  return parts;
}

/**
 * Pre-computes normalized search haystacks and plain-text description once per project
 * so per-keystroke filtering stays instantaneous without re-stripping Markdown.
 */
export function createProjectSearchIndex(
  project: SearchableProject,
  options: ProjectSearchOptions = {}
): IndexedProjectSearchEntry {
  const includeEmails = Boolean(options.includeMemberEmails);
  const plainDescription = stripMarkdownToPlainText(project.description);
  const explicitVenue = getExplicitVenueName(project);
  const effectiveTier = getEffectiveJournalTier(project);
  const domains = normalizeProjectDomains(project.domains);

  const collaboratorEntries: { label: string; haystack: string }[] = [];
  const seenNames = new Set<string>();
  for (const member of project.members) {
    const displayName = (member.display_name || '').trim();
    if (displayName) {
      seenNames.add(normalizeSearchText(displayName));
    }
    const memberText =
      includeEmails && member.email
        ? `${displayName} ${member.email}`
        : displayName;
    if (memberText.trim()) {
      collaboratorEntries.push({
        label: displayName || member.email || '',
        haystack: buildSearchHaystack(memberText),
      });
    }
  }
  if (project.ownerName && project.ownerName.trim()) {
    const ownerLabel = project.ownerName.trim();
    if (!seenNames.has(normalizeSearchText(ownerLabel))) {
      collaboratorEntries.push({
        label: ownerLabel,
        haystack: buildSearchHaystack(ownerLabel),
      });
    }
  }

  return {
    project,
    plainDescription,
    normalizedTitle: normalizeSearchText(project.name).trim().replace(/\s+/g, ' '),
    titleHaystack: buildSearchHaystack(project.name),
    explicitVenue,
    explicitVenueHaystack: explicitVenue ? buildSearchHaystack(explicitVenue) : '',
    effectiveTier,
    venueHaystack: buildSearchHaystack(buildVenueAliases(project).join(' ')),
    domainEntries: domains.map((domain) => ({
      domain,
      haystack: buildSearchHaystack(domain),
    })),
    collaboratorEntries,
    descriptionHaystack: plainDescription ? buildSearchHaystack(plainDescription) : '',
    statusHaystack: buildSearchHaystack(project.status),
  };
}

function pickBestMatchingEntry<T extends { haystack: string }>(
  entries: readonly T[],
  nonTitleTokens: readonly string[],
  allTokens: readonly string[]
): T | null {
  let best: T | null = null;
  let bestScore = 0;

  for (const entry of entries) {
    let nonTitleHits = 0;
    for (const token of nonTitleTokens) {
      if (haystackMatchesToken(entry.haystack, token)) nonTitleHits++;
    }
    if (nonTitleHits === 0) continue;

    let totalHits = 0;
    for (const token of allTokens) {
      if (haystackMatchesToken(entry.haystack, token)) totalHits++;
    }

    const score = nonTitleHits * 10 + totalHits;
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  return best;
}

/**
 * Evaluates a pre-indexed project against a search query using multi-token AND semantics.
 */
export function matchIndexedProjectSearch(
  entry: IndexedProjectSearchEntry,
  query: string
): ProjectSearchMatch {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) {
    return {
      matches: true,
      score: 0,
      matchedFields: [],
      matchHint: null,
    };
  }

  const matchedFieldsSet = new Set<ProjectSearchField>();
  const nonTitleTokens: string[] = [];
  let score = 0;

  for (const token of tokens) {
    let tokenMatched = false;

    const inTitle = haystackMatchesToken(entry.titleHaystack, token);
    if (inTitle) {
      tokenMatched = true;
      matchedFieldsSet.add('title');
      score += 25;
    } else {
      nonTitleTokens.push(token);
    }

    if (haystackMatchesToken(entry.venueHaystack, token)) {
      tokenMatched = true;
      matchedFieldsSet.add('venue');
      score += 18;
      if (haystackMatchesToken(entry.explicitVenueHaystack, token)) {
        score += 6;
      }
    }

    if (entry.domainEntries.some((d) => haystackMatchesToken(d.haystack, token))) {
      tokenMatched = true;
      matchedFieldsSet.add('domain');
      score += 16;
    }

    if (
      entry.collaboratorEntries.some((c) => haystackMatchesToken(c.haystack, token))
    ) {
      tokenMatched = true;
      matchedFieldsSet.add('collaborator');
      score += 16;
    }

    if (haystackMatchesToken(entry.statusHaystack, token)) {
      tokenMatched = true;
      matchedFieldsSet.add('status');
      score += 10;
    }

    if (haystackMatchesToken(entry.descriptionHaystack, token)) {
      tokenMatched = true;
      matchedFieldsSet.add('description');
      score += 6;
    }

    if (!tokenMatched) {
      return {
        matches: false,
        score: 0,
        matchedFields: [],
        matchHint: null,
      };
    }
  }

  // Boost exact / prefix title matches (whitespace-normalized)
  const normalizedFullQuery = normalizeSearchText(query)
    .trim()
    .replace(/\s+/g, ' ');
  if (entry.normalizedTitle === normalizedFullQuery) {
    score += 100;
  } else if (entry.normalizedTitle.startsWith(normalizedFullQuery)) {
    score += 60;
  } else if (haystackMatchesToken(entry.titleHaystack, normalizedFullQuery)) {
    score += 35;
  }

  // Compute matchHint strictly from non-title tokens so title tokens never shadow the real match
  let matchHint: ProjectSearchMatchHint | null = null;
  if (nonTitleTokens.length > 0) {
    const matchedExplicitVenue =
      Boolean(entry.explicitVenue) &&
      nonTitleTokens.some((t) =>
        haystackMatchesToken(entry.explicitVenueHaystack, t)
      );
    const bestCollab = pickBestMatchingEntry(
      entry.collaboratorEntries,
      nonTitleTokens,
      tokens
    );
    const bestDomain = pickBestMatchingEntry(
      entry.domainEntries,
      nonTitleTokens,
      tokens
    );
    const matchedDescription = nonTitleTokens.some((t) =>
      haystackMatchesToken(entry.descriptionHaystack, t)
    );
    const matchedVenue = nonTitleTokens.some((t) =>
      haystackMatchesToken(entry.venueHaystack, t)
    );
    const matchedStatus = nonTitleTokens.some((t) =>
      haystackMatchesToken(entry.statusHaystack, t)
    );

    if (matchedExplicitVenue && entry.explicitVenue) {
      matchHint = { label: 'Venue', value: entry.explicitVenue };
    } else if (bestCollab) {
      matchHint = { label: 'Collaborator', value: bestCollab.label };
    } else if (bestDomain) {
      matchHint = { label: 'Domain', value: bestDomain.domain };
    } else if (matchedDescription) {
      matchHint = { label: 'Matched in', value: 'Description' };
    } else if (matchedVenue) {
      matchHint = {
        label: 'Venue',
        value: entry.effectiveTier
          ? `${entry.project.target_venue} (${entry.effectiveTier})`
          : entry.project.target_venue,
      };
    } else if (matchedStatus) {
      matchHint = { label: 'Status', value: entry.project.status };
    }
  }

  return {
    matches: true,
    score,
    matchedFields: Array.from(matchedFieldsSet),
    matchHint,
  };
}

/**
 * Convenience wrapper for single-project matching (used by tests and standalone callers).
 */
export function matchProjectSearch(
  project: SearchableProject,
  query: string,
  options: ProjectSearchOptions = {}
): ProjectSearchMatch {
  return matchIndexedProjectSearch(
    createProjectSearchIndex(project, options),
    query
  );
}
