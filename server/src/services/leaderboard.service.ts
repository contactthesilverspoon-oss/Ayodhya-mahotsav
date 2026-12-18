import mongoose from 'mongoose';
import {
  ALL_PARTICIPANT_CATEGORIES,
  AWARD_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
  resolveStoredAwardCategory,
  type ParticipantAwardCategory,
} from '../constants/awards.js';
import { Influencer } from '../models/Influencer.js';
import { Vote } from '../models/Vote.js';

export interface LeaderboardEntry {
  rank: number;
  influencerId: string;
  fullName: string;
  slug: string;
  profilePhotoUrl: string;
  instagramUrl: string;
  awardCategory: ParticipantAwardCategory;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  isActive: boolean;
  publicLinkActive: boolean;
  voteCount: number;
  latestVoteAt: string | null;
  isLeader: boolean;
}

export interface CategoryLeaderboardBucket {
  category: ParticipantAwardCategory;
  totalVotes: number;
  participantCount: number;
  approvedCount: number;
  leader: LeaderboardEntry | null;
  entries: LeaderboardEntry[];
}

export interface AuthoritativeLeaderboardResult {
  categories: CategoryLeaderboardBucket[];
  totals: {
    totalParticipants: number;
    totalApprovedParticipants: number;
    totalActiveVotes: number;
    unassignedParticipants: number;
    unassignedVotes: number;
  };
}

/**
 * Computes authoritative category leaderboards by aggregating active Vote documents
 * directly from MongoDB and grouping exclusively by each participant's saved
 * `Influencer.awardCategory` field in MongoDB. Never reads voter or client category inputs.
 */
export async function getAuthoritativeAwardLeaderboard(
  filterCategory?: ParticipantAwardCategory
): Promise<AuthoritativeLeaderboardResult> {
  const [participants, voteAgg] = await Promise.all([
    Influencer.find({ deletedAt: null })
      .select(
        'fullName slug profilePhotoUrl instagramUrl awardCategory approvalStatus isActive publicLinkActive createdAt'
      )
      .lean(),
    Vote.aggregate<{
      _id: mongoose.Types.ObjectId;
      voteCount: number;
      latestVoteAt: Date;
    }>([
      { $match: { deletedAt: null } },
      {
        $group: {
          _id: '$influencerId',
          voteCount: { $sum: 1 },
          latestVoteAt: { $max: '$votedAt' },
        },
      },
    ]),
  ]);

  const voteStatsByInfluencerId = new Map<
    string,
    { voteCount: number; latestVoteAt: Date }
  >(
    voteAgg.map((row) => [
      row._id.toString(),
      { voteCount: row.voteCount, latestVoteAt: row.latestVoteAt },
    ])
  );

  const grouped = new Map<
    ParticipantAwardCategory,
    Array<{
      entry: Omit<LeaderboardEntry, 'rank' | 'isLeader'>;
      latestVoteMs: number;
      createdMs: number;
    }>
  >();

  for (const cat of ALL_PARTICIPANT_CATEGORIES) {
    grouped.set(cat, []);
  }

  let totalApprovedParticipants = 0;
  let totalActiveVotes = 0;
  let unassignedParticipants = 0;
  let unassignedVotes = 0;

  for (const participant of participants) {
    const savedCategory = resolveStoredAwardCategory(participant.awardCategory);
    const voteStats = voteStatsByInfluencerId.get(participant._id.toString());
    const activeVotes = voteStats?.voteCount ?? 0;

    if (participant.approvalStatus === 'approved') {
      totalApprovedParticipants += 1;
    }
    totalActiveVotes += activeVotes;
    if (savedCategory === UNASSIGNED_AWARD_CATEGORY) {
      unassignedParticipants += 1;
      unassignedVotes += activeVotes;
    }

    const bucket = grouped.get(savedCategory);
    if (!bucket) continue;

    bucket.push({
      entry: {
        influencerId: participant._id.toString(),
        fullName: participant.fullName,
        slug: participant.slug,
        profilePhotoUrl: participant.profilePhotoUrl,
        instagramUrl: participant.instagramUrl,
        awardCategory: savedCategory,
        approvalStatus: participant.approvalStatus,
        isActive: participant.isActive,
        publicLinkActive: participant.publicLinkActive,
        voteCount: activeVotes,
        latestVoteAt: voteStats?.latestVoteAt
          ? voteStats.latestVoteAt.toISOString()
          : null,
      },
      latestVoteMs: voteStats?.latestVoteAt
        ? voteStats.latestVoteAt.getTime()
        : Number.MAX_SAFE_INTEGER,
      createdMs: participant.createdAt.getTime(),
    });
  }

  const targetCategories: readonly ParticipantAwardCategory[] = filterCategory
    ? [filterCategory]
    : ALL_PARTICIPANT_CATEGORIES;

  const categories: CategoryLeaderboardBucket[] = [];

  for (const category of targetCategories) {
    const rawItems = grouped.get(category) ?? [];
    rawItems.sort((a, b) => {
      if (b.entry.voteCount !== a.entry.voteCount) {
        return b.entry.voteCount - a.entry.voteCount;
      }
      if (a.latestVoteMs !== b.latestVoteMs) {
        return a.latestVoteMs - b.latestVoteMs;
      }
      if (a.createdMs !== b.createdMs) {
        return a.createdMs - b.createdMs;
      }
      return a.entry.fullName.localeCompare(b.entry.fullName);
    });

    const isAwardCategory = (AWARD_CATEGORIES as readonly string[]).includes(category);
    const leaderItem = isAwardCategory
      ? (rawItems.find(
          (item) =>
            item.entry.approvalStatus === 'approved' &&
            item.entry.isActive &&
            item.entry.voteCount > 0
        )?.entry ?? null)
      : null;

    const entries: LeaderboardEntry[] = rawItems.map((item, idx) => ({
      ...item.entry,
      rank: idx + 1,
      isLeader:
        leaderItem !== null &&
        item.entry.influencerId === leaderItem.influencerId,
    }));

    const leaderEntry = entries.find((entry) => entry.isLeader) ?? null;

    categories.push({
      category,
      totalVotes: entries.reduce((sum, item) => sum + item.voteCount, 0),
      participantCount: entries.length,
      approvedCount: entries.filter((e) => e.approvalStatus === 'approved').length,
      leader: leaderEntry,
      entries,
    });
  }

  return {
    categories,
    totals: {
      totalParticipants: participants.length,
      totalApprovedParticipants,
      totalActiveVotes,
      unassignedParticipants,
      unassignedVotes,
    },
  };
}
