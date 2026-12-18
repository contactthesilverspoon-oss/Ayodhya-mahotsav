import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../components/admin/ConfirmDialog';
import { Pagination } from '../../components/admin/Pagination';
import {
  EmptyState,
  ErrorBanner,
  TableSkeleton,
} from '../../components/admin/StateViews';
import { StatusBadge } from '../../components/admin/StatusBadge';
import { clientEnv } from '../../config/env';
import {
  apiClient,
  formatIstDateTime,
  getApiErrorMessage,
  istDateEndIso,
  istDateStartIso,
} from '../../lib/api';

type VotersTab = 'votes' | 'profiles' | 'identities' | 'summary';
type FraudPresetFilter =
  | 'all'
  | 'normal'
  | 'suspicious'
  | 'high_risk'
  | 'pending_review'
  | 'reviewed';

interface VoteRecordItem {
  id: string;
  voterIdentityId: string;
  voterName: string;
  voterEmail: string;
  voterAge?: number | null;
  voterPhone?: string | null;
  voterAddress?: string | null;
  voterProfileSubmittedAt?: string | null;
  influencerId: string;
  influencerName: string;
  reviewStatus: 'approved' | 'pending_review' | 'rejected';
  riskLevel: 'normal' | 'suspicious' | 'high_risk' | 'critical';
  riskScore: number;
  riskSignals: string[];
  ipHashPrefix: string | null;
  installHashPrefix: string | null;
  ipDistinctAccounts24h: number;
  ipDistinctAccountsLifetime: number;
  installDistinctAccounts24h: number;
  geoCountryCode?: string | null;
  geoDecision?: 'allowed_in' | 'blocked_non_in' | 'blocked_unverified' | null;
  anonymizerDecision?: 'clear' | 'detected' | 'unavailable' | null;
  geoCheckedAt?: string | null;
  reviewedAt: string | null;
  reviewedByName: string | null;
  reviewReason: string | null;
  exportBatchId: string | null;
  votedAt: string;
  deletedAt: string | null;
}

interface ParticipantSummaryItem {
  influencerId: string;
  influencerName: string;
  awardCategory?: string;
  voteCount: number;
  latestVoteAt: string;
}

interface VoterIdentityItem {
  id: string;
  protectedSubPrefix: string;
  hasVoted: boolean;
  voteId: string;
  deviceRiskScore: number;
  votedAt: string;
}

interface AdminVoterProfileItem {
  id: string;
  fullName: string;
  verifiedEmail: string;
  age: number;
  phone: string;
  residentialAddress: string;
  submittedAt: string;
  geoCountryCode: string | null;
  geoDecision: 'allowed_in' | 'blocked_non_in' | 'blocked_unverified' | null;
  anonymizerDecision: 'clear' | 'detected' | 'unavailable' | null;
  geoCheckedAt: string | null;
  hasVoted: boolean;
  voteId: string | null;
  voteStatus: 'approved' | 'pending_review' | 'rejected' | 'not_voted' | 'archived';
  reviewStatus: 'approved' | 'pending_review' | 'rejected' | null;
  riskLevel: 'normal' | 'suspicious' | 'high_risk' | 'critical' | null;
  influencerName: string | null;
  votedAt: string | null;
}

const RISK_LABEL_MAP: Record<string, string> = {
  normal: 'Normal',
  suspicious: 'Suspicious',
  high_risk: 'High Risk',
  critical: 'Critical',
};

const REVIEW_LABEL_MAP: Record<string, string> = {
  approved: 'Approved',
  pending_review: 'Pending Review',
  rejected: 'Rejected',
  not_voted: 'Profile Saved Only',
  archived: 'Archived',
};

