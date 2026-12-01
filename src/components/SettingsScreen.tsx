import {
  PERFORMANCE_PROFILES,
  type AutoSaveIntervalSeconds,
  type PerformanceModeId,
  type SearchStrategy,
  type ThemePreference,
  type UserPreferences,
} from '../domain/models';
import { PWAInstallButton } from './PWAInstallButton';

interface SettingsScreenProps {
  preferences: UserPreferences;
  maxCores: number;
  onThemeChange: (theme: ThemePreference) => void;
  onDefaultModeChange: (mode: PerformanceModeId) => void;
  onDefaultStrategyChange: (strategy: SearchStrategy) => void;
  onDefaultWorkersChange: (count: number) => void;
  onAutoSaveIntervalChange: (seconds: AutoSaveIntervalSeconds) => void;
  onUseWebGpuChange: (enabled: boolean) => void;
}

const THEME_OPTIONS: { id: ThemePreference; label: string }[] = [
  { id: 'SYSTEM', label: 'System Default' },
  { id: 'LIGHT', label: 'Light' },
  { id: 'DARK', label: 'Dark' },
];

const MODE_OPTIONS: PerformanceModeId[] = ['NORMAL', 'TURBO', 'ULTRA'];
const STRATEGY_OPTIONS: { id: SearchStrategy; label: string }[] = [
  { id: 'LINEAR', label: 'Linear (Sequential)' },
  { id: 'ZERO_OVERLAP', label: 'Zero-Overlap Random' },
  { id: 'RANDOM', label: 'Random' },
];

const AUTOSAVE_OPTIONS: { seconds: AutoSaveIntervalSeconds; label: string }[] = [
  { seconds: 5, label: 'Every 5s' },
  { seconds: 10, label: 'Every 10s' },
  { seconds: 30, label: 'Every 30s' },
  { seconds: 60, label: 'Every 60s' },
];

export function SettingsScreen({
  preferences,
  maxCores,
  onThemeChange,
  onDefaultModeChange,
  onDefaultStrategyChange,
  onDefaultWorkersChange,
  onAutoSaveIntervalChange,
  onUseWebGpuChange,
}: SettingsScreenProps) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Settings &amp; Provenance
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Configure local appearance, auto-save checkpoints, hardware acceleration, offline installation, and dataset provenance.
        </p>
      </div>

      <section
        aria-labelledby="appearance-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2
          id="appearance-heading"
          className="text-base font-semibold text-slate-900 dark:text-slate-100"
        >
          Appearance Theme
        </h2>
        <div
          role="group"
          aria-label="Appearance Theme"
          className="mt-3 inline-flex rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
        >
          {THEME_OPTIONS.map((opt) => {
            const active = preferences.themePreference === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => onThemeChange(opt.id)}
                className={`min-h-[36px] rounded-md px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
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
      </section>

      <section
        aria-labelledby="default-profile-heading"
        className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2
          id="default-profile-heading"
          className="text-base font-semibold text-slate-900 dark:text-slate-100"
        >
          Default Execution Profile &amp; Recovery
        </h2>
        <div className="flex flex-wrap gap-6">
          <div>
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Speed Tier
            </span>
            <div
              role="group"
              aria-label="Default Execution Profile"
              className="mt-2 inline-flex rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
            >
              {MODE_OPTIONS.map((modeId) => {
                const profile = PERFORMANCE_PROFILES[modeId];
                const active = preferences.defaultMode === modeId;
                return (
                  <button
                    key={modeId}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onDefaultModeChange(modeId)}
                    className={`min-h-[36px] rounded-md px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                    }`}
                  >
                    {profile.displayName}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Default Search Mode
            </span>
            <div
              role="group"
              aria-label="Default Search Mode"
              className="mt-2 grid w-full grid-cols-1 gap-1 rounded-lg bg-slate-100 p-1 sm:inline-flex sm:w-auto sm:flex-wrap sm:gap-0 dark:bg-slate-800"
            >
              {STRATEGY_OPTIONS.map((opt) => {
                const active = preferences.defaultStrategy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onDefaultStrategyChange(opt.id)}
                    className={`min-h-[36px] rounded-md px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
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
        </div>

        <div>
          <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Auto-Save Checkpoint Interval
          </span>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Automatically saves non-secret scan cursors and visited random zones locally on this schedule and whenever the app closes or switches to background.
          </p>
          <div
            role="group"
            aria-label="Auto-Save Checkpoint Interval"
            className="mt-2.5 inline-flex flex-wrap rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
          >
            {AUTOSAVE_OPTIONS.map((opt) => {
              const active = preferences.autoSaveIntervalSeconds === opt.seconds;
              return (
                <button
                  key={opt.seconds}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onAutoSaveIntervalChange(opt.seconds)}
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

        <div className="flex flex-col gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
          <div>
            <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Default WebGPU GPU Acceleration
            </span>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Automatically utilizes hardware WebGPU compute shaders alongside CPU workers when supported by your browser or Android WebView.
            </p>
          </div>
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2.5">
            <input
              type="checkbox"
              checked={preferences.useWebGpu}
              onChange={(e) => onUseWebGpuChange(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-amber-700 dark:border-slate-700 dark:accent-amber-500"
            />
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              {preferences.useWebGpu ? 'Enabled' : 'Disabled'}
            </span>
          </label>
        </div>

        <div className="max-w-md border-t border-slate-200 pt-4 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <label
              htmlFor="default-workers-slider"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Default Worker Threads
            </label>
            <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
              {preferences.defaultWorkerCount} / {maxCores}
            </span>
          </div>
          <input
            id="default-workers-slider"
            type="range"
            min={1}
            max={Math.max(1, maxCores)}
            step={1}
            disabled={maxCores <= 1}
            value={preferences.defaultWorkerCount}
            onChange={(e) => onDefaultWorkersChange(Number(e.target.value))}
            className="mt-2.5 w-full accent-amber-700 dark:accent-amber-500"
          />
        </div>
      </section>

      <section
        aria-labelledby="pwa-install-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2
              id="pwa-install-heading"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Offline Web App (PWA) Installation
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Install BTC Puzzle Offline directly onto your phone or desktop for instant standalone launch and full offline asset caching.
            </p>
          </div>
          <div className="shrink-0">
            <PWAInstallButton variant="card" />
          </div>
        </div>
      </section>

      <section
        aria-labelledby="provenance-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2
          id="provenance-heading"
          className="text-base font-semibold text-slate-900 dark:text-slate-100"
        >
          Security, Privacy &amp; Data Provenance
        </h2>
        <ul className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-400">
          <li>
            Offline by design: all secp256k1 point arithmetic, SHA-256/RIPEMD-160 hashing, and CSV imports execute 100% locally on your device without external servers.
          </li>
          <li>
            Power-off-safe Found Keys Vault: matched private keys (Hex &amp; WIF) and scan checkpoints are written redundantly to localStorage, IndexedDB, and Android synchronous native storage so they survive power-offs and restarts.
          </li>
          <li>
            Android background engine: uses a foreground dataSync service, WakeLock, and a Termux-style status-bar notification with live rate &amp; a Stop button so scanning continues reliably while minimized.
          </li>
          <li>
            Bundled datasets reflect static historical snapshots of the Bitcoin Puzzle transaction; only verify puzzles or address ranges you own or are explicitly authorized to test.
          </li>
        </ul>
      </section>
    </div>
  );
}
