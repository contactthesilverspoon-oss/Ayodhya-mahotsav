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

interface DeviceRiskItem {
  id: string;
  riskScore: number;
  riskSignals: string[];
  action: 'allow' | 'flag';
  influencerId: string | null;
  influencerName: string | null;
  createdAt: string;
}

export function AdminDeviceRiskPage() {
  const [items, setItems] = useState<DeviceRiskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [actionFilter, setActionFilter] = useState<'flag' | 'all' | 'allow'>('flag');

  const loadRisks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{
        ok: boolean;
        items: DeviceRiskItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/device-risks', {
        params: {
          page,
          limit: 25,
          action: actionFilter,
        },
      });
      setItems(res.data.items);
      setTotalPages(res.data.pagination.totalPages);
      setTotal(res.data.pagination.total);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load device-risk records.'));
    } finally {
      setLoading(false);
    }
  }, [page, actionFilter]);

  useEffect(() => {
    void loadRisks();
  }, [loadRisks]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E5D8C0] pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Read-Only Anti-Fraud Telemetry
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
            Device Risk Monitoring
          </h1>
        </div>
        <select
          aria-label="Filter device risk records"
          value={actionFilter}
          onChange={(e) => {
            setActionFilter(e.target.value as 'flag' | 'all' | 'allow');
            setPage(1);
          }}
          className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2 text-sm"
        >
          <option value="flag">Flagged Indicators Only</option>
          <option value="all">All Recorded Checks</option>
          <option value="allow">Normal / Low-Risk Checks</option>
        </select>
      </div>

      <div
        role="note"
        className="rounded-xl border border-[#C58B2A]/50 bg-[#F3ECDE] px-4 py-3 text-xs leading-relaxed text-[#4A4039]"
      >
        <p className="font-semibold text-[#1F1A17]">
          Probabilistic Risk Signals (Not Physical Hardware IDs)
        </p>
        <p className="mt-1">
          First-party browser installation IDs and signal hashes are probabilistic abuse
          signals—normal web browsers cannot guarantee unified identification across Chrome,
          Incognito, Firefox, or cleared storage on the same physical device. Legitimate
          voters are never blocked solely due to browser similarity, and raw hashes or IP
          addresses are never displayed here.
        </p>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadRisks()} /> : null}

      {loading ? (
        <TableSkeleton rows={5} cols={5} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No device risk records found"
          description="No risk telemetry entries match the selected filter."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] uppercase tracking-wider text-[#5A4F46]">
                <tr>
                  <th className="px-4 py-3">Timestamp (IST)</th>
                  <th className="px-4 py-3">Risk Score</th>
                  <th className="px-4 py-3">Indicator</th>
                  <th className="px-4 py-3">Risk Signals</th>
                  <th className="px-4 py-3">Target Influencer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5D8C0]">
                {items.map((rec) => (
                  <tr key={rec.id} className="hover:bg-[#FAF6EE]/60">
                    <td className="whitespace-nowrap px-4 py-3 text-[#4A4039]">
                      {formatIstDateTime(rec.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-[#1F1A17]">
                          {rec.riskScore}
                        </span>
                        <div className="h-2 w-20 overflow-hidden rounded-full bg-[#F3ECDE]">
                          <div
                            className={`h-full ${
                              rec.riskScore >= 50 ? 'bg-[#B4431F]' : 'bg-emerald-700'
                            }`}
                            style={{ width: `${Math.min(100, rec.riskScore)}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={rec.action} />
                    </td>
                    <td className="px-4 py-3">
                      {rec.riskSignals.length === 0 ? (
                        <span className="text-[#75685D]">None</span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {rec.riskSignals.map((sig) => (
                            <span
                              key={sig}
                              className="rounded border border-[#E5D8C0] bg-[#FAF6EE] px-2 py-0.5 font-mono text-[10px] text-[#4A4039]"
                            >
                              {sig}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium text-[#1F1A17]">
                      {rec.influencerName ?? rec.influencerId ?? '—'}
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
