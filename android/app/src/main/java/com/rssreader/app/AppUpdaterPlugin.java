package com.rssreader.app;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 60_000;
    private static final int MAX_REDIRECTS = 5;
    private static final long PROGRESS_THROTTLE_MS = 200L;
    private static final int BUFFER_SIZE = 16 * 1024;
    private static final String UPDATES_SUBDIR = "updates";
    private static final String APK_MIME_TYPE = "application/vnd.android.package-archive";

    private final ExecutorService downloadExecutor = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        downloadExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return true;
        }
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    private JSObject buildInstallPermissionStatus() {
        JSObject ret = new JSObject();
        ret.put("granted", canInstallPackages());
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        return ret;
    }

    private File getUpdatesDir() throws IOException {
        File dir = new File(getContext().getCacheDir(), UPDATES_SUBDIR);
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Unable to create APK updates cache directory.");
        }
        return dir;
    }

    private String sanitizeApkFileName(String rawName) {
        String base = rawName == null ? "" : rawName.trim();
        int slashIdx = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
        if (slashIdx >= 0) {
            base = base.substring(slashIdx + 1);
        }
        StringBuilder cleaned = new StringBuilder();
        for (int i = 0; i < base.length(); i++) {
            char c = base.charAt(i);
            if (Character.isLetterOrDigit(c) || c == '.' || c == '-' || c == '_') {
                cleaned.append(c);
            }
        }
        String result = cleaned.toString().replaceAll("^\\.+", "");
        if (result.isEmpty()) {
            result = "rss-reader-update.apk";
        } else if (!result.toLowerCase(Locale.US).endsWith(".apk")) {
            result = result + ".apk";
        }
        return result;
    }

    private HttpURLConnection openHttpsConnectionFollowingRedirects(String initialUrl) throws IOException {
        String currentUrl = initialUrl;
        for (int redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
            URL parsed = new URL(currentUrl);
            if (!"https".equalsIgnoreCase(parsed.getProtocol())) {
                throw new IOException("Refusing non-HTTPS APK download URL.");
            }

            HttpURLConnection conn = (HttpURLConnection) parsed.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("Accept", "application/octet-stream");
            conn.setRequestProperty("User-Agent", "Personal-RSS-Reader-Android");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("Redirect response missing Location header.");
                }
                URL nextUrl = new URL(parsed, location.trim());
                currentUrl = nextUrl.toString();
                continue;
            }

            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new IOException("APK download failed with HTTP " + code + ".");
            }

            return conn;
        }
        throw new IOException("Too many redirects while downloading APK.");
    }

    private void cleanupOldUpdates(File updatesDir) {
        File[] existing = updatesDir.listFiles();
        if (existing == null) return;
        for (File entry : existing) {
            if (entry.isFile() && (entry.getName().endsWith(".apk") || entry.getName().endsWith(".tmp"))) {
                // Best-effort cleanup of stale update files
                //noinspection ResultOfMethodCallIgnored
                entry.delete();
            }
        }
    }

    private void launchPackageInstaller(File apkFile) {
        Context context = getContext();
        Uri contentUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apkFile
        );

        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(contentUri, APK_MIME_TYPE);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        context.startActivity(intent);
    }

    @PluginMethod
    public void getInstalledVersion(PluginCall call) {
        try {
            Context context = getContext();
            String packageName = context.getPackageName();
            PackageManager pm = context.getPackageManager();
            PackageInfo info;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                info = pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0));
            } else {
                //noinspection deprecation
                info = pm.getPackageInfo(packageName, 0);
            }

            JSObject ret = new JSObject();
            ret.put("packageName", packageName);
            ret.put("versionName", info.versionName != null ? info.versionName : "0.0.0");
            ret.put("versionCode", PackageInfoCompat.getLongVersionCode(info));
            ret.put("canRequestPackageInstalls", canInstallPackages());
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Failed to read installed app version: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void checkInstallPermission(PluginCall call) {
        call.resolve(buildInstallPermissionStatus());
    }

    @PluginMethod
    public void requestInstallPermission(PluginCall call) {
        if (canInstallPackages()) {
            call.resolve(buildInstallPermissionStatus());
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            call.resolve(buildInstallPermissionStatus());
            return;
        }

        Intent intent = new Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + getContext().getPackageName())
        );

        try {
            startActivityForResult(call, intent, "installPermissionResult");
        } catch (ActivityNotFoundException ex) {
            call.reject("Unable to open Install unknown apps settings: " + ex.getMessage(), ex);
        }
    }

    @ActivityCallback
    private void installPermissionResult(PluginCall call, ActivityResult result) {
        if (call != null) {
            call.resolve(buildInstallPermissionStatus());
        }
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String downloadUrl = call.getString("url");
        if (downloadUrl == null || !downloadUrl.trim().toLowerCase(Locale.US).startsWith("https://")) {
            call.reject("A valid https:// APK download URL is required.");
            return;
        }

        String rawExpectedSha = call.getString("expectedSha256");
        String expectedSha256 = rawExpectedSha != null ? rawExpectedSha.trim().toLowerCase(Locale.US) : "";
        if (!expectedSha256.isEmpty() && !expectedSha256.matches("^[0-9a-f]{64}$")) {
            call.reject("Invalid expectedSha256 format.");
            return;
        }

        String fileName = sanitizeApkFileName(call.getString("fileName"));

        downloadExecutor.execute(() -> {
            HttpURLConnection conn = null;
            File tmpFile = null;
            try {
                File updatesDir = getUpdatesDir();
                cleanupOldUpdates(updatesDir);

                tmpFile = new File(updatesDir, fileName + ".tmp");
                File targetFile = new File(updatesDir, fileName);

                conn = openHttpsConnectionFollowingRedirects(downloadUrl.trim());
                long totalBytes = -1L;
                String contentLengthHeader = conn.getHeaderField("Content-Length");
                if (contentLengthHeader != null) {
                    try {
                        totalBytes = Long.parseLong(contentLengthHeader.trim());
                    } catch (NumberFormatException ignored) {
                        totalBytes = -1L;
                    }
                }
                long downloadedBytes = 0L;
                long lastNotifyAt = 0L;

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                try (
                    InputStream in = new BufferedInputStream(conn.getInputStream());
                    FileOutputStream out = new FileOutputStream(tmpFile)
                ) {
                    byte[] buffer = new byte[BUFFER_SIZE];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        downloadedBytes += read;

                        long now = System.currentTimeMillis();
                        if (now - lastNotifyAt >= PROGRESS_THROTTLE_MS) {
                            lastNotifyAt = now;
                            emitProgress(downloadedBytes, totalBytes);
                        }
                    }
                    out.flush();
                }

                emitProgress(downloadedBytes, totalBytes > 0 ? totalBytes : downloadedBytes);

                byte[] hashBytes = digest.digest();
                StringBuilder hex = new StringBuilder(64);
                for (byte b : hashBytes) {
                    hex.append(String.format("%02x", b & 0xff));
                }
                String actualSha256 = hex.toString();

                if (!expectedSha256.isEmpty() && !expectedSha256.equals(actualSha256)) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                    call.reject(
                        "APK checksum mismatch. Expected " + expectedSha256 + " but got " + actualSha256 + "."
                    );
                    return;
                }

                if (targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }
                if (!tmpFile.renameTo(targetFile)) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                    call.reject("Failed to finalize downloaded APK file.");
                    return;
                }
                tmpFile = null;

                JSObject ret = new JSObject();
                ret.put("apkPath", targetFile.getAbsolutePath());
                ret.put("sha256", actualSha256);
                ret.put("bytesDownloaded", downloadedBytes);

                if (!canInstallPackages()) {
                    ret.put("status", "permission_required");
                    call.resolve(ret);
                    return;
                }

                launchPackageInstaller(targetFile);
                ret.put("status", "installer_launched");
                call.resolve(ret);
            } catch (Exception ex) {
                if (tmpFile != null && tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
                call.reject("Failed to download or install APK: " + ex.getMessage(), ex);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void installDownloadedApk(PluginCall call) {
        String apkPath = call.getString("apkPath");
        if (apkPath == null || apkPath.trim().isEmpty()) {
            call.reject("Missing apkPath.");
            return;
        }

        try {
            File updatesDir = getUpdatesDir();
            String allowedPrefix = updatesDir.getCanonicalPath() + File.separator;
            File apkFile = new File(apkPath).getCanonicalFile();
            if (!apkFile.getPath().startsWith(allowedPrefix)
                || !apkFile.isFile()
                || !apkFile.getName().toLowerCase(Locale.US).endsWith(".apk")) {
                call.reject("Downloaded APK file is invalid or no longer exists.");
                return;
            }

            JSObject ret = new JSObject();
            ret.put("apkPath", apkFile.getAbsolutePath());

            if (!canInstallPackages()) {
                ret.put("status", "permission_required");
                call.resolve(ret);
                return;
            }

            launchPackageInstaller(apkFile);
            ret.put("status", "installer_launched");
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject("Failed to launch APK installer: " + ex.getMessage(), ex);
        }
    }

    private void emitProgress(long downloadedBytes, long totalBytes) {
        JSObject progress = new JSObject();
        progress.put("downloadedBytes", downloadedBytes);
        progress.put("totalBytes", totalBytes);
        int percent = totalBytes > 0
            ? (int) Math.min(100L, Math.round((downloadedBytes * 100.0) / totalBytes))
            : -1;
        progress.put("percent", percent);
        notifyListeners("downloadProgress", progress);
    }
}
