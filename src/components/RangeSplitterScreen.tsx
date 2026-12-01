import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  computeDeviceExportProfile,
  createVirtualSplitPlan,
  estimateFullTxtBytes,
  formatBigIntSlicesAsTxt,
  formatByteEstimate,
  getVirtualSliceWindow,
  parsePartsCountBigInt,
  parseRangeString,
  type RangeExportFormat,
} from '../domain/rangeSplitterExport';

interface RangeSplitterScreenProps {
  initialRange?: {
    label: string;
    startHex: string;
    endHex: string;
    address: string;
  } | null;
  activeFormRange: {
    startHex: string;
    endHex: string;
    address: string;
  };
  onUseSliceInVerify: (startHex: string, endHex: string) => void;
}

const PART_PRESETS: { label: string; value: string }[] = [
  { label: '10', value: '10' },
  { label: '100', value: '100' },
  { label: '10K', value: '10000' },
  { label: '1M', value: '1000000' },
  { label: '1B', value: '1000000000' },
  { label: '1T', value: '1000000000000' },
];

function detectDeviceCapabilities() {
  if (typeof window === 'undefined') {
    return { isMobileViewport: false, isCoarsePointer: false, deviceMemoryGb: null };
  }
  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    isMobileViewport: window.innerWidth < 768,
    isCoarsePointer: window.matchMedia?.('(pointer: coarse)').matches ?? false,
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
  };
}

