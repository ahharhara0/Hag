import { useMemo, useRef } from 'react';
import { ArrowRight, Scissors, Search, Trash2, Upload } from 'lucide-react';
import type { Puzzle, PuzzleFilter } from '../domain/models';

interface PuzzleLibraryScreenProps {
  allPuzzles: Puzzle[];
  filteredPuzzles: Puzzle[];
  query: string;
  filter: PuzzleFilter;
  importBanner: string | null;
  onQueryChange: (q: string) => void;
  onFilterChange: (filter: PuzzleFilter) => void;
  onSelectPuzzle: (puzzle: Puzzle) => void;
  onSplitPuzzle: (puzzle: Puzzle) => void;
  onOpenSplitter?: () => void;
  onImportCsvText: (csvText: string) => void;
  onDismissBanner: () => void;
  onClearCustomPuzzles: () => void;
}

const FILTER_OPTIONS: { id: PuzzleFilter; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'ACTIVE_SNAPSHOT', label: 'Active Snapshot' },
  { id: 'ARCHIVE', label: 'Archive (0.00)' },
  { id: 'CUSTOM', label: 'User Custom' },
];

export function PuzzleLibraryScreen({
  allPuzzles,
  filteredPuzzles,
  query,
  filter,
  importBanner,
  onQueryChange,
  onFilterChange,
  onSelectPuzzle,
  onSplitPuzzle,
  onOpenSplitter,
  onImportCsvText,
  onDismissBanner,
  onClearCustomPuzzles,
}: PuzzleLibraryScreenProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const hasCustom = allPuzzles.some((p) => p.source === 'USER_CUSTOM');

  const easiestTwo = useMemo(
    () =>
      allPuzzles
        .filter((p) => p.source === 'BUNDLED_ACTIVE')
        .sort((a, b) => a.id - b.id)
        .slice(0, 2),
    [allPuzzles]
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    onImportCsvText(text);
    e.target.value = '';
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Puzzle Library ({filteredPuzzles.length})
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Historical Bitcoin Puzzle reference snapshots and locally imported CSV datasets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            aria-label="Upload CSV puzzle file"
            onChange={handleFileChange}
            className="hidden"
          />
          {onOpenSplitter && (
            <button
              type="button"
              onClick={onOpenSplitter}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Scissors className="h-4 w-4" aria-hidden="true" />
              <span>Splitter</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>Import CSV</span>
          </button>

          {hasCustom && (
            <button
              type="button"
              onClick={onClearCustomPuzzles}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-red-600 transition-colors hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-red-400 dark:hover:bg-slate-800"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>Clear Custom</span>
            </button>
          )}
        </div>
      </div>

      {importBanner && (
        <div
          role="status"
          className="flex items-center justify-between gap-4 rounded-lg border border-slate-300 bg-slate-100 px-4 py-3 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          <span>{importBanner}</span>
          <button
            type="button"
            onClick={onDismissBanner}
            className="font-semibold underline hover:no-underline whitespace-nowrap"
          >
            Dismiss
          </button>
        </div>
      )}

      {easiestTwo.length > 0 && (
        <section
          aria-labelledby="easiest-puzzles-heading"
          className="space-y-3"
        >
          <div className="flex items-baseline justify-between gap-4">
            <h2
              id="easiest-puzzles-heading"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              Easiest Active Unsolved Puzzles to Start
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Smallest active keyspaces
            </span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {easiestTwo.map((puzzle, index) => (
              <div
                key={`easiest-${puzzle.id}`}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>#{index + 1} Lowest Active Bit-Range</span>
                    <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                      {puzzle.balanceBtc} BTC
                    </span>
                  </div>
                  <h3 className="mt-1 text-base font-bold text-slate-900 dark:text-slate-100">
                    #{puzzle.id} · {puzzle.title}
                  </h3>
                  <p className="mt-2 break-all font-mono text-xs text-slate-700 dark:text-slate-300">
                    {puzzle.address}
                  </p>
                  <p className="mt-1 break-all font-mono text-xs text-slate-500 dark:text-slate-400">
                    {puzzle.startHex} : {puzzle.endHex}
                  </p>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => onSelectPuzzle(puzzle)}
                    className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-700 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-800 whitespace-nowrap dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
                  >
                    <span>Verify #{puzzle.id}</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSplitPuzzle(puzzle)}
                    className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Split Range</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search puzzles by ID, title, or address"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search by ID, title, or P2PKH address…"
            className="block w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-3.5 pl-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-amber-500"
          />
        </div>

        <div
          role="group"
          aria-label="Dataset filter"
          className="inline-flex flex-wrap rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
        >
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => onFilterChange(opt.id)}
                className={`min-h-[36px] rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {filteredPuzzles.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            No puzzles match the current search or dataset filter.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Try clearing your search query or switching back to All datasets.
          </p>
          <button
            type="button"
            onClick={() => {
              onQueryChange('');
              onFilterChange('ALL');
            }}
            className="mt-4 inline-flex min-h-[38px] items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <>
          {/* Mobile Card List (Touch-Friendly, Zero Horizontal Scroll) */}
          <div className="space-y-2.5 md:hidden">
            {filteredPuzzles.map((puzzle) => {
              const sourceLabel =
                puzzle.source === 'BUNDLED_ACTIVE'
                  ? `Active · ${puzzle.balanceBtc} BTC`
                  : puzzle.source === 'BUNDLED_ARCHIVE'
                    ? 'Archive · 0.00 BTC'
                    : `Custom · ${puzzle.balanceBtc} BTC`;

              return (
                <div
                  key={`mobile-${puzzle.source}-${puzzle.id}-${puzzle.address}`}
                  className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      #{puzzle.id} · {puzzle.title}
                    </div>
                    <span className="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-400">
                      {sourceLabel}
                    </span>
                  </div>
                  <p className="mt-1.5 break-all font-mono text-xs text-slate-800 dark:text-slate-200">
                    {puzzle.address}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {puzzle.startHex} .. {puzzle.endHex}
                  </p>
                  <div className="mt-3 flex items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => onSelectPuzzle(puzzle)}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-700 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-800 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
                    >
                      <span>Load</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onSplitPuzzle(puzzle)}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Split</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white md:block dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th scope="col" className="px-4 py-3">Puzzle</th>
                  <th scope="col" className="px-4 py-3">Provenance · Snapshot</th>
                  <th scope="col" className="px-4 py-3">Legacy P2PKH Address</th>
                  <th scope="col" className="px-4 py-3">Hex Key Range</th>
                  <th scope="col" className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredPuzzles.map((puzzle) => {
                  const sourceLabel =
                    puzzle.source === 'BUNDLED_ACTIVE'
                      ? `Bundled · ${puzzle.balanceBtc} BTC`
                      : puzzle.source === 'BUNDLED_ARCHIVE'
                        ? 'Bundled Archive · 0.00 BTC'
                        : `User Custom · ${puzzle.balanceBtc} BTC`;

                  return (
                    <tr
                      key={`${puzzle.source}-${puzzle.id}-${puzzle.address}`}
                      className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    >
                      <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                        #{puzzle.id} · {puzzle.title}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap dark:text-slate-400">
                        {sourceLabel}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-800 dark:text-slate-200">
                        {puzzle.address}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 dark:text-slate-400">
                        {puzzle.startHex} .. {puzzle.endHex}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onSplitPuzzle(puzzle)}
                            aria-label={`Split Puzzle #${puzzle.id} range`}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Split</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectPuzzle(puzzle)}
                            aria-label={`Select Puzzle #${puzzle.id} for verification`}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:border-amber-600 hover:text-amber-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:border-amber-500 dark:hover:text-amber-400"
                          >
                            <span>Load</span>
                            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
