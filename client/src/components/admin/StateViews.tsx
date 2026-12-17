export function TableSkeleton({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="animate-pulse overflow-hidden rounded-xl border border-[#E5D8C0] bg-white">
      <div className="border-b border-[#E5D8C0] bg-[#F3ECDE] px-4 py-3">
        <div className="h-4 w-48 rounded bg-[#E5D8C0]" />
      </div>
      <div className="divide-y divide-[#E5D8C0]">
        {Array.from({ length: rows }).map((_, rIdx) => (
          <div key={rIdx} className="grid gap-4 px-4 py-4" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {Array.from({ length: cols }).map((__, cIdx) => (
              <div key={cIdx} className="h-3.5 rounded bg-[#F3ECDE]" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function CardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="animate-pulse rounded-xl border border-[#E5D8C0] bg-white p-5"
        >
          <div className="h-3 w-24 rounded bg-[#F3ECDE]" />
          <div className="mt-3 h-8 w-16 rounded bg-[#E5D8C0]" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-[#C58B2A]/60 bg-[#FAF6EE] px-6 py-12 text-center">
      <p className="font-display text-2xl font-bold text-[#1F1A17]">{title}</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-[#5A4F46]">{description}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col justify-between gap-3 rounded-xl border border-[#B4431F]/40 bg-red-50/70 px-4 py-3 text-sm text-[#8E3012] sm:flex-row sm:items-center"
    >
      <p>{message}</p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-md border border-[#B4431F]/40 bg-white px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-[#8E3012] hover:bg-[#FAF6EE]"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}
