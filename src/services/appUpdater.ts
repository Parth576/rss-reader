import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { PlatformAdapter } from '../platform/adapter';

export const DEFAULT_UPDATE_REPO = 'Parth576/rss-reader';
export const FALLBACK_APP_VERSION = '0.1.0';
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

export const UPDATE_REPO_STORAGE_KEY = 'rss_update_repo';
export const LAST_UPDATE_CHECK_STORAGE_KEY = 'rss_last_update_check_at';
export const DISMISSED_UPDATE_VERSION_STORAGE_KEY = 'rss_dismissed_update_version';

const GITHUB_REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA256_HEX_RE = /\b([0-9a-fA-F]{64})\b/;

export interface InstalledAppVersion {
  versionName: string;
  versionCode: number;
  packageName?: string;
  canRequestPackageInstalls: boolean;
}

export interface ReleaseApkAsset {
  name: string;
  downloadUrl: string;
  sizeBytes: number;
}

export interface GithubReleaseInfo {
  tagName: string;
  version: string;
  title: string;
  releaseUrl: string;
  releaseNotes: string;
  publishedAt: string | null;
  isPrerelease: boolean;
  apkAsset: ReleaseApkAsset | null;
  sha256AssetUrl: string | null;
}

export interface UpdateCheckResult {
  status: 'update_available' | 'up_to_date' | 'no_releases' | 'skipped';
  repo: string;
  installed: InstalledAppVersion;
  release: GithubReleaseInfo | null;
  checkedAt: number;
  isDismissed: boolean;
}

export interface ApkDownloadProgress {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface ApkInstallResult {
  status: 'installer_launched' | 'permission_required' | 'external_only';
  apkPath?: string;
  sha256?: string;
  bytesDownloaded?: number;
  externalUrl?: string;
}

export interface NativeAppUpdaterPlugin {
  getInstalledVersion(): Promise<{
    packageName?: string;
    versionName: string;
    versionCode: number;
    canRequestPackageInstalls: boolean;
  }>;
  checkInstallPermission(): Promise<{ granted: boolean; sdkInt?: number }>;
  requestInstallPermission(): Promise<{ granted: boolean; sdkInt?: number }>;
  downloadAndInstallApk(options: {
    url: string;
    expectedSha256?: string;
    fileName?: string;
  }): Promise<{
    status: 'installer_launched' | 'permission_required';
    apkPath: string;
    sha256: string;
    bytesDownloaded: number;
  }>;
  installDownloadedApk(options: { apkPath: string }): Promise<{
    status: 'installer_launched' | 'permission_required';
    apkPath: string;
  }>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (progress: ApkDownloadProgress) => void
  ): Promise<PluginListenerHandle>;
}

let cachedPlugin: NativeAppUpdaterPlugin | null | undefined;
let testPluginOverride: NativeAppUpdaterPlugin | null | undefined;

function getNativeAppUpdaterPlugin(): NativeAppUpdaterPlugin | null {
  if (testPluginOverride !== undefined) {
    return testPluginOverride;
  }
  if (!Capacitor.isNativePlatform()) {
    return null;
  }
  if (cachedPlugin !== undefined) {
    return cachedPlugin;
  }
  if (typeof registerPlugin === 'function') {
    cachedPlugin = registerPlugin<NativeAppUpdaterPlugin>('AppUpdater');
  } else {
    cachedPlugin = null;
  }
  return cachedPlugin;
}

export function setNativeAppUpdaterPluginForTests(
  plugin: NativeAppUpdaterPlugin | null | undefined
): void {
  testPluginOverride = plugin;
}

export function resetAppUpdaterStateForTests(): void {
  cachedPlugin = undefined;
  testPluginOverride = undefined;
}

export function isNativeAndroidUpdaterAvailable(): boolean {
  return getNativeAppUpdaterPlugin() !== null;
}

