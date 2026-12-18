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

type RiskPresetFilter =
  | 'all'
  | 'normal'
  | 'suspicious'
  | 'high_risk'
  | 'pending_review'
  | 'reviewed';

interface DeviceRiskItem {
  id: string;
  riskScore: number;
  riskLevel: 'normal' | 'suspicious' | 'high_risk' | 'critical';
  riskSignals: string[];
  action: 'allow' | 'flag';
  reviewStatus: 'not_required' | 'pending_review' | 'approved' | 'rejected';
  ipHashPrefix: string | null;
  installHashPrefix: string | null;
  ipDistinctAccounts24h: number;
  ipDistinctAccountsLifetime: number;
  installDistinctAccounts24h: number;
  geoCountryCode?: string | null;
  geoDecision?: 'allowed_in' | 'blocked_non_in' | 'blocked_unverified' | null;
  anonymizerDecision?: 'clear' | 'detected' | 'unavailable' | null;
  geoCheckedAt?: string | null;
  influencerId: string | null;
  influencerName: string | null;
  createdAt: string;
}

const RISK_LABEL_MAP: Record<string, string> = {
  normal: 'Normal',
  suspicious: 'Suspicious',
  high_risk: 'High Risk',
  critical: 'Critical',
};

const REVIEW_LABEL_MAP: Record<string, string> = {
  not_required: 'Not Required',
  pending_review: 'Pending Review',
  approved: 'Approved',
  rejected: 'Rejected',
};

export function AdminDeviceRiskPage() {
  const [items, setItems] = useState<DeviceRiskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [riskPreset, setRiskPreset] = useState<RiskPresetFilter>('all');

  const loadRisks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const riskLevelParam =
        riskPreset === 'normal'
          ? 'normal'
          : riskPreset === 'suspicious'
            ? 'suspicious'
            : riskPreset === 'high_risk'
              ? 'high_risk,critical'
              : undefined;
      const reviewStatusParam =
        riskPreset === 'pending_review'
          ? 'pending_review'
          : riskPreset === 'reviewed'
            ? 'reviewed'
            : undefined;

      const res = await apiClient.get<{
        ok: boolean;
        items: DeviceRiskItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/device-risks', {
        params: {
          page,
          limit: 25,
          ...(riskLevelParam ? { riskLevel: riskLevelParam } : {}),
          ...(reviewStatusParam ? { reviewStatus: reviewStatusParam } : {}),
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
  }, [page, riskPreset]);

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
            IP &amp; Device Risk Monitoring
          </h1>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {(
          [
            { key: 'all', label: 'All Telemetry' },
            { key: 'normal', label: 'Normal' },
            { key: 'suspicious', label: 'Suspicious' },
            { key: 'high_risk', label: 'High Risk' },
            { key: 'pending_review', label: 'Pending Review' },
            { key: 'reviewed', label: 'Reviewed' },
          ] as const
        ).map((preset) => (
          <button
            key={preset.key}
            type="button"
            onClick={() => {
              setRiskPreset(preset.key);
              setPage(1);
            }}
            className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              riskPreset === preset.key
                ? 'border-[#B4431F] bg-[#B4431F] text-[#FAF6EE]'
                : 'border-[#E5D8C0] bg-white text-[#4A4039] hover:border-[#B4431F]'
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div
        role="note"
        className="rounded-xl border border-[#C58B2A]/50 bg-[#F3ECDE] px-4 py-3 text-xs leading-relaxed text-[#4A4039]"
      >
        <p className="font-semibold text-[#1F1A17]">
          Probabilistic Installation Signals &amp; Keyed IP Cluster Tracking
        </p>
        <p className="mt-1">
          Only keyed HMAC-SHA256 hash prefixes are displayed here — raw IP addresses and
          physical device IDs are never stored or claimed. Shared networks (1–3 normal, 4–7
          suspicious monitoring) are never blocked automatically; votes reaching 8+ accounts per IP
          or repeated `am_install_id` switching enter Pending Review in Voters &amp; Vote Management.
        </p>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadRisks()} /> : null}

      {loading ? (
        <TableSkeleton rows={5} cols={6} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No risk records found"
          description="No IP or device risk telemetry entries match the selected filter."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] uppercase tracking-wider text-[#5A4F46]">
                <tr>
                  <th className="px-4 py-3">Timestamp (IST)</th>
                  <th className="px-4 py-3">Risk Level &amp; Score</th>
                  <th className="px-4 py-3">Distinct Accounts</th>
                  <th className="px-4 py-3">Review Status</th>
                  <th className="px-4 py-3">Risk Signals</th>
                  <th className="px-4 py-3">Target Participant</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5D8C0]">
                {items.map((rec) => (
                  <tr key={rec.id} className="hover:bg-[#FAF6EE]/60">
                    <td className="whitespace-nowrap px-4 py-3 text-[#4A4039]">
                      {formatIstDateTime(rec.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge
                          status={rec.riskLevel}
                          label={RISK_LABEL_MAP[rec.riskLevel] ?? rec.riskLevel}
                        />
                        <span className="font-mono text-sm font-bold text-[#1F1A17]">
                          {rec.riskScore}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[#4A4039]">
                      <p>
                        IP: <strong>{rec.ipDistinctAccounts24h}</strong> / 24h ·{' '}
                        {rec.ipDistinctAccountsLifetime} lifetime
                      </p>
                      <p>
                        Install: <strong>{rec.installDistinctAccounts24h}</strong> / 24h
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {rec.geoDecision ? (
                          <StatusBadge
                            status={rec.geoDecision}
                            label={`Country: ${rec.geoCountryCode ?? '—'}`}
                          />
                        ) : (
                          <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] text-[#75685D]">
                            Geo: Not recorded
                          </span>
                        )}
                        {rec.anonymizerDecision ? (
                          <StatusBadge
                            status={rec.anonymizerDecision}
                            label={
                              rec.anonymizerDecision === 'clear'
                                ? 'VPN: Clear'
                                : rec.anonymizerDecision === 'detected'
                                  ? 'VPN: Flagged'
                                  : 'VPN: Unavailable'
                            }
                          />
                        ) : null}
                      </div>
                      {rec.ipHashPrefix ? (
                        <p className="mt-0.5 font-mono text-[10px] text-[#75685D]">
                          {rec.ipHashPrefix}
                          {rec.installHashPrefix ? ` · ${rec.installHashPrefix}` : ''}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge
                        status={rec.reviewStatus}
                        label={REVIEW_LABEL_MAP[rec.reviewStatus] ?? rec.reviewStatus}
                      />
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
