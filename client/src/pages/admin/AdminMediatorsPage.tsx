import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../components/admin/ConfirmDialog';
import { Pagination } from '../../components/admin/Pagination';
import {
  EmptyState,
  ErrorBanner,
  TableSkeleton,
} from '../../components/admin/StateViews';
import { StatusBadge } from '../../components/admin/StatusBadge';
import {
  apiClient,
  formatIstDateTime,
  getApiErrorMessage,
} from '../../lib/api';

interface MediatorItem {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  isActive: boolean;
  codesGenerated: number;
  codesRedeemed: number;
  lastLoginAt: string | null;
  createdAt: string;
}

interface MediatorActivityPayload {
  mediator: {
    id: string;
    name: string;
    email: string;
    phone: string | null;
    isActive: boolean;
    lastLoginAt: string | null;
  };
  codes: Array<{
    id: string;
    label: string;
    codeLast4: string;
    status: string;
    expiresAt: string;
    createdAt: string;
  }>;
  logs: Array<{
    id: string;
    action: string;
    outcome: string;
    targetType: string | null;
    createdAt: string;
  }>;
}

export function AdminMediatorsPage() {
  const [items, setItems] = useState<MediatorItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // Create form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Confirm status toggle / archive
  const [confirmTarget, setConfirmTarget] = useState<MediatorItem | null>(null);
  const [toggling, setToggling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Edit mediator modal
  const [editTarget, setEditTarget] = useState<MediatorItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Activity drawer
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityData, setActivityData] = useState<MediatorActivityPayload | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);

  const loadMediators = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{
        ok: boolean;
        items: MediatorItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/mediators', {
        params: {
          page,
          limit: 15,
          ...(searchQuery ? { search: searchQuery } : {}),
          ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        },
      });
      setItems(res.data.items);
      setTotalPages(res.data.pagination.totalPages);
      setTotal(res.data.pagination.total);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load mediators.'));
    } finally {
      setLoading(false);
    }
  }, [page, searchQuery, statusFilter]);

  useEffect(() => {
    void loadMediators();
  }, [loadMediators]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;

    if (name.trim().length < 2) {
      setCreateError('Name must be at least 2 characters.');
      return;
    }
    if (!email.trim().includes('@')) {
      setCreateError('Enter a valid email address.');
      return;
    }
    if (password.length < 10) {
      setCreateError('Password must be at least 10 characters.');
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      await apiClient.post('/admin/mediators', {
        name: name.trim(),
        email: email.trim(),
        ...(phone.trim() ? { phone: phone.trim() } : {}),
        password,
      });
      setName('');
      setEmail('');
      setPhone('');
      setPassword('');
      setShowCreateForm(false);
      setPage(1);
      await loadMediators();
    } catch (err) {
      setCreateError(getApiErrorMessage(err, 'Failed to create mediator.'));
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmToggle = async () => {
    if (!confirmTarget || toggling) return;
    setToggling(true);
    setActionError(null);
    try {
      await apiClient.patch(`/admin/mediators/${confirmTarget.id}/status`, {
        isActive: !confirmTarget.isActive,
      });
      setConfirmTarget(null);
      await loadMediators();
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to update mediator status.'));
      setConfirmTarget(null);
    } finally {
      setToggling(false);
    }
  };

  const openEditModal = (m: MediatorItem) => {
    setEditTarget(m);
    setEditName(m.name);
    setEditEmail(m.email);
    setEditPhone(m.phone ?? '');
    setEditPassword('');
    setEditError(null);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget || savingEdit) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      await apiClient.patch(`/admin/mediators/${editTarget.id}`, {
        name: editName.trim(),
        email: editEmail.trim(),
        phone: editPhone.trim() ? editPhone.trim() : null,
        ...(editPassword.length >= 10 ? { password: editPassword } : {}),
      });
      setEditTarget(null);
      await loadMediators();
    } catch (err) {
      setEditError(getApiErrorMessage(err, 'Failed to update mediator.'));
    } finally {
      setSavingEdit(false);
    }
  };

  const openActivity = async (mediatorId: string) => {
    setActivityLoading(true);
    setActivityError(null);
    setActivityData(null);
    try {
      const res = await apiClient.get<MediatorActivityPayload & { ok: boolean }>(
        `/admin/mediators/${mediatorId}/activity`
      );
      setActivityData({
        mediator: res.data.mediator,
        codes: res.data.codes,
        logs: res.data.logs,
      });
    } catch (err) {
      setActivityError(getApiErrorMessage(err, 'Failed to load mediator activity.'));
    } finally {
      setActivityLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E5D8C0] pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Administrator Only
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
            Mediator Management
          </h1>
          <p className="mt-1 text-sm text-[#5A4F46]">
            Create authorized mediators, inspect code issuance, and control active access.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setShowCreateForm((prev) => !prev);
            setCreateError(null);
          }}
          className="rounded-lg bg-[#1F1A17] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE] hover:bg-[#3A312C]"
        >
          {showCreateForm ? 'Close Form' : '+ Create Mediator'}
        </button>
      </div>

      {showCreateForm ? (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-xl border border-[#E5D8C0] bg-white p-6 shadow-xs"
        >
          <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
            New Mediator Account
          </h2>
          {createError ? (
            <div className="mt-3">
              <ErrorBanner message={createError} />
            </div>
          ) : null}

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                Full Name *
              </label>
              <input
                type="text"
                required
                disabled={creating}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                Email Address *
              </label>
              <input
                type="email"
                required
                disabled={creating}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                Phone (Optional)
              </label>
              <input
                type="tel"
                disabled={creating}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 9876543210"
                className="mt-1 w-full rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                Initial Password * (min 10 chars)
              </label>
              <input
                type="password"
                required
                minLength={10}
                disabled={creating}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-5 flex justify-end gap-3">
            <button
              type="button"
              disabled={creating}
              onClick={() => setShowCreateForm(false)}
              className="rounded-md border border-[#E5D8C0] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#1F1A17]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-md bg-[#B4431F] px-5 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE] hover:bg-[#8E3012] disabled:opacity-50"
            >
              {creating ? 'Creating...' : 'Create Mediator'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Search & Status Filter */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setSearchQuery(searchInput.trim());
        }}
        className="flex flex-col gap-3 sm:flex-row sm:items-center"
      >
        <input
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search mediator by name, email, or phone..."
          className="flex-1 rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
        />
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as 'all' | 'active' | 'inactive');
            setPage(1);
          }}
          className="rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm text-[#1F1A17]"
        >
          <option value="all">All Statuses</option>
          <option value="active">Active Only</option>
          <option value="inactive">Inactive Only</option>
        </select>
        <button
          type="submit"
          className="rounded-lg border border-[#1F1A17] bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
        >
          Search
        </button>
      </form>

      {error ? <ErrorBanner message={error} onRetry={() => void loadMediators()} /> : null}
      {actionError ? <ErrorBanner message={actionError} /> : null}

      {loading ? (
        <TableSkeleton rows={5} cols={6} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No mediators found"
          description="No mediator accounts match your current filter. Create one to delegate registration code issuance."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] text-xs uppercase tracking-wider text-[#5A4F46]">
                <tr>
                  <th className="px-4 py-3">Mediator</th>
                  <th className="px-4 py-3">Phone</th>
                  <th className="px-4 py-3">Codes Issued / Redeemed</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Last Login (IST)</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5D8C0]">
                {items.map((m) => (
                  <tr key={m.id} className="hover:bg-[#FAF6EE]/60">
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-[#1F1A17]">{m.name}</p>
                      <p className="text-xs text-[#75685D]">{m.email}</p>
                    </td>
                    <td className="px-4 py-3.5 text-xs text-[#4A4039]">
                      {m.phone ?? '—'}
                    </td>
                    <td className="px-4 py-3.5 text-xs font-medium text-[#1F1A17]">
                      {m.codesGenerated} issued · {m.codesRedeemed} redeemed
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusBadge status={m.isActive ? 'active' : 'inactive'} />
                    </td>
                    <td className="px-4 py-3.5 text-xs text-[#5A4F46]">
                      {formatIstDateTime(m.lastLoginAt)}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex gap-2">
                        <button
                          type="button"
                          onClick={() => openEditModal(m)}
                          className="rounded-md border border-[#E5D8C0] px-2.5 py-1 text-xs font-semibold text-[#1F1A17] hover:bg-[#F3ECDE]"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void openActivity(m.id)}
                          className="rounded-md border border-[#E5D8C0] px-2.5 py-1 text-xs font-semibold text-[#1F1A17] hover:bg-[#F3ECDE]"
                        >
                          Activity
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmTarget(m)}
                          className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                            m.isActive
                              ? 'border-[#B4431F]/40 text-[#8E3012] hover:bg-red-50'
                              : 'border-emerald-300 text-emerald-800 hover:bg-emerald-50'
                          }`}
                        >
                          {m.isActive ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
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

      {/* Activity Modal */}
      {(activityLoading || activityData || activityError) ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F1A17]/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#E5D8C0] bg-[#FAF6EE] p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-[#E5D8C0] pb-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[#B4431F]">
                  Mediator Activity
                </p>
                <h2 className="mt-1 font-display text-2xl font-bold text-[#1F1A17]">
                  {activityData?.mediator.name ?? 'Loading...'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActivityData(null);
                  setActivityError(null);
                }}
                className="rounded-md border border-[#E5D8C0] bg-white px-3 py-1 text-xs font-semibold"
              >
                Close
              </button>
            </div>

            {activityLoading ? (
              <p className="py-8 text-center text-sm text-[#75685D]">
                Loading mediator activity...
              </p>
            ) : activityError ? (
              <div className="mt-4">
                <ErrorBanner message={activityError} />
              </div>
            ) : activityData ? (
              <div className="mt-5 space-y-6">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5A4F46]">
                    Recent Registration Codes Generated ({activityData.codes.length})
                  </h3>
                  {activityData.codes.length === 0 ? (
                    <p className="mt-2 text-xs text-[#75685D]">No codes generated yet.</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-[#E5D8C0] rounded-lg border border-[#E5D8C0] bg-white">
                      {activityData.codes.map((c) => (
                        <li
                          key={c.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-[#1F1A17]">{c.label}</p>
                            <p className="font-mono text-[#75685D]">
                              ••••-{c.codeLast4} · {formatIstDateTime(c.createdAt)}
                            </p>
                          </div>
                          <StatusBadge status={c.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5A4F46]">
                    Audit Trail ({activityData.logs.length})
                  </h3>
                  {activityData.logs.length === 0 ? (
                    <p className="mt-2 text-xs text-[#75685D]">No audit records yet.</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-[#E5D8C0] rounded-lg border border-[#E5D8C0] bg-white">
                      {activityData.logs.map((log) => (
                        <li
                          key={log.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                        >
                          <div>
                            <p className="font-mono font-semibold text-[#1F1A17]">
                              {log.action}
                            </p>
                            <p className="text-[#75685D]">
                              {formatIstDateTime(log.createdAt)}
                            </p>
                          </div>
                          <StatusBadge status={log.outcome} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Edit Mediator Modal */}
      {editTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F1A17]/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleSaveEdit(e)}
            className="w-full max-w-md space-y-4 rounded-xl border border-[#E5D8C0] bg-[#FAF6EE] p-6 shadow-xl"
          >
            <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
              Edit Mediator
            </h2>
            {editError ? <ErrorBanner message={editError} /> : null}
            <div>
              <label className="block text-xs font-semibold uppercase text-[#4A4039]">
                Name
              </label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-[#4A4039]">
                Email
              </label>
              <input
                type="email"
                required
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-[#4A4039]">
                Phone
              </label>
              <input
                type="tel"
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-[#4A4039]">
                Reset Password (Optional, min 10 chars)
              </label>
              <input
                type="password"
                minLength={10}
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder="Leave blank to keep existing"
                className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="rounded-md border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="rounded-md bg-[#1F1A17] px-4 py-2 text-xs font-semibold text-[#FAF6EE]"
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      <ConfirmDialog
        isOpen={Boolean(confirmTarget)}
        title={
          confirmTarget?.isActive
            ? 'Deactivate Mediator Account?'
            : 'Activate Mediator Account?'
        }
        description={
          confirmTarget?.isActive
            ? `Deactivating ${confirmTarget.name} immediately revokes their active session and prevents generating new registration codes.`
            : `Reactivate ${confirmTarget?.name} so they can sign in and issue registration codes again.`
        }
        confirmLabel={confirmTarget?.isActive ? 'Deactivate' : 'Activate'}
        tone={confirmTarget?.isActive ? 'danger' : 'primary'}
        loading={toggling}
        onConfirm={() => void handleConfirmToggle()}
        onCancel={() => setConfirmTarget(null)}
      />
    </div>
  );
}