export function normalizeRepoSlug(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  if (!GITHUB_REPO_SLUG_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function getDefaultUpdateRepo(): string {
  const fromEnv = normalizeRepoSlug(import.meta.env.VITE_UPDATE_REPO);
  return fromEnv ?? DEFAULT_UPDATE_REPO;
}

export function getConfiguredUpdateRepo(): string {
  if (typeof localStorage !== 'undefined') {
    const saved = normalizeRepoSlug(localStorage.getItem(UPDATE_REPO_STORAGE_KEY));
    if (saved) {
      return saved;
    }
  }
  return getDefaultUpdateRepo();
}

export function setConfiguredUpdateRepo(rawRepo: string): string {
  const trimmed = rawRepo.trim();
  if (!trimmed) {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(UPDATE_REPO_STORAGE_KEY);
    }
    return getDefaultUpdateRepo();
  }
  const normalized = normalizeRepoSlug(trimmed);
  if (!normalized) {
    throw new Error('Repository must be in "owner/repo" format (e.g., Parth576/rss-reader).');
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(UPDATE_REPO_STORAGE_KEY, normalized);
  }
  return normalized;
}

export function getLastUpdateCheckAt(): number | null {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(LAST_UPDATE_CHECK_STORAGE_KEY);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function setLastUpdateCheckAt(timestampMs: number): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, String(timestampMs));
  }
}

export function getDismissedUpdateVersion(): string | null {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(DISMISSED_UPDATE_VERSION_STORAGE_KEY)?.trim();
  return raw || null;
}

export function dismissUpdateVersion(version: string): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(DISMISSED_UPDATE_VERSION_STORAGE_KEY, normalizeVersion(version));
  }
}

export function clearDismissedUpdateVersion(): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(DISMISSED_UPDATE_VERSION_STORAGE_KEY);
  }
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

interface ParsedSemver {
  core: number[];
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw).split('+')[0];
  if (!cleaned) return null;
  const dashIdx = cleaned.indexOf('-');
  const corePart = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const prePart = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : '';

  const coreSegments = corePart.split('.');
  if (coreSegments.length === 0 || coreSegments.some((s) => !/^\d+$/.test(s))) {
    return null;
  }

  return {
    core: coreSegments.map((s) => Number.parseInt(s, 10)),
    prerelease: prePart ? prePart.split('.').filter(Boolean) : [],
  };
}

