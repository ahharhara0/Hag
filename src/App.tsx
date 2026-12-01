import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  History as HistoryIcon,
  Scissors,
  Settings as SettingsIcon,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { ConfigureScreen } from './components/ConfigureScreen';
import { DashboardScreen } from './components/DashboardScreen';
import { HistoryScreen } from './components/HistoryScreen';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PuzzleLibraryScreen } from './components/PuzzleLibraryScreen';
import { PWAInstallButton } from './components/PWAInstallButton';
import { RangeSplitterScreen } from './components/RangeSplitterScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { decodeP2pkhAddressToHash160 } from './crypto/bitcoinAddressCodec';
import { loadBundledPuzzles } from './data/bundledPuzzles';
import { parsePuzzleCsv } from './data/csvParser';
import {
  clearCheckpoint,
  hydrateDurableState,
  loadCheckpoint,
  loadCustomPuzzles,
  loadFoundKeys,
  loadHistory,
  loadPreferences,
  persistFoundKeyDurable,
  removeFoundKeyDurable,
  saveCheckpoint,
  saveCustomPuzzles,
  saveHistory,
  savePreferences,
} from './data/storage';
import { mergeFoundKeys, mergeHistoryEntries } from './data/vaultMerge';
import type { ConfigureFormState } from './domain/formState';
import type {
  AppRoute,
  AutoSaveIntervalSeconds,
  FoundKeyRecord,
  PerformanceModeId,
  Puzzle,
  PuzzleFilter,
  PuzzleSource,
  ScanCheckpoint,
  ScanHistoryEntry,
  ScanRequest,
  ScanSessionState,
  SearchStrategy,
  ThemePreference,
  UserPreferences,
} from './domain/models';
import { KEYSPACE_MAP_BUCKETS } from './domain/progressMetrics';
import { parseHexScalar, validateScanInput } from './domain/validation';
import {
  notifyVerifiedMatchByEmail,
  startMatchEmailAutoRetry,
} from './services/matchEmailNotifier';
import { ScanCoordinator, readDeviceTelemetry } from './services/scanCoordinator';

const PUZZLE_10_VECTOR = {
  label: 'Puzzle 10 (Test Vector)',
  address: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
  startHex: '200',
  endHex: '3ff',
  source: 'BUNDLED_ARCHIVE' as PuzzleSource,
};

interface NavItem {
  id: AppRoute;
  label: string;
  mobileLabel: string;
  icon: typeof Activity;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', mobileLabel: 'Scan', icon: Activity },
  { id: 'configure', label: 'Configure', mobileLabel: 'Target', icon: SlidersHorizontal },
  { id: 'library', label: 'Puzzle Library', mobileLabel: 'Library', icon: BookOpen },
  { id: 'splitter', label: 'Range Splitter', mobileLabel: 'Split', icon: Scissors },
  { id: 'history', label: 'History Vault', mobileLabel: 'History', icon: HistoryIcon },
  { id: 'settings', label: 'Settings', mobileLabel: 'Settings', icon: SettingsIcon },
];

