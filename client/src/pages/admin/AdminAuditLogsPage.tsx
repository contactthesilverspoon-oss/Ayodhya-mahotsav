import { useCallback, useEffect, useState } from 'react';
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

interface AuditLogItem {
  id: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorRole: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export function AdminAuditLogsPage() {
  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  const [roleFilter, setRoleFilter] = useState('all');
  const [outcomeFilter, setOutcomeFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{
        ok: boolean;
        items: AuditLogItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/audit-logs', {
        params: {
          page,
          limit: 25,
          ...(roleFilter !== 'all' ? { actorRole: roleFilter } : {}),
          ...(outcomeFilter !== 'all' ? { outcome: outcomeFilter } : {}),
          ...(searchQuery ? { search: searchQuery } : {}),
        },
      });
      setItems(res.data.items);
      setTotalPages(res.data.pagination.totalPages);
      setTotal(res.data.pagination.total);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load audit logs.'));
    } finally {
      setLoading(false);
    }
  }, [page, roleFilter, outcomeFilter, searchQuery]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-6">
      <div className="border-b border-[#E5D8C0] pb-5">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
          Immutable Security Ledger
        </p>
        <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
          Audit Logs
        </h1>
        <p className="mt-1 text-sm text-[#5A4F46]">
          Chronological audit trail of logins, access code events, creator moderation,
          and event state changes. Secrets, tokens, and codes are automatically redacted.
        </p>
      </div>

      {/* Filters */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setSearchQuery(searchInput.trim());
        }}
        className="grid gap-3 sm:grid-cols-4"
      >
        <input
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search action or target ID..."
          className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-sm focus:border-[#B4431F] focus:outline-none sm:col-span-2"
        />
        <select
          aria-label="Filter by actor role"
          value={roleFilter}
          onChange={(e) => {
            setRoleFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
        >
          <option value="all">All Roles</option>
          <option value="admin">Admin</option>
          <option value="mediator">Mediator</option>
          <option value="creator">Creator</option>
          <option value="voter">Voter</option>
          <option value="system">System</option>
        </select>
        <div className="flex gap-2">
          <select
            aria-label="Filter by outcome"
            value={outcomeFilter}
            onChange={(e) => {
              setOutcomeFilter(e.target.value);
              setPage(1);
            }}
            className="flex-1 rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
          >
            <option value="all">All Outcomes</option>
            <option value="success">Success</option>
            <option value="failure">Failure</option>
            <option value="blocked">Blocked</option>
            <option value="flagged">Flagged</option>
          </select>
          <button
            type="submit"
            className="rounded-lg bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
          >
            Apply
          </button>
        </div>
      </form>

      {error ? <ErrorBanner message={error} onRetry={() => void loadLogs()} /> : null}

      {loading ? (
        <TableSkeleton rows={6} cols={5} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No audit logs match"
          description="Try clearing your search or selecting another role/outcome filter."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] uppercase tracking-wider text-[#5A4F46]">
                <tr>
                  <th className="px-4 py-3">Timestamp (IST)</th>
                  <th className="px-4 py-3">Actor &amp; Role</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Record</th>
                  <th className="px-4 py-3">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5D8C0]">
                {items.map((log) => (
                  <tr key={log.id} className="hover:bg-[#FAF6EE]/60">
                    <td className="whitespace-nowrap px-4 py-3 text-[#4A4039]">
                      {formatIstDateTime(log.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-[#1F1A17]">
                        {log.actorName ?? log.actorId ?? 'system'}
                      </p>
                      <p className="uppercase text-[#75685D]">{log.actorRole}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-mono font-semibold text-[#1F1A17]">
                        {log.action}
                      </p>
                      {Object.keys(log.metadata ?? {}).length > 0 ? (
                        <p className="mt-0.5 max-w-xs truncate font-mono text-[11px] text-[#75685D]">
                          {JSON.stringify(log.metadata)}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[#5A4F46]">
                      {log.targetType ? `${log.targetType}: ` : ''}
                      {log.targetId ?? '—'}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={log.outcome} />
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
    </div>
  );
}
