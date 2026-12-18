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
} from '../../lib/api';

type DatasetOption =
  | 'participants'
  | 'leaderboard'
  | 'voter_profiles'
  | 'voters'
  | 'votes'
  | 'mediators'
  | 'codes'
  | 'audit_logs'
  | 'device_risks'
  | 'complete_report';

type DeletableResource =
  | 'influencers'
  | 'mediators'
  | 'codes'
  | 'votes'
  | 'device_risks';

interface ExportBatchItem {
  id: string;
  batchCode: string;
  format: 'csv' | 'xlsx';
  recordCount: number;
  batchSizeLimit: number;
  status: string;
  verificationStatus: string;
  archiveStatus: string;
  fileChecksumSha256: string | null;
  createdAt: string;
}

interface DeletionPreview {
  resource: string;
  mode: 'soft' | 'permanent';
  affectedCount: number;
  requiresVerifiedBackup: boolean;
  unverifiedBackupCount: number;
  canProceed: boolean;
  warning: string;
}

export function AdminExportsPage() {
  // Instant streaming export
  const [dataset, setDataset] = useState<DatasetOption>('complete_report');
  const [format, setFormat] = useState<'csv' | 'xlsx'>('xlsx');
  const [includeDeletedInExport, setIncludeDeletedInExport] = useState(false);

  // Batch archive center
  const [batches, setBatches] = useState<ExportBatchItem[]>([]);
  const [unexportedVotes, setUnexportedVotes] = useState(0);
  const [exportedVotes, setExportedVotes] = useState(0);
  const [archiveStorageConfigured, setArchiveStorageConfigured] = useState(false);
  const [archiveStorageMode, setArchiveStorageMode] = useState<'r2-s3' | 'local-ephemeral'>(
    'local-ephemeral'
  );
  const [batchesLoading, setBatchesLoading] = useState(true);
  const [batchesError, setBatchesError] = useState<string | null>(null);
  const [batchPage, setBatchPage] = useState(1);
  const [batchTotalPages, setBatchTotalPages] = useState(1);
  const [batchTotal, setBatchTotal] = useState(0);
  const [creatingBatch, setCreatingBatch] = useState(false);
  const [batchFormat, setBatchFormat] = useState<'csv' | 'xlsx'>('csv');
  const [batchSizeLimit, setBatchSizeLimit] = useState(300000);
  const [batchActionMsg, setBatchActionMsg] = useState<string | null>(null);

  // Bulk delete controls
  const [delResource, setDelResource] = useState<DeletableResource>('influencers');
  const [delMode, setDelMode] = useState<'soft' | 'permanent'>('soft');
  const [delBeforeDate, setDelBeforeDate] = useState('');
  const [delReason, setDelReason] = useState('');
  const [delPermText, setDelPermText] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<DeletionPreview | null>(null);
  const [delError, setDelError] = useState<string | null>(null);
  const [delSuccess, setDelSuccess] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [executingDelete, setExecutingDelete] = useState(false);

  const loadBatches = useCallback(async () => {
    setBatchesLoading(true);
    setBatchesError(null);
    try {
      const res = await apiClient.get<{
        ok: boolean;
        summary: {
          unexportedVotes: number;
          exportedVotes: number;
          archiveStorageConfigured?: boolean;
          archiveStorageMode?: 'r2-s3' | 'local-ephemeral';
        };
        items: ExportBatchItem[];
        pagination: { page: number; totalPages: number; total: number };
      }>('/admin/exports/batches', {
        params: { page: batchPage, limit: 10 },
      });
      setBatches(res.data.items);
      setUnexportedVotes(res.data.summary.unexportedVotes);
      setExportedVotes(res.data.summary.exportedVotes);
      setArchiveStorageConfigured(Boolean(res.data.summary.archiveStorageConfigured));
      setArchiveStorageMode(
        res.data.summary.archiveStorageMode ?? 'local-ephemeral'
      );
      setBatchTotalPages(res.data.pagination.totalPages);
      setBatchTotal(res.data.pagination.total);
    } catch (err) {
      setBatchesError(getApiErrorMessage(err, 'Failed to load export batches.'));
    } finally {
      setBatchesLoading(false);
    }
  }, [batchPage]);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  const handleDirectDownload = () => {
    const url = `${clientEnv.apiBaseUrl}/admin/exports/download?dataset=${dataset}&format=${format}&includeDeleted=${includeDeletedInExport ? 'true' : 'false'}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleCreateBatch = async (e: FormEvent) => {
    e.preventDefault();
    if (creatingBatch) return;
    setCreatingBatch(true);
    setBatchActionMsg(null);
    setBatchesError(null);
    try {
      const res = await apiClient.post<{
        ok: boolean;
        batch: ExportBatchItem;
      }>('/admin/exports/batches', {
        format: batchFormat,
        batchSizeLimit,
      });
      setBatchActionMsg(
        `Created batch ${res.data.batch.batchCode} (${res.data.batch.recordCount} records, status: ${res.data.batch.verificationStatus}).`
      );
      setBatchPage(1);
      await loadBatches();
    } catch (err) {
      setBatchesError(getApiErrorMessage(err, 'Failed to create archive batch.'));
    } finally {
      setCreatingBatch(false);
    }
  };

  const handleVerifyBatch = async (id: string) => {
    setBatchActionMsg(null);
    setBatchesError(null);
    try {
      const res = await apiClient.patch<{
        ok: boolean;
        batch: { batchCode: string; verificationStatus: string; checksumMatches: boolean };
      }>(`/admin/exports/batches/${id}/verify`, {});
      setBatchActionMsg(
        `Batch ${res.data.batch.batchCode} verification: ${res.data.batch.verificationStatus}.`
      );
      await loadBatches();
    } catch (err) {
      setBatchesError(getApiErrorMessage(err, 'Batch verification failed.'));
    }
  };

  const handlePreviewDelete = async (e: FormEvent) => {
    e.preventDefault();
    if (previewing) return;
    setPreviewing(true);
    setDelError(null);
    setDelSuccess(null);
    setPreview(null);
    try {
      const res = await apiClient.post<{ ok: boolean; preview: DeletionPreview }>(
        '/admin/deletions/preview',
        {
          resource: delResource,
          mode: delMode,
          ...(delBeforeDate && istDateEndIso(delBeforeDate)
            ? { filter: { beforeDate: istDateEndIso(delBeforeDate) } }
            : {}),
        }
      );
      setPreview(res.data.preview);
    } catch (err) {
      setDelError(getApiErrorMessage(err, 'Failed to preview deletion count.'));
    } finally {
      setPreviewing(false);
    }
  };

  const handleExecuteDelete = async () => {
    if (!preview || executingDelete) return;
    setExecutingDelete(true);
    setDelError(null);
    try {
      const res = await apiClient.post<{
        ok: boolean;
        result: { affectedCount: number; mode: string; resource: string };
      }>('/admin/deletions/execute', {
        resource: delResource,
        mode: delMode,
        confirmCount: preview.affectedCount,
        ...(delMode === 'permanent' ? { permanentConfirm: delPermText.trim() } : {}),
        reason: delReason.trim(),
        ...(delBeforeDate && istDateEndIso(delBeforeDate)
          ? { filter: { beforeDate: istDateEndIso(delBeforeDate) } }
          : {}),
      });
      setConfirmOpen(false);
      setPreview(null);
      setDelReason('');
      setDelPermText('');
      setDelSuccess(
        `Processed ${res.data.result.affectedCount} ${res.data.result.resource} record(s) (${res.data.result.mode}).`
      );
      await loadBatches();
    } catch (err) {
      setDelError(getApiErrorMessage(err, 'Deletion failed.'));
      setConfirmOpen(false);
    } finally {
      setExecutingDelete(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-[#E5D8C0] pb-5">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
          Streaming Reports, Batches &amp; Retention
        </p>
        <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
          Exports &amp; Data Controls
        </h1>
        <p className="mt-1 text-sm text-[#5A4F46]">
          Stream CSV or multi-sheet Excel workbooks directly from MongoDB cursors, manage
          checksum-verified vote archive batches, and execute audited soft/permanent deletions.
        </p>
      </div>

      {/* Section A: Direct Streaming Export */}
      <section className="rounded-xl border border-[#E5D8C0] bg-white p-6">
        <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
          Streaming Dataset Export
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
              Dataset
            </label>
            <select
              value={dataset}
              onChange={(e) => setDataset(e.target.value as DatasetOption)}
              className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
            >
              <option value="complete_report">Complete Report (All Operational Datasets)</option>
              <option value="participants">Participants</option>
              <option value="codes">Registration Access Codes</option>
              <option value="leaderboard">Awards &amp; Winners Leaderboard</option>
              <option value="voter_profiles">Voter Information Profiles (Admin PII)</option>
              <option value="voters">Voter Identity Ledger (Protected Prefix)</option>
              <option value="votes">Vote Records</option>
              <option value="audit_logs">Audit Logs</option>
              <option value="device_risks">Device Risk Records</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
              Format
            </label>
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as 'csv' | 'xlsx')}
              className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
            >
              <option value="xlsx">Excel (.xlsx)</option>
              <option value="csv">CSV (.csv)</option>
            </select>
          </div>
          <div className="flex flex-col justify-end gap-2">
            <label className="flex items-center gap-2 text-xs text-[#4A4039]">
              <input
                type="checkbox"
                checked={includeDeletedInExport}
                onChange={(e) => setIncludeDeletedInExport(e.target.checked)}
              />
              Include archived records
            </label>
            <button
              type="button"
              onClick={handleDirectDownload}
              className="rounded-lg bg-[#1F1A17] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE] hover:bg-[#3A312C]"
            >
              Download Export
            </button>
          </div>
        </div>
      </section>

      {/* Section B: Batch Archive Center */}
      <section className="space-y-4">
        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            archiveStorageConfigured
              ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
              : 'border-amber-300 bg-amber-50 text-amber-950'
          }`}
        >
          <strong>Archive Storage Mode:</strong>{' '}
          {archiveStorageConfigured
            ? `Durable Object Storage (${archiveStorageMode})`
            : 'Local Ephemeral Fallback (Render restarts clear local files; configure ARCHIVE_STORAGE_* variables on Render for durable Cloudflare R2 / Amazon S3 backups).'}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-[#E5D8C0] bg-white p-5">
            <p className="text-xs uppercase tracking-wider text-[#75685D]">
              Unexported Active Votes
            </p>
            <p className="mt-1 font-display text-3xl font-bold text-[#B4431F]">
              {unexportedVotes.toLocaleString('en-IN')}
            </p>
          </div>
          <div className="rounded-xl border border-[#E5D8C0] bg-white p-5">
            <p className="text-xs uppercase tracking-wider text-[#75685D]">
              Batched / Archived Votes
            </p>
            <p className="mt-1 font-display text-3xl font-bold text-emerald-800">
              {exportedVotes.toLocaleString('en-IN')}
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleCreateBatch(e)}
          className="flex flex-col gap-3 rounded-xl border border-[#E5D8C0] bg-[#F3ECDE] p-5 sm:flex-row sm:items-end"
        >
          <div>
            <label className="block text-xs font-semibold uppercase text-[#4A4039]">
              Batch Format
            </label>
            <select
              value={batchFormat}
              onChange={(e) => setBatchFormat(e.target.value as 'csv' | 'xlsx')}
              className="mt-1 rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
            >
              <option value="csv">CSV</option>
              <option value="xlsx">Excel XLSX</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-[#4A4039]">
              Max Records Per Batch
            </label>
            <input
              type="number"
              min={1}
              max={300000}
              value={batchSizeLimit}
              onChange={(e) => setBatchSizeLimit(Number(e.target.value))}
              className="mt-1 w-44 rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={creatingBatch || unexportedVotes === 0}
            className="rounded-lg bg-[#B4431F] px-5 py-2.5 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE] hover:bg-[#8E3012] disabled:opacity-50"
          >
            {creatingBatch ? 'Generating Batch...' : 'Create Archive Batch'}
          </button>
        </form>

        {batchActionMsg ? (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
            {batchActionMsg}
          </div>
        ) : null}
        {batchesError ? (
          <ErrorBanner message={batchesError} onRetry={() => void loadBatches()} />
        ) : null}

        {batchesLoading ? (
          <TableSkeleton rows={4} cols={6} />
        ) : batches.length === 0 ? (
          <EmptyState
            title="No archive batches created yet"
            description="Create a checksum-verified vote archive batch above when unexported votes are present."
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#E5D8C0] bg-[#F3ECDE] uppercase tracking-wider text-[#5A4F46]">
                  <tr>
                    <th className="px-4 py-3">Batch Code</th>
                    <th className="px-4 py-3">Records</th>
                    <th className="px-4 py-3">Verification</th>
                    <th className="px-4 py-3">Archive</th>
                    <th className="px-4 py-3">SHA-256 Checksum</th>
                    <th className="px-4 py-3">Created (IST)</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5D8C0]">
                  {batches.map((b) => (
                    <tr key={b.id}>
                      <td className="px-4 py-3 font-mono font-semibold text-[#1F1A17]">
                        {b.batchCode} ({b.format.toUpperCase()})
                      </td>
                      <td className="px-4 py-3">{b.recordCount.toLocaleString('en-IN')}</td>
                      <td className="px-4 py-3">
                        <StatusBadge status={b.verificationStatus} />
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={b.archiveStatus} />
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[#5A4F46]">
                        {b.fileChecksumSha256 ? `${b.fileChecksumSha256.slice(0, 14)}...` : '—'}
                      </td>
                      <td className="px-4 py-3 text-[#4A4039]">
                        {formatIstDateTime(b.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex gap-2">
                          <button
                            type="button"
                            onClick={() => void handleVerifyBatch(b.id)}
                            className="rounded border border-[#E5D8C0] px-2.5 py-1 font-semibold text-[#1F1A17] hover:bg-[#F3ECDE]"
                          >
                            Verify
                          </button>
                          <a
                            href={`${clientEnv.apiBaseUrl}/admin/exports/batches/${b.id}/download`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded bg-[#1F1A17] px-2.5 py-1 font-semibold text-[#FAF6EE]"
                          >
                            Download
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={batchPage}
              totalPages={batchTotalPages}
              total={batchTotal}
              onPageChange={setBatchPage}
            />
          </div>
        )}
      </section>

      {/* Section C: Audited Deletion Controls */}
      <section className="rounded-xl border border-[#B4431F]/40 bg-white p-6">
        <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
          Audited Record Deletion &amp; Archive Controls
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-[#5A4F46]">
          Soft deletion/archiving is the default. Permanent deletion requires records to
          be soft-deleted first, requires a verified archive backup for vote records, and
          NEVER deletes `VoterIdentity` one-vote enforcement records.
        </p>

        {delError ? (
          <div className="mt-3">
            <ErrorBanner message={delError} />
          </div>
        ) : null}
        {delSuccess ? (
          <div className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
            {delSuccess}
          </div>
        ) : null}

        <form onSubmit={(e) => void handlePreviewDelete(e)} className="mt-4 grid gap-4 sm:grid-cols-4">
          <div>
            <label className="block text-xs font-semibold uppercase text-[#4A4039]">
              Target Collection
            </label>
            <select
              value={delResource}
              onChange={(e) => {
                setDelResource(e.target.value as DeletableResource);
                setPreview(null);
              }}
              className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
            >
              <option value="influencers">Participants</option>
              <option value="codes">Registration Access Codes</option>
              <option value="votes">Operational Votes</option>
              <option value="device_risks">Device Risk Records</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase text-[#4A4039]">
              Deletion Mode
            </label>
            <select
              value={delMode}
              onChange={(e) => {
                setDelMode(e.target.value as 'soft' | 'permanent');
                setPreview(null);
              }}
              className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
            >
              <option value="soft">Soft Delete / Archive (Default)</option>
              <option value="permanent">Permanent Delete (Archived Only)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase text-[#4A4039]">
              Created Before (Optional)
            </label>
            <input
              type="date"
              value={delBeforeDate}
              onChange={(e) => {
                setDelBeforeDate(e.target.value);
                setPreview(null);
              }}
              className="mt-1 w-full rounded-lg border border-[#E5D8C0] px-3 py-2 text-sm"
            />
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={previewing}
              className="w-full rounded-lg border border-[#1F1A17] bg-[#1F1A17] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE]"
            >
              {previewing ? 'Counting...' : 'Preview Affected Count'}
            </button>
          </div>
        </form>

        {preview ? (
          <div className="mt-5 space-y-4 rounded-xl border border-[#E5D8C0] bg-[#FAF6EE] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-[#1F1A17]">
                  Affected Records: {preview.affectedCount.toLocaleString('en-IN')}
                </p>
                <p className="mt-1 text-xs text-[#4A4039]">{preview.warning}</p>
              </div>
              <StatusBadge
                status={preview.canProceed ? 'active' : 'blocked'}
                label={preview.canProceed ? 'Ready for Confirmation' : 'Blocked'}
              />
            </div>

            {preview.requiresVerifiedBackup ? (
              <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
                Blocked: {preview.unverifiedBackupCount} vote(s) have not been archived in
                a verified ExportBatch yet. Create and verify an ExportBatch first.
              </p>
            ) : null}

            {preview.canProceed ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold uppercase text-[#4A4039]">
                    Audit Reason (Required) *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={delReason}
                    onChange={(e) => setDelReason(e.target.value)}
                    placeholder="Reason recorded in AuditLog..."
                    className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm"
                  />
                </div>
                {delMode === 'permanent' ? (
                  <div>
                    <label className="block text-xs font-semibold uppercase text-[#8E3012]">
                      Type PERMANENTLY_DELETE to confirm *
                    </label>
                    <input
                      type="text"
                      value={delPermText}
                      onChange={(e) => setDelPermText(e.target.value)}
                      placeholder="PERMANENTLY_DELETE"
                      className="mt-1 w-full rounded-lg border border-[#B4431F] bg-white px-3 py-2 font-mono text-sm"
                    />
                  </div>
                ) : null}
                <div className="sm:col-span-2 flex justify-end">
                  <button
                    type="button"
                    disabled={
                      delReason.trim().length < 3 ||
                      (delMode === 'permanent' &&
                        delPermText.trim() !== 'PERMANENTLY_DELETE')
                    }
                    onClick={() => setConfirmOpen(true)}
                    className="rounded-lg bg-[#B4431F] px-5 py-2.5 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE] disabled:opacity-45"
                  >
                    Proceed to Confirmation ({preview.affectedCount})
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <ConfirmDialog
        isOpen={confirmOpen}
        title={
          delMode === 'permanent'
            ? `Permanently Delete ${preview?.affectedCount ?? 0} Record(s)?`
            : `Archive / Soft Delete ${preview?.affectedCount ?? 0} Record(s)?`
        }
        description={`Exactly ${preview?.affectedCount ?? 0} ${delResource} record(s) will be affected (${delMode} mode). Reason: "${delReason.trim()}". This action is logged in AuditLogs.`}
        confirmLabel={delMode === 'permanent' ? 'Permanently Delete' : 'Archive Records'}
        tone="danger"
        loading={executingDelete}
        onConfirm={() => void handleExecuteDelete()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