export function RangeSplitterScreen({
  initialRange,
  activeFormRange,
  onUseSliceInVerify,
}: RangeSplitterScreenProps) {
  const defaultStart = initialRange?.startHex || '400000000000000000';
  const defaultEnd = initialRange?.endHex || '7fffffffffffffffff';

  const [capabilities, setCapabilities] = useState(detectDeviceCapabilities);

  useEffect(() => {
    const onResize = () => setCapabilities(detectDeviceCapabilities());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const deviceProfile = useMemo(() => computeDeviceExportProfile(capabilities), [capabilities]);

  const [combinedInput, setCombinedInput] = useState(`${defaultStart}:${defaultEnd}`);
  const [startHex, setStartHex] = useState(defaultStart);
  const [endHex, setEndHex] = useState(defaultEnd);
  const [partsText, setPartsText] = useState('100');
  const [exportFormat, setExportFormat] = useState<RangeExportFormat>('COLON_ONLY');
  const [copiedState, setCopiedState] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  // Pagination & Jump-to-Part state (O(1) BigInt navigation)
  const [pageIndex, setPageIndex] = useState<bigint>(0n);
  const [jumpInput, setJumpInput] = useState('');
  const [jumpError, setJumpError] = useState<string | null>(null);
  const [highlightedPart, setHighlightedPart] = useState<bigint | null>(null);

  // Batch export state (for massive counts exceeding device-safe single file limit)
  const [batchStartInput, setBatchStartInput] = useState('1');
  const [batchSizeInput, setBatchSizeInput] = useState(() => String(deviceProfile.defaultBatchSize));
  const [batchError, setBatchError] = useState<string | null>(null);

  const handleCombinedChange = (raw: string) => {
    setCombinedInput(raw);
    setPageIndex(0n);
    setHighlightedPart(null);
    if (!raw.trim()) {
      setParseError('Range input is required');
      return;
    }
    try {
      const parsed = parseRangeString(raw);
      setStartHex(parsed.startHex);
      setEndHex(parsed.endHex);
      setParseError(null);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Invalid range format');
    }
  };

  const handleStartChange = (val: string) => {
    setStartHex(val);
    setParseError(null);
    setPageIndex(0n);
    setHighlightedPart(null);
    setCombinedInput(`${val.trim()}:${endHex.trim()}`);
  };

  const handleEndChange = (val: string) => {
    setEndHex(val);
    setParseError(null);
    setPageIndex(0n);
    setHighlightedPart(null);
    setCombinedInput(`${startHex.trim()}:${val.trim()}`);
  };

  const applyPresetRange = (sHex: string, eHex: string) => {
    setStartHex(sHex);
    setEndHex(eHex);
    setCombinedInput(`${sHex}:${eHex}`);
    setParseError(null);
    setPageIndex(0n);
    setHighlightedPart(null);
  };

  const handlePartsChange = (val: string) => {
    setPartsText(val);
    setPageIndex(0n);
    setHighlightedPart(null);
    setBatchStartInput('1');
    setBatchError(null);
    setJumpError(null);
  };

  const splitOutcome = useMemo(() => {
    if (parseError) {
      return { plan: null, error: parseError };
    }
    try {
      const requestedParts = parsePartsCountBigInt(partsText);
      const plan = createVirtualSplitPlan(startHex, endHex, requestedParts);
      return { plan, error: null };
    } catch (err) {
      return {
        plan: null,
        error: err instanceof Error ? err.message : 'Invalid hex range or split count',
      };
    }
  }, [startHex, endHex, partsText, parseError]);

  const plan = splitOutcome.plan;
  const pageSizeBig = BigInt(deviceProfile.pageSize);

  const totalPages = useMemo(() => {
    if (!plan) return 0n;
    return (plan.effectiveCount + pageSizeBig - 1n) / pageSizeBig;
  }, [plan, pageSizeBig]);

  const safePageIndex = useMemo(() => {
    if (!plan || totalPages === 0n) return 0n;
    return pageIndex >= totalPages ? totalPages - 1n : pageIndex < 0n ? 0n : pageIndex;
  }, [plan, totalPages, pageIndex]);

  const visibleSlices = useMemo(() => {
    if (!plan) return [];
    return getVirtualSliceWindow(plan, safePageIndex * pageSizeBig, deviceProfile.pageSize);
  }, [plan, safePageIndex, pageSizeBig, deviceProfile.pageSize]);

  const needsBatchedExport = useMemo(() => {
    if (!plan) return false;
    return plan.effectiveCount > BigInt(deviceProfile.safeBatchMax);
  }, [plan, deviceProfile.safeBatchMax]);

  const fullBytesEstimate = useMemo(() => {
    if (!plan) return null;
    return formatByteEstimate(estimateFullTxtBytes(plan, exportFormat));
  }, [plan, exportFormat]);

  const parsedBatchWindow = useMemo(() => {
    if (!plan) return { error: null, startPart: 1n, count: 0, endPart: 1n };

    if (!needsBatchedExport) {
      return {
        error: null,
        startPart: 1n,
        count: Number(plan.effectiveCount),
        endPart: plan.effectiveCount,
      };
    }

    let startPart: bigint;
    try {
      startPart = parsePartsCountBigInt(batchStartInput);
    } catch {
      return { error: 'Enter a valid starting part # (>= 1)', startPart: 1n, count: 0, endPart: 1n };
    }

    if (startPart > plan.effectiveCount) {
      return {
        error: `Starting part exceeds total parts (${plan.effectiveCount.toLocaleString()})`,
        startPart,
        count: 0,
        endPart: startPart,
      };
    }

    const sizeNum = Number(batchSizeInput.replace(/[\s,_]+/g, ''));
    if (!Number.isInteger(sizeNum) || sizeNum < 1 || sizeNum > deviceProfile.safeBatchMax) {
      return {
        error: `Batch size must be between 1 and ${deviceProfile.safeBatchMax.toLocaleString()} for this device`,
        startPart,
        count: 0,
        endPart: startPart,
      };
    }

    const remaining = plan.effectiveCount - startPart + 1n;
    const effectiveBatchCount = BigInt(sizeNum) < remaining ? sizeNum : Number(remaining);
    const endPart = startPart + BigInt(effectiveBatchCount) - 1n;

    return {
      error: null,
      startPart,
      count: effectiveBatchCount,
      endPart,
    };
  }, [plan, needsBatchedExport, batchStartInput, batchSizeInput, deviceProfile.safeBatchMax]);

  const handleDownloadTxt = () => {
    if (!plan || parsedBatchWindow.error || parsedBatchWindow.count <= 0) {
      setBatchError(parsedBatchWindow.error);
      return;
    }

    setBatchError(null);
    const startIndex = parsedBatchWindow.startPart - 1n;
    const slices = getVirtualSliceWindow(plan, startIndex, parsedBatchWindow.count);
    const txtOutput = formatBigIntSlicesAsTxt(slices, exportFormat);

    const blob = new Blob([txtOutput + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = needsBatchedExport
      ? `key_range_parts_${parsedBatchWindow.startPart.toString()}_to_${parsedBatchWindow.endPart.toString()}.txt`
      : `key_range_${plan.effectiveCount.toString()}_parts.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleAdvanceBatch = () => {
    if (!plan || parsedBatchWindow.error) return;
    const nextStart = parsedBatchWindow.endPart + 1n;
    if (nextStart <= plan.effectiveCount) {
      setBatchStartInput(nextStart.toString());
    }
  };

  const handleCopySlices = async () => {
    if (!plan) return;
    const canCopyAll = plan.effectiveCount <= BigInt(deviceProfile.safeCopyMax);
    const slicesToCopy = canCopyAll
      ? getVirtualSliceWindow(plan, 0n, Number(plan.effectiveCount))
      : visibleSlices;

    if (slicesToCopy.length === 0) return;

    const text = formatBigIntSlicesAsTxt(slicesToCopy, exportFormat);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedState(true);
      window.setTimeout(() => setCopiedState(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleJumpSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!plan) return;
    try {
      const partNum = parsePartsCountBigInt(jumpInput);
      if (partNum > plan.effectiveCount) {
        setJumpError(`Max part is ${plan.effectiveCount.toLocaleString()}`);
        return;
      }
      setJumpError(null);
      const targetIndex = partNum - 1n;
      setPageIndex(targetIndex / pageSizeBig);
      setHighlightedPart(partNum);
    } catch {
      setJumpError('Enter a valid part # (e.g. 500000000000)');
    }
  };

  const canCopyAll = plan ? plan.effectiveCount <= BigInt(deviceProfile.safeCopyMax) : false;
  const pageStartPart = safePageIndex * pageSizeBig + 1n;
  const batchPresets = deviceProfile.isConstrained
    ? [1_000, 10_000, 25_000]
    : [1_000, 10_000, 25_000, 100_000];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Key Range Splitter
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Unlimited O(1) partitioning up to trillions of sub-ranges with phone-safe .txt batch export.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => applyPresetRange('400000000000000000', '7fffffffffffffffff')}
            className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>Load Puzzle #71 Range</span>
          </button>

          {activeFormRange.startHex && activeFormRange.endHex && (
            <button
              type="button"
              onClick={() => applyPresetRange(activeFormRange.startHex, activeFormRange.endHex)}
              className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <span>Use Active Target</span>
            </button>
          )}
        </div>
      </div>

      {/* Configuration Card */}
      <section
        aria-labelledby="splitter-config-heading"
        className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 md:p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="splitter-config-heading"
            className="text-base font-semibold text-slate-900 dark:text-slate-100"
          >
            Range & Partition Settings
          </h2>
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {deviceProfile.profileName} · Safe limit {deviceProfile.safeBatchMax.toLocaleString()} lines/file
          </span>
        </div>

        <div>
          <label
            htmlFor="combined-range-input"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Key Range (startHex:endHex)
          </label>
          <input
            id="combined-range-input"
            type="text"
            value={combinedInput}
            onChange={(e) => handleCombinedChange(e.target.value)}
            placeholder="400000000000000000:7fffffffffffffffff"
            className="mt-1.5 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-amber-500"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label
              htmlFor="splitter-start-hex"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Start Hex
            </label>
            <input
              id="splitter-start-hex"
              type="text"
              value={startHex}
              onChange={(e) => handleStartChange(e.target.value)}
              className="mt-1.5 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-amber-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-amber-500"
            />
          </div>

          <div>
            <label
              htmlFor="splitter-end-hex"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              End Hex
            </label>
            <input
              id="splitter-end-hex"
              type="text"
              value={endHex}
              onChange={(e) => handleEndChange(e.target.value)}
              className="mt-1.5 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-amber-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-amber-500"
            />
          </div>

          <div>
            <label
              htmlFor="splitter-parts-count"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Sub-Ranges Count (Unlimited · e.g. 1T)
            </label>
            <input
              id="splitter-parts-count"
              type="text"
              inputMode="numeric"
              value={partsText}
              onChange={(e) => handlePartsChange(e.target.value)}
              placeholder="100 or 1000000000000 or 1T"
              className="mt-1.5 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-amber-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-amber-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Quick Parts:</span>
            {PART_PRESETS.map((preset) => {
              const active = partsText.trim().replace(/[\s,_]+/g, '') === preset.value;
              return (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => handlePartsChange(preset.value)}
                  className={`min-h-[34px] rounded-md border px-2.5 py-1 font-mono text-xs font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? 'border-amber-700 bg-amber-50 text-amber-800 dark:border-amber-500 dark:bg-amber-500/15 dark:text-amber-300'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label="Export line format"
            className="inline-flex rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
          >
            <button
              type="button"
              aria-pressed={exportFormat === 'COLON_ONLY'}
              onClick={() => setExportFormat('COLON_ONLY')}
              className={`min-h-[34px] rounded-md px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                exportFormat === 'COLON_ONLY'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              start:end (.txt)
            </button>
            <button
              type="button"
              aria-pressed={exportFormat === 'DETAILED'}
              onClick={() => setExportFormat('DETAILED')}
              className={`min-h-[34px] rounded-md px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                exportFormat === 'DETAILED'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Indexed + Counts
            </button>
          </div>
        </div>

        {splitOutcome.error && (
          <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
            {splitOutcome.error}
          </p>
        )}
      </section>

      {/* Output Summary, Phone-Safe Export & Paginated Explorer */}
      {plan && (
        <section
          aria-labelledby="splitter-results-heading"
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 md:p-6 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2
                id="splitter-results-heading"
                className="text-base font-semibold text-slate-900 tabular-nums dark:text-slate-100"
              >
                Generated Sub-Ranges ({plan.effectiveCount.toLocaleString()})
              </h2>
              <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                Span: {plan.totalKeys.toLocaleString()} keys · ~{plan.baseSliceSize.toLocaleString()} keys/part · Est. full .txt {fullBytesEstimate}
                {plan.clampedBySpan ? ' (clamped to span size)' : ''}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopySlices}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {copiedState ? (
                  <>
                    <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <span>{canCopyAll ? 'Copied All' : 'Copied Page'}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>{canCopyAll ? 'Copy All' : `Copy Page (${visibleSlices.length})`}</span>
                  </>
                )}
              </button>

              {!needsBatchedExport && (
                <button
                  type="button"
                  onClick={handleDownloadTxt}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-amber-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-800 whitespace-nowrap dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Save as .txt</span>
                </button>
              )}
            </div>
          </div>

          {/* Phone-Safe Batch Export Guard when total parts exceed single-file safe RAM limit */}
          {needsBatchedExport && (
            <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
              <div className="flex items-start gap-2.5">
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
                  aria-hidden="true"
                />
                <div className="text-xs text-slate-700 dark:text-slate-300">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {deviceProfile.profileName} Guard:
                  </span>{' '}
                  Full export of {plan.effectiveCount.toLocaleString()} lines (~{fullBytesEstimate}) exceeds safe browser/phone RAM. Export safely in contiguous batches of up to{' '}
                  <span className="font-mono font-semibold">
                    {deviceProfile.safeBatchMax.toLocaleString()}
                  </span>{' '}
                  lines per .txt file.
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="batch-start-part"
                    className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300"
                  >
                    From Part #
                  </label>
                  <input
                    id="batch-start-part"
                    type="text"
                    inputMode="numeric"
                    value={batchStartInput}
                    onChange={(e) => {
                      setBatchStartInput(e.target.value);
                      setBatchError(null);
                    }}
                    className="mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-amber-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label
                    htmlFor="batch-size-input"
                    className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Lines per File (max {deviceProfile.safeBatchMax.toLocaleString()})
                  </label>
                  <input
                    id="batch-size-input"
                    type="text"
                    inputMode="numeric"
                    value={batchSizeInput}
                    onChange={(e) => {
                      setBatchSizeInput(e.target.value);
                      setBatchError(null);
                    }}
                    className="mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-amber-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Batch Size:
                  </span>
                  {batchPresets.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => {
                        setBatchSizeInput(String(sz));
                        setBatchError(null);
                      }}
                      className={`min-h-[34px] rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        batchSizeInput.replace(/[\s,_]+/g, '') === String(sz)
                          ? 'border-amber-700 bg-white text-amber-800 dark:border-amber-400 dark:bg-slate-950 dark:text-amber-300'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                      }`}
                    >
                      {sz.toLocaleString()}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadTxt}
                    disabled={Boolean(parsedBatchWindow.error)}
                    className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-amber-700 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-800 disabled:opacity-50 whitespace-nowrap dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Save Batch .txt</span>
                  </button>

                  {!parsedBatchWindow.error && parsedBatchWindow.endPart < plan.effectiveCount && (
                    <button
                      type="button"
                      onClick={handleAdvanceBatch}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <span>Next Batch</span>
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {(batchError || parsedBatchWindow.error) ? (
                <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
                  {batchError || parsedBatchWindow.error}
                </p>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-600 dark:text-slate-400">
                  <span>
                    Exporting Parts #{parsedBatchWindow.startPart.toLocaleString()} – #{parsedBatchWindow.endPart.toLocaleString()} ({parsedBatchWindow.count.toLocaleString()} lines)
                  </span>
                  {parsedBatchWindow.startPart !== pageStartPart && (
                    <button
                      type="button"
                      onClick={() => setBatchStartInput(pageStartPart.toString())}
                      className="font-sans font-semibold text-amber-700 hover:underline dark:text-amber-400"
                    >
                      Sync to current page (#{pageStartPart.toLocaleString()})
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* O(1) Jump-to-Part & Pagination Bar */}
          {totalPages > 1n && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
              <form onSubmit={handleJumpSubmit} className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="jump-part-input"
                  className="text-xs font-semibold text-slate-700 whitespace-nowrap dark:text-slate-300"
                >
                  Jump to Part #
                </label>
                <input
                  id="jump-part-input"
                  type="text"
                  inputMode="numeric"
                  value={jumpInput}
                  onChange={(e) => {
                    setJumpInput(e.target.value);
                    setJumpError(null);
                  }}
                  placeholder={`1..${plan.effectiveCount.toLocaleString()}`}
                  className="w-40 min-w-0 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-amber-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                <button
                  type="submit"
                  className="min-h-[32px] rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Go
                </button>
                {jumpError && (
                  <span className="text-xs font-medium text-red-600 dark:text-red-400">
                    {jumpError}
                  </span>
                )}
              </form>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                  Page {(safePageIndex + 1n).toLocaleString()} / {totalPages.toLocaleString()}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePageIndex === 0n}
                    onClick={() => {
                      setPageIndex(0n);
                      setHighlightedPart(null);
                    }}
                    className="min-h-[32px] rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    First
                  </button>
                  <button
                    type="button"
                    disabled={safePageIndex === 0n}
                    onClick={() => {
                      setPageIndex((p) => (p > 0n ? p - 1n : 0n));
                      setHighlightedPart(null);
                    }}
                    aria-label="Previous page"
                    className="inline-flex min-h-[32px] items-center rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={safePageIndex + 1n >= totalPages}
                    onClick={() => {
                      setPageIndex((p) => (p + 1n < totalPages ? p + 1n : p));
                      setHighlightedPart(null);
                    }}
                    aria-label="Next page"
                    className="inline-flex min-h-[32px] items-center rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={safePageIndex + 1n >= totalPages}
                    onClick={() => {
                      setPageIndex(totalPages - 1n);
                      setHighlightedPart(null);
                    }}
                    className="min-h-[32px] rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Last
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                  <th scope="col" className="px-3 py-2.5">#</th>
                  <th scope="col" className="px-3 py-2.5">Sub-Range (startHex:endHex)</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Keys</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {visibleSlices.map((slice) => {
                  const partNumber = slice.index + 1n;
                  const sHex = slice.startKey.toString(16);
                  const eHex = slice.endKey.toString(16);
                  const count = slice.endKey - slice.startKey + 1n;
                  const isHighlighted = highlightedPart === partNumber;
                  return (
                    <tr
                      key={slice.index.toString()}
                      className={
                        isHighlighted
                          ? 'bg-amber-50/70 dark:bg-amber-500/15'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }
                    >
                      <td className="px-3 py-2 font-mono text-slate-500 tabular-nums whitespace-nowrap dark:text-slate-400">
                        {partNumber.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-900 select-all whitespace-nowrap dark:text-slate-100">
                        {sHex}:{eHex}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap dark:text-slate-400">
                        {count.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onUseSliceInVerify(sHex, eHex)}
                          className="inline-flex items-center gap-1 font-semibold text-amber-700 hover:underline dark:text-amber-400"
                        >
                          <span>Verify</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
