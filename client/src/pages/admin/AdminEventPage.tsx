import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../../components/admin/ConfirmDialog';
import {
  CardSkeleton,
  ErrorBanner,
} from '../../components/admin/StateViews';
import { StatusBadge } from '../../components/admin/StatusBadge';
import {
  apiClient,
  formatIstDateTime,
  getApiErrorMessage,
} from '../../lib/api';

interface EventStatusPayload {
  eventName: string;
  startAt: string;
  endAt: string;
  timezone: string;
  isPaused: boolean;
  pauseReason: string | null;
  votingStatus: 'scheduled' | 'active' | 'paused' | 'closed';
  serverTime: string;
}

export function AdminEventPage() {
  const [event, setEvent] = useState<EventStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pauseReasonInput, setPauseReasonInput] = useState('');
  const [confirmMode, setConfirmMode] = useState<'pause' | 'resume' | null>(null);
  const [updating, setUpdating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadEvent = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{ ok: boolean; event: EventStatusPayload }>(
        '/event/status'
      );
      setEvent(res.data.event);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load event settings.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEvent();
  }, [loadEvent]);

  const handleConfirm = async () => {
    if (!confirmMode || updating) return;
    setUpdating(true);
    setActionError(null);
    try {
      if (confirmMode === 'pause') {
        await apiClient.patch('/admin/event/pause', {
          ...(pauseReasonInput.trim() ? { reason: pauseReasonInput.trim() } : {}),
        });
        setPauseReasonInput('');
      } else {
        await apiClient.patch('/admin/event/resume', {});
      }
      setConfirmMode(null);
      await loadEvent();
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to update event status.'));
      setConfirmMode(null);
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E5D8C0] pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Server-Authoritative Schedule
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
            Event Settings
          </h1>
          <p className="mt-1 text-sm text-[#5A4F46]">
            Voting start, closing, and pause state are strictly enforced on the backend
            using server time in Asia/Kolkata.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadEvent()}
          className="rounded-lg border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold uppercase tracking-wider"
        >
          Refresh Status
        </button>
      </div>

      {error ? <ErrorBanner message={error} onRetry={() => void loadEvent()} /> : null}
      {actionError ? <ErrorBanner message={actionError} /> : null}

      {loading && !event ? (
        <CardSkeleton count={4} />
      ) : event ? (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="rounded-xl border border-[#E5D8C0] bg-white p-6 lg:col-span-7">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
                {event.eventName}
              </h2>
              <StatusBadge status={event.votingStatus} />
            </div>

            <dl className="mt-6 space-y-3 text-sm">
              <div className="flex justify-between gap-4 border-b border-[#E5D8C0] pb-3">
                <dt className="text-[#75685D]">Start Date &amp; Time</dt>
                <dd className="font-semibold text-[#1F1A17]">
                  {formatIstDateTime(event.startAt)}
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-[#E5D8C0] pb-3">
                <dt className="text-[#75685D]">End Date &amp; Time</dt>
                <dd className="font-semibold text-[#1F1A17]">
                  {formatIstDateTime(event.endAt)}
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-[#E5D8C0] pb-3">
                <dt className="text-[#75685D]">Official Timezone</dt>
                <dd className="font-mono text-[#1F1A17]">{event.timezone}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-[#75685D]">Last Server Check</dt>
                <dd className="text-xs text-[#4A4039]">
                  {formatIstDateTime(event.serverTime)}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-xl border border-[#E5D8C0] bg-[#F3ECDE] p-6 lg:col-span-5">
            <h2 className="font-display text-2xl font-bold text-[#1F1A17]">
              Emergency Pause Controls
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[#4A4039]">
              Pausing voting immediately rejects public vote submissions on the server
              while preserving existing votes and audit records. Event dates cannot be
              modified silently from the client.
            </p>

            {event.votingStatus === 'closed' ? (
              <div className="mt-5 rounded-lg border border-[#E5D8C0] bg-white p-4 text-xs text-[#5A4F46]">
                The official event window has closed. Results remain preserved in read-only
                mode.
              </div>
            ) : event.isPaused ? (
              <div className="mt-5 space-y-4">
                {event.pauseReason ? (
                  <p className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                    Current pause reason: {event.pauseReason}
                  </p>
                ) : null}
                <button
                  type="button"
                  onClick={() => setConfirmMode('resume')}
                  className="w-full rounded-lg bg-emerald-800 px-4 py-3 text-xs font-semibold uppercase tracking-wider text-white hover:bg-emerald-900"
                >
                  Resume Voting
                </button>
              </div>
            ) : (
              <div className="mt-5 space-y-3">
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                  Pause Reason (Optional)
                </label>
                <input
                  type="text"
                  maxLength={300}
                  value={pauseReasonInput}
                  onChange={(e) => setPauseReasonInput(e.target.value)}
                  placeholder="e.g. Scheduled review or verification pause"
                  className="w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm focus:border-[#B4431F] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setConfirmMode('pause')}
                  className="w-full rounded-lg bg-[#B4431F] px-4 py-3 text-xs font-semibold uppercase tracking-wider text-[#FAF6EE] hover:bg-[#8E3012]"
                >
                  Pause Voting Now
                </button>
              </div>
            )}
          </section>
        </div>
      ) : null}

      <ConfirmDialog
        isOpen={Boolean(confirmMode)}
        title={confirmMode === 'pause' ? 'Pause Public Voting?' : 'Resume Public Voting?'}
        description={
          confirmMode === 'pause'
            ? 'All public vote submissions will immediately return HTTP 403 EVENT_PAUSED until an administrator resumes voting.'
            : 'Public voting will resume immediately if the current server time is within the official 18 Dec 2026 – 6 Jan 2027 IST window.'
        }
        confirmLabel={confirmMode === 'pause' ? 'Pause Voting' : 'Resume Voting'}
        tone={confirmMode === 'pause' ? 'danger' : 'primary'}
        loading={updating}
        onConfirm={() => void handleConfirm()}
        onCancel={() => setConfirmMode(null)}
      />
    </div>
  );
}