export default function App() {
  const initialMaxCores = useMemo(
    () => Math.max(1, typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4),
    []
  );

  const [maxCores, setMaxCores] = useState(initialMaxCores);
  const [route, setRoute] = useState<AppRoute>('dashboard');

  const [preferences, setPreferences] = useState<UserPreferences>(() =>
    loadPreferences(initialMaxCores)
  );
  const [bundledPuzzles] = useState<Puzzle[]>(() => loadBundledPuzzles());
  const [customPuzzles, setCustomPuzzles] = useState<Puzzle[]>(() => loadCustomPuzzles());
  const [libraryQuery, setLibraryQuery] = useState('');
  const [libraryFilter, setLibraryFilter] = useState<PuzzleFilter>('ALL');
  const [importBanner, setImportBanner] = useState<string | null>(null);

  const [foundKeys, setFoundKeys] = useState<FoundKeyRecord[]>(() => loadFoundKeys());
  const [historyEntries, setHistoryEntries] = useState<ScanHistoryEntry[]>(() => loadHistory());
  const [savedCheckpoint, setSavedCheckpoint] = useState<ScanCheckpoint | null>(() =>
    loadCheckpoint()
  );

  const [splitterInitialRange, setSplitterInitialRange] = useState<{
    label: string;
    startHex: string;
    endHex: string;
    address: string;
  } | null>(null);

  const [formInputs, setFormInputs] = useState(() => ({
    label: '',
    address: '',
    startHex: '',
    endHex: '',
    source: 'USER_CUSTOM' as PuzzleSource,
    mode: preferences.defaultMode,
    strategy: preferences.defaultStrategy,
    workerCount: preferences.defaultWorkerCount,
    useWebGpu: preferences.useWebGpu,
    authorizationConfirmed: preferences.authorizationConfirmed,
  }));

  const [session, setSession] = useState<ScanSessionState>(() => ({
    status: 'IDLE',
    activeLabel: '',
    targetAddress: '',
    startHex: '',
    endHex: '',
    mode: preferences.defaultMode,
    strategy: preferences.defaultStrategy,
    workerCount: preferences.defaultWorkerCount,
    keysChecked: 0,
    totalKeysDisplay: '0',
    progressFraction: null,
    progressPercentLabel: '0.00%',
    keysPerSecond: 0,
    elapsedMillis: 0,
    lastSavedMillis: savedCheckpoint?.savedAtMillis ?? null,
    statusMessage: 'Configure a target or pick a puzzle to begin verification',
    matchResult: null,
    telemetry: {
      cpuCores: initialMaxCores,
      batteryPercent: null,
      isCharging: false,
      deviceMemoryGb: null,
    },
    workerLocations: [],
    visitedBuckets: new Array<number>(KEYSPACE_MAP_BUCKETS).fill(0),
    visitedBucketsCount: 0,
    recentRandomJumps: [],
  }));

  const foundKeysCountRef = useRef(foundKeys.length);
  foundKeysCountRef.current = foundKeys.length;

  const coordinatorRef = useRef<ScanCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new ScanCoordinator();
  }

  // Persist user preferences
  useEffect(() => {
    savePreferences(preferences);
  }, [preferences]);

  // Apply light / dark / system theme
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      const dark =
        preferences.themePreference === 'DARK' ||
        (preferences.themePreference === 'SYSTEM' && media.matches);
      document.documentElement.classList.toggle('dark', dark);
    };
    applyTheme();
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [preferences.themePreference]);

  // Hydrate telemetry, durable storage (localStorage + IndexedDB + native Android vault), and EmailJS retry loop
  useEffect(() => {
    void readDeviceTelemetry().then((telemetry) => {
      const detectedCores = Math.max(1, telemetry.cpuCores);
      setMaxCores(detectedCores);
      setFormInputs((prev) => ({
        ...prev,
        workerCount: Math.max(1, Math.min(prev.workerCount, detectedCores)),
      }));
      setSession((prev) => ({
        ...prev,
        telemetry,
      }));
    });

    void hydrateDurableState().then((hydrated) => {
      if (hydrated.foundKeys.length > 0) {
        setFoundKeys((prev) => mergeFoundKeys(hydrated.foundKeys, prev));
        // Ensure any native background match recorded while WebView was closed triggers EmailJS once
        for (const rec of hydrated.foundKeys) {
          void notifyVerifiedMatchByEmail({
            address: rec.address,
            privateKeyHex: rec.privateKeyHex,
            wifCompressed: rec.wifCompressed,
            label: rec.label,
          });
        }
      }
      if (hydrated.history.length > 0) {
        setHistoryEntries((prev) => {
          const merged = mergeHistoryEntries(hydrated.history, prev);
          saveHistory(merged);
          return merged;
        });
      }
      if (hydrated.checkpoint) {
        setSavedCheckpoint(hydrated.checkpoint);
      }
    });

    const stopEmailRetry = startMatchEmailAutoRetry();

    return () => {
      stopEmailRetry();
      coordinatorRef.current?.stop();
    };
  }, []);

  // Save checkpoint snapshot helper
  const saveActiveCheckpoint = useCallback(() => {
    const snap = coordinatorRef.current?.getCheckpointSnapshot();
    if (!snap) return;
    saveCheckpoint(snap);
    setSavedCheckpoint(snap);
    setSession((prev) => ({
      ...prev,
      lastSavedMillis: snap.savedAtMillis,
    }));
  }, []);

  // Periodic auto-save while running + flush on background/visibility/unload
  useEffect(() => {
    if (session.status !== 'RUNNING') return;

    const intervalMs = preferences.autoSaveIntervalSeconds * 1000;
    const timer = window.setInterval(() => {
      saveActiveCheckpoint();
    }, intervalMs);

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        saveActiveCheckpoint();
      }
    };
    const handlePageHide = () => {
      saveActiveCheckpoint();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
    };
  }, [session.status, preferences.autoSaveIntervalSeconds, saveActiveCheckpoint]);

  const form: ConfigureFormState = useMemo(() => {
    const validation = validateScanInput({
      label: formInputs.label,
      addressInput: formInputs.address,
      startHexInput: formInputs.startHex,
      endHexInput: formInputs.endHex,
      mode: formInputs.mode,
      strategy: formInputs.strategy,
      workerCount: formInputs.workerCount,
      maxCores,
      authorizationConfirmed: formInputs.authorizationConfirmed,
      source: formInputs.source,
      useWebGpu: formInputs.useWebGpu,
    });
    return {
      ...formInputs,
      validation,
    };
  }, [formInputs, maxCores]);

  const allPuzzles = useMemo(
    () => [...bundledPuzzles, ...customPuzzles].sort((a, b) => a.id - b.id),
    [bundledPuzzles, customPuzzles]
  );

  const filteredPuzzles = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return allPuzzles.filter((p) => {
      if (libraryFilter === 'ACTIVE_SNAPSHOT' && p.source !== 'BUNDLED_ACTIVE') return false;
      if (libraryFilter === 'ARCHIVE' && p.source !== 'BUNDLED_ARCHIVE') return false;
      if (libraryFilter === 'CUSTOM' && p.source !== 'USER_CUSTOM') return false;
      if (!q) return true;
      return (
        String(p.id).includes(q) ||
        p.title.toLowerCase().includes(q) ||
        p.address.toLowerCase().includes(q)
      );
    });
  }, [allPuzzles, libraryFilter, libraryQuery]);

  const scanCallbacks = useMemo(
    () => ({
      onStateChange: (updater: (prev: ScanSessionState) => ScanSessionState) => setSession(updater),
      getFoundCount: () => foundKeysCountRef.current,
      onStoppedCheckpoint: (cp: ScanCheckpoint) => {
        saveCheckpoint(cp);
        setSavedCheckpoint(cp);
      },
      onCompleteRecord: (entry: ScanHistoryEntry) => {
        setHistoryEntries((prev) => {
          const next = mergeHistoryEntries([entry], prev);
          saveHistory(next);
          return next;
        });

        if (entry.outcome === 'MATCH_FOUND' || entry.outcome === 'COMPLETED_NO_MATCH') {
          clearCheckpoint();
          setSavedCheckpoint(null);
        }

        if (
          entry.outcome === 'MATCH_FOUND' &&
          entry.foundPrivateKeyHex &&
          entry.foundWifCompressed
        ) {
          const record: FoundKeyRecord = {
            id: `vault-${entry.id}`,
            foundAtMillis: entry.timestampMillis,
            label: entry.label,
            address: entry.targetAddress,
            privateKeyHex: entry.foundPrivateKeyHex,
            wifCompressed: entry.foundWifCompressed,
            startHex: entry.startHex,
            endHex: entry.endHex,
            strategyName: entry.strategyName,
            keysChecked: entry.keysChecked,
          };
          setFoundKeys((prev) => mergeFoundKeys([record], prev));
          void persistFoundKeyDurable(record).then((synced) => {
            setFoundKeys((prev) => mergeFoundKeys(synced, prev));
          });
          void notifyVerifiedMatchByEmail({
            address: entry.targetAddress,
            privateKeyHex: entry.foundPrivateKeyHex,
            wifCompressed: entry.foundWifCompressed,
            label: entry.label,
          });
        }
      },
    }),
    []
  );

  const handleStartScan = useCallback(() => {
    if (!form.validation.request || session.status === 'RUNNING') return;
    clearCheckpoint();
    setSavedCheckpoint(null);
    setRoute('dashboard');
    coordinatorRef.current?.start(form.validation.request, scanCallbacks);
  }, [form.validation.request, session.status, scanCallbacks]);

  const handleStopScan = useCallback(() => {
    coordinatorRef.current?.stop();
  }, []);

  const handleResumeCheckpoint = useCallback(() => {
    if (!savedCheckpoint || session.status === 'RUNNING') return;
    try {
      const targetHash160 = decodeP2pkhAddressToHash160(savedCheckpoint.targetAddress);
      const startKey = parseHexScalar(savedCheckpoint.startHex);
      const endKey = parseHexScalar(savedCheckpoint.endHex);
      if (endKey < startKey) return;

      const req: ScanRequest = {
        label: savedCheckpoint.label,
        targetAddress: savedCheckpoint.targetAddress,
        targetHash160,
        startKey,
        endKey,
        startHexNormalized: startKey.toString(16),
        endHexNormalized: endKey.toString(16),
        mode: savedCheckpoint.mode,
        strategy: savedCheckpoint.strategy,
        workerCount: Math.max(1, Math.min(savedCheckpoint.workerCount, maxCores)),
        source: savedCheckpoint.source,
        totalKeys: endKey - startKey + 1n,
        useWebGpu: formInputs.useWebGpu,
      };

      setFormInputs((prev) => ({
        ...prev,
        label: req.label,
        address: req.targetAddress,
        startHex: req.startHexNormalized,
        endHex: req.endHexNormalized,
        mode: req.mode,
        strategy: req.strategy,
        workerCount: req.workerCount,
        source: req.source,
      }));
      setRoute('dashboard');
      coordinatorRef.current?.start(req, scanCallbacks, savedCheckpoint);
    } catch {
      clearCheckpoint();
      setSavedCheckpoint(null);
    }
  }, [savedCheckpoint, session.status, maxCores, formInputs.useWebGpu, scanCallbacks]);

  const handleDiscardCheckpoint = useCallback(() => {
    clearCheckpoint();
    setSavedCheckpoint(null);
    setSession((prev) => ({
      ...prev,
      lastSavedMillis: null,
    }));
  }, []);

  const handleClearMatch = useCallback(() => {
    setSession((prev) => ({
      ...prev,
      status: prev.status === 'MATCH_FOUND' ? 'IDLE' : prev.status,
      matchResult: null,
      statusMessage: 'Ready for next verification',
    }));
  }, []);

  const handleMaxPower = useCallback(() => {
    setFormInputs((prev) => ({
      ...prev,
      mode: 'ULTRA',
      workerCount: maxCores,
    }));
  }, [maxCores]);

  const handleLoadVector10 = useCallback(() => {
    setFormInputs((prev) => ({
      ...prev,
      label: PUZZLE_10_VECTOR.label,
      address: PUZZLE_10_VECTOR.address,
      startHex: PUZZLE_10_VECTOR.startHex,
      endHex: PUZZLE_10_VECTOR.endHex,
      source: PUZZLE_10_VECTOR.source,
    }));
  }, []);

  const handleSelectPuzzle = useCallback((puzzle: Puzzle) => {
    setFormInputs((prev) => ({
      ...prev,
      label: `#${puzzle.id} · ${puzzle.title}`,
      address: puzzle.address,
      startHex: puzzle.startHex,
      endHex: puzzle.endHex,
      source: puzzle.source,
    }));
    setRoute('configure');
  }, []);

  const handleSplitPuzzle = useCallback((puzzle: Puzzle) => {
    setSplitterInitialRange({
      label: `#${puzzle.id} · ${puzzle.title}`,
      startHex: puzzle.startHex,
      endHex: puzzle.endHex,
      address: puzzle.address,
    });
    setRoute('splitter');
  }, []);

  const handleUseSliceInVerify = useCallback(
    (sliceStartHex: string, sliceEndHex: string) => {
      setFormInputs((prev) => ({
        ...prev,
        label: splitterInitialRange?.label
          ? `${splitterInitialRange.label} (Slice)`
          : prev.label || 'Split Sub-Range',
        address: splitterInitialRange?.address || prev.address,
        startHex: sliceStartHex,
        endHex: sliceEndHex,
      }));
      setRoute('configure');
    },
    [splitterInitialRange]
  );

  const handleImportCsvText = useCallback((csvText: string) => {
    const { puzzles, skippedRows } = parsePuzzleCsv(csvText, 'USER_CUSTOM');
    if (puzzles.length === 0) {
      setImportBanner(
        'No valid puzzle rows found. Expected CSV columns: id,title,address,balanceBTC,startHex,endHex'
      );
      return;
    }
    setCustomPuzzles((prev) => {
      const existingKeys = new Set(prev.map((p) => `${p.id}:${p.address}`));
      const merged = [...prev];
      for (const p of puzzles) {
        const key = `${p.id}:${p.address}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          merged.push(p);
        }
      }
      saveCustomPuzzles(merged);
      return merged;
    });
    setLibraryFilter('CUSTOM');
    setImportBanner(
      `Imported ${puzzles.length} custom puzzle row${puzzles.length === 1 ? '' : 's'}${
        skippedRows > 0 ? ` (${skippedRows} skipped)` : ''
      }.`
    );
  }, []);

  const handleClearCustomPuzzles = useCallback(() => {
    setCustomPuzzles([]);
    saveCustomPuzzles([]);
    setImportBanner('Cleared all locally imported custom puzzles.');
    if (libraryFilter === 'CUSTOM') {
      setLibraryFilter('ALL');
    }
  }, [libraryFilter]);

  const handleClearHistory = useCallback(() => {
    setHistoryEntries((prev) => {
      const keptMatches = prev.filter((e) => e.outcome === 'MATCH_FOUND');
      saveHistory(keptMatches);
      return keptMatches;
    });
  }, []);

  const handleRemoveFoundKey = useCallback((id: string) => {
    setFoundKeys((prev) => prev.filter((item) => item.id !== id));
    void removeFoundKeyDurable(id).then((synced) => {
      setFoundKeys(synced);
    });
  }, []);

  const handleAuthorizationChange = useCallback((confirmed: boolean) => {
    setFormInputs((prev) => ({ ...prev, authorizationConfirmed: confirmed }));
    setPreferences((prev) => ({ ...prev, authorizationConfirmed: confirmed }));
  }, []);

  const handleThemeChange = useCallback((themePreference: ThemePreference) => {
    setPreferences((prev) => ({ ...prev, themePreference }));
  }, []);

  const handleDefaultModeChange = useCallback((defaultMode: PerformanceModeId) => {
    setPreferences((prev) => ({ ...prev, defaultMode }));
    setFormInputs((prev) => ({ ...prev, mode: defaultMode }));
  }, []);

  const handleDefaultStrategyChange = useCallback((defaultStrategy: SearchStrategy) => {
    setPreferences((prev) => ({ ...prev, defaultStrategy }));
    setFormInputs((prev) => ({ ...prev, strategy: defaultStrategy }));
  }, []);

  const handleDefaultWorkersChange = useCallback(
    (count: number) => {
      const clamped = Math.max(1, Math.min(count, maxCores));
      setPreferences((prev) => ({ ...prev, defaultWorkerCount: clamped }));
      setFormInputs((prev) => ({ ...prev, workerCount: clamped }));
    },
    [maxCores]
  );

  const handleAutoSaveIntervalChange = useCallback((autoSaveIntervalSeconds: AutoSaveIntervalSeconds) => {
    setPreferences((prev) => ({ ...prev, autoSaveIntervalSeconds }));
  }, []);

  const handleDefaultUseWebGpuChange = useCallback((useWebGpu: boolean) => {
    setPreferences((prev) => ({ ...prev, useWebGpu }));
    setFormInputs((prev) => ({ ...prev, useWebGpu }));
  }, []);

  const isRunning = session.status === 'RUNNING';

  return (
    <div className="safe-top flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <OfflineIndicator />

      {/* Desktop Top Header & Navigation */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-700 text-white dark:bg-amber-500 dark:text-slate-950">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <span className="block truncate text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100">
                BTC Puzzle Offline
              </span>
              <span className="block truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">
                secp256k1 Verification &amp; Keyspace Toolkit
              </span>
            </div>
          </div>

          <nav aria-label="Primary navigation" className="hidden items-center gap-1 md:flex">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = route === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setRoute(item.id)}
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                  {item.id === 'history' && foundKeys.length > 0 && (
                    <span className="ml-0.5 rounded-md bg-emerald-700 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white dark:bg-emerald-500 dark:text-slate-950">
                      {foundKeys.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <PWAInstallButton variant="compact" />
          </div>
        </div>
      </header>

      {/* Main Viewport */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-5 pb-24 sm:px-6 md:py-7">
        <div key={route} className="animate-route-in">
          {route === 'dashboard' && (
            <DashboardScreen
              session={session}
              form={form}
              maxCores={maxCores}
              foundKeysCount={foundKeys.length}
              savedCheckpoint={savedCheckpoint}
              autoSaveIntervalSeconds={preferences.autoSaveIntervalSeconds}
              onStartScan={handleStartScan}
              onStopScan={handleStopScan}
              onClearMatch={handleClearMatch}
              onOpenConfigure={() => setRoute('configure')}
              onOpenHistory={() => setRoute('history')}
              onMaxPower={handleMaxPower}
              onResumeCheckpoint={handleResumeCheckpoint}
              onDiscardCheckpoint={handleDiscardCheckpoint}
              onManualSaveCheckpoint={saveActiveCheckpoint}
              onAutoSaveIntervalChange={handleAutoSaveIntervalChange}
            />
          )}

          {route === 'configure' && (
            <ConfigureScreen
              form={form}
              maxCores={maxCores}
              telemetry={session.telemetry}
              isRunning={isRunning}
              onLabelChange={(label) => setFormInputs((prev) => ({ ...prev, label }))}
              onAddressChange={(address) => setFormInputs((prev) => ({ ...prev, address }))}
              onStartHexChange={(startHex) => setFormInputs((prev) => ({ ...prev, startHex }))}
              onEndHexChange={(endHex) => setFormInputs((prev) => ({ ...prev, endHex }))}
              onModeChange={(mode) => setFormInputs((prev) => ({ ...prev, mode }))}
              onStrategyChange={(strategy) => setFormInputs((prev) => ({ ...prev, strategy }))}
              onWorkerCountChange={(workerCount) =>
                setFormInputs((prev) => ({ ...prev, workerCount }))
              }
              onUseWebGpuChange={(useWebGpu) => setFormInputs((prev) => ({ ...prev, useWebGpu }))}
              onMaxPower={handleMaxPower}
              onAuthorizationChange={handleAuthorizationChange}
              onLoadVector10={handleLoadVector10}
              onOpenSplitter={() => {
                if (formInputs.startHex && formInputs.endHex) {
                  setSplitterInitialRange({
                    label: formInputs.label || 'Active Target',
                    startHex: formInputs.startHex,
                    endHex: formInputs.endHex,
                    address: formInputs.address,
                  });
                }
                setRoute('splitter');
              }}
              onStartScan={handleStartScan}
            />
          )}

          {route === 'library' && (
            <PuzzleLibraryScreen
              allPuzzles={allPuzzles}
              filteredPuzzles={filteredPuzzles}
              query={libraryQuery}
              filter={libraryFilter}
              importBanner={importBanner}
              onQueryChange={setLibraryQuery}
              onFilterChange={setLibraryFilter}
              onSelectPuzzle={handleSelectPuzzle}
              onSplitPuzzle={handleSplitPuzzle}
              onOpenSplitter={() => setRoute('splitter')}
              onImportCsvText={handleImportCsvText}
              onDismissBanner={() => setImportBanner(null)}
              onClearCustomPuzzles={handleClearCustomPuzzles}
            />
          )}

          {route === 'splitter' && (
            <RangeSplitterScreen
              initialRange={splitterInitialRange}
              activeFormRange={{
                startHex: formInputs.startHex,
                endHex: formInputs.endHex,
                address: formInputs.address,
              }}
              onUseSliceInVerify={handleUseSliceInVerify}
            />
          )}

          {route === 'history' && (
            <HistoryScreen
              foundKeys={foundKeys}
              entries={historyEntries}
              onClearHistory={handleClearHistory}
              onRemoveFoundKey={handleRemoveFoundKey}
              onOpenConfigure={() => setRoute('configure')}
            />
          )}

          {route === 'settings' && (
            <SettingsScreen
              preferences={preferences}
              maxCores={maxCores}
              onThemeChange={handleThemeChange}
              onDefaultModeChange={handleDefaultModeChange}
              onDefaultStrategyChange={handleDefaultStrategyChange}
              onDefaultWorkersChange={handleDefaultWorkersChange}
              onAutoSaveIntervalChange={handleAutoSaveIntervalChange}
              onUseWebGpuChange={handleDefaultUseWebGpuChange}
            />
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile bottom navigation"
        className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-sm md:hidden dark:border-slate-800 dark:bg-slate-900/95"
      >
        <div className="grid grid-cols-6">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = route === item.id;
            return (
              <button
                key={`mobile-${item.id}`}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setRoute(item.id)}
                className={`relative flex min-h-[54px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10px] font-semibold transition-colors ${
                  active
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.mobileLabel}</span>
                {item.id === 'history' && foundKeys.length > 0 && (
                  <span className="absolute top-1 right-2 rounded-full bg-emerald-600 px-1 font-mono text-[9px] font-bold text-white">
                    {foundKeys.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
