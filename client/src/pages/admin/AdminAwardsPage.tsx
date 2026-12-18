import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CardSkeleton,
  EmptyState,
  ErrorBanner,
  TableSkeleton,
} from '../../components/admin/StateViews';
import { StatusBadge } from '../../components/admin/StatusBadge';
import { clientEnv } from '../../config/env';
import {
  ALL_PARTICIPANT_CATEGORIES,
  AWARD_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
  type ParticipantAwardCategory,
} from '../../constants/awards';
import {
  apiClient,
  formatIstDateTime,
  getApiErrorMessage,
} from '../../lib/api';

interface LeaderboardEntry {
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

interface CategoryLeaderboardBucket {
  category: ParticipantAwardCategory;
  totalVotes: number;
  participantCount: number;
  approvedCount: number;
  leader: LeaderboardEntry | null;
  entries: LeaderboardEntry[];
}

interface LeaderboardResponse {
  ok: boolean;
  event: {
    eventName: string;
    votingStatus: string;
    timezone: string;
    startAt: string;
    endAt: string;
  };
  categories: CategoryLeaderboardBucket[];
  totals: {
    totalParticipants: number;
    totalApprovedParticipants: number;
    totalActiveVotes: number;
    unassignedParticipants: number;
    unassignedVotes: number;
  };
}

export function AdminAwardsPage() {
  const [selectedCategory, setSelectedCategory] =
    useState<ParticipantAwardCategory>(AWARD_CATEGORIES[0]);
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<LeaderboardResponse>(
        '/admin/awards/leaderboard'
      );
      setData(res.data);
    } catch (err) {
      setError(
        getApiErrorMessage(err, 'Failed to load category awards leaderboard.')
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLeaderboard();
  }, [loadLeaderboard]);

  const activeBucket = data?.categories.find(
    (b) => b.category === selectedCategory
  );

