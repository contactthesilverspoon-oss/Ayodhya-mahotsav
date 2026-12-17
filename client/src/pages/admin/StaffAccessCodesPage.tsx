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

interface AccessCodeItem {
  id: string;
  label: string;
  codeLast4: string;
  status: string;
  issuedById: string;
  issuedByRole: 'admin' | 'mediator';
  issuedByName: string | null;
  issuedByEmail: string | null;
  expiresAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
  notes: string | null;
  createdAt: string;
}

export function StaffAccessCodesPage() {
  const [items, setItems] = useState<AccessCodeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Code generation
  const [label, setLabel] = useState('');
  const [expiresInHours, setExpiresInHours] = useState(72);
  const [notes, setNotes] = useState('');
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generatedPlainCode, setGeneratedPlainCode] = useState<{
    plainCode: string;
    label: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  // Revoke confirmation
  const [revokeTarget, setRevokeTarget] = useState<AccessCodeItem | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const loadCodes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{
        ok: boolean;
        items: AccessCodeItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/staff/codes', {
        params: {
          page,
          limit: 15,
          ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
          ...(searchQuery ? { search: searchQuery } : {}),
        },
      });
      setItems(res.data.items);
      setTotalPages(res.data.pagination.totalPages);
      setTotal(res.data.pagination.total);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load access codes.'));
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, searchQuery]);

  useEffect(() => {
    void loadCodes();
  }, [loadCodes]);

  const handleGenerate = async (e: FormEvent) => {
    e.preventDefault();
    if (generating) return;

    if (label.trim().length < 2) {
      setGenerateError('Creator label must be at least 2 characters.');
      return;
    }

    setGenerating(true);
    setGenerateError(null);
    try {
      const res = await apiClient.post<{
        ok: boolean;
        plainCode: string;
        code: AccessCodeItem;
      }>('/staff/codes', {
        label: label.trim(),
        expiresInHours,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });

      setGeneratedPlainCode({
        plainCode: res.data.plainCode,
        label: res.data.code.label,
      });
      setCopied(false);
      setLabel('');
      setNotes('');
      setPage(1);
      await loadCodes();
    } catch (err) {
      setGenerateError(getApiErrorMessage(err, 'Failed to generate access code.'));
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyCode = async () => {
    if (!generatedPlainCode) return;
    await navigator.clipboard.writeText(generatedPlainCode.plainCode);
    setCopied(true);
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget || revoking) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      await apiClient.patch(`/staff/codes/${revokeTarget.id}/revoke`, {});
      setRevokeTarget(null);
      await loadCodes();
    } catch (err) {
      setRevokeError(getApiErrorMessage(err, 'Failed to revoke access code.'));
      setRevokeTarget(null);
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[#E5D8C0] pb-5">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
          Single-Use Creator Invites
        </p>
        <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
          Registration Access Codes
        </h1>
        <p className="mt-1 text-sm text-[#5A4F46]">
          Generate cryptographically random single-use registration codes. Only keyed HMAC
          hashes are stored; plaintext codes are revealed once upon creation.
        </p>
      </div>

      {/* One-time generated code display */}
      {generatedPlainCode ? (
        <div
          role="status"
          className="rounded-xl border-2 border-[#C58B2A] bg-[#F3ECDE] p-5"
        >
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#8E3012]">
                Save This Code Now — Shown Only Once
              </p>
              <p className="mt-1 text-sm text-[#4A4039]">
                Entry Label: <span className="font-semibold text-[#1F1A17]">{generatedPlainCode.label}</span>
              </p>
              <p className="mt-2 font-mono text-xl font-bold tracking-wider text-[#1F1A17] sm:text-2xl">
                {generatedPlainCode.plainCode}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => void handleCopyCode()}
                className="rounded-lg bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
              >
                {copied ? 'Copied!' : 'Copy Code'}
              </button>
              <button
                type="button"
                onClick={() => setGeneratedPlainCode(null)}
                className="rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-xs font-semibold text-[#4A4039]"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Generate Code Form */}
      <form
        onSubmit={(e) => void handleGenerate(e)}
        className="rounded-xl border border-[#E5D8C0] bg-white p-6"
      >
        <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
          Generate New Access Code
        </h2>
        {generateError ? (
          <div className="mt-3">
            <ErrorBanner message={generateError} />
          </div>
        ) : null}

        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
              Creator / Entry Label *
            </label>
            <input
              type="text"
              required
              disabled={generating}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Ananya Mishra (Paid Entry)"
              className="mt-1 w-full rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
              Expiry Window (Hours) *
            </label>
            <select
              value={expiresInHours}
              disabled={generating}
              onChange={(e) => setExpiresInHours(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
            >
              <option value={24}>24 Hours (1 Day)</option>
              <option value={72}>72 Hours (3 Days)</option>
              <option value={168}>168 Hours (7 Days)</option>
              <option value={336}>336 Hours (14 Days)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
              Internal Notes (Optional)
            </label>
            <input
              type="text"
              disabled={generating}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Receipt / verification reference"
              className="mt-1 w-full rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
            />
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={generating}
            className="rounded-lg bg-[#B4431F] px-5 py-2.5 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE] hover:bg-[#8E3012] disabled:opacity-50"
          >
            {generating ? 'Generating...' : 'Generate Access Code'}
          </button>
        </div>
      </form>

      {/* Filters */}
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
          placeholder="Search by label, last 4 characters, or notes..."
          className="flex-1 rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
        />
        <select
          aria-label="Filter code status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
        >
          <option value="all">All Statuses</option>
          <option value="active">Active</option>
          <option value="redeemed">Redeemed</option>
          <option value="revoked">Revoked</option>
          <option value="expired">Expired</option>
        </select>
        <button
          type="submit"
          className="rounded-lg bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
        >
          Filter
        </button>
      </form>

      {error ? <ErrorBanner message={error} onRetry={() => void loadCodes()} /> : null}
      {revokeError ? <ErrorBanner message={revokeError} /> : null}

      {loading ? (
        <TableSkeleton rows={5} cols={6} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No access codes found"
          description="Generate a single-use access code above or adjust your status/search filters."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] text-xs uppercase tracking-wider text-[#5A4F46]">
                <tr>
                  <th className="px-4 py-3">Entry Label</th>
                  <th className="px-4 py-3">Masked Code</th>
                  <th className="px-4 py-3">Issued By</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Expires (IST)</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5D8C0]">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-[#FAF6EE]/60">
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-[#1F1A17]">{item.label}</p>
                      {item.notes ? (
                        <p className="text-xs text-[#75685D]">{item.notes}</p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3.5 font-mono text-xs text-[#4A4039]">
                      AYM-••••-••••-••••-{item.codeLast4}
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <p className="font-medium text-[#1F1A17]">
                        {item.issuedByName ?? item.issuedById}
                      </p>
                      <p className="uppercase tracking-wider text-[#75685D]">
                        {item.issuedByRole}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusBadge status={item.status} />
                    </td>
                    <td className="px-4 py-3.5 text-xs text-[#5A4F46]">
                      {formatIstDateTime(item.expiresAt)}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      {item.status === 'active' ? (
                        <button
                          type="button"
                          onClick={() => setRevokeTarget(item)}
                          className="rounded-md border border-[#B4431F]/40 px-2.5 py-1 text-xs font-semibold text-[#8E3012] hover:bg-red-50"
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="text-xs text-[#75685D]">—</span>
                      )}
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

      <ConfirmDialog
        isOpen={Boolean(revokeTarget)}
        title="Revoke Access Code?"
        description={`Revoking code ending in ${revokeTarget?.codeLast4} (${revokeTarget?.label}) permanently prevents it from being redeemed for registration.`}
        confirmLabel="Revoke Code"
        tone="danger"
        loading={revoking}
        onConfirm={() => void handleConfirmRevoke()}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}
