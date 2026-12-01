import { useState } from 'react';
import { AlertTriangle, Play, Scissors, Sparkles, Zap } from 'lucide-react';
import type {
  DeviceTelemetry,
  PerformanceModeId,
  SearchStrategy,
} from '../domain/models';
import { PERFORMANCE_PROFILES } from '../domain/models';
import type { ConfigureFormState } from '../domain/formState';

interface ConfigureScreenProps {
  form: ConfigureFormState;
  maxCores: number;
  telemetry: DeviceTelemetry;
  isRunning: boolean;
  onLabelChange: (value: string) => void;
  onAddressChange: (value: string) => void;
  onStartHexChange: (value: string) => void;
  onEndHexChange: (value: string) => void;
  onModeChange: (mode: PerformanceModeId) => void;
  onStrategyChange: (strategy: SearchStrategy) => void;
  onWorkerCountChange: (count: number) => void;
  onUseWebGpuChange: (enabled: boolean) => void;
  onMaxPower: () => void;
  onAuthorizationChange: (confirmed: boolean) => void;
  onLoadVector10: () => void;
  onOpenSplitter?: () => void;
  onStartScan: () => void;
}

const MODES: PerformanceModeId[] = ['NORMAL', 'TURBO', 'ULTRA'];
const STRATEGIES: { id: SearchStrategy; label: string; description: string }[] = [
  {
    id: 'LINEAR',
    label: 'Linear (Sequential)',
    description: 'Partitions range evenly across workers and sweeps every key in order without overlap.',
  },
  {
    id: 'ZERO_OVERLAP',
    label: 'Zero-Overlap Random',
    description: 'Permutes 16k-key blocks via 4-round Feistel bijection so random exploration guarantees 0% duplicate keys.',
  },
  {
    id: 'RANDOM',
    label: 'Random (Parallel Bursts)',
    description: 'Jumps to cryptographically random positions on every core with fast Montgomery bursts.',
  },
];

