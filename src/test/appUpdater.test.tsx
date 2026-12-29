import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { AppUpdateSection } from '../components/AppUpdateSection';
import * as platformModule from '../platform';
import { BrowserFallbackAdapter } from '../platform/browserAdapter';
import {
  checkForAppUpdate,
  compareVersions,
  dismissUpdateVersion,
  downloadAndInstallUpdate,
  parseGithubRelease,
  parseSha256File,
  requestInstallPermissionAndInstallApk,
  resetAppUpdaterStateForTests,
  setConfiguredUpdateRepo,
  setNativeAppUpdaterPluginForTests,
  type ApkDownloadProgress,
  type NativeAppUpdaterPlugin,
} from '../services/appUpdater';
import { useRssStore } from '../store/useRssStore';

const SAMPLE_SHA256 = 'a'.repeat(64);

function makeSampleReleasePayload(overrides: Record<string, unknown> = {}) {
  return {
    tag_name: 'v0.2.0',
    name: 'v0.2.0',
    html_url: 'https://github.com/Parth576/rss-reader/releases/tag/v0.2.0',
    body: '- Added offline improvements\n- Fixed PDF scrolling',
    published_at: '2026-12-29T12:00:00Z',
    prerelease: false,
    assets: [
      {
        name: 'rss-reader-0.2.0-debug.apk',
        browser_download_url:
          'https://github.com/Parth576/rss-reader/releases/download/v0.2.0/rss-reader-0.2.0-debug.apk',
        size: 10_000_000,
      },
      {
        name: 'rss-reader-0.2.0-release.apk',
        browser_download_url:
          'https://github.com/Parth576/rss-reader/releases/download/v0.2.0/rss-reader-0.2.0-release.apk',
        size: 12_500_000,
      },
      {
        name: 'rss-reader-0.2.0-release.apk.sha256',
        browser_download_url:
          'https://github.com/Parth576/rss-reader/releases/download/v0.2.0/rss-reader-0.2.0-release.apk.sha256',
        size: 98,
      },
    ],
    ...overrides,
  };
}

function createMockNativePlugin(
  overrides: Partial<NativeAppUpdaterPlugin> = {}
): NativeAppUpdaterPlugin {
  return {
    getInstalledVersion: vi.fn().mockResolvedValue({
      packageName: 'com.rssreader.app',
      versionName: '0.1.0',
      versionCode: 1,
      canRequestPackageInstalls: true,
    }),
    checkInstallPermission: vi.fn().mockResolvedValue({ granted: true, sdkInt: 34 }),
    requestInstallPermission: vi.fn().mockResolvedValue({ granted: true, sdkInt: 34 }),
    downloadAndInstallApk: vi.fn().mockResolvedValue({
      status: 'installer_launched',
      apkPath: '/data/user/0/com.rssreader.app/cache/updates/rss-reader-0.2.0-release.apk',
      sha256: SAMPLE_SHA256,
      bytesDownloaded: 12_500_000,
    }),
    installDownloadedApk: vi.fn().mockResolvedValue({
      status: 'installer_launched',
      apkPath: '/data/user/0/com.rssreader.app/cache/updates/rss-reader-0.2.0-release.apk',
    }),
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn().mockResolvedValue(undefined) }),
    ...overrides,
  };
}

