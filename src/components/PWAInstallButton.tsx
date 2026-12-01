import { CheckCircle2, Download } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'card';
}

export function PWAInstallButton({ variant = 'compact' }: PWAInstallButtonProps) {
  const { canInstall, isInstalled, promptInstall } = usePWAInstall();

  if (variant === 'card') {
    if (isInstalled) {
      return (
        <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Installed as Standalone App</span>
        </div>
      );
    }

    if (canInstall) {
      return (
        <button
          type="button"
          onClick={() => void promptInstall()}
          data-testid="pwa-install-button"
          className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-amber-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-800 whitespace-nowrap dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          <span>Install Offline App</span>
        </button>
      );
    }

    return (
      <p className="text-xs text-slate-600 dark:text-slate-400">
        Ready for offline PWA installation via your browser menu (Add to Home Screen / Install App).
      </p>
    );
  }

  if (!canInstall) return null;

  return (
    <button
      type="button"
      onClick={() => void promptInstall()}
      data-testid="pwa-install-button"
      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
    >
      <Download className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400" aria-hidden="true" />
      <span>Install App</span>
    </button>
  );
}