/**
 * Compares two version strings (`a` vs `b`).
 * Returns `1` if `a > b`, `-1` if `a < b`, `0` if equal.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const normA = normalizeVersion(a);
  const normB = normalizeVersion(b);
  if (normA === normB) return 0;

  const parsedA = parseSemver(normA);
  const parsedB = parseSemver(normB);
  if (!parsedA || !parsedB) {
    return normA.localeCompare(normB) > 0 ? 1 : -1;
  }

  const maxLen = Math.max(parsedA.core.length, parsedB.core.length);
  for (let i = 0; i < maxLen; i++) {
    const numA = parsedA.core[i] ?? 0;
    const numB = parsedB.core[i] ?? 0;
    if (numA !== numB) {
      return numA > numB ? 1 : -1;
    }
  }

  const preA = parsedA.prerelease;
  const preB = parsedB.prerelease;
  if (preA.length === 0 && preB.length === 0) return 0;
  // A release without prerelease tags is newer than a prerelease of the same core version
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;

  const preLen = Math.max(preA.length, preB.length);
  for (let i = 0; i < preLen; i++) {
    const segA = preA[i];
    const segB = preB[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    if (segA === segB) continue;

    const isNumA = /^\d+$/.test(segA);
    const isNumB = /^\d+$/.test(segB);
    if (isNumA && isNumB) {
      const nA = Number.parseInt(segA, 10);
      const nB = Number.parseInt(segB, 10);
      return nA > nB ? 1 : -1;
    }
    if (isNumA !== isNumB) {
      return isNumA ? -1 : 1;
    }
    return segA > segB ? 1 : -1;
  }

  return 0;
}

export function parseSha256File(raw: string): string | null {
  if (!raw) return null;
  const match = raw.match(SHA256_HEX_RE);
  return match ? match[1].toLowerCase() : null;
}

function isSafeHttpsUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

interface RawGithubAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface RawGithubRelease {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  body?: unknown;
  published_at?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}

export function parseGithubRelease(rawPayload: unknown): GithubReleaseInfo {
  if (!rawPayload || typeof rawPayload !== 'object') {
    throw new Error('Invalid GitHub release payload.');
  }

  const release = rawPayload as RawGithubRelease;
  const tagName = typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
  if (!tagName) {
    throw new Error('GitHub release is missing tag_name.');
  }

  const releaseUrl = isSafeHttpsUrl(release.html_url)
    ? release.html_url
    : `https://github.com/${getConfiguredUpdateRepo()}/releases/tag/${encodeURIComponent(tagName)}`;

  const rawAssets = Array.isArray(release.assets) ? (release.assets as RawGithubAsset[]) : [];
  const validAssets = rawAssets
    .filter(
      (asset): asset is { name: string; browser_download_url: string; size?: number } =>
        typeof asset?.name === 'string' && isSafeHttpsUrl(asset?.browser_download_url)
    )
    .map((asset) => ({
      name: asset.name.trim(),
      downloadUrl: asset.browser_download_url,
      sizeBytes: typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : 0,
    }));

  const apkCandidates = validAssets.filter((asset) => /\.apk$/i.test(asset.name));
  apkCandidates.sort((a, b) => {
    const score = (name: string): number => {
      const lower = name.toLowerCase();
      if (lower.includes('unsigned')) return 3;
      if (lower.includes('release')) return 0;
      if (lower.includes('debug')) return 2;
      return 1;
    };
    return score(a.name) - score(b.name);
  });

  const apkAsset = apkCandidates[0] ?? null;
  let sha256AssetUrl: string | null = null;
  if (apkAsset) {
    const exactSha = validAssets.find(
      (asset) => asset.name.toLowerCase() === `${apkAsset.name.toLowerCase()}.sha256`
    );
    const anySha =
      exactSha ?? validAssets.find((asset) => /\.apk\.sha256$/i.test(asset.name));
    sha256AssetUrl = anySha?.downloadUrl ?? null;
  }

  return {
    tagName,
    version: normalizeVersion(tagName),
    title:
      typeof release.name === 'string' && release.name.trim().length > 0
        ? release.name.trim()
        : tagName,
    releaseUrl,
    releaseNotes: typeof release.body === 'string' ? release.body.trim() : '',
    publishedAt:
      typeof release.published_at === 'string' && release.published_at.trim().length > 0
        ? release.published_at.trim()
        : null,
    isPrerelease: Boolean(release.prerelease),
    apkAsset,
    sha256AssetUrl,
  };
}

export async function getInstalledAppVersion(): Promise<InstalledAppVersion> {
  const nativePlugin = getNativeAppUpdaterPlugin();
  if (nativePlugin) {
    try {
      const info = await nativePlugin.getInstalledVersion();
      return {
        versionName: info.versionName || FALLBACK_APP_VERSION,
        versionCode: Number.isFinite(info.versionCode) ? info.versionCode : 1,
        packageName: info.packageName,
        canRequestPackageInstalls: Boolean(info.canRequestPackageInstalls),
      };
    } catch {
      // Fall through to @capacitor/app fallback
    }
  }

  if (Capacitor.isNativePlatform()) {
    try {
      const info = await CapacitorApp.getInfo();
      return {
        versionName: info.version || FALLBACK_APP_VERSION,
        versionCode: Number.parseInt(info.build, 10) || 1,
        packageName: info.id,
        canRequestPackageInstalls: false,
      };
    } catch {
      // Fall through to build-time fallback
    }
  }

  const envVersion =
    typeof import.meta.env.VITE_APP_VERSION === 'string' &&
    import.meta.env.VITE_APP_VERSION.trim().length > 0
      ? import.meta.env.VITE_APP_VERSION.trim()
      : FALLBACK_APP_VERSION;

  return {
    versionName: envVersion,
    versionCode: 1,
    canRequestPackageInstalls: false,
  };
}

export async function checkForAppUpdate(
  adapter: PlatformAdapter,
  options: {
    force?: boolean;
    repo?: string;
    now?: number;
  } = {}
): Promise<UpdateCheckResult> {
  const force = options.force ?? false;
  const now = options.now ?? Date.now();
  const repo = normalizeRepoSlug(options.repo) ?? getConfiguredUpdateRepo();
  const installed = await getInstalledAppVersion();

  if (!force) {
    const lastCheckedAt = getLastUpdateCheckAt();
    if (lastCheckedAt !== null && now - lastCheckedAt < UPDATE_CHECK_INTERVAL_MS) {
      return {
        status: 'skipped',
        repo,
        installed,
        release: null,
        checkedAt: lastCheckedAt,
        isDismissed: false,
      };
    }
  }

  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const response = await adapter.httpGet(apiUrl, {
    Accept: 'application/vnd.github+json',
  });

  if (response.status === 404) {
    setLastUpdateCheckAt(now);
    return {
      status: 'no_releases',
      repo,
      installed,
      release: null,
      checkedAt: now,
      isDismissed: false,
    };
  }

  if (response.status === 403) {
    throw new Error('GitHub API rate limit reached. Please try again later.');
  }

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Failed to check GitHub Releases (HTTP ${response.status}).`);
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(response.body);
  } catch {
    throw new Error('Received invalid JSON from GitHub Releases API.');
  }

  const release = parseGithubRelease(parsedBody);
  setLastUpdateCheckAt(now);

  const isUpdateAvailable = compareVersions(release.version, installed.versionName) > 0;
  const dismissedVersion = getDismissedUpdateVersion();
  const isDismissed =
    isUpdateAvailable &&
    dismissedVersion !== null &&
    compareVersions(release.version, dismissedVersion) === 0;

  return {
    status: isUpdateAvailable ? 'update_available' : 'up_to_date',
    repo,
    installed,
    release,
    checkedAt: now,
    isDismissed,
  };
}

export async function downloadAndInstallUpdate(
  release: GithubReleaseInfo,
  adapter: PlatformAdapter,
  options: {
    onProgress?: (progress: ApkDownloadProgress) => void;
  } = {}
): Promise<ApkInstallResult> {
  if (!release.apkAsset) {
    return {
      status: 'external_only',
      externalUrl: release.releaseUrl,
    };
  }

  const nativePlugin = getNativeAppUpdaterPlugin();
  if (!nativePlugin) {
    return {
      status: 'external_only',
      externalUrl: release.apkAsset.downloadUrl,
    };
  }

  let expectedSha256: string | undefined;
  if (release.sha256AssetUrl) {
    const shaResp = await adapter.httpGet(release.sha256AssetUrl, {
      Accept: 'text/plain',
    });
    if (shaResp.status >= 200 && shaResp.status < 300) {
      const parsedSha = parseSha256File(shaResp.body);
      if (parsedSha) {
        expectedSha256 = parsedSha;
      }
    }
  }

  let progressListener: PluginListenerHandle | null = null;
  if (options.onProgress) {
    try {
      progressListener = await nativePlugin.addListener('downloadProgress', options.onProgress);
    } catch {
      progressListener = null;
    }
  }

  try {
    const result = await nativePlugin.downloadAndInstallApk({
      url: release.apkAsset.downloadUrl,
      expectedSha256,
      fileName: release.apkAsset.name,
    });
    return {
      status: result.status,
      apkPath: result.apkPath,
      sha256: result.sha256,
      bytesDownloaded: result.bytesDownloaded,
    };
  } finally {
    if (progressListener) {
      await progressListener.remove().catch(() => {});
    }
  }
}

export async function requestInstallPermissionAndInstallApk(
  apkPath: string
): Promise<ApkInstallResult> {
  const nativePlugin = getNativeAppUpdaterPlugin();
  if (!nativePlugin) {
    throw new Error('Native Android installer is not available on this platform.');
  }

  const perm = await nativePlugin.requestInstallPermission();
  if (!perm.granted) {
    return {
      status: 'permission_required',
      apkPath,
    };
  }

  const installed = await nativePlugin.installDownloadedApk({ apkPath });
  return {
    status: installed.status,
    apkPath: installed.apkPath,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}