describe('appUpdater service & UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    resetAppUpdaterStateForTests();
    useRssStore.getState().reset();
  });

  afterEach(() => {
    resetAppUpdaterStateForTests();
  });

  it('compares semantic versions including leading v and prerelease suffixes', () => {
    expect(compareVersions('v0.2.0', '0.1.0')).toBe(1);
    expect(compareVersions('0.10.0', '0.2.0')).toBe(1);
    expect(compareVersions('0.1.0', 'v0.1.0')).toBe(0);
    expect(compareVersions('0.1.0-beta.1', '0.1.0')).toBe(-1);
    expect(compareVersions('0.1.0-beta.2', '0.1.0-beta.1')).toBe(1);
    expect(compareVersions('0.2.0', '0.1.0-abc1234')).toBe(1);
  });

  it('parses SHA-256 checksum files and selects release APK with matching checksum asset', () => {
    expect(parseSha256File(`${SAMPLE_SHA256}  rss-reader-0.2.0-release.apk\n`)).toBe(
      SAMPLE_SHA256
    );
    expect(parseSha256File('not-a-hash')).toBeNull();

    const parsed = parseGithubRelease(makeSampleReleasePayload());
    expect(parsed.tagName).toBe('v0.2.0');
    expect(parsed.version).toBe('0.2.0');
    expect(parsed.apkAsset?.name).toBe('rss-reader-0.2.0-release.apk');
    expect(parsed.sha256AssetUrl).toContain('rss-reader-0.2.0-release.apk.sha256');
  });

  it('checks GitHub Releases, honors 24h throttle, and tracks dismissed version', async () => {
    const adapter = new BrowserFallbackAdapter('android', false);
    const nativePlugin = createMockNativePlugin();
    setNativeAppUpdaterPluginForTests(nativePlugin);

    const httpGetSpy = vi.spyOn(adapter, 'httpGet').mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makeSampleReleasePayload()),
    });

    const t0 = 1_700_000_000_000;
    const first = await checkForAppUpdate(adapter, { force: false, now: t0 });
    expect(first.status).toBe('update_available');
    expect(first.release?.version).toBe('0.2.0');
    expect(first.isDismissed).toBe(false);
    expect(httpGetSpy).toHaveBeenCalledTimes(1);

    // Within 24h window, non-forced check skips network request
    const skipped = await checkForAppUpdate(adapter, { force: false, now: t0 + 60_000 });
    expect(skipped.status).toBe('skipped');
    expect(httpGetSpy).toHaveBeenCalledTimes(1);

    // Dismissing v0.2.0 marks forced checks as dismissed
    dismissUpdateVersion('v0.2.0');
    const forced = await checkForAppUpdate(adapter, { force: true, now: t0 + 60_000 });
    expect(forced.status).toBe('update_available');
    expect(forced.isDismissed).toBe(true);
  });

  it('handles 404 (no published releases) and repository slug configuration', async () => {
    expect(setConfiguredUpdateRepo('https://github.com/octocat/rss-reader.git')).toBe(
      'octocat/rss-reader'
    );
    expect(() => setConfiguredUpdateRepo('invalid repo slug')).toThrow();

    const adapter = new BrowserFallbackAdapter('mac', true);
    vi.spyOn(adapter, 'httpGet').mockResolvedValue({
      status: 404,
      headers: {},
      body: JSON.stringify({ message: 'Not Found' }),
    });

    const result = await checkForAppUpdate(adapter, { force: true });
    expect(result.status).toBe('no_releases');
    expect(result.repo).toBe('octocat/rss-reader');
  });

  it('downloads APK with SHA-256 verification, streams progress, and handles install permission flow', async () => {
    const adapter = new BrowserFallbackAdapter('android', false);
    vi.spyOn(adapter, 'httpGet').mockResolvedValue({
      status: 200,
      headers: {},
      body: `${SAMPLE_SHA256}  rss-reader-0.2.0-release.apk\n`,
    });

    let progressCb: ((p: ApkDownloadProgress) => void) | null = null;
    const removeSpy = vi.fn().mockResolvedValue(undefined);
    const nativePlugin = createMockNativePlugin({
      addListener: vi.fn().mockImplementation(async (_event, cb) => {
        progressCb = cb;
        return { remove: removeSpy };
      }),
      downloadAndInstallApk: vi.fn().mockImplementation(async () => {
        progressCb?.({ downloadedBytes: 6_250_000, totalBytes: 12_500_000, percent: 50 });
        return {
          status: 'permission_required',
          apkPath: '/data/user/0/com.rssreader.app/cache/updates/rss-reader-0.2.0-release.apk',
          sha256: SAMPLE_SHA256,
          bytesDownloaded: 12_500_000,
        };
      }),
    });
    setNativeAppUpdaterPluginForTests(nativePlugin);

    const release = parseGithubRelease(makeSampleReleasePayload());
    const progressEvents: ApkDownloadProgress[] = [];

    const downloadRes = await downloadAndInstallUpdate(release, adapter, {
      onProgress: (p) => progressEvents.push(p),
    });

    expect(nativePlugin.downloadAndInstallApk).toHaveBeenCalledWith({
      url: release.apkAsset?.downloadUrl,
      expectedSha256: SAMPLE_SHA256,
      fileName: 'rss-reader-0.2.0-release.apk',
    });
    expect(progressEvents).toEqual([
      { downloadedBytes: 6_250_000, totalBytes: 12_500_000, percent: 50 },
    ]);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(downloadRes.status).toBe('permission_required');

    const installRes = await requestInstallPermissionAndInstallApk(downloadRes.apkPath!);
    expect(nativePlugin.requestInstallPermission).toHaveBeenCalledTimes(1);
    expect(nativePlugin.installDownloadedApk).toHaveBeenCalledWith({
      apkPath: downloadRes.apkPath,
    });
    expect(installRes.status).toBe('installer_launched');
  });

  it('renders AppUpdateSection check, download, permission handoff, and install confirmation', async () => {
    const adapter = new BrowserFallbackAdapter('android', false);
    vi.spyOn(platformModule, 'getPlatformAdapter').mockReturnValue(adapter);
    vi.spyOn(adapter, 'httpGet').mockImplementation(async (url) => {
      if (url.endsWith('/releases/latest')) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify(makeSampleReleasePayload()),
        };
      }
      return {
        status: 200,
        headers: {},
        body: `${SAMPLE_SHA256}  rss-reader-0.2.0-release.apk\n`,
      };
    });

    const nativePlugin = createMockNativePlugin({
      downloadAndInstallApk: vi.fn().mockResolvedValue({
        status: 'permission_required',
        apkPath: '/data/user/0/com.rssreader.app/cache/updates/rss-reader-0.2.0-release.apk',
        sha256: SAMPLE_SHA256,
        bytesDownloaded: 12_500_000,
      }),
    });
    setNativeAppUpdaterPluginForTests(nativePlugin);

    render(<AppUpdateSection />);

    await waitFor(() => {
      expect(screen.getByText(/v0\.1\.0 \(build 1\)/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /check for updates/i }));

    await waitFor(() => {
      expect(screen.getByText(/update available: v0\.2\.0/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /download & install apk/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /allow & install apk/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /allow & install apk/i }));

    await waitFor(() => {
      expect(screen.getByText(/android installer opened/i)).toBeInTheDocument();
    });
  });

  it('shows startup update banner on native Android in App and persists dismiss', async () => {
    const adapter = new BrowserFallbackAdapter('android', false);
    vi.spyOn(platformModule, 'getPlatformAdapter').mockReturnValue(adapter);
    vi.spyOn(adapter, 'httpGet').mockResolvedValue({
      status: 200,
      headers: {},
      body: JSON.stringify(makeSampleReleasePayload()),
    });

    const nativePlugin = createMockNativePlugin();
    setNativeAppUpdaterPluginForTests(nativePlugin);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/update available: v0\.2\.0/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^dismiss$/i }));

    await waitFor(() => {
      expect(screen.queryByText(/update available: v0\.2\.0/i)).not.toBeInTheDocument();
    });
    expect(localStorage.getItem('rss_dismissed_update_version')).toBe('0.2.0');
  });
});
