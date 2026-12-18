import { describe, expect, it } from 'vitest';
import {
  ALL_PARTICIPANT_CATEGORIES,
  AWARD_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
} from '../src/constants/awards';

describe('Award Category Constants', () => {
  it('defines exactly the 3 canonical award categories without old labels', () => {
    expect(AWARD_CATEGORIES).toEqual([
      'Best Influencer Award',
      'Best Vlogger Award',
      'Best Content Creator Award',
    ]);
    expect(AWARD_CATEGORIES).not.toContain('Influencer Award');
    expect(AWARD_CATEGORIES).not.toContain('Best Content Creation Award');
    expect(ALL_PARTICIPANT_CATEGORIES).toEqual([
      'Best Influencer Award',
      'Best Vlogger Award',
      'Best Content Creator Award',
      UNASSIGNED_AWARD_CATEGORY,
    ]);
  });
});
