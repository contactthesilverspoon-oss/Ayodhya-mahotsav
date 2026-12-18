import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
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
  ALL_PARTICIPANT_CATEGORIES,
  AWARD_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
  type AwardCategory,
  type ParticipantAwardCategory,
} from '../../constants/awards';
import { useStaffAuth } from '../../context/StaffAuthContext';
import {
  apiClient,
  formatIstDateTime,
  getApiErrorMessage,
} from '../../lib/api';

type InfluencerTab = 'pending' | 'approved' | 'rejected' | 'all';

interface AssignedMediator {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'mediator';
}

interface InfluencerItem {
  id: string;
  fullName: string;
  slug: string;
  awardCategory: ParticipantAwardCategory;
  profilePhotoUrl: string;
  instagramUrl: string;
  email: string;
  phone: string;
  bio: string | null;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  rejectionReason: string | null;
  reviewedAt: string | null;
  isActive: boolean;
  publicLinkActive: boolean;
  voteCount: number;
  registrationSource?: 'direct' | 'code';
  assignedMediator: AssignedMediator | null;
  codeLast4: string | null;
  createdAt: string;
}

interface InfluencerDetail extends InfluencerItem {
  reviewedByName: string | null;
  codeLabel: string | null;
  updatedAt: string;
}

const TABS: Array<{ key: InfluencerTab; label: string }> = [
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all', label: 'All' },
];

