import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CardSkeleton,
  EmptyState,
  ErrorBanner,
} from '../../components/admin/StateViews';
import { StatusBadge } from '../../components/admin/StatusBadge';
import {
  apiClient,
  formatIstDateTime,
  getApiErrorMessage,
} from '../../lib/api';

interface OverviewResponse {
  ok: boolean;
  metrics: {
    totalInfluencers: number;
    approvedInfluencers: number;
    pendingRegistrations: number;
    rejectedRegistrations: number;
    totalVotes: number;
    votesToday: number;
    pendingReviewVotes?: number;
    rejectedVotes?: number;
    suspiciousVotes?: number;
    highRiskVotes?: number;
    totalVoterIdentities: number;
    duplicateVoteAttempts: number;
    blockedTurnstileAttempts: number;
    activeMediators: number;
    flaggedDeviceRisks: number;
  };
  event: {
    eventName: string;
    startAt: string;
    endAt: string;
    timezone: string;
    isPaused: boolean;
    pauseReason: string | null;
    votingStatus: string;
    serverTime: string;
  };
  recentActivity: Array<{
    id: string;
    actorId: string | null;
    actorName: string | null;
    actorRole: string;
    action: string;
    outcome: string;
    targetType: string | null;
    createdAt: string;
  }>;
  recentRegistrations: Array<{
    id: string;
    fullName: string;
    awardCategory: string;
    instagramUrl: string;
    approvalStatus: string;
    createdAt: string;
  }>;
  categorySummary?: Array<{
    category: string;
    participantCount: number;
    approvedCount: number;
    totalVotes: number;
  }>;
}