  const isVotingClosed = data?.event.votingStatus === 'closed';

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E5D8C0] pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Authoritative MongoDB Category Aggregation
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
            Awards &amp; Winners
          </h1>
          <p className="mt-1 text-sm text-[#5A4F46]">
            Standings use each participant&apos;s saved award category in MongoDB
            and enforce one verified Google vote per account across all awards.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`${clientEnv.apiBaseUrl}/admin/exports/download?dataset=leaderboard&format=csv`}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17] hover:bg-[#F3ECDE]"
          >
            Export CSV
          </a>
          <a
            href={`${clientEnv.apiBaseUrl}/admin/exports/download?dataset=leaderboard&format=xlsx`}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17] hover:bg-[#F3ECDE]"
          >
            Export Excel
          </a>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadLeaderboard()}
            className="rounded-lg bg-[#1F1A17] px-3.5 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE] hover:bg-[#3A312C] disabled:opacity-50"
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadLeaderboard()} />
      ) : null}

      {loading && !data ? (
        <div className="space-y-4">
          <CardSkeleton count={4} />
          <TableSkeleton rows={5} cols={6} />
        </div>
      ) : data ? (
        <>
          {data.totals.unassignedParticipants > 0 ? (
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center">
              <p>
                <strong>Unassigned Category Review Required:</strong>{' '}
                {data.totals.unassignedParticipants} participant(s) (
                {data.totals.unassignedVotes.toLocaleString('en-IN')} active
                vote(s)) currently have category <strong>Unassigned</strong>.
                Categories are never guessed automatically.
              </p>
              <Link
                to="/admin/influencers?status=all"
                className="shrink-0 font-semibold underline"
              >
                Assign in Participants {'\u2192'}
              </Link>
            </div>
          ) : null}

          {/* Global Overview Strip */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {data.categories.map((bucket) => (
              <button
                key={bucket.category}
                type="button"
                onClick={() => setSelectedCategory(bucket.category)}
                className={`rounded-xl border p-4 text-left transition-colors ${
                  selectedCategory === bucket.category
                    ? 'border-[#1F1A17] bg-[#1F1A17] text-[#FAF6EE]'
                    : 'border-[#E5D8C0] bg-white text-[#1F1A17] hover:border-[#B4431F]'
                }`}
              >
                <p
                  className={`text-[11px] font-semibold uppercase tracking-wider ${
                    selectedCategory === bucket.category
                      ? 'text-[#E5D8C0]'
                      : 'text-[#75685D]'
                  }`}
                >
                  {bucket.category}
                </p>
                <p className="mt-2 font-display text-3xl font-bold">
                  {bucket.totalVotes.toLocaleString('en-IN')}
                </p>
                <p
                  className={`mt-1 text-xs ${
                    selectedCategory === bucket.category
                      ? 'text-[#FAF6EE]/80'
                      : 'text-[#5A4F46]'
                  }`}
                >
                  {bucket.participantCount} participant(s) ·{' '}
                  {bucket.approvedCount} approved
                </p>
              </button>
            ))}
          </div>

          {/* Award Category Tabs */}
          <div className="flex flex-wrap gap-1.5 rounded-lg border border-[#E5D8C0] bg-[#F3ECDE] p-1">
            {ALL_PARTICIPANT_CATEGORIES.map((category) => {
              const bucket = data.categories.find(
                (b) => b.category === category
              );
              const active = selectedCategory === category;
              return (
                <button
                  key={category}
                  type="button"
                  onClick={() => setSelectedCategory(category)}
                  className={`rounded-md px-3.5 py-2 text-xs font-semibold uppercase tracking-wider transition-colors ${
                    active
                      ? 'bg-[#1F1A17] text-[#FAF6EE]'
                      : 'text-[#4A4039] hover:text-[#1F1A17]'
                  }`}
                >
                  {category} ({bucket?.participantCount ?? 0})
                </button>
              );
            })}
          </div>

          {/* Winner / Current Leader Spotlight (real votes only) */}
          {activeBucket &&
          selectedCategory !== UNASSIGNED_AWARD_CATEGORY &&
          activeBucket.leader ? (
            <section className="rounded-2xl border border-[#C58B2A]/60 bg-white p-6">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div className="flex items-center gap-4">
                  <img
                    src={activeBucket.leader.profilePhotoUrl}
                    alt={activeBucket.leader.fullName}
                    className="h-16 w-16 rounded-full border-2 border-[#C58B2A]/60 object-cover"
                  />
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#B4431F]">
                      {isVotingClosed
                        ? `Official Winner · ${activeBucket.category}`
                        : `Current Leader · ${activeBucket.category}`}
                    </p>
                    <h2 className="mt-0.5 font-display text-2xl font-bold text-[#1F1A17]">
                      {activeBucket.leader.fullName}
                    </h2>
                    <p className="text-xs text-[#5A4F46]">
                      Saved category:{' '}
                      <span className="font-semibold text-[#1F1A17]">
                        {activeBucket.leader.awardCategory}
                      </span>{' '}
                      · /{activeBucket.leader.slug}
                    </p>
                  </div>
                </div>
                <div className="text-left sm:text-right">
                  <p className="text-xs uppercase tracking-wider text-[#75685D]">
                    Verified Votes
                  </p>
                  <p className="font-display text-4xl font-bold text-[#B4431F]">
                    {activeBucket.leader.voteCount.toLocaleString('en-IN')}
                  </p>
                </div>
              </div>
            </section>
          ) : null}

          {/* Ranked Category Leaderboard Table */}
          {!activeBucket || activeBucket.entries.length === 0 ? (
            <EmptyState
              title={`No participants in ${selectedCategory}`}
              description="Participants saved with this category in MongoDB will appear here."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] text-xs uppercase tracking-wider text-[#5A4F46]">
                    <tr>
                      <th className="px-4 py-3">Rank</th>
                      <th className="px-4 py-3">Participant</th>
                      <th className="px-4 py-3">Saved Category</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Verified Votes</th>
                      <th className="px-4 py-3">Latest Vote (IST)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5D8C0]">
                    {activeBucket.entries.map((entry) => (
                      <tr key={entry.influencerId} className="hover:bg-[#FAF6EE]/60">
                        <td className="px-4 py-3 font-display text-lg font-bold text-[#1F1A17]">
                          #{entry.rank}
                          {entry.isLeader ? (
                            <span className="ml-2 inline-block rounded bg-[#F3ECDE] px-2 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-wider text-[#8E3012]">
                              {isVotingClosed ? 'Winner' : 'Leader'}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <img
                              src={entry.profilePhotoUrl}
                              alt={entry.fullName}
                              loading="lazy"
                              className="h-10 w-10 rounded-full border border-[#E5D8C0] object-cover"
                            />
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-[#1F1A17]">
                                {entry.fullName}
                              </p>
                              <a
                                href={entry.instagramUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs font-medium text-[#B4431F] hover:underline"
                              >
                                /{entry.slug} {'\u2197'}
                              </a>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <StatusBadge
                            status={
                              entry.awardCategory === UNASSIGNED_AWARD_CATEGORY
                                ? 'pending'
                                : 'active'
                            }
                            label={entry.awardCategory}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={entry.approvalStatus} />
                        </td>
                        <td className="px-4 py-3 font-display text-xl font-bold text-[#1F1A17]">
                          {entry.voteCount.toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#5A4F46]">
                          {formatIstDateTime(entry.latestVoteAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