export function ConfigureScreen({
  form,
  maxCores,
  telemetry,
  isRunning,
  onLabelChange,
  onAddressChange,
  onStartHexChange,
  onEndHexChange,
  onModeChange,
  onStrategyChange,
  onWorkerCountChange,
  onUseWebGpuChange,
  onMaxPower,
  onAuthorizationChange,
  onLoadVector10,
  onOpenSplitter,
  onStartScan,
}: ConfigureScreenProps) {
  const [touched, setTouched] = useState({
    address: false,
    startHex: false,
    endHex: false,
    auth: false,
  });
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const v = form.validation;
  const showAddressError = v.addressError !== null && (touched.address || form.address.length > 0 || submitAttempted);
  const showStartError = v.startHexError !== null && (touched.startHex || form.startHex.length > 0 || submitAttempted);
  const showEndError = v.endHexError !== null && (touched.endHex || form.endHex.length > 0 || submitAttempted);
  const showAuthError =
    v.authorizationError !== null &&
    (touched.auth || submitAttempted || (form.address.length > 0 && v.addressError === null && v.startHexError === null && v.endHexError === null));

  const isMaxPower = form.mode === 'ULTRA' && form.workerCount === maxCores;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitAttempted(true);
    if (!isRunning && v.isValid) {
      onStartScan();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Verification Parameters
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Configure a legacy P2PKH target address, hexadecimal scalar range, search strategy, and parallel worker budget.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRunning}
            onClick={onLoadVector10}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>Load Puzzle #10 Test Vector</span>
          </button>
          {onOpenSplitter && (
            <button
              type="button"
              onClick={onOpenSplitter}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Split Range</span>
            </button>
          )}
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        noValidate
        className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div>
            <label
              htmlFor="operation-label-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Operation Label
            </label>
            <input
              id="operation-label-input"
              type="text"
              value={form.label}
              disabled={isRunning}
              onChange={(e) => onLabelChange(e.target.value)}
              placeholder="Custom Verification"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-amber-500"
            />
          </div>

          <div>
            <label
              htmlFor="target-address-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Target Legacy P2PKH Address (&apos;1...&apos;)
            </label>
            <input
              id="target-address-input"
              type="text"
              value={form.address}
              disabled={isRunning}
              aria-invalid={showAddressError}
              aria-describedby={showAddressError ? 'address-error' : undefined}
              onBlur={() => setTouched((t) => ({ ...t, address: true }))}
              onChange={(e) => {
                setTouched((t) => ({ ...t, address: true }));
                onAddressChange(e.target.value);
              }}
              placeholder="e.g. 1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-amber-500"
            />
            {showAddressError && (
              <p id="address-error" role="alert" className="mt-1.5 text-xs text-red-600 dark:text-red-400">
                {v.addressError}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="start-hex-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Start Private Scalar (Hex)
            </label>
            <input
              id="start-hex-input"
              type="text"
              value={form.startHex}
              disabled={isRunning}
              aria-invalid={showStartError}
              aria-describedby={showStartError ? 'start-hex-error' : undefined}
              onBlur={() => setTouched((t) => ({ ...t, startHex: true }))}
              onChange={(e) => {
                setTouched((t) => ({ ...t, startHex: true }));
                onStartHexChange(e.target.value);
              }}
              placeholder="e.g. 200"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-amber-500"
            />
            {showStartError && (
              <p id="start-hex-error" role="alert" className="mt-1.5 text-xs text-red-600 dark:text-red-400">
                {v.startHexError}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="end-hex-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              End Private Scalar (Hex)
            </label>
            <input
              id="end-hex-input"
              type="text"
              value={form.endHex}
              disabled={isRunning}
              aria-invalid={showEndError}
              aria-describedby={showEndError ? 'end-hex-error' : undefined}
              onBlur={() => setTouched((t) => ({ ...t, endHex: true }))}
              onChange={(e) => {
                setTouched((t) => ({ ...t, endHex: true }));
                onEndHexChange(e.target.value);
              }}
              placeholder="e.g. 3ff"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-amber-500"
            />
            {showEndError && (
              <p id="end-hex-error" role="alert" className="mt-1.5 text-xs text-red-600 dark:text-red-400">
                {v.endHexError}
              </p>
            )}
          </div>
        </div>

        {v.feasibilityWarning && (
          <div
            role="note"
            data-testid="feasibility-warning"
            className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
            <p>{v.feasibilityWarning}</p>
          </div>
        )}

        {/* Search Mode (Linear vs Random) & Max Power Bar */}
        <div className="flex flex-col gap-4 border-t border-slate-200 pt-5 md:flex-row md:items-start md:justify-between dark:border-slate-800">
          <div className="min-w-0">
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Search Mode
            </span>
            <div
              role="group"
              aria-label="Search Mode"
              className="mt-2 grid w-full grid-cols-1 gap-1 rounded-lg bg-slate-100 p-1 sm:inline-flex sm:w-auto sm:flex-wrap sm:gap-0 dark:bg-slate-800"
            >
              {STRATEGIES.map((s) => {
                const selected = form.strategy === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={isRunning}
                    aria-pressed={selected}
                    onClick={() => onStrategyChange(s.id)}
                    className={`min-h-[36px] rounded-md px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      selected
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                    }`}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
              {STRATEGIES.find((s) => s.id === form.strategy)?.description}
            </p>
          </div>

          <div className="flex shrink-0 items-center md:pt-1">
            <button
              type="button"
              disabled={isRunning || isMaxPower}
              onClick={onMaxPower}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                isMaxPower
                  ? 'border-amber-700 bg-amber-50 text-amber-800 dark:border-amber-500 dark:bg-amber-500/15 dark:text-amber-300'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              <Zap className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span>{isMaxPower ? `Max Power Active (${maxCores} Cores · Ultra)` : `Use All Device Power (${maxCores} Cores · Ultra)`}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 border-t border-slate-200 pt-5 md:grid-cols-2 dark:border-slate-800">
          <div>
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Performance Profile
            </span>
            <div
              role="group"
              aria-label="Performance Profile"
              className="mt-2 inline-flex rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
            >
              {MODES.map((modeId) => {
                const profile = PERFORMANCE_PROFILES[modeId];
                const selected = form.mode === modeId;
                return (
                  <button
                    key={modeId}
                    type="button"
                    disabled={isRunning}
                    aria-pressed={selected}
                    onClick={() => onModeChange(modeId)}
                    className={`min-h-[36px] rounded-md px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      selected
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                    }`}
                  >
                    {profile.displayName}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
              {PERFORMANCE_PROFILES[form.mode].description}
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="worker-count-slider"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Worker Threads
              </label>
              <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                {form.workerCount} / {maxCores}
              </span>
            </div>
            <input
              id="worker-count-slider"
              type="range"
              min={1}
              max={Math.max(1, maxCores)}
              step={1}
              disabled={isRunning || maxCores <= 1}
              value={form.workerCount}
              onChange={(e) => onWorkerCountChange(Number(e.target.value))}
              className="mt-3 w-full accent-amber-700 dark:accent-amber-500"
            />
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Parallel Web Workers use 100% of assigned CPU threads with 2048-key Montgomery batch arithmetic.
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-slate-200 pt-5 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
          <div className="min-w-0">
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              WebGPU GPU Co-Processor
            </span>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {telemetry.webGpuSupported
                ? `Hardware adapter ready (${telemetry.webGpuAdapter || 'WebGPU'}) · assists Zero-Overlap scans in parallel.`
                : 'No hardware WebGPU adapter exposed here — engine runs seamlessly on multi-core CPU.'}
            </p>
          </div>
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2.5">
            <input
              id="webgpu-toggle"
              type="checkbox"
              checked={form.useWebGpu}
              disabled={isRunning}
              onChange={(e) => onUseWebGpuChange(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-amber-700 dark:border-slate-700 dark:accent-amber-500"
            />
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              {form.useWebGpu ? 'WebGPU Enabled' : 'CPU Only'}
            </span>
          </label>
        </div>

        <div className="border-t border-slate-200 pt-5 dark:border-slate-800">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              id="authorization-checkbox"
              type="checkbox"
              checked={form.authorizationConfirmed}
              disabled={isRunning}
              onChange={(e) => {
                setTouched((t) => ({ ...t, auth: true }));
                onAuthorizationChange(e.target.checked);
              }}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-amber-700 dark:border-slate-700 dark:accent-amber-500"
            />
            <div>
              <span className="text-sm font-medium text-slate-800 dark:text-slate-200">
                I confirm I am authorized to verify this puzzle or wallet range.
              </span>
              {showAuthError && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {v.authorizationError}
                </p>
              )}
            </div>
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isRunning || !v.isValid}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-amber-700 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700 whitespace-nowrap dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            <span>{isRunning ? 'Verification Running…' : 'Start Offline Verification'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
