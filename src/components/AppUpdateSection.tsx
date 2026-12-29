import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { getPlatformAdapter } from '../platform';
import {
  checkForAppUpdate,
  clearDismissedUpdateVersion,
  downloadAndInstallUpdate,
  formatBytes,
  getConfiguredUpdateRepo,
  getInstalledAppVersion,
  getLastUpdateCheckAt,
  isNativeAndroidUpdaterAvailable,
  requestInstallPermissionAndInstallApk,
  setConfiguredUpdateRepo,
  type ApkDownloadProgress,
  type InstalledAppVersion,
  type UpdateCheckResult,
} from '../services/appUpdater';
import { formatRelativeTime } from '../utils/format';

export function AppUpdateSection() {
  const [installed, setInstalled] = useState<InstalledAppVersion | null>(null);
  const [repo, setRepo] = useState<string>(() => getConfiguredUpdateRepo());
  const [repoInput, setRepoInput] = useState<string>(() => getConfiguredUpdateRepo());
  const [editingRepo, setEditingRepo] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(() => getLastUpdateCheckAt());

  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<ApkDownloadProgress | null>(null);
  const [pendingApkPath, setPendingApkPath] = useState<string | null>(null);
  const [installNotice, setInstallNotice] = useState<string | null>(null);

  const isNativeAndroid = isNativeAndroidUpdaterAvailable();

  useEffect(() => {
    let active = true;
    void getInstalledAppVersion().then((info) => {
      if (active) {
        setInstalled(info);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleCheckUpdates = useCallback(async () => {
    setChecking(true);
    setError(null);
    setInstallNotice(null);
    setPendingApkPath(null);
    try {
      const adapter = getPlatformAdapter();
      const result = await checkForAppUpdate(adapter, { force: true, repo });
      setCheckResult(result);
      setInstalled(result.installed);
      setLastCheckedAt(result.checkedAt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check for updates.');
    } finally {
      setChecking(false);
    }
  }, [repo]);

  const handleSaveRepo = () => {
    setError(null);
    try {
      const next = setConfiguredUpdateRepo(repoInput);
      setRepo(next);
      setRepoInput(next);
      setEditingRepo(false);
      setCheckResult(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid repository format.');
    }
  };

  const handleDownloadAndInstall = async () => {
    const release = checkResult?.release;
    if (!release) return;
    setDownloading(true);
    setError(null);
    setInstallNotice(null);
    setPendingApkPath(null);
    setProgress(null);

    try {
      const adapter = getPlatformAdapter();
      const result = await downloadAndInstallUpdate(release, adapter, {
        onProgress: (p) => setProgress(p),
      });

      if (result.status === 'permission_required' && result.apkPath) {
        setPendingApkPath(result.apkPath);
        setInstallNotice(
          'APK downloaded and verified. Allow "Install unknown apps" to finish installing.'
        );
      } else if (result.status === 'installer_launched') {
        clearDismissedUpdateVersion();
        setInstallNotice('Android installer opened. Follow the system prompt to complete the update.');
      } else if (result.status === 'external_only' && result.externalUrl) {
        window.open(result.externalUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download or install update.');
    } finally {
      setDownloading(false);
    }
  };

  const handleGrantAndInstall = async () => {
    if (!pendingApkPath) return;
    setError(null);
    try {
      const result = await requestInstallPermissionAndInstallApk(pendingApkPath);
      if (result.status === 'installer_launched') {
        setPendingApkPath(null);
        clearDismissedUpdateVersion();
        setInstallNotice('Android installer opened. Follow the system prompt to complete the update.');
      } else {
        setInstallNotice(
          'Install permission is still disabled. Enable "Allow from this source" and tap again.'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to launch installer.');
    }
  };

  const release = checkResult?.release ?? null;

  return (
    <section
      aria-label="App Updates"
      className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Download className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <h2>App Updates</h2>
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Check GitHub Releases for newer builds
            {isNativeAndroid ? ' and download + install the APK directly.' : '.'}
          </p>
        </div>

        <button
          type="button"
          disabled={checking || downloading}
          onClick={() => void handleCheckUpdates()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
          {checking ? 'Checking…' : 'Check for Updates'}
        </button>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
          <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            Installed Version
          </span>
          <p className="mt-0.5 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
            {installed ? `v${installed.versionName}` : 'loading…'}
            {installed && isNativeAndroid ? ` (build ${installed.versionCode})` : ''}
          </p>
        </div>
        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Release Source
            </span>
            <button
              type="button"
              onClick={() => {
                setRepoInput(repo);
                setEditingRepo((v) => !v);
              }}
              className="text-[11px] font-medium text-amber-700 hover:underline dark:text-amber-400"
            >
              {editingRepo ? 'Cancel' : 'Change'}
            </button>
          </div>
          {editingRepo ? (
            <div className="mt-1.5 flex items-center gap-1.5">
              <input
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="owner/repo"
                aria-label="GitHub Releases Repository"
                className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={handleSaveRepo}
                className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                Save
              </button>
            </div>
          ) : (
            <p className="mt-0.5 truncate font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
              {repo}
            </p>
          )}
        </div>
      </div>

      {lastCheckedAt && (
        <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
          Last checked {formatRelativeTime(lastCheckedAt)}.
        </p>
      )}

      {checkResult?.status === 'up_to_date' && release && (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>
            You&apos;re up to date (latest release is <span className="font-mono">{release.tagName}</span>).
          </span>
        </div>
      )}

      {checkResult?.status === 'no_releases' && (
        <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-950 dark:text-slate-400">
          No published GitHub Releases found yet for <span className="font-mono">{repo}</span>.
        </p>
      )}

      {checkResult?.status === 'update_available' && release && (
        <div className="mt-3 space-y-3 rounded-xl border border-amber-300 bg-amber-50/70 p-3.5 text-xs dark:border-amber-800 dark:bg-amber-950/30">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-amber-950 dark:text-amber-100">
                Update available: {release.tagName}
              </p>
              {release.apkAsset && (
                <p className="mt-0.5 font-mono text-[11px] text-amber-800 dark:text-amber-300">
                  {release.apkAsset.name}
                  {release.apkAsset.sizeBytes > 0
                    ? ` · ${formatBytes(release.apkAsset.sizeBytes)}`
                    : ''}
                  {release.sha256AssetUrl ? ' · SHA-256 verified' : ''}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isNativeAndroid && release.apkAsset ? (
                pendingApkPath ? (
                  <button
                    type="button"
                    onClick={() => void handleGrantAndInstall()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Allow &amp; Install APK
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={downloading}
                    onClick={() => void handleDownloadAndInstall()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    {downloading ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Downloading…
                      </>
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5" />
                        Download &amp; Install APK
                      </>
                    )}
                  </button>
                )
              ) : (
                release.apkAsset && (
                  <a
                    href={release.apkAsset.downloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download APK
                  </a>
                )
              )}

              <a
                href={release.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Release Notes
              </a>
            </div>
          </div>

          {downloading && (
            <div className="space-y-1">
              <div className="h-2 w-full overflow-hidden rounded-full bg-amber-200 dark:bg-amber-900/60">
                <div
                  className="h-full bg-amber-600 transition-all"
                  style={{
                    width: `${progress && progress.percent >= 0 ? progress.percent : 15}%`,
                  }}
                />
              </div>
              <p className="font-mono text-[11px] text-amber-900 dark:text-amber-200">
                {progress && progress.totalBytes > 0
                  ? `${progress.percent}% (${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)})`
                  : 'Downloading APK…'}
              </p>
            </div>
          )}

          {release.releaseNotes && (
            <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg bg-white/80 p-2.5 font-sans text-[11px] text-slate-700 dark:bg-slate-950/70 dark:text-slate-300">
              {release.releaseNotes}
            </pre>
          )}
        </div>
      )}

      {installNotice && (
        <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
          {installNotice}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"
        >
          {error}
        </p>
      )}
    </section>
  );
}