export function StaffInfluencersPage() {
  const { user } = useStaffAuth();
  const isAdmin = user?.role === 'admin';
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTabParam = searchParams.get('status');
  const initialTab: InfluencerTab =
    initialTabParam === 'pending' ||
    initialTabParam === 'approved' ||
    initialTabParam === 'rejected' ||
    initialTabParam === 'all'
      ? initialTabParam
      : 'pending';

  const [activeTab, setActiveTab] = useState<InfluencerTab>(initialTab);
  const [categoryFilter, setCategoryFilter] = useState<
    'all' | ParticipantAwardCategory
  >('all');
  const [items, setItems] = useState<InfluencerItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Detail modal
  const [detail, setDetail] = useState<InfluencerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Edit details state
  const [editMode, setEditMode] = useState(false);
  const [editFullName, setEditFullName] = useState('');
  const [editCategory, setEditCategory] = useState<AwardCategory | ''>('');
  const [editInstagramUrl, setEditInstagramUrl] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editBio, setEditBio] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [approveCategory, setApproveCategory] = useState<AwardCategory | ''>('');

  // Reject form state
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  // Confirmation dialog state
  const [confirmAction, setConfirmAction] = useState<
    | { type: 'approve' }
    | { type: 'reject' }
    | { type: 'toggleLink'; nextValue: boolean }
    | { type: 'toggleActive'; nextValue: boolean }
    | { type: 'softDelete'; affectedCount: number }
    | null
  >(null);
  const [mutating, setMutating] = useState(false);

  const loadInfluencers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{
        ok: boolean;
        items: InfluencerItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/staff/influencers', {
        params: {
          page,
          limit: 15,
          ...(activeTab !== 'all' ? { status: activeTab } : {}),
          ...(categoryFilter !== 'all' ? { category: categoryFilter } : {}),
          ...(searchQuery ? { search: searchQuery } : {}),
        },
      });
      setItems(res.data.items);
      setTotalPages(res.data.pagination.totalPages);
      setTotal(res.data.pagination.total);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load creator registrations.'));
    } finally {
      setLoading(false);
    }
  }, [page, activeTab, categoryFilter, searchQuery]);

  useEffect(() => {
    void loadInfluencers();
  }, [loadInfluencers]);

  const openDetail = async (id: string) => {
    setDetailLoading(true);
    setDetailError(null);
    setActionError(null);
    setEditMode(false);
    setShowRejectBox(false);
    setRejectReason('');
    setCopiedLink(false);

    try {
      const res = await apiClient.get<{ ok: boolean; influencer: InfluencerDetail }>(
        `/staff/influencers/${id}`
      );
      const inf = res.data.influencer;
      setDetail(inf);
      setEditFullName(inf.fullName);
      const validCat = (AWARD_CATEGORIES as readonly string[]).includes(
        inf.awardCategory
      )
        ? (inf.awardCategory as AwardCategory)
        : '';
      setEditCategory(validCat);
      setApproveCategory(validCat);
      setEditInstagramUrl(inf.instagramUrl);
      setEditEmail(inf.email);
      setEditPhone(inf.phone);
      setEditBio(inf.bio ?? '');
    } catch (err) {
      setDetailError(getApiErrorMessage(err, 'Failed to load registration details.'));
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || savingEdit || !isAdmin) return;
    setSavingEdit(true);
    setActionError(null);

    try {
      await apiClient.patch(`/admin/influencers/${detail.id}`, {
        fullName: editFullName.trim(),
        ...(editCategory ? { awardCategory: editCategory } : {}),
        instagramUrl: editInstagramUrl.trim(),
        email: editEmail.trim(),
        phone: editPhone.trim(),
        bio: editBio.trim() ? editBio.trim() : null,
      });
      setEditMode(false);
      await Promise.all([openDetail(detail.id), loadInfluencers()]);
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to update profile details.'));
    } finally {
      setSavingEdit(false);
    }
  };

  const executeConfirmAction = async () => {
    if (!detail || !confirmAction || mutating || !isAdmin) return;
    setMutating(true);
    setActionError(null);

    try {
      if (confirmAction.type === 'approve') {
        await apiClient.patch(`/admin/influencers/${detail.id}/approve`, {
          ...(approveCategory && approveCategory !== detail.awardCategory
            ? { awardCategory: approveCategory }
            : {}),
        });
      } else if (confirmAction.type === 'reject') {
        await apiClient.patch(`/admin/influencers/${detail.id}/reject`, {
          reason: rejectReason.trim(),
        });
        setShowRejectBox(false);
        setRejectReason('');
      } else if (confirmAction.type === 'toggleLink') {
        await apiClient.patch(`/admin/influencers/${detail.id}`, {
          publicLinkActive: confirmAction.nextValue,
        });
      } else if (confirmAction.type === 'toggleActive') {
        await apiClient.patch(`/admin/influencers/${detail.id}`, {
          isActive: confirmAction.nextValue,
        });
      } else if (confirmAction.type === 'softDelete') {
        await apiClient.post('/admin/deletions/execute', {
          resource: 'influencers',
          mode: 'soft',
          confirmCount: confirmAction.affectedCount,
          reason: `Participant ${detail.fullName} archived from management view`,
          filter: { ids: [detail.id] },
        });
        setConfirmAction(null);
        setDetail(null);
        await loadInfluencers();
        return;
      }

      setConfirmAction(null);
      await Promise.all([openDetail(detail.id), loadInfluencers()]);
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Action could not be completed.'));
      setConfirmAction(null);
    } finally {
      setMutating(false);
    }
  };

  const switchTab = (tab: InfluencerTab) => {
    setActiveTab(tab);
    setPage(1);
    setSearchParams(tab === 'pending' ? {} : { status: tab });
  };

  const votingUrl =
    detail && detail.approvalStatus === 'approved' && detail.isActive && detail.publicLinkActive
      ? `${window.location.origin}/vote/${detail.slug}`
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E5D8C0] pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            {isAdmin ? 'Participant Moderation & Voting Links' : 'Participant Submissions (Read-Only)'}
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
            Participant Management
          </h1>
          <p className="mt-1 text-sm text-[#5A4F46]">
            Review participant registrations. Unique voting links (`/vote/:slug`) activate
            exclusively for administrator-approved and active participants—never in a public directory.
          </p>
        </div>
        {isAdmin ? (
          <a
            href={`${clientEnv.apiBaseUrl}/admin/exports/download?dataset=participants&format=csv`}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 rounded-lg border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17] hover:bg-[#F3ECDE]"
          >
            Download CSV
          </a>
        ) : null}
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex rounded-lg border border-[#E5D8C0] bg-[#F3ECDE] p-1">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => switchTab(tab.key)}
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

        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <select
            aria-label="Filter by award category"
            value={categoryFilter}
            onChange={(e) => {
              setPage(1);
              setCategoryFilter(
                e.target.value as 'all' | ParticipantAwardCategory
              );
            }}
            className="rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
          >
            <option value="all">All Award Categories</option>
            {ALL_PARTICIPANT_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setSearchQuery(searchInput.trim());
            }}
            className="flex flex-1 gap-2 sm:flex-initial"
          >
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name, email, phone..."
              className="w-full rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-sm focus:border-[#B4431F] focus:outline-none sm:w-56"
            />
            <button
              type="submit"
              className="rounded-lg bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
            >
              Search
            </button>
          </form>
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadInfluencers()} /> : null}

      {loading ? (
        <TableSkeleton rows={5} cols={6} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No influencer registrations found"
          description="No submissions match the selected tab and search filter."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] text-xs uppercase tracking-wider text-[#5A4F46]">
                <tr>
                  <th className="px-4 py-3">Participant</th>
                  <th className="px-4 py-3">Award Category</th>
                  <th className="px-4 py-3">Contact &amp; Instagram</th>
                  <th className="px-4 py-3">Enrollment</th>
                  <th className="px-4 py-3">Registered (IST)</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5D8C0]">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-[#FAF6EE]/60">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <img
                          src={item.profilePhotoUrl}
                          alt={item.fullName}
                          loading="lazy"
                          className="h-10 w-10 rounded-full border border-[#E5D8C0] object-cover"
                        />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-[#1F1A17]">
                            {item.fullName}
                          </p>
                          <p className="truncate font-mono text-[11px] text-[#75685D]">
                            /{item.slug}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <StatusBadge
                        status={
                          item.awardCategory === UNASSIGNED_AWARD_CATEGORY
                            ? 'pending'
                            : 'active'
                        }
                        label={item.awardCategory}
                      />
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <p className="text-[#1F1A17]">{item.email}</p>
                      <p className="text-[#5A4F46]">{item.phone}</p>
                      <a
                        href={item.instagramUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-0.5 inline-block font-medium text-[#B4431F] hover:underline"
                      >
                        Instagram Profile {'\u2197'}
                      </a>
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <p className="font-medium text-[#1F1A17]">
                        {item.registrationSource === 'code' || item.codeLast4
                          ? `Code ••••-${item.codeLast4 ?? '—'}`
                          : 'Direct Portal'}
                      </p>
                      <p className="text-[#75685D]">
                        {item.voteCount.toLocaleString('en-IN')} votes
                      </p>
                    </td>
                    <td className="px-4 py-3.5 text-xs text-[#5A4F46]">
                      {formatIstDateTime(item.createdAt)}
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex flex-col items-start gap-1">
                        <StatusBadge status={item.approvalStatus} />
                        <span className="text-[11px] text-[#75685D]">
                          {item.approvalStatus === 'approved' &&
                          item.isActive &&
                          item.publicLinkActive
                            ? 'Public Link Active'
                            : 'Link Inactive'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => void openDetail(item.id)}
                        className="rounded-md border border-[#1F1A17] px-3 py-1.5 text-xs font-semibold text-[#1F1A17] hover:bg-[#1F1A17] hover:text-[#FAF6EE]"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            page={page}
            totalPages={totalPages}
            total={total}
            onPageChange={setPage}
          />
        </div>
      )}

      {/* Detail & Moderation Modal */}
      {detailLoading || detail || detailError ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F1A17]/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#E5D8C0] bg-[#FAF6EE] p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-[#E5D8C0] pb-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[#B4431F]">
                  Creator Registration Details
                </p>
                <h2 className="mt-1 font-display text-2xl font-bold text-[#1F1A17]">
                  {detail?.fullName ?? 'Loading profile...'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDetail(null);
                  setDetailError(null);
                }}
                className="rounded-md border border-[#E5D8C0] bg-white px-3 py-1 text-xs font-semibold"
              >
                Close
              </button>
            </div>

            {detailLoading ? (
              <p className="py-10 text-center text-sm text-[#75685D]">
                Loading registration record...
              </p>
            ) : detailError ? (
              <div className="mt-4">
                <ErrorBanner message={detailError} />
              </div>
            ) : detail ? (
              <div className="mt-5 space-y-5">
                {actionError ? <ErrorBanner message={actionError} /> : null}

                <div className="flex flex-col gap-5 rounded-xl border border-[#E5D8C0] bg-white p-5 sm:flex-row">
                  <img
                    src={detail.profilePhotoUrl}
                    alt={detail.fullName}
                    className="h-28 w-28 shrink-0 rounded-xl border border-[#E5D8C0] object-cover"
                  />
                  <div className="min-w-0 flex-1 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={detail.approvalStatus} />
                      <StatusBadge
                        status={detail.isActive ? 'active' : 'inactive'}
                        label={detail.isActive ? 'Account Active' : 'Deactivated'}
                      />
                      <StatusBadge
                        status={
                          detail.awardCategory === UNASSIGNED_AWARD_CATEGORY
                            ? 'pending'
                            : 'active'
                        }
                        label={`Category: ${detail.awardCategory}`}
                      />
                    </div>
                    <p className="text-sm font-medium text-[#1F1A17]">
                      {detail.email} · {detail.phone}
                    </p>
                    <p>
                      <a
                        href={detail.instagramUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-[#B4431F] hover:underline"
                      >
                        {detail.instagramUrl} {'\u2197'}
                      </a>
                    </p>
                    {detail.bio ? (
                      <p className="text-[#4A4039]">{detail.bio}</p>
                    ) : null}
                    <p className="text-[#75685D]">
                      Enrollment:{' '}
                      {detail.registrationSource === 'code' || detail.codeLast4
                        ? `Verified Code ••••-${detail.codeLast4 ?? '—'}`
                        : 'Direct /register Submission'}{' '}
                      · Votes Recorded:{' '}
                      <span className="font-semibold text-[#1F1A17]">
                        {detail.voteCount}
                      </span>
                    </p>
                  </div>
                </div>

                {/* Unique Participant Voting Link Box */}
                <div className="rounded-xl border border-[#E5D8C0] bg-white p-4 text-xs">
                  <p className="font-semibold uppercase tracking-wider text-[#5A4F46]">
                    Unique Participant Voting Link
                  </p>
                  {votingUrl ? (
                    <div className="mt-2 flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                      <code className="truncate rounded bg-[#F3ECDE] px-2.5 py-1.5 text-[#1F1A17]">
                        {votingUrl}
                      </code>
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(votingUrl);
                          setCopiedLink(true);
                        }}
                        className="shrink-0 rounded-md bg-[#1F1A17] px-3 py-1.5 font-semibold text-[#FAF6EE]"
                      >
                        {copiedLink ? 'Copied!' : 'Copy Link'}
                      </button>
                    </div>
                  ) : (
                    <p className="mt-1 text-[#75685D]">
                      Voting link is inactive. Only approved, active participants with an
                      enabled voting link have a working `/vote/:slug` page.
                    </p>
                  )}
                </div>

                {detail.rejectionReason ? (
                  <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900">
                    <span className="font-semibold">Rejection Reason:</span>{' '}
                    {detail.rejectionReason}
                  </div>
                ) : null}

                {/* Admin-only Editing & Moderation Actions */}
                {isAdmin ? (
                  <div className="space-y-4 border-t border-[#E5D8C0] pt-4">
                    {editMode ? (
                      <form
                        onSubmit={(e) => void handleSaveEdit(e)}
                        className="space-y-3 rounded-xl border border-[#E5D8C0] bg-white p-4"
                      >
                        <h3 className="font-display text-lg font-bold text-[#1F1A17]">
                          Edit Permitted Details
                        </h3>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <label className="block text-[11px] font-semibold uppercase text-[#5A4F46]">
                              Full Name
                            </label>
                            <input
                              type="text"
                              required
                              value={editFullName}
                              onChange={(e) => setEditFullName(e.target.value)}
                              className="mt-1 w-full rounded border border-[#E5D8C0] px-2.5 py-1.5 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold uppercase text-[#5A4F46]">
                              Award Category
                            </label>
                            <select
                              value={editCategory}
                              onChange={(e) =>
                                setEditCategory(
                                  e.target.value as AwardCategory | ''
                                )
                              }
                              className="mt-1 w-full rounded border border-[#E5D8C0] bg-white px-2.5 py-1.5 text-sm"
                            >
                              <option value="">
                                {detail.awardCategory === UNASSIGNED_AWARD_CATEGORY
                                  ? '-- Assign Award Category --'
                                  : '-- Select Award Category --'}
                              </option>
                              {AWARD_CATEGORIES.map((category) => (
                                <option key={category} value={category}>
                                  {category}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold uppercase text-[#5A4F46]">
                              Instagram URL
                            </label>
                            <input
                              type="url"
                              required
                              value={editInstagramUrl}
                              onChange={(e) => setEditInstagramUrl(e.target.value)}
                              className="mt-1 w-full rounded border border-[#E5D8C0] px-2.5 py-1.5 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold uppercase text-[#5A4F46]">
                              Email
                            </label>
                            <input
                              type="email"
                              required
                              value={editEmail}
                              onChange={(e) => setEditEmail(e.target.value)}
                              className="mt-1 w-full rounded border border-[#E5D8C0] px-2.5 py-1.5 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold uppercase text-[#5A4F46]">
                              Phone
                            </label>
                            <input
                              type="tel"
                              required
                              value={editPhone}
                              onChange={(e) => setEditPhone(e.target.value)}
                              className="mt-1 w-full rounded border border-[#E5D8C0] px-2.5 py-1.5 text-sm"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold uppercase text-[#5A4F46]">
                            Approved Profile Description
                          </label>
                          <textarea
                            rows={2}
                            maxLength={500}
                            value={editBio}
                            onChange={(e) => setEditBio(e.target.value)}
                            className="mt-1 w-full rounded border border-[#E5D8C0] px-2.5 py-1.5 text-sm"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => setEditMode(false)}
                            className="rounded border border-[#E5D8C0] px-3 py-1.5 text-xs font-semibold"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={savingEdit}
                            className="rounded bg-[#1F1A17] px-4 py-1.5 text-xs font-semibold text-[#FAF6EE]"
                          >
                            {savingEdit ? 'Saving...' : 'Save Changes'}
                          </button>
                        </div>
                      </form>
                    ) : null}

                    {showRejectBox ? (
                      <div className="space-y-3 rounded-xl border border-red-200 bg-white p-4">
                        <label className="block text-xs font-semibold uppercase text-[#8E3012]">
                          Rejection Reason (Required)
                        </label>
                        <textarea
                          rows={2}
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="Explain why this creator entry is rejected..."
                          className="w-full rounded border border-[#E5D8C0] px-3 py-2 text-sm"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setShowRejectBox(false)}
                            className="rounded border border-[#E5D8C0] px-3 py-1.5 text-xs font-semibold"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={rejectReason.trim().length < 3}
                            onClick={() => setConfirmAction({ type: 'reject' })}
                            className="rounded bg-[#B4431F] px-4 py-1.5 text-xs font-semibold text-[#FAF6EE] disabled:opacity-50"
                          >
                            Confirm Rejection
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {detail.approvalStatus === 'pending' ? (
                      <div className="rounded-xl border border-[#E5D8C0] bg-white p-4 text-xs">
                        <label className="block font-semibold uppercase tracking-wider text-[#5A4F46]">
                          Award Category for Approval
                        </label>
                        <p className="mt-1 text-[#75685D]">
                          Selected by participant:{' '}
                          <strong className="text-[#1F1A17]">
                            {detail.awardCategory}
                          </strong>
                          . You may confirm or update it before approving.
                        </p>
                        <select
                          aria-label="Award Category for Approval"
                          value={approveCategory}
                          onChange={(e) =>
                            setApproveCategory(e.target.value as AwardCategory | '')
                          }
                          className="mt-2 w-full rounded border border-[#E5D8C0] bg-[#FAF6EE]/50 px-3 py-2 text-sm sm:max-w-sm"
                        >
                          <option value="">-- Keep Unassigned / Select Award --</option>
                          {AWARD_CATEGORIES.map((category) => (
                            <option key={category} value={category}>
                              {category}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}

                    <div className="flex flex-wrap gap-2.5">
                      {detail.approvalStatus !== 'approved' ? (
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ type: 'approve' })}
                          className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-white hover:bg-emerald-900"
                        >
                          Approve &amp; Activate Link
                        </button>
                      ) : null}

                      {detail.approvalStatus !== 'rejected' ? (
                        <button
                          type="button"
                          onClick={() => setShowRejectBox((prev) => !prev)}
                          className="rounded-lg border border-[#B4431F] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#B4431F] hover:bg-red-50"
                        >
                          Reject
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => setEditMode((prev) => !prev)}
                        className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17]"
                      >
                        {editMode ? 'Hide Editor' : 'Edit Details'}
                      </button>

                      {detail.approvalStatus === 'approved' ? (
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmAction({
                              type: 'toggleLink',
                              nextValue: !detail.publicLinkActive,
                            })
                          }
                          className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17]"
                        >
                          {detail.publicLinkActive
                            ? 'Revoke Public Link'
                            : 'Activate Public Link'}
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            type: 'toggleActive',
                            nextValue: !detail.isActive,
                          })
                        }
                        className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                      >
                        {detail.isActive ? 'Deactivate Creator' : 'Reactivate Creator'}
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          setActionError(null);
                          try {
                            const prevRes = await apiClient.post<{
                              ok: boolean;
                              preview: { affectedCount: number };
                            }>('/admin/deletions/preview', {
                              resource: 'influencers',
                              mode: 'soft',
                              filter: { ids: [detail.id] },
                            });
                            setConfirmAction({
                              type: 'softDelete',
                              affectedCount: prevRes.data.preview.affectedCount,
                            });
                          } catch (err) {
                            setActionError(getApiErrorMessage(err));
                          }
                        }}
                        className="rounded-lg border border-red-300 bg-white px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#8E3012] hover:bg-red-50"
                      >
                        Archive Record
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        isOpen={Boolean(confirmAction)}
        title={
          confirmAction?.type === 'approve'
            ? 'Approve Creator Profile?'
            : confirmAction?.type === 'reject'
              ? 'Reject Creator Registration?'
              : confirmAction?.type === 'softDelete'
                ? `Archive ${confirmAction.affectedCount} Participant Record?`
                : confirmAction?.type === 'toggleLink'
                  ? confirmAction.nextValue
                    ? 'Activate Public Voting Link?'
                    : 'Revoke Public Voting Link?'
                  : confirmAction?.nextValue
                    ? 'Reactivate Creator?'
                    : 'Deactivate Creator?'
        }
        description={
          confirmAction?.type === 'approve'
            ? `Approving ${detail?.fullName} (${approveCategory || detail?.awardCategory}) activates their unique voting link (/vote/${detail?.slug}).`
            : confirmAction?.type === 'reject'
              ? `Rejecting ${detail?.fullName} keeps their voting link disabled and records your rejection reason.`
              : confirmAction?.type === 'softDelete'
                ? `Soft-deleting ${detail?.fullName} removes them from active views and disables voting links while preserving audit logs.`
                : `Confirm changing the status for ${detail?.fullName}. This action is recorded in audit logs.`
        }
        confirmLabel="Confirm"
        tone={
          confirmAction?.type === 'reject' ||
          confirmAction?.type === 'softDelete' ||
          (confirmAction?.type === 'toggleLink' && !confirmAction.nextValue) ||
          (confirmAction?.type === 'toggleActive' && !confirmAction.nextValue)
            ? 'danger'
            : 'primary'
        }
        loading={mutating}
        onConfirm={() => void executeConfirmAction()}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
