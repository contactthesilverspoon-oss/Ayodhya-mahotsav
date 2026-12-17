interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  onPageChange: (nextPage: number) => void;
}

export function Pagination({
  page,
  totalPages,
  total,
  onPageChange,
}: PaginationProps) {
  return (
    <div className="flex flex-col items-center justify-between gap-3 border-t border-[#E5D8C0] bg-[#FAF6EE]/60 px-4 py-3 text-xs text-[#5A4F46] sm:flex-row">
      <p>
        Page <span className="font-semibold text-[#1F1A17]">{page}</span> of{' '}
        <span className="font-semibold text-[#1F1A17]">{totalPages}</span> ({total}{' '}
        {total === 1 ? 'record' : 'records'})
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="rounded-md border border-[#E5D8C0] bg-white px-3 py-1.5 font-semibold text-[#1F1A17] hover:bg-[#F3ECDE] disabled:cursor-not-allowed disabled:opacity-45"
        >
          Previous
        </button>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="rounded-md border border-[#E5D8C0] bg-white px-3 py-1.5 font-semibold text-[#1F1A17] hover:bg-[#F3ECDE] disabled:cursor-not-allowed disabled:opacity-45"
        >
          Next
        </button>
      </div>
    </div>
  );
}
