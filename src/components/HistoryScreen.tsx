import { useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { FoundKeyRecord, ScanHistoryEntry } from '../domain/models';

interface HistoryScreenProps {
  foundKeys: FoundKeyRecord[];
  entries: ScanHistoryEntry[];
  onClearHistory: () => void;
  onRemoveFoundKey: (id: string) => void;
  onOpenConfigure: () => void;
}

export function HistoryScreen({
  foundKeys,
  entries,
  onClearHistory,
  onRemoveFoundKey,
  onOpenConfigure,
}: HistoryScreenProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const nonMatchCount = entries.filter((e) => e.outcome !== 'MATCH_FOUND').length;

  const handleCopy = async (text: string, token: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(token);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 md:text-2xl dark:text-slate-100">
            History &amp; Found Keys Vault
          </h1>
          <p className="mt-1 text-xs text-slate-600 md:text-sm dark:text-slate-400">
            Found private keys are stored permanently across device storage so they survive power-off and restarts.
          </p>
        </div>

        {nonMatchCount > 0 && (
          <button
            type="button"
            onClick={onClearHistory}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-red-600 transition-colors hover:bg-red-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-red-400 dark:hover:bg-slate-800"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>Clear Run Logs</span>
          </button>
        )}
      </div>

      {/* Power-Off-Safe Found Keys Vault */}
      <section
        aria-labelledby="found-vault-heading"
        data-testid="found-keys-vault"
        className="space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
            <h2
              id="found-vault-heading"
              className="text-sm font-bold text-slate-900 md:text-base dark:text-slate-100"
            >
              Found Keys Vault ({foundKeys.length})
            </h2>
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Power-Off Safe</span>
          </span>
        </div>

        {foundKeys.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center dark:border-slate-800 dark:bg-slate-900">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              No matched keys saved yet.
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Whenever a scan discovers a matching key, it is saved here immediately with Hex &amp; WIF.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {foundKeys.map((item) => {
              const hexToken = `${item.id}:hex`;
              const wifToken = `${item.id}:wif`;
              const isConfirmingDelete = confirmDeleteId === item.id;

              return (
                <article
                  key={item.id}
                  data-testid="vault-key-card"
                  className="rounded-2xl border border-emerald-300 bg-emerald-50/75 p-4 md:p-5 dark:border-emerald-800 dark:bg-emerald-950/30"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-emerald-950 dark:text-emerald-100">
                        {item.label}
                      </h3>
                      <p className="mt-0.5 font-mono text-[11px] text-emerald-800 dark:text-emerald-300">
                        {new Date(item.foundAtMillis).toLocaleString()}
                        {item.keysChecked ? ` · ${item.keysChecked.toLocaleString()} keys` : ''}
                      </p>
                    </div>

                    {isConfirmingDelete ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onRemoveFoundKey(item.id);
                            setConfirmDeleteId(null);
                          }}
                          className="min-h-[38px] rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(item.id)}
                        aria-label={`Remove ${item.label} from vault`}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-xs font-medium text-emerald-900 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-200"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>

                  <dl className="mt-3 space-y-2 border-t border-emerald-200 pt-3 text-xs dark:border-emerald-800/70">
                    <div>
                      <dt className="font-medium text-emerald-900 dark:text-emerald-300">Address</dt>
                      <dd className="mt-0.5 break-all font-mono text-emerald-950 select-all dark:text-emerald-100">
                        {item.address}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-medium text-emerald-900 dark:text-emerald-300">
                        Private Key (Hex)
                      </dt>
                      <dd className="mt-0.5 break-all font-mono text-emerald-950 select-all dark:text-emerald-100">
                        {item.privateKeyHex}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-medium text-emerald-900 dark:text-emerald-300">
                        WIF (Compressed)
                      </dt>
                      <dd className="mt-0.5 break-all font-mono text-emerald-950 select-all dark:text-emerald-100">
                        {item.wifCompressed}
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopy(item.privateKeyHex, hexToken)}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 whitespace-nowrap dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200"
                    >
                      {copiedId === hexToken ? (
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
                      onClick={() => void handleCopy(item.wifCompressed, wifToken)}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap dark:bg-emerald-600 dark:hover:bg-emerald-500"
                    >
                      {copiedId === wifToken ? (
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
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Operation Audit Log */}
      <section aria-labelledby="scan-runs-heading" className="space-y-3">
        <h2
          id="scan-runs-heading"
          className="text-sm font-bold text-slate-900 md:text-base dark:text-slate-100"
        >
          Scan Runs ({entries.length})
        </h2>

        {entries.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              No scan runs recorded yet.
            </p>
            <button
              type="button"
              onClick={onOpenConfigure}
              className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-amber-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-800 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              <span>Configure Scan</span>
            </button>
          </div>
        ) : (
          <>
            {/* Mobile Card List (Zero Horizontal Overflow) */}
            <div className="space-y-2.5 md:hidden">
              {entries.map((entry) => {
                const outcomeText = entry.outcome.replace(/_/g, ' ');
                const outcomeTone =
                  entry.outcome === 'MATCH_FOUND'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : entry.outcome === 'ERROR'
                      ? 'text-red-700 dark:text-red-400'
                      : 'text-slate-700 dark:text-slate-300';

                return (
                  <div
                    key={entry.id}
                    className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {entry.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {new Date(entry.timestampMillis).toLocaleString()}
                        </div>
                      </div>
                      <span className={`shrink-0 text-[11px] font-bold ${outcomeTone}`}>
                        {outcomeText}
                      </span>
                    </div>

                    <div className="mt-2 break-all font-mono text-xs text-slate-700 dark:text-slate-300">
                      {entry.targetAddress}
                    </div>
                    <div className="mt-0.5 break-all font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {entry.startHex} .. {entry.endHex}
                    </div>

                    {entry.foundPrivateKeyHex && (
                      <div className="mt-2 rounded-lg bg-emerald-50 p-2 font-mono text-[11px] text-emerald-900 break-all dark:bg-emerald-950/40 dark:text-emerald-200">
                        Key: {entry.foundPrivateKeyHex}
                      </div>
                    )}

                    <div className="mt-2.5 flex items-center justify-between border-t border-slate-200 pt-2 font-mono text-[11px] text-slate-600 tabular-nums dark:border-slate-800 dark:text-slate-400">
                      <span>{entry.keysChecked.toLocaleString()} keys</span>
                      <span>
                        {entry.workerCount}w · {(entry.durationMillis / 1000).toFixed(2)}s
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white md:block dark:border-slate-800 dark:bg-slate-900">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th scope="col" className="px-4 py-3">Timestamp</th>
                    <th scope="col" className="px-4 py-3">Operation</th>
                    <th scope="col" className="px-4 py-3">Outcome</th>
                    <th scope="col" className="px-4 py-3">Target &amp; Range</th>
                    <th scope="col" className="px-4 py-3 text-right">Checked</th>
                    <th scope="col" className="px-4 py-3 text-right">Duration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {entries.map((entry) => {
                    const formatted = new Date(entry.timestampMillis).toLocaleString();
                    const outcomeText = entry.outcome.replace(/_/g, ' ');
                    const outcomeTone =
                      entry.outcome === 'MATCH_FOUND'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : entry.outcome === 'ERROR'
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-700 dark:text-slate-300';

                    return (
                      <tr key={entry.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap dark:text-slate-400">
                          {formatted}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {entry.label}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400">
                            {entry.strategyName ? `${entry.strategyName} · ` : ''}
                            {entry.modeName} · {entry.workerCount}w · {entry.note}
                          </div>
                        </td>
                        <td className={`px-4 py-3 text-xs font-semibold whitespace-nowrap ${outcomeTone}`}>
                          {outcomeText}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300">
                          <div>{entry.targetAddress}</div>
                          <div className="text-slate-500 dark:text-slate-400">
                            {entry.startHex} .. {entry.endHex}
                          </div>
                          {entry.foundPrivateKeyHex && (
                            <div className="mt-1 text-emerald-700 dark:text-emerald-400">
                              Key: {entry.foundPrivateKeyHex}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-slate-900 tabular-nums whitespace-nowrap dark:text-slate-100">
                          {entry.keysChecked.toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap dark:text-slate-300">
                          {(entry.durationMillis / 1000).toFixed(2)} s
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
