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

type VotersTab = 'votes' | 'identities' | 'summary';

interface VoteRecordItem {
  id: string;
  voterIdentityId: string;
  voterName: string;
  voterEmail: string;
  influencerId: string;
  influencerName: string;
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

export function AdminVotersPage() {
  const [activeTab, setActiveTab] = useState<VotersTab>('votes');

  // Votes state
  const [votes, setVotes] = useState<VoteRecordItem[]>([]);
  const [participantSummary, setParticipantSummary] = useState<ParticipantSummaryItem[]>([]);
  const [duplicateAttempts, setDuplicateAttempts] = useState(0);
  const [votesLoading, setVotesLoading] = useState(true);
  const [votesError, setVotesError] = useState<string | null>(null);
  const [votesPage, setVotesPage] = useState(1);
  const [votesTotalPages, setVotesTotalPages] = useState(1);
  const [votesTotal, setVotesTotal] = useState(0);

  // Filters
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
      const res = await apiClient.get<{
        ok: boolean;
        items: VoteRecordItem[];
        duplicateAttemptCount: number;
        participantSummary: ParticipantSummaryItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/votes', {
        params: {
          page: votesPage,
          limit: 20,
          includeDeleted: includeDeleted ? 'true' : 'false',
          ...(searchQuery ? { search: searchQuery } : {}),
          ...(influencerFilter ? { influencerId: influencerFilter } : {}),
          ...(dateFrom ? { dateFrom: istDateStartIso(dateFrom) } : {}),
          ...(dateTo ? { dateTo: istDateEndIso(dateTo) } : {}),
        },
      });
      setVotes(res.data.items);
      setDuplicateAttempts(res.data.duplicateAttemptCount);
      setParticipantSummary(res.data.participantSummary);
      setVotesTotalPages(res.data.pagination.totalPages);
      setVotesTotal(res.data.pagination.total);
    } catch (err) {
      setVotesError(getApiErrorMessage(err, 'Failed to load vote records.'));
    } finally {
      setVotesLoading(false);
    }
  }, [votesPage, searchQuery, influencerFilter, dateFrom, dateTo, includeDeleted]);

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

  useEffect(() => {
    void loadVotes();
  }, [loadVotes]);

  useEffect(() => {
    if (activeTab === 'identities') {
      void loadIdentities();
    }
  }, [activeTab, loadIdentities]);

  const triggerExport = (dataset: 'votes' | 'voters', format: 'csv' | 'xlsx') => {
    const url = `${clientEnv.apiBaseUrl}/admin/exports/download?dataset=${dataset}&format=${format}&includeDeleted=${includeDeleted ? 'true' : 'false'}`;
    window.open(url, '_blank', 'noopener,noreferrer');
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E5D8C0] pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            One-Vote Ledger &amp; Telemetry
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
            onClick={() => triggerExport('voters', 'csv')}
            className="rounded-lg bg-[#1F1A17] px-3.5 py-2 text-xs font-semibold text-[#FAF6EE]"
          >
            Export Voter Ledger
          </button>
        </div>
      </div>

      {/* KPI Banner */}
      <div className="grid gap-4 sm:grid-cols-3">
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
            Duplicate Vote Attempts Blocked
          </p>
          <p className="mt-1 font-display text-3xl font-bold text-[#B4431F]">
            {duplicateAttempts.toLocaleString('en-IN')}
          </p>
        </div>
        <div className="rounded-xl border border-[#E5D8C0] bg-[#F3ECDE] p-4 text-xs text-[#4A4039]">
          <p className="font-semibold text-[#1F1A17]">Permanent Identity Ledger</p>
          <p className="mt-1">
            `VoterIdentity` enforcement records cannot be deleted through operational
            controls. Soft-deleting an operational vote never enables a second vote.
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="inline-flex rounded-lg border border-[#E5D8C0] bg-[#F3ECDE] p-1">
        {(
          [
            { key: 'votes', label: 'Vote History' },
            { key: 'identities', label: 'Voter Identity Ledger' },
            { key: 'summary', label: 'Participant Totals' },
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

      {activeTab === 'votes' ? (
        <div className="space-y-4">
          <form
            onSubmit={handleFilterSubmit}
            className="grid gap-3 rounded-xl border border-[#E5D8C0] bg-white p-4 sm:grid-cols-2 lg:grid-cols-5"
          >
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Voter name, email, or ID..."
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
            <TableSkeleton rows={6} cols={5} />
          ) : votes.length === 0 ? (
            <EmptyState
              title="No vote records found"
              description="No votes match the current search or date filters."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] uppercase tracking-wider text-[#5A4F46]">
                    <tr>
                      <th className="px-4 py-3">Voter</th>
                      <th className="px-4 py-3">Participant</th>
                      <th className="px-4 py-3">Identity ID</th>
                      <th className="px-4 py-3">Voted At (IST)</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5D8C0]">
                    {votes.map((v) => (
                      <tr key={v.id} className="hover:bg-[#FAF6EE]/60">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-[#1F1A17]">{v.voterName}</p>
                          <p className="text-[#75685D]">{v.voterEmail}</p>
                        </td>
                        <td className="px-4 py-3 font-medium text-[#1F1A17]">
                          {v.influencerName}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-[#5A4F46]">
                          {v.voterIdentityId}
                        </td>
                        <td className="px-4 py-3 text-[#4A4039]">
                          {formatIstDateTime(v.votedAt)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge
                            status={v.deletedAt ? 'inactive' : 'active'}
                            label={v.deletedAt ? 'Archived' : 'Valid'}
                          />
                        </td>
                        <td className="px-4 py-3 text-right">
                          {!v.deletedAt ? (
                            <button
                              type="button"
                              onClick={() => void initiateSoftDeleteVote(v)}
                              className="rounded border border-[#B4431F]/40 px-2.5 py-1 font-semibold text-[#8E3012] hover:bg-red-50"
                            >
                              Archive
                            </button>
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
                title="No participant vote totals yet"
                description="Approved participants with recorded votes appear here."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] text-xs uppercase tracking-wider text-[#5A4F46]">
                  <tr>
                    <th className="px-4 py-3">Participant</th>
                    <th className="px-4 py-3">Award Category</th>
                    <th className="px-4 py-3">Active Votes</th>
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
