export const AWARD_CATEGORIES = [
  'Best Influencer Award',
  'Best Vlogger Award',
  'Best Content Creator Award',
] as const;

export type AwardCategory = (typeof AWARD_CATEGORIES)[number];

export const UNASSIGNED_AWARD_CATEGORY = 'Unassigned' as const;
export type UnassignedAwardCategory = typeof UNASSIGNED_AWARD_CATEGORY;

export type ParticipantAwardCategory = AwardCategory | UnassignedAwardCategory;

export const ALL_PARTICIPANT_CATEGORIES = [
  ...AWARD_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
] as const;

const CANONICAL_BY_LOWER = new Map<string, AwardCategory>(
  AWARD_CATEGORIES.map((category) => [category.toLowerCase(), category])
);

/**
 * Unambiguous 1-to-1 legacy label renames allowed ONLY during explicit
 * database migration. New API requests must still supply exact canonical names.
 */
const UNAMBIGUOUS_LEGACY_RENAMES = new Map<string, AwardCategory>([
  ['influencer award', 'Best Influencer Award'],
  ['best content creation award', 'Best Content Creator Award'],
]);

/**
 * Resolves any persisted MongoDB awardCategory value cleanly for runtime reads
 * and aggregations. Missing, null, legacy, or unrecognized values resolve to
 * 'Unassigned' so categories are never guessed dynamically.
 */
export function resolveStoredAwardCategory(
  raw?: string | null
): ParticipantAwardCategory {
  if (typeof raw !== 'string') {
    return UNASSIGNED_AWARD_CATEGORY;
  }
  const trimmed = raw.trim();
  if ((AWARD_CATEGORIES as readonly string[]).includes(trimmed)) {
    return trimmed as AwardCategory;
  }
  return UNASSIGNED_AWARD_CATEGORY;
}

/**
 * Maps persisted database records during migration: preserves exact canonical
 * labels, maps unambiguous 1-to-1 legacy renames, and keeps missing or
 * ambiguous values as 'Unassigned' for administrator review.
 */
export function mapLegacyAwardCategoryForMigration(
  raw: unknown
): ParticipantAwardCategory {
  if (typeof raw !== 'string') {
    return UNASSIGNED_AWARD_CATEGORY;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return UNASSIGNED_AWARD_CATEGORY;
  }

  const lower = trimmed.toLowerCase();
  const canonical = CANONICAL_BY_LOWER.get(lower);
  if (canonical) {
    return canonical;
  }

  const legacyRenamed = UNAMBIGUOUS_LEGACY_RENAMES.get(lower);
  if (legacyRenamed) {
    return legacyRenamed;
  }

  return UNASSIGNED_AWARD_CATEGORY;
}