export function AdminOverviewPage() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<OverviewResponse>('/admin/overview');
      setData(res.data);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load dashboard overview.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  return (
    <div className="space-y-8">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E5D8C0] pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Operations Console
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17] sm:text-4xl">
            Event Overview
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {data ? (
            <div className="flex items-center gap-2 rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-xs">
              <span className="text-[#75685D]">Voting Status:</span>
              <StatusBadge status={data.event.votingStatus} />
            </div>
          ) : null}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17] hover:bg-[#F3ECDE] disabled:opacity-50"
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadOverview()} /> : null}

      {loading && !data ? (
        <CardSkeleton count={8} />
      ) : data ? (
        <>
          {/* Real MongoDB Metrics */}
          <section aria-label="Event metrics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Total Participants', value: data.metrics.totalInfluencers },
              { label: 'Approved Participants', value: data.metrics.approvedInfluencers },
              { label: 'Pending Registrations', value: data.metrics.pendingRegistrations },
              { label: 'Rejected Registrations', value: data.metrics.rejectedRegistrations },
              { label: 'Total Official Votes', value: data.metrics.totalVotes },
              { label: 'Votes Received Today (IST)', value: data.metrics.votesToday },
              {
                label: 'Votes Pending Review',
                value: data.metrics.pendingReviewVotes ?? 0,
              },
              {
                label: 'High-Risk Votes Detected',
                value: data.metrics.highRiskVotes ?? 0,
              },
              { label: 'Verified Voter Identities', value: data.metrics.totalVoterIdentities },
              { label: 'Duplicate Attempts Blocked', value: data.metrics.duplicateVoteAttempts },
              { label: 'Turnstile Blocks', value: data.metrics.blockedTurnstileAttempts },
              { label: 'Flagged Risk Events', value: data.metrics.flaggedDeviceRisks },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-[#E5D8C0] bg-white p-5"
              >
                <p className="text-xs font-medium uppercase tracking-wider text-[#75685D]">
                  {stat.label}
                </p>
                <p className="mt-2 font-display text-3xl font-bold text-[#1F1A17]">
                  {stat.value.toLocaleString('en-IN')}
                </p>
              </div>
            ))}
          </section>

          {/* Quick Actions & Event Window */}
          <section className="grid gap-6 lg:grid-cols-12">
            <div className="rounded-xl border border-[#E5D8C0] bg-[#F3ECDE] p-6 lg:col-span-7">
              <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
                Quick Actions
              </h2>
              <p className="mt-1 text-xs text-[#5A4F46]">
                Direct shortcuts to core event workflows.
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <Link
                  to="/admin/codes"
                  className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-3 text-sm font-semibold text-[#1F1A17] hover:border-[#B4431F]"
                >
                  Generate Access Code &rarr;
                </Link>
                <Link
                  to="/admin/influencers?status=pending"
                  className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-3 text-sm font-semibold text-[#1F1A17] hover:border-[#B4431F]"
                >
                  Review Pending Participants ({data.metrics.pendingRegistrations}) &rarr;
                </Link>
                <Link
                  to="/admin/influencers?status=approved"
                  className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-3 text-sm font-semibold text-[#1F1A17] hover:border-[#B4431F]"
                >
                  Approved Voting Links ({data.metrics.approvedInfluencers}) &rarr;
                </Link>
                <Link
                  to="/admin/voters"
                  className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-3 text-sm font-semibold text-[#1F1A17] hover:border-[#B4431F]"
                >
                  Voters &amp; Vote Ledger &rarr;
                </Link>
                <Link
                  to="/admin/awards"
                  className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-3 text-sm font-semibold text-[#1F1A17] hover:border-[#B4431F]"
                >
                  Awards &amp; Winners Leaderboard &rarr;
                </Link>
                <Link
                  to="/admin/exports"
                  className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-3 text-sm font-semibold text-[#1F1A17] hover:border-[#B4431F]"
                >
                  Export &amp; Archive Center &rarr;
                </Link>
                <Link
                  to="/admin/event"
                  className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-3 text-sm font-semibold text-[#1F1A17] hover:border-[#B4431F]"
                >
                  Pause / Resume Voting &rarr;
                </Link>
              </div>
            </div>

            <div className="rounded-xl border border-[#E5D8C0] bg-white p-6 lg:col-span-5">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
                  Schedule Window
                </h2>
                <StatusBadge status={data.event.votingStatus} />
              </div>
              <dl className="mt-4 space-y-2.5 text-xs">
                <div className="flex justify-between gap-4 border-b border-[#E5D8C0]/70 pb-2">
                  <dt className="text-[#75685D]">Starts</dt>
                  <dd className="font-medium text-[#1F1A17]">
                    {formatIstDateTime(data.event.startAt)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 border-b border-[#E5D8C0]/70 pb-2">
                  <dt className="text-[#75685D]">Ends</dt>
                  <dd className="font-medium text-[#1F1A17]">
                    {formatIstDateTime(data.event.endAt)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-[#75685D]">Server Timezone</dt>
                  <dd className="font-mono text-[#1F1A17]">{data.event.timezone}</dd>
                </div>
              </dl>
              {data.event.pauseReason ? (
                <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Pause reason: {data.event.pauseReason}
                </p>
              ) : null}
            </div>
          </section>

          {/* Recent Registrations & Recent Activity */}
          <section className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-[#E5D8C0] bg-white p-6">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
                  Recent Registrations
                </h2>
                <Link
                  to="/admin/influencers"
                  className="text-xs font-semibold text-[#B4431F] hover:underline"
                >
                  View all
                </Link>
              </div>
              {data.recentRegistrations.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No registrations yet"
                    description="Participant registrations completed through verified access codes at /register will appear here."
                  />
                </div>
              ) : (
                <ul className="mt-4 divide-y divide-[#E5D8C0]">
                  {data.recentRegistrations.map((reg) => (
                    <li
                      key={reg.id}
                      className="flex items-center justify-between gap-3 py-3 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-[#1F1A17]">
                          {reg.fullName}
                        </p>
                        <p className="truncate text-xs text-[#75685D]">
                          {reg.awardCategory} · {formatIstDateTime(reg.createdAt)}
                        </p>
                      </div>
                      <StatusBadge status={reg.approvalStatus} />
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-xl border border-[#E5D8C0] bg-white p-6">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
                  Recent Activity
                </h2>
                <Link
                  to="/admin/audit-logs"
                  className="text-xs font-semibold text-[#B4431F] hover:underline"
                >
                  Full audit log
                </Link>
              </div>
              {data.recentActivity.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No audit activity yet"
                    description="Administrative actions, code events, and moderation decisions appear here."
                  />
                </div>
              ) : (
                <ul className="mt-4 divide-y divide-[#E5D8C0]">
                  {data.recentActivity.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex items-start justify-between gap-3 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-mono font-semibold text-[#1F1A17]">
                          {entry.action}
                        </p>
                        <p className="mt-0.5 text-[#75685D]">
                          {entry.actorName ?? entry.actorRole} ·{' '}
                          {formatIstDateTime(entry.createdAt)}
                        </p>
                      </div>
                      <StatusBadge status={entry.outcome} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
