import { useState } from 'react';
import {
  Activity,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  Gauge,
  Hash,
  KeyRound,
  Percent,
  Play,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Square,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AutoSaveIntervalSeconds,
  ScanCheckpoint,
  ScanSessionState,
} from '../domain/models';
import { formatThroughput } from '../domain/progressMetrics';
import type { ConfigureFormState } from '../domain/formState';

interface DashboardScreenProps {
  session: ScanSessionState;
  form: ConfigureFormState;
  maxCores: number;
  foundKeysCount: number;
  savedCheckpoint: ScanCheckpoint | null;
  autoSaveIntervalSeconds: AutoSaveIntervalSeconds;
  onStartScan: () => void;
  onStopScan: () => void;
  onClearMatch: () => void;
  onOpenConfigure: () => void;
  onOpenHistory: () => void;
  onMaxPower: () => void;
  onResumeCheckpoint: () => void;
  onDiscardCheckpoint: () => void;
  onManualSaveCheckpoint: () => void;
  onAutoSaveIntervalChange: (seconds: AutoSaveIntervalSeconds) => void;
}

function formatDuration(millis: number): string {
  const totalSec = Math.floor(millis / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function formatCompactHex(hex: string): string {
  if (!hex) return '—';
  if (hex.length <= 20) return hex;
  return `${hex.slice(0, 8)}…${hex.slice(-8)}`;
}

function formatTimeOfDay(millis: number): string {
  return new Date(millis).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

const AUTOSAVE_INTERVALS: AutoSaveIntervalSeconds[] = [5, 10, 30, 60];

const STATUS_LABELS: Record<ScanSessionState['status'], { text: string; tone: string }> = {
  IDLE: {
    text: 'Ready',
    tone: 'text-slate-700 dark:text-slate-300',
  },
  RUNNING: {
    text: 'Scanning',
    tone: 'text-amber-700 dark:text-amber-400',
  },
  MATCH_FOUND: {
    text: 'Match Found',
    tone: 'text-emerald-700 dark:text-emerald-400',
  },
  COMPLETED_NO_MATCH: {
    text: 'Completed',
    tone: 'text-slate-700 dark:text-slate-300',
  },
  STOPPED: {
    text: 'Paused',
    tone: 'text-amber-700 dark:text-amber-400',
  },
  ERROR: {
    text: 'Error',
    tone: 'text-red-700 dark:text-red-400',
  },
};

export function DashboardScreen({
  session,
  form,
  maxCores,
  foundKeysCount,
  savedCheckpoint,
  autoSaveIntervalSeconds,
  onStartScan,
  onStopScan,
  onClearMatch,
  onOpenConfigure,
  onOpenHistory,
  onMaxPower,
  onResumeCheckpoint,
  onDiscardCheckpoint,
  onManualSaveCheckpoint,
  onAutoSaveIntervalChange,
}: DashboardScreenProps) {
  const [copiedField, setCopiedField] = useState<'hex' | 'wif' | null>(null);
  const [showWorkers, setShowWorkers] = useState(false);

  const isRunning = session.status === 'RUNNING';
  const statusMeta = STATUS_LABELS[session.status];
  const hasActiveOrFinishedTrace = isRunning || session.workerLocations.length > 0;
  const isZeroOverlapSession = session.strategy === 'ZERO_OVERLAP';
  const isRandomLike = session.strategy === 'RANDOM' || isZeroOverlapSession;
  const isMaxPower = form.mode === 'ULTRA' && form.workerCount === maxCores;

  const progressValuePercent =
    session.progressFraction !== null
      ? Math.max(0, Math.min(100, session.progressFraction * 100))
      : 0;

  const handleCopy = async (value: string, field: 'hex' | 'wif') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Ignore clipboard restriction
    }
  };

  return (
    <div className="space-y-4 md:space-y-6">
      {/* Match Found Card — Saved permanently to History Vault */}
      {session.matchResult && (
        <section
          aria-labelledby="match-found-heading"
          data-testid="session-match-card"
          className="rounded-2xl border border-emerald-300 bg-emerald-50/80 p-4 md:p-6 dark:border-emerald-800 dark:bg-emerald-950/35"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <KeyRound
                  className="h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400"
                  aria-hidden="true"
                />
                <h2
                  id="match-found-heading"
                  className="text-base font-bold text-emerald-950 dark:text-emerald-100"
                >
                  Key Match Found &amp; Saved
                </h2>
              </div>
              <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-300">
                Permanently saved to History Vault so it remains safe even if the phone turns off.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopy(session.matchResult!.privateKeyHex, 'hex')}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 py-2 text-xs font-semibold text-emerald-900 transition-colors hover:bg-emerald-100 whitespace-nowrap dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-slate-800"
              >
                {copiedField === 'hex' ? (
                  <>
                    <Check className="h-4 w-4" aria-hidden="true" />
                    <span>Copied Hex</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>Copy Hex</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleCopy(session.matchResult!.wifCompressed, 'wif')}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 whitespace-nowrap dark:bg-emerald-600 dark:hover:bg-emerald-500"
              >
                {copiedField === 'wif' ? (
                  <>
                    <Check className="h-4 w-4" aria-hidden="true" />
                    <span>Copied WIF</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>Copy WIF</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <dl className="mt-4 space-y-2.5 border-t border-emerald-200 pt-3.5 text-xs dark:border-emerald-800/70">
            <div>
              <dt className="font-medium text-emerald-900 dark:text-emerald-300">Address</dt>
              <dd className="mt-0.5 break-all font-mono text-emerald-950 select-all dark:text-emerald-100">
                {session.matchResult.address}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-emerald-900 dark:text-emerald-300">Private Key (Hex)</dt>
              <dd className="mt-0.5 break-all font-mono text-emerald-950 select-all dark:text-emerald-100">
                {session.matchResult.privateKeyHex}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-emerald-900 dark:text-emerald-300">WIF (Compressed)</dt>
              <dd className="mt-0.5 break-all font-mono text-emerald-950 select-all dark:text-emerald-100">
                {session.matchResult.wifCompressed}
              </dd>
            </div>
          </dl>

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-emerald-200 pt-3 dark:border-emerald-800/70">
            <button
              type="button"
              onClick={onOpenHistory}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-4 py-2 text-xs font-semibold text-emerald-900 transition-colors hover:bg-emerald-100 whitespace-nowrap dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200"
            >
              <span>Open History Vault</span>
            </button>
            <button
              type="button"
              onClick={onClearMatch}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-4 py-2 text-xs font-semibold text-emerald-900 transition-colors hover:bg-emerald-100 whitespace-nowrap dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>Dismiss Card</span>
            </button>
          </div>
        </section>
      )}

      {/* Compact Vault Quick Link when saved keys exist */}
      {!session.matchResult && foundKeysCount > 0 && (
        <div
          data-testid="vault-summary-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50/70 px-4 py-3 dark:border-emerald-800 dark:bg-emerald-950/30"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <KeyRound
              className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400"
              aria-hidden="true"
            />
            <span className="text-xs font-semibold text-emerald-950 dark:text-emerald-100">
              {foundKeysCount} saved key{foundKeysCount === 1 ? '' : 's'} secured in History Vault
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenHistory}
            className="inline-flex min-h-[40px] items-center rounded-xl bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 whitespace-nowrap dark:bg-emerald-600 dark:hover:bg-emerald-500"
          >
            View Keys
          </button>
        </div>
      )}

      {/* Saved Checkpoint Resume Card */}
      {savedCheckpoint && !isRunning && (
        <section
          aria-labelledby="saved-checkpoint-heading"
          data-testid="saved-checkpoint-card"
          className="rounded-2xl border border-amber-300 bg-amber-50/75 p-4 md:p-5 dark:border-amber-700/70 dark:bg-amber-950/30"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <BookmarkCheck
                  className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
                  aria-hidden="true"
                />
                <h2
                  id="saved-checkpoint-heading"
                  className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                >
                  Resume Paused Scan
                </h2>
              </div>
              <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                {savedCheckpoint.label} · {savedCheckpoint.workerCount} thread
                {savedCheckpoint.workerCount === 1 ? '' : 's'}
              </p>
              <p className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                {savedCheckpoint.keysChecked.toLocaleString()} keys ·{' '}
                {formatDuration(savedCheckpoint.elapsedMillis)} ·{' '}
                {formatTimeOfDay(savedCheckpoint.savedAtMillis)}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onResumeCheckpoint}
                data-testid="resume-checkpoint-button"
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-amber-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-800 whitespace-nowrap sm:flex-initial dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Resume</span>
              </button>
              <button
                type="button"
                onClick={onDiscardCheckpoint}
                data-testid="discard-checkpoint-button"
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>Discard</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Main Scanner Control & Live Metrics Card */}
      <section
        aria-labelledby="operation-status-heading"
        className="rounded-2xl border border-slate-200 bg-white p-4 md:p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  isRunning
                    ? 'animate-pulse bg-amber-600 dark:bg-amber-400'
                    : session.status === 'MATCH_FOUND'
                      ? 'bg-emerald-600 dark:bg-emerald-400'
                      : 'bg-slate-300 dark:bg-slate-700'
                }`}
              />
              <h1
                id="operation-status-heading"
                className="truncate text-base font-bold text-slate-900 md:text-lg dark:text-slate-100"
              >
                {session.activeLabel || form.label || 'Key Verification'}
              </h1>
            </div>
            <p
              className="mt-1 truncate font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400"
              data-testid="session-status-message"
            >
              {session.statusMessage}
            </p>
          </div>
          <span
            className={`shrink-0 text-xs font-bold uppercase tracking-wide ${statusMeta.tone}`}
            data-testid="session-status-label"
          >
            {statusMeta.text}
          </span>
        </div>

        {/* Progress Track */}
        {hasActiveOrFinishedTrace && (
          <div className="mt-4 space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                {isRandomLike ? 'Keyspace Coverage' : 'Scan Progress'}
              </span>
              <span
                className="font-mono font-semibold text-amber-700 tabular-nums dark:text-amber-400"
                data-testid="progress-summary-label"
              >
                {isRandomLike
                  ? `${session.visitedBucketsCount}/100 zones · ${session.progressPercentLabel}`
                  : session.progressPercentLabel}
              </span>
            </div>

            {isRandomLike ? (
              <div
                role="progressbar"
                aria-label="Random keyspace zones sampled"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={session.visitedBucketsCount}
                data-testid="random-keyspace-map"
                className="relative h-5 w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-slate-800 dark:bg-slate-950"
              >
                <div className="flex h-full w-full">
                  {(session.visitedBuckets.length > 0
                    ? session.visitedBuckets
                    : Array.from({ length: 100 }, () => 0)
                  ).map((hits, idx) => (
                    <div
                      key={idx}
                      className={`h-full flex-1 border-r border-white/20 last:border-r-0 dark:border-slate-900/40 ${
                        hits === 0
                          ? 'bg-transparent'
                          : hits === 1
                            ? 'bg-amber-400/75 dark:bg-amber-500/45'
                            : 'bg-amber-600 dark:bg-amber-400'
                      }`}
                    />
                  ))}
                </div>
                {session.workerLocations.map((loc) => (
                  <div
                    key={loc.workerIndex}
                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-slate-950 transition-[left] duration-150 ease-out dark:bg-white"
                    style={{ left: `${Math.max(0, Math.min(99.5, loc.positionRatio * 100))}%` }}
                  />
                ))}
              </div>
            ) : (
              <div
                role="progressbar"
                aria-label="Linear verification progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progressValuePercent)}
                data-testid="linear-progress-bar"
                className="relative h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
              >
                <div
                  className="h-full bg-amber-600 transition-[width] duration-150 ease-out dark:bg-amber-500"
                  style={{ width: `${Math.max(session.keysChecked > 0 ? 0.5 : 0, progressValuePercent)}%` }}
                />
              </div>
            )}
          </div>
        )}

        {/* 2x2 Mobile / 4-col Desktop Metrics */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:gap-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Checked</span>
              <Hash className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            </div>
            <span
              className="mt-1 block font-mono text-base font-bold text-slate-900 tabular-nums md:text-lg dark:text-slate-100"
              data-testid="keys-checked-metric"
            >
              {session.keysChecked.toLocaleString()}
            </span>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Speed</span>
              <Gauge className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            </div>
            <span className="mt-1 block font-mono text-base font-bold text-slate-900 tabular-nums md:text-lg dark:text-slate-100">
              {formatThroughput(session.keysPerSecond)}
            </span>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>{isRandomLike ? 'Zones' : 'Progress'}</span>
              <Percent className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            </div>
            <span
              className="mt-1 block font-mono text-base font-bold text-slate-900 tabular-nums md:text-lg dark:text-slate-100"
              data-testid="exact-progress-metric"
            >
              {isRandomLike && session.workerLocations.length > 0
                ? `${session.visitedBucketsCount}%`
                : session.progressPercentLabel}
            </span>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Elapsed</span>
              <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            </div>
            <span className="mt-1 block font-mono text-base font-bold text-slate-900 tabular-nums md:text-lg dark:text-slate-100">
              {formatDuration(session.elapsedMillis)}
            </span>
          </div>
        </div>

        {/* Auto-save status when active or paused */}
        {(isRunning || session.lastSavedMillis !== null) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
              <Save className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <span className="font-mono tabular-nums" data-testid="autosave-status-text">
                Save {autoSaveIntervalSeconds}s ·{' '}
                {session.lastSavedMillis !== null
                  ? formatTimeOfDay(session.lastSavedMillis)
                  : 'Pending'}
              </span>
            </div>

            {isRunning && (
              <div className="flex items-center gap-2">
                <div
                  role="group"
                  aria-label="Auto-save interval"
                  className="inline-flex rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800"
                >
                  {AUTOSAVE_INTERVALS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      aria-pressed={autoSaveIntervalSeconds === sec}
                      onClick={() => onAutoSaveIntervalChange(sec)}
                      className={`min-h-[30px] rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                        autoSaveIntervalSeconds === sec
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-950 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={onManualSaveCheckpoint}
                  data-testid="save-now-button"
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <span>Save</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Primary Thumb-Friendly Action Row */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          {isRunning ? (
            <button
              type="button"
              onClick={onStopScan}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-700 whitespace-nowrap"
            >
              <Square className="h-4 w-4" aria-hidden="true" />
              <span>Stop Scan</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onStartScan}
              disabled={!form.validation.isValid}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-amber-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              <span>Start Scan</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenConfigure}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            <span>Target</span>
          </button>

          {!isRunning && !isMaxPower && (
            <button
              type="button"
              onClick={onMaxPower}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 sm:w-auto whitespace-nowrap dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <Zap className="h-4 w-4" aria-hidden="true" />
              <span>Max Speed ({maxCores} Cores · Ultra)</span>
            </button>
          )}
        </div>
      </section>

      {/* Compact Target & Hardware Summary */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section
          aria-labelledby="configured-target-heading"
          className="rounded-2xl border border-slate-200 bg-white p-4 md:p-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <h2
            id="configured-target-heading"
            className="text-sm font-semibold text-slate-900 dark:text-slate-100"
          >
            Active Target
          </h2>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="shrink-0 text-slate-500 dark:text-slate-400">Address</dt>
              <dd className="truncate font-mono text-slate-900 dark:text-slate-100">
                {form.address || 'Not set'}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="shrink-0 text-slate-500 dark:text-slate-400">Hex Range</dt>
              <dd className="truncate font-mono text-slate-800 dark:text-slate-200">
                {form.startHex && form.endHex
                  ? `${formatCompactHex(form.startHex)} .. ${formatCompactHex(form.endHex)}`
                  : '—'}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="shrink-0 text-slate-500 dark:text-slate-400">Engine</dt>
              <dd className="truncate font-medium text-slate-700 dark:text-slate-300">
                {form.strategy === 'ZERO_OVERLAP'
                  ? 'Zero-Overlap'
                  : form.strategy === 'RANDOM'
                    ? 'Random'
                    : 'Linear'}{' '}
                · {form.mode === 'NORMAL' ? 'Normal' : form.mode === 'TURBO' ? 'Turbo' : 'Ultra'} ·{' '}
                {form.workerCount}/{maxCores} threads
                {form.useWebGpu && session.telemetry.webGpuSupported ? ' + WebGPU' : ''}
              </dd>
            </div>
          </dl>
        </section>

        <section
          aria-labelledby="telemetry-heading"
          className="rounded-2xl border border-slate-200 bg-white p-4 md:p-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between gap-2">
            <h2
              id="telemetry-heading"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              Device Compute
            </h2>
            <span className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-600 dark:text-slate-400">
              <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {session.telemetry.cpuCores} cores
                {session.telemetry.abi ? ` · ${session.telemetry.abi}` : ''}
              </span>
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            {session.telemetry.engineTier || 'Multi-Core Batch Affine'} ·{' '}
            {session.telemetry.recommendedBatchSize ?? 2048}-key Montgomery batch
            {session.telemetry.hasArmCryptoSha2 ? ' · ARMv8 HW SHA-256 active' : ''}.
            {session.telemetry.totalRamMb
              ? ` ${(session.telemetry.totalRamMb / 1024).toFixed(1)} GB RAM.`
              : ''}
            {session.telemetry.batteryPercent !== null
              ? ` Battery ${session.telemetry.batteryPercent}%${session.telemetry.isCharging ? ' (Charging)' : ''}.`
              : ''}
            {session.telemetry.webGpuSupported
              ? ` WebGPU ready (${session.telemetry.webGpuAdapter || 'GPU'}).`
              : ''}
          </p>
        </section>
      </div>

      {/* Collapsible Live Worker Threads (clean on mobile) */}
      {hasActiveOrFinishedTrace && (
        <section
          aria-labelledby="worker-locations-heading"
          data-testid="live-locations-panel"
          className="rounded-2xl border border-slate-200 bg-white p-4 md:p-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <button
            type="button"
            onClick={() => setShowWorkers((v) => !v)}
            aria-expanded={showWorkers}
            className="flex min-h-[44px] w-full items-center justify-between gap-2 text-left"
          >
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <h2
                id="worker-locations-heading"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                Worker Threads ({session.workerLocations.length})
              </h2>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
              <span>{showWorkers ? 'Hide' : 'Details'}</span>
              {showWorkers ? (
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              )}
            </span>
          </button>

          {showWorkers && (
            <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-slate-200 pt-3 sm:grid-cols-2 dark:border-slate-800">
              {session.workerLocations.map((loc) => {
                const pct = (loc.positionRatio * 100).toFixed(2);
                return (
                  <div
                    key={loc.workerIndex}
                    className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/70"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Thread #{loc.workerIndex + 1}
                      </span>
                      <span className="font-mono text-slate-600 tabular-nums dark:text-slate-400">
                        {pct}% · {loc.keysChecked.toLocaleString()}
                      </span>
                    </div>
                    <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div
                        className="absolute top-0 bottom-0 w-2 -translate-x-1/2 rounded-full bg-amber-600 dark:bg-amber-400"
                        style={{ left: `${Math.max(1, Math.min(99, loc.positionRatio * 100))}%` }}
                      />
                    </div>
                    <div className="truncate font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      0x{loc.currentHex}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
