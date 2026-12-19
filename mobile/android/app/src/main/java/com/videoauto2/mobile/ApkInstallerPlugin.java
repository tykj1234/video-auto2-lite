package com.videoauto2.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// 安卓端自动更新：流式下载 APK（带实时进度/断点续传/SHA-512 校验），检查“安装未知应用”权限，
// 并用系统安装器打开缓存目录里的 APK。
@CapacitorPlugin(name = "ApkInstaller")
public class ApkInstallerPlugin extends Plugin {

    private static final String USER_AGENT =
        "Mozilla/5.0 (Linux; Android 12; ANA-AN00) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36";
    private static final ExecutorService DOWNLOAD_EXECUTOR = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void canInstall(PluginCall call) {
        boolean allowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
            || getContext().getPackageManager().canRequestPackageInstalls();
        JSObject ret = new JSObject();
        ret.put("allowed", allowed);
        call.resolve(ret);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent intent;
            Uri packageUri = Uri.parse("package:" + getContext().getPackageName());
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, packageUri);
                if (intent.resolveActivity(getContext().getPackageManager()) == null) {
                    intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri);
                }
            } else {
                intent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
            }
            if (getActivity() != null) {
                getActivity().startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("无法打开安装权限设置：" + error.getMessage(), error);
        }
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            call.reject("缺少下载地址");
            return;
        }
        String fileName = call.getString("fileName", "wolong-update.apk");
        String targetUrl = url.trim();
        DOWNLOAD_EXECUTOR.execute(() -> {
            try {
                JSObject ret = downloadBlocking(targetUrl, fileName);
                call.resolve(ret);
            } catch (Exception error) {
                call.reject(friendlyDownloadError(error), error);
            }
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String fileName = call.getString("fileName", "wolong-update.apk");
        File dir = getContext().getCacheDir();
        //noinspection ResultOfMethodCallIgnored
        new File(dir, fileName).delete();
        //noinspection ResultOfMethodCallIgnored
        new File(dir, fileName + ".part").delete();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void install(PluginCall call) {
        String fileName = call.getString("fileName", "wolong-update.apk");
        File file = new File(getContext().getCacheDir(), fileName);
        if (!file.exists()) {
            call.reject("安装包不存在，请重新下载更新");
            return;
        }
        try {
            Uri uri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                file
            );
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } catch (Exception error) {
            call.reject("调起系统安装器失败：" + error.getMessage(), error);
        }
    }

    // ---------- 流式下载 ----------

    private JSObject downloadBlocking(String urlStr, String fileName) throws Exception {
        File dir = getContext().getCacheDir();
        File dest = new File(dir, fileName);
        File part = new File(dir, fileName + ".part");
        long existing = part.exists() ? part.length() : 0L;

        HttpURLConnection conn = openWithRedirects(urlStr, existing);
        try {
            int code = conn.getResponseCode();
            boolean append;
            long total;
            if (code == 416 && existing > 0) {
                // 服务端不支持断点范围，删掉重下。
                conn.disconnect();
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                existing = 0;
                conn = openWithRedirects(urlStr, 0);
                code = conn.getResponseCode();
                if (code != 200) throw new IOException("HTTP " + code);
                append = false;
                total = conn.getContentLengthLong();
            } else if (code == 206 && existing > 0) {
                append = true;
                long remain = conn.getContentLengthLong();
                total = remain > 0 ? existing + remain : 0L;
            } else if (code == 200) {
                append = false;
                existing = 0;
                total = conn.getContentLengthLong();
            } else {
                throw new IOException("HTTP " + code);
            }

            long received = existing;
            long lastEmit = 0L;
            InputStream input = new BufferedInputStream(conn.getInputStream(), 64 * 1024);
            FileOutputStream out = new FileOutputStream(part, append);
            byte[] buf = new byte[64 * 1024];
            try {
                while (true) {
                    int n = input.read(buf);
                    if (n < 0) break;
                    out.write(buf, 0, n);
                    received += n;
                    long now = System.currentTimeMillis();
                    if (now - lastEmit >= 200) {
                        lastEmit = now;
                        notifyProgress(received, total);
                    }
                }
                out.flush();
            } finally {
                try {
                    out.close();
                } catch (Exception ignored) {
                }
                try {
                    input.close();
                } catch (Exception ignored) {
                }
            }
            notifyProgress(received, total > 0 ? total : received);

            if (dest.exists()) {
                //noinspection ResultOfMethodCallIgnored
                dest.delete();
            }
            if (!part.renameTo(dest)) {
                copyFile(part, dest);
                //noinspection ResultOfMethodCallIgnored
                part.delete();
            }

            JSObject ret = new JSObject();
            ret.put("fileName", fileName);
            ret.put("size", dest.length());
            ret.put("sha512", sha512Base64(dest));
            return ret;
        } finally {
            conn.disconnect();
        }
    }

    private HttpURLConnection openWithRedirects(String urlStr, long rangeStart) throws IOException {
        String current = urlStr;
        for (int i = 0; i < 6; i++) {
            URL url = new URL(current);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(60000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("Accept", "*/*");
            // 关闭透明压缩，保证 Range 续传与 Content-Length 一致。
            conn.setRequestProperty("Accept-Encoding", "identity");
            if (rangeStart > 0) conn.setRequestProperty("Range", "bytes=" + rangeStart + "-");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) throw new IOException("重定向缺少地址");
                current = new URL(url, location).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("重定向次数过多");
    }

    private void notifyProgress(long received, long total) {
        JSObject data = new JSObject();
        data.put("received", received);
        data.put("total", total);
        data.put("percent", total > 0 ? Math.min(100, Math.round(received * 100.0 / total)) : 0);
        notifyListeners("progress", data);
    }

    private void copyFile(File from, File to) throws IOException {
        InputStream in = new BufferedInputStream(new FileInputStream(from), 64 * 1024);
        FileOutputStream out = new FileOutputStream(to);
        try {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
        } finally {
            try {
                out.close();
            } catch (Exception ignored) {
            }
            try {
                in.close();
            } catch (Exception ignored) {
            }
        }
    }

    private String sha512Base64(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-512");
        InputStream in = new BufferedInputStream(new FileInputStream(file), 64 * 1024);
        try {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) digest.update(buf, 0, n);
        } finally {
            in.close();
        }
        return Base64.encodeToString(digest.digest(), Base64.NO_WRAP);
    }

    private String friendlyDownloadError(Exception error) {
        if (error instanceof SocketTimeoutException) return "下载安装包失败：连接超时，请检查网络后重试";
        if (error instanceof UnknownHostException) return "下载安装包失败：无法连接更新服务器，请检查网络后重试";
        if (error instanceof ConnectException) return "下载安装包失败：连接更新服务器失败，请检查网络后重试";
        String message = error.getMessage();
        if (message != null && message.startsWith("HTTP ")) return "下载安装包失败（" + message + "）";
        return "下载安装包失败：" + (message != null && !message.isEmpty() ? message : error.getClass().getSimpleName());
    }
}