export function AdminVotersPage() {
  const [activeTab, setActiveTab] = useState<VotersTab>('votes');

  // Votes state
  const [votes, setVotes] = useState<VoteRecordItem[]>([]);
  const [participantSummary, setParticipantSummary] = useState<ParticipantSummaryItem[]>([]);
  const [duplicateAttempts, setDuplicateAttempts] = useState(0);
  const [reviewCounts, setReviewCounts] = useState({
    pendingReview: 0,
    suspicious: 0,
    highRisk: 0,
    reviewed: 0,
  });
  const [votesLoading, setVotesLoading] = useState(true);
  const [votesError, setVotesError] = useState<string | null>(null);
  const [votesPage, setVotesPage] = useState(1);
  const [votesTotalPages, setVotesTotalPages] = useState(1);
  const [votesTotal, setVotesTotal] = useState(0);

  // Filters
  const [fraudFilter, setFraudFilter] = useState<FraudPresetFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [influencerFilter, setInfluencerFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);

  // Voter identities state
  const [identities, setIdentities] = useState<VoterIdentityItem[]>([]);
  const [identitiesLoading, setIdentitiesLoading] = useState(false);
  const [identitiesError, setIdentitiesError] = useState<string | null>(null);
  const [identitiesPage, setIdentitiesPage] = useState(1);
  const [identitiesTotalPages, setIdentitiesTotalPages] = useState(1);
  const [identitiesTotal, setIdentitiesTotal] = useState(0);

  // Voter information profiles state
  const [profiles, setProfiles] = useState<AdminVoterProfileItem[]>([]);
  const [profilesLoading, setProfilesLoading] = useState(false);
  const [profilesError, setProfilesError] = useState<string | null>(null);
  const [profilesPage, setProfilesPage] = useState(1);
  const [profilesTotalPages, setProfilesTotalPages] = useState(1);
  const [profilesTotal, setProfilesTotal] = useState(0);
  const [profileSearchInput, setProfileSearchInput] = useState('');
  const [profileSearchQuery, setProfileSearchQuery] = useState('');
  const [profileVoteStatus, setProfileVoteStatus] = useState('all');

  // Manual vote review modal
  const [reviewTarget, setReviewTarget] = useState<{
    vote: VoteRecordItem;
    decision: 'approved' | 'rejected';
  } | null>(null);
  const [reviewReason, setReviewReason] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewActionError, setReviewActionError] = useState<string | null>(null);

  // Soft delete single vote confirmation
  const [deleteVoteTarget, setDeleteVoteTarget] = useState<VoteRecordItem | null>(null);
  const [deletePreviewCount, setDeletePreviewCount] = useState<number | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deletingVote, setDeletingVote] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadVotes = useCallback(async () => {
    setVotesLoading(true);
    setVotesError(null);
    try {
      const riskLevelParam =
        fraudFilter === 'normal'
          ? 'normal'
          : fraudFilter === 'suspicious'
            ? 'suspicious'
            : fraudFilter === 'high_risk'
              ? 'high_risk,critical'
              : undefined;
      const reviewStatusParam =
        fraudFilter === 'pending_review'
          ? 'pending_review'
          : fraudFilter === 'reviewed'
            ? 'reviewed'
            : undefined;

      const res = await apiClient.get<{
        ok: boolean;
        items: VoteRecordItem[];
        duplicateAttemptCount: number;
        reviewCounts?: {
          pendingReview: number;
          suspicious: number;
          highRisk: number;
          reviewed: number;
        };
        participantSummary: ParticipantSummaryItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/votes', {
        params: {
          page: votesPage,
          limit: 20,
          includeDeleted: includeDeleted ? 'true' : 'false',
          ...(riskLevelParam ? { riskLevel: riskLevelParam } : {}),
          ...(reviewStatusParam ? { reviewStatus: reviewStatusParam } : {}),
          ...(searchQuery ? { search: searchQuery } : {}),
          ...(influencerFilter ? { influencerId: influencerFilter } : {}),
          ...(dateFrom ? { dateFrom: istDateStartIso(dateFrom) } : {}),
          ...(dateTo ? { dateTo: istDateEndIso(dateTo) } : {}),
        },
      });
      setVotes(res.data.items);
      setDuplicateAttempts(res.data.duplicateAttemptCount);
      if (res.data.reviewCounts) {
        setReviewCounts(res.data.reviewCounts);
      }
      setParticipantSummary(res.data.participantSummary);
      setVotesTotalPages(res.data.pagination.totalPages);
      setVotesTotal(res.data.pagination.total);
    } catch (err) {
      setVotesError(getApiErrorMessage(err, 'Failed to load vote records.'));
    } finally {
      setVotesLoading(false);
    }
  }, [
    votesPage,
    fraudFilter,
    searchQuery,
    influencerFilter,
    dateFrom,
    dateTo,
    includeDeleted,
  ]);

  const loadIdentities = useCallback(async () => {
    setIdentitiesLoading(true);
    setIdentitiesError(null);
    try {
      const res = await apiClient.get<{
        ok: boolean;
        items: VoterIdentityItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/voter-identities', {
        params: { page: identitiesPage, limit: 25 },
      });
      setIdentities(res.data.items);
      setIdentitiesTotalPages(res.data.pagination.totalPages);
      setIdentitiesTotal(res.data.pagination.total);
    } catch (err) {
      setIdentitiesError(getApiErrorMessage(err, 'Failed to load voter identities.'));
    } finally {
      setIdentitiesLoading(false);
    }
  }, [identitiesPage]);

  const loadProfiles = useCallback(async () => {
    setProfilesLoading(true);
    setProfilesError(null);
    try {
      const res = await apiClient.get<{
        ok: boolean;
        items: AdminVoterProfileItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/voter-profiles', {
        params: {
          page: profilesPage,
          limit: 20,
          voteStatus: profileVoteStatus,
          ...(profileSearchQuery ? { search: profileSearchQuery } : {}),
        },
      });
      setProfiles(res.data.items);
      setProfilesTotalPages(res.data.pagination.totalPages);
      setProfilesTotal(res.data.pagination.total);
    } catch (err) {
      setProfilesError(
        getApiErrorMessage(err, 'Failed to load voter information records.')
      );
    } finally {
      setProfilesLoading(false);
    }
  }, [profilesPage, profileVoteStatus, profileSearchQuery]);

  useEffect(() => {
    void loadVotes();
  }, [loadVotes]);

  useEffect(() => {
    if (activeTab === 'identities') {
      void loadIdentities();
    } else if (activeTab === 'profiles') {
      void loadProfiles();
    }
  }, [activeTab, loadIdentities, loadProfiles]);

  const triggerExport = (
    dataset: 'votes' | 'voters' | 'voter_profiles',
    format: 'csv' | 'xlsx'
  ) => {
    const url = `${clientEnv.apiBaseUrl}/admin/exports/download?dataset=${dataset}&format=${format}&includeDeleted=${includeDeleted ? 'true' : 'false'}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const openReviewDialog = (
    vote: VoteRecordItem,
    decision: 'approved' | 'rejected'
  ) => {
    setReviewActionError(null);
    setReviewReason(
      decision === 'approved'
        ? 'Verified legitimate voter activity after admin review'
        : ''
    );
    setReviewTarget({ vote, decision });
  };

  const confirmReviewDecision = async () => {
    if (!reviewTarget || submittingReview) return;
    const trimmed = reviewReason.trim();
    if (reviewTarget.decision === 'rejected' && trimmed.length < 3) {
      setReviewActionError('Please enter a short rejection reason (at least 3 characters).');
      return;
    }

    setSubmittingReview(true);
    setReviewActionError(null);
    try {
      await apiClient.patch(`/admin/votes/${reviewTarget.vote.id}/review`, {
        decision: reviewTarget.decision,
        expectedStatus: reviewTarget.vote.reviewStatus,
        ...(trimmed ? { reason: trimmed } : {}),
      });
      setReviewTarget(null);
      setReviewReason('');
      await loadVotes();
    } catch (err) {
      setReviewActionError(getApiErrorMessage(err, 'Failed to record vote review decision.'));
    } finally {
      setSubmittingReview(false);
    }
  };

  const initiateSoftDeleteVote = async (vote: VoteRecordItem) => {
    setDeleteError(null);
    setDeleteReason('Operational vote removal requested by administrator');
    try {
      const preview = await apiClient.post<{
        ok: boolean;
        preview: { affectedCount: number };
      }>('/admin/deletions/preview', {
        resource: 'votes',
        mode: 'soft',
        filter: { ids: [vote.id] },
      });
      setDeletePreviewCount(preview.data.preview.affectedCount);
      setDeleteVoteTarget(vote);
    } catch (err) {
      setDeleteError(getApiErrorMessage(err, 'Failed to preview vote deletion.'));
    }
  };

  const confirmSoftDeleteVote = async () => {
    if (!deleteVoteTarget || deletePreviewCount === null || deletingVote) return;
    setDeletingVote(true);
    setDeleteError(null);
    try {
      await apiClient.post('/admin/deletions/execute', {
        resource: 'votes',
        mode: 'soft',
        confirmCount: deletePreviewCount,
        reason: deleteReason.trim() || 'Operational vote archive',
        filter: { ids: [deleteVoteTarget.id] },
      });
      setDeleteVoteTarget(null);
      setDeletePreviewCount(null);
      await loadVotes();
    } catch (err) {
      setDeleteError(getApiErrorMessage(err, 'Failed to soft-delete vote record.'));
      setDeleteVoteTarget(null);
    } finally {
      setDeletingVote(false);
    }
  };

  const handleFilterSubmit = (e: FormEvent) => {
    e.preventDefault();
    setVotesPage(1);
    setSearchQuery(searchInput.trim());
  };

  const handleProfileFilterSubmit = (e: FormEvent) => {
    e.preventDefault();
    setProfilesPage(1);
    setProfileSearchQuery(profileSearchInput.trim());
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E5D8C0] pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            One-Vote Ledger &amp; IP Fraud Review
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
            Voters &amp; Vote Management
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => triggerExport('votes', 'csv')}
            className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-xs font-semibold text-[#1F1A17] hover:bg-[#F3ECDE]"
          >
            Export Votes CSV
          </button>
          <button
            type="button"
            onClick={() => triggerExport('votes', 'xlsx')}
            className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-xs font-semibold text-[#1F1A17] hover:bg-[#F3ECDE]"
          >
            Export Votes Excel
          </button>
          <button
            type="button"
            onClick={() => triggerExport('voter_profiles', 'csv')}
            className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-xs font-semibold text-[#1F1A17] hover:bg-[#F3ECDE]"
          >
            Export Voter Profiles
          </button>
          <button
            type="button"
            onClick={() => triggerExport('voters', 'csv')}
            className="rounded-lg bg-[#1F1A17] px-3.5 py-2 text-xs font-semibold text-[#FAF6EE]"
          >
            Export Voter Ledger
          </button>
        </div>
      </div>

      {/* KPI Banner */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E5D8C0] bg-white p-4">
          <p className="text-xs uppercase tracking-wider text-[#75685D]">
            Matching Votes
          </p>
          <p className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
            {votesTotal.toLocaleString('en-IN')}
          </p>
        </div>
        <div className="rounded-xl border border-[#E5D8C0] bg-white p-4">
          <p className="text-xs uppercase tracking-wider text-[#75685D]">
            Pending Review Votes
          </p>
          <p className="mt-1 font-display text-3xl font-bold text-amber-800">
            {reviewCounts.pendingReview.toLocaleString('en-IN')}
          </p>
        </div>
        <div className="rounded-xl border border-[#E5D8C0] bg-white p-4">
          <p className="text-xs uppercase tracking-wider text-[#75685D]">
            High / Critical Risk
          </p>
          <p className="mt-1 font-display text-3xl font-bold text-[#B4431F]">
            {reviewCounts.highRisk.toLocaleString('en-IN')}
          </p>
        </div>
        <div className="rounded-xl border border-[#E5D8C0] bg-white p-4">
          <p className="text-xs uppercase tracking-wider text-[#75685D]">
            Duplicate Blocks
          </p>
          <p className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
            {duplicateAttempts.toLocaleString('en-IN')}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-[#E5D8C0] bg-[#F3ECDE] px-4 py-3 text-xs text-[#4A4039]">
        <strong className="text-[#1F1A17]">Smart IP &amp; Device Fraud Policy:</strong>{' '}
        1–3 distinct accounts per IP = Normal; 4–7 = Suspicious monitoring (genuine shared Wi-Fi
        never blocked); 8+ accounts per IP or repeated `am_install_id` switching enters Pending
        Review and is excluded from the official leaderboard unless explicitly approved.
      </div>

      {/* Tabs */}
      <div className="inline-flex rounded-lg border border-[#E5D8C0] bg-[#F3ECDE] p-1">
        {(
          [
            { key: 'votes', label: 'Vote History & Review' },
            { key: 'profiles', label: 'Voter Information' },
            { key: 'identities', label: 'Voter Identity Ledger' },
            { key: 'summary', label: 'Counted Totals' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`rounded-md px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider transition-colors ${
              activeTab === tab.key
                ? 'bg-[#1F1A17] text-[#FAF6EE]'
                : 'text-[#4A4039] hover:text-[#1F1A17]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {deleteError ? <ErrorBanner message={deleteError} /> : null}
      {reviewActionError && !reviewTarget ? (
        <ErrorBanner message={reviewActionError} />
      ) : null}

      {activeTab === 'votes' ? (
        <div className="space-y-4">
          {/* Fraud & Review Quick Filters */}
          <div className="flex flex-wrap gap-2">
            {(
              [
                { key: 'all', label: 'All Votes' },
                { key: 'normal', label: 'Normal' },
                {
                  key: 'suspicious',
                  label: `Suspicious (${reviewCounts.suspicious})`,
                },
                {
                  key: 'high_risk',
                  label: `High Risk (${reviewCounts.highRisk})`,
                },
                {
                  key: 'pending_review',
                  label: `Pending Review (${reviewCounts.pendingReview})`,
                },
                {
                  key: 'reviewed',
                  label: `Reviewed (${reviewCounts.reviewed})`,
                },
              ] as const
            ).map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => {
                  setFraudFilter(preset.key);
                  setVotesPage(1);
                }}
                className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  fraudFilter === preset.key
                    ? 'border-[#B4431F] bg-[#B4431F] text-[#FAF6EE]'
                    : 'border-[#E5D8C0] bg-white text-[#4A4039] hover:border-[#B4431F]'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={handleFilterSubmit}
            className="grid gap-3 rounded-xl border border-[#E5D8C0] bg-white p-4 sm:grid-cols-2 lg:grid-cols-5"
          >
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Name, email, phone, or ID..."
              className="rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
            />
            <select
              aria-label="Filter by participant"
              value={influencerFilter}
              onChange={(e) => {
                setInfluencerFilter(e.target.value);
                setVotesPage(1);
              }}
              className="rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
            >
              <option value="">All Participants</option>
              {participantSummary.map((p) => (
                <option key={p.influencerId} value={p.influencerId}>
                  {p.influencerName} ({p.voteCount})
                </option>
              ))}
            </select>
            <input
              type="date"
              aria-label="From date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setVotesPage(1);
              }}
              className="rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm"
            />
            <input
              type="date"
              aria-label="To date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setVotesPage(1);
              }}
              className="rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm"
            />
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs text-[#4A4039]">
                <input
                  type="checkbox"
                  checked={includeDeleted}
                  onChange={(e) => {
                    setIncludeDeleted(e.target.checked);
                    setVotesPage(1);
                  }}
                />
                Archived
              </label>
              <button
                type="submit"
                className="rounded-lg bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
              >
                Filter
              </button>
            </div>
          </form>

          {votesError ? (
            <ErrorBanner message={votesError} onRetry={() => void loadVotes()} />
          ) : null}

          {votesLoading ? (
            <TableSkeleton rows={6} cols={6} />
          ) : votes.length === 0 ? (
            <EmptyState
              title="No vote records found"
              description="No votes match the current risk, review, search, or date filters."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] uppercase tracking-wider text-[#5A4F46]">
                    <tr>
                      <th className="px-4 py-3">Voter &amp; Masked IDs</th>
                      <th className="px-4 py-3">Participant</th>
                      <th className="px-4 py-3">IP &amp; Device Signals</th>
                      <th className="px-4 py-3">Voted At (IST)</th>
                      <th className="px-4 py-3">Review Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5D8C0]">
                    {votes.map((v) => (
                      <tr key={v.id} className="hover:bg-[#FAF6EE]/60">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-[#1F1A17]">{v.voterName}</p>
                          <p className="text-[#75685D]">{v.voterEmail}</p>
                          {v.voterAge !== null && v.voterAge !== undefined ? (
                            <div className="mt-1 space-y-0.5 text-[11px] text-[#4A4039]">
                              <p>
                                Age <strong>{v.voterAge}</strong> · {v.voterPhone}
                              </p>
                              <p className="max-w-xs line-clamp-2 text-[#5A4F46]">
                                {v.voterAddress}
                              </p>
                            </div>
                          ) : (
                            <p className="mt-0.5 text-[10px] text-[#75685D]">
                              Details: Historical / Not recorded
                            </p>
                          )}
                          {v.ipHashPrefix ? (
                            <p className="mt-0.5 font-mono text-[10px] text-[#75685D]">
                              IP {v.ipHashPrefix}
                              {v.installHashPrefix ? ` · Dev ${v.installHashPrefix}` : ''}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 font-medium text-[#1F1A17]">
                          {v.influencerName}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge
                              status={v.riskLevel}
                              label={`${RISK_LABEL_MAP[v.riskLevel] ?? v.riskLevel} (${v.riskScore})`}
                            />
                          </div>
                          <p className="mt-1 text-[11px] text-[#4A4039]">
                            IP accts: <strong>{v.ipDistinctAccounts24h}</strong>/24h ·{' '}
                            {v.ipDistinctAccountsLifetime} total · Install:{' '}
                            <strong>{v.installDistinctAccounts24h}</strong>/24h
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                            {v.geoDecision ? (
                              <StatusBadge
                                status={v.geoDecision}
                                label={`Country: ${v.geoCountryCode ?? '—'}`}
                              />
                            ) : (
                              <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[#75685D]">
                                Geo: Historical / Not recorded
                              </span>
                            )}
                            {v.anonymizerDecision ? (
                              <StatusBadge
                                status={v.anonymizerDecision}
                                label={
                                  v.anonymizerDecision === 'clear'
                                    ? 'VPN Check: Clear'
                                    : v.anonymizerDecision === 'detected'
                                      ? 'VPN Check: Flagged'
                                      : 'VPN Check: Unavailable'
                                }
                              />
                            ) : null}
                          </div>
                          {v.geoCheckedAt ? (
                            <p className="mt-0.5 text-[10px] text-[#75685D]">
                              Checked: {formatIstDateTime(v.geoCheckedAt)}
                            </p>
                          ) : null}
                          {v.riskSignals.length > 0 ? (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {v.riskSignals.map((sig) => (
                                <span
                                  key={sig}
                                  className="rounded border border-[#E5D8C0] bg-[#FAF6EE] px-1.5 py-0.5 font-mono text-[10px] text-[#5A4F46]"
                                >
                                  {sig}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-[#4A4039]">
                          {formatIstDateTime(v.votedAt)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge
                            status={v.deletedAt ? 'inactive' : v.reviewStatus}
                            label={
                              v.deletedAt
                                ? 'Archived'
                                : REVIEW_LABEL_MAP[v.reviewStatus] ?? v.reviewStatus
                            }
                          />
                          {v.reviewedAt ? (
                            <p className="mt-1 text-[10px] text-[#75685D]">
                              Reviewed {formatIstDateTime(v.reviewedAt)}
                              {v.reviewedByName ? ` by ${v.reviewedByName}` : ''}
                            </p>
                          ) : null}
                          {v.reviewReason ? (
                            <p className="mt-0.5 text-[10px] text-[#5A4F46]">
                              {v.reviewReason}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {!v.deletedAt ? (
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              {v.reviewStatus !== 'approved' ? (
                                <button
                                  type="button"
                                  onClick={() => openReviewDialog(v, 'approved')}
                                  className="rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-900 hover:bg-emerald-100"
                                >
                                  Approve
                                </button>
                              ) : null}
                              {v.reviewStatus !== 'rejected' ? (
                                <button
                                  type="button"
                                  onClick={() => openReviewDialog(v, 'rejected')}
                                  className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 font-semibold text-amber-900 hover:bg-amber-100"
                                >
                                  Reject
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => void initiateSoftDeleteVote(v)}
                                className="rounded border border-[#B4431F]/40 px-2.5 py-1 font-semibold text-[#8E3012] hover:bg-red-50"
                              >
                                Archive
                              </button>
                            </div>
                          ) : (
                            <span className="text-[#75685D]">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={votesPage}
                totalPages={votesTotalPages}
                total={votesTotal}
                onPageChange={setVotesPage}
              />
            </div>
          )}
        </div>
      ) : activeTab === 'profiles' ? (
        <div className="space-y-4">
          <form
            onSubmit={handleProfileFilterSubmit}
            className="grid gap-3 rounded-xl border border-[#E5D8C0] bg-white p-4 sm:grid-cols-3"
          >
            <input
              type="search"
              value={profileSearchInput}
              onChange={(e) => setProfileSearchInput(e.target.value)}
              placeholder="Search voter name, verified email, or phone..."
              className="rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none sm:col-span-2"
            />
            <div className="flex items-center gap-2">
              <select
                aria-label="Filter by vote status"
                value={profileVoteStatus}
                onChange={(e) => {
                  setProfileVoteStatus(e.target.value);
                  setProfilesPage(1);
                }}
                className="w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
              >
                <option value="all">All Vote Statuses</option>
                <option value="approved">Approved Votes</option>
                <option value="pending_review">Pending Review</option>
                <option value="rejected">Rejected Votes</option>
                <option value="not_voted">Profile Saved · Not Yet Voted</option>
              </select>
              <button
                type="submit"
                className="shrink-0 rounded-lg bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
              >
                Search
              </button>
            </div>
          </form>

          {profilesError ? (
            <ErrorBanner
              message={profilesError}
              onRetry={() => void loadProfiles()}
            />
          ) : null}

          {profilesLoading ? (
            <TableSkeleton rows={6} cols={6} />
          ) : profiles.length === 0 ? (
            <EmptyState
              title="No voter information profiles found"
              description="Submitted encrypted voter profiles appear here for authorized administrators. Historical votes recorded prior to mandatory profile collection have no fabricated details."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] uppercase tracking-wider text-[#5A4F46]">
                    <tr>
                      <th className="px-4 py-3">Voter &amp; Verified Email</th>
                      <th className="px-4 py-3">Age &amp; Phone</th>
                      <th className="px-4 py-3">Full Residential Address</th>
                      <th className="px-4 py-3">Geo &amp; Anonymizer</th>
                      <th className="px-4 py-3">Vote &amp; Review Status</th>
                      <th className="px-4 py-3">Submitted / Voted (IST)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5D8C0]">
                    {profiles.map((p) => (
                      <tr key={p.id} className="hover:bg-[#FAF6EE]/60">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-[#1F1A17]">{p.fullName}</p>
                          <p className="text-[#75685D]">{p.verifiedEmail}</p>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-[#1F1A17]">
                          <p>
                            Age: <strong>{p.age}</strong>
                          </p>
                          <p className="font-mono text-[11px] text-[#4A4039]">
                            {p.phone}
                          </p>
                        </td>
                        <td className="max-w-xs px-4 py-3 text-[#4A4039]">
                          {p.residentialAddress}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1.5 text-[10px]">
                            {p.geoDecision ? (
                              <StatusBadge
                                status={p.geoDecision}
                                label={`Country: ${p.geoCountryCode ?? '—'}`}
                              />
                            ) : (
                              <span className="text-[#75685D]">—</span>
                            )}
                            {p.anonymizerDecision ? (
                              <StatusBadge
                                status={p.anonymizerDecision}
                                label={
                                  p.anonymizerDecision === 'clear'
                                    ? 'VPN: Clear'
                                    : p.anonymizerDecision === 'detected'
                                      ? 'VPN: Flagged'
                                      : 'VPN: Unavailable'
                                }
                              />
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge
                            status={p.voteStatus}
                            label={REVIEW_LABEL_MAP[p.voteStatus] ?? p.voteStatus}
                          />
                          {p.influencerName ? (
                            <p className="mt-1 text-[11px] font-medium text-[#4A4039]">
                              For: {p.influencerName}
                            </p>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-[#4A4039]">
                          <p>Profile: {formatIstDateTime(p.submittedAt)}</p>
                          {p.votedAt ? (
                            <p className="text-[11px] text-[#75685D]">
                              Voted: {formatIstDateTime(p.votedAt)}
                            </p>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={profilesPage}
                totalPages={profilesTotalPages}
                total={profilesTotal}
                onPageChange={setProfilesPage}
              />
            </div>
          )}
        </div>
      ) : activeTab === 'identities' ? (
        <div className="space-y-4">
          {identitiesError ? (
            <ErrorBanner
              message={identitiesError}
              onRetry={() => void loadIdentities()}
            />
          ) : null}
          {identitiesLoading ? (
            <TableSkeleton rows={6} cols={5} />
          ) : identities.length === 0 ? (
            <EmptyState
              title="No voter identities recorded"
              description="Verified Google OAuth voter identity records appear here after votes are persisted."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] uppercase tracking-wider text-[#5A4F46]">
                    <tr>
                      <th className="px-4 py-3">Ledger ID</th>
                      <th className="px-4 py-3">Protected Sub Hash</th>
                      <th className="px-4 py-3">Vote ID</th>
                      <th className="px-4 py-3">Risk Score</th>
                      <th className="px-4 py-3">Voted At (IST)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5D8C0]">
                    {identities.map((idDoc) => (
                      <tr key={idDoc.id} className="hover:bg-[#FAF6EE]/60">
                        <td className="px-4 py-3 font-mono text-[#1F1A17]">
                          {idDoc.id}
                        </td>
                        <td className="px-4 py-3 font-mono text-[#5A4F46]">
                          {idDoc.protectedSubPrefix}
                        </td>
                        <td className="px-4 py-3 font-mono text-[#5A4F46]">
                          {idDoc.voteId}
                        </td>
                        <td className="px-4 py-3 font-semibold text-[#1F1A17]">
                          {idDoc.deviceRiskScore}
                        </td>
                        <td className="px-4 py-3 text-[#4A4039]">
                          {formatIstDateTime(idDoc.votedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={identitiesPage}
                totalPages={identitiesTotalPages}
                total={identitiesTotal}
                onPageChange={setIdentitiesPage}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
          {participantSummary.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No counted participant votes yet"
                description="Official approved votes per participant appear here (pending review and rejected votes are excluded)."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] text-xs uppercase tracking-wider text-[#5A4F46]">
                  <tr>
                    <th className="px-4 py-3">Participant</th>
                    <th className="px-4 py-3">Award Category</th>
                    <th className="px-4 py-3">Official Valid Votes</th>
                    <th className="px-4 py-3">Latest Vote (IST)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5D8C0]">
                  {participantSummary.map((row) => (
                    <tr key={row.influencerId}>
                      <td className="px-4 py-3 font-semibold text-[#1F1A17]">
                        {row.influencerName}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A4F46]">
                        {row.awardCategory ?? 'Unassigned'}
                      </td>
                      <td className="px-4 py-3 font-display text-xl font-bold text-[#B4431F]">
                        {row.voteCount.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A4F46]">
                        {formatIstDateTime(row.latestVoteAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(reviewTarget)}
        title={
          reviewTarget?.decision === 'approved'
            ? 'Approve Vote for Official Leaderboard?'
            : 'Reject Flagged Vote?'
        }
        description={
          reviewTarget?.decision === 'approved'
            ? `Approve vote by ${reviewTarget?.vote.voterName} (${reviewTarget?.vote.voterEmail}) for ${reviewTarget?.vote.influencerName}. It will be counted immediately in the official category leaderboard.`
            : `Reject vote by ${reviewTarget?.vote.voterName} (${reviewTarget?.vote.voterEmail}) for ${reviewTarget?.vote.influencerName}. It will remain excluded from the official leaderboard while preserving the permanent one-vote ledger.`
        }
        confirmLabel={
          reviewTarget?.decision === 'approved' ? 'Approve Vote' : 'Reject Vote'
        }
        tone={reviewTarget?.decision === 'rejected' ? 'danger' : 'primary'}
        loading={submittingReview}
        onConfirm={() => void confirmReviewDecision()}
        onCancel={() => {
          setReviewTarget(null);
          setReviewReason('');
          setReviewActionError(null);
        }}
      >
        <div className="space-y-2">
          <label
            htmlFor="vote-review-reason-input"
            className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
          >
            {reviewTarget?.decision === 'rejected'
              ? 'Rejection Reason (Required) *'
              : 'Verification Note (Optional)'}
          </label>
          <textarea
            id="vote-review-reason-input"
            rows={2}
            value={reviewReason}
            disabled={submittingReview}
            onChange={(e) => setReviewReason(e.target.value)}
            placeholder="Record audit note for this vote review decision..."
            className="w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-xs text-[#1F1A17] focus:border-[#B4431F] focus:outline-none"
          />
          {reviewActionError ? (
            <p className="text-xs font-medium text-[#8E3012]">{reviewActionError}</p>
          ) : null}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={Boolean(deleteVoteTarget)}
        title="Archive Operational Vote Record?"
        description={`This will soft-delete ${deletePreviewCount ?? 1} vote record(s) for ${deleteVoteTarget?.voterName}. The permanent VoterIdentity ledger remains intact so this Google account still cannot vote again.`}
        confirmLabel="Archive Vote"
        tone="danger"
        loading={deletingVote}
        onConfirm={() => void confirmSoftDeleteVote()}
        onCancel={() => {
          setDeleteVoteTarget(null);
          setDeletePreviewCount(null);
        }}
      />
    </div>
  );
}
