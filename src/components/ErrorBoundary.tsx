import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

const STALE_MODULE_RELOAD_KEY = 'chefsbook_stale_module_reload_ts_v1';

function isStaleModuleError(error: unknown): boolean {
  const raw = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    raw.includes('invalid hook call') ||
    raw.includes("reading 'usestate'") ||
    raw.includes("reading 'useeffect'") ||
    raw.includes("reading 'usecontext'") ||
    raw.includes("reading 'useref'") ||
    raw.includes('failed to fetch dynamically imported module') ||
    raw.includes('importing a module script failed')
  );
}

async function clearStaleAppCaches(): Promise<void> {
  try {
    if (import.meta.env.DEV && 'serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    }
    if ('caches' in window) {
      const keys = await window.caches.keys().catch(() => [] as string[]);
      await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => false)));
    }
  } catch {
    // ignore cleanup failures
  }
}

function performCacheBustedReload(): void {
  void clearStaleAppCaches().finally(() => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('_cb', String(Date.now()));
      window.location.replace(url.toString());
    } catch {
      window.location.reload();
    }
  });
}

function formatErrorMessage(error: unknown): string {
  if (isStaleModuleError(error)) {
    return 'A newer update of Chefsbook finished loading. Refreshing your session now…';
  }
  const raw = error instanceof Error ? error.message : String(error || '');
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
    if (parsed && typeof parsed.error === 'string') {
      if (parsed.error.toLowerCase().includes('permission')) {
        return 'Your account does not have permission to access this data. Please sign in again with a verified chef account.';
      }
      return parsed.error;
    }
  } catch {
    // non-JSON runtime error
  }
  return raw || 'Something went wrong while loading Chefsbook. Please refresh the page.';
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: formatErrorMessage(error),
    };
  }

  componentDidCatch(error: unknown) {
    console.error('[Chefsbook ErrorBoundary]', error);
    if (isStaleModuleError(error) && typeof window !== 'undefined') {
      try {
        const now = Date.now();
        const lastAttempt = Number(window.sessionStorage.getItem(STALE_MODULE_RELOAD_KEY) || '0');
        if (!Number.isFinite(lastAttempt) || now - lastAttempt > 15_000) {
          window.sessionStorage.setItem(STALE_MODULE_RELOAD_KEY, String(now));
          performCacheBustedReload();
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-rose-700">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h1 className="font-editorial text-xl font-semibold text-slate-900">
              Chefsbook encountered an issue
            </h1>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">{this.state.message}</p>
          <button
            type="button"
            onClick={performCacheBustedReload}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            Reload Chefsbook
          </button>
        </div>
      </div>
    );
  }
}
