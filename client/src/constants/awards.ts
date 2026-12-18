export const AWARD_CATEGORIES = [
  'Best Influencer Award',
  'Best Vlogger Award',
  'Best Content Creator Award',
] as const;

export type AwardCategory = (typeof AWARD_CATEGORIES)[number];

export const UNASSIGNED_AWARD_CATEGORY = 'Unassigned' as const;
export type ParticipantAwardCategory =
  | AwardCategory
  | typeof UNASSIGNED_AWARD_CATEGORY;

export const ALL_PARTICIPANT_CATEGORIES = [
  ...AWARD_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
] as const;
