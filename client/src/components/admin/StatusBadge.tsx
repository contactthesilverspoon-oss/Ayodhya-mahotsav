const STATUS_STYLES: Record<string, string> = {
  active: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  approved: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  normal: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  success: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  allow: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  allowed_in: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  clear: 'bg-emerald-50 text-emerald-800 border-emerald-200',

  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  pending_review: 'bg-amber-50 text-amber-900 border-amber-300',
  blocked_unverified: 'bg-amber-50 text-amber-900 border-amber-300',
  suspicious: 'bg-amber-50 text-amber-900 border-amber-300',
  scheduled: 'bg-amber-50 text-amber-800 border-amber-200',
  paused: 'bg-amber-50 text-amber-900 border-amber-300',
  flagged: 'bg-amber-50 text-amber-900 border-amber-300',
  flag: 'bg-amber-50 text-amber-900 border-amber-300',

  high_risk: 'bg-orange-50 text-orange-900 border-orange-300',
  critical: 'bg-red-100 text-red-900 border-red-300',

  redeemed: 'bg-stone-100 text-stone-700 border-stone-300',
  not_required: 'bg-stone-100 text-stone-600 border-stone-200',
  not_voted: 'bg-stone-100 text-stone-600 border-stone-200',
  unavailable: 'bg-stone-100 text-stone-600 border-stone-200',
  closed: 'bg-stone-100 text-stone-700 border-stone-300',
  expired: 'bg-stone-100 text-stone-600 border-stone-300',
  inactive: 'bg-stone-100 text-stone-600 border-stone-300',

  rejected: 'bg-red-50 text-red-800 border-red-200',
  revoked: 'bg-red-50 text-red-800 border-red-200',
  failure: 'bg-red-50 text-red-800 border-red-200',
  blocked: 'bg-red-50 text-red-800 border-red-200',
  blocked_non_in: 'bg-red-50 text-red-800 border-red-200',
  detected: 'bg-red-50 text-red-800 border-red-200',
};

export function StatusBadge({
  status,
  label,
}: {
  status: string;
  label?: string;
}) {
  const key = status.toLowerCase();
  const classes =
    STATUS_STYLES[key] ?? 'bg-stone-100 text-stone-800 border-stone-200';

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${classes}`}
    >
      {label ?? status}
    </span>
  );
}
