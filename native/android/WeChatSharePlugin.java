package com.homeworkcam.app;

import android.Manifest;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;

@CapacitorPlugin(
    name = "WeChatShare",
    permissions = {
        @Permission(
            alias = "camera",
            strings = { Manifest.permission.CAMERA }
        )
    }
)
public class WeChatSharePlugin extends Plugin {

    private static final String WECHAT_PACKAGE = "com.tencent.mm";
    private static final String WECHAT_SHARE_ACTIVITY = "com.tencent.mm.ui.tools.ShareImgUI";
    private static final String STAGING_ROOT = "share_staging";
    private static final String DOWNLOAD_SUBDIR = "作业拍拍";
    private static final long STAGING_TTL_MS = 2L * 60L * 60L * 1000L; // 2 hours

    @PluginMethod
    public void requestCameraPermission(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("camera", call, "cameraPermissionCallback");
    }

    @PermissionCallback
    private void cameraPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("camera") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void isWeChatInstalled(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("installed", checkPackageInstalled(WECHAT_PACKAGE));
        call.resolve(ret);
    }

    @PluginMethod
    public void stageFile(PluginCall call) {
        String rawSessionId = call.getString("sessionId");
        String rawFileName = call.getString("fileName");
        String base64Data = call.getString("data", "");
        boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));

        if (rawSessionId == null || rawFileName == null) {
            call.reject("Missing sessionId or fileName");
            return;
        }

        try {
            pruneOldStagingDirs();
            File sessionDir = getSessionDir(rawSessionId);
            if (!sessionDir.exists() && !sessionDir.mkdirs()) {
                call.reject("Failed to create staging directory");
                return;
            }
            File target = resolveSafeFile(sessionDir, rawFileName);
            byte[] decoded = base64Data.isEmpty() ? new byte[0] : Base64.decode(base64Data, Base64.DEFAULT);
            try (FileOutputStream fos = new FileOutputStream(target, append)) {
                fos.write(decoded);
                fos.flush();
            }
            JSObject ret = new JSObject();
            ret.put("fileName", target.getName());
            ret.put("size", target.length());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to stage file: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void shareStagedFiles(PluginCall call) {
        String rawSessionId = call.getString("sessionId");
        JSArray fileNamesArr = call.getArray("fileNames");
        String mimeType = call.getString("mimeType", "*/*");
        String title = call.getString("title", "分享作业");
        String target = call.getString("target", "wechat");

        if (rawSessionId == null || fileNamesArr == null || fileNamesArr.length() == 0) {
            call.reject("No staged files provided");
            return;
        }

        try {
            Context context = getContext();
            File sessionDir = getSessionDir(rawSessionId);
            String authority = context.getPackageName() + ".fileprovider";
            ArrayList<Uri> uris = new ArrayList<>();

            for (int i = 0; i < fileNamesArr.length(); i++) {
                String name = fileNamesArr.getString(i);
                File f = resolveSafeFile(sessionDir, name);
                if (!f.exists()) {
                    call.reject("Staged file missing: " + name);
                    return;
                }
                Uri uri = FileProvider.getUriForFile(context, authority, f);
                uris.add(uri);
            }

            Intent shareIntent;
            if (uris.size() == 1) {
                shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.putExtra(Intent.EXTRA_STREAM, uris.get(0));
            } else {
                shareIntent = new Intent(Intent.ACTION_SEND_MULTIPLE);
                shareIntent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            }
            shareIntent.setType(mimeType);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            // Attach ClipData so Android 11+ consistently grants read permission for all URIs
            ClipData clipData = ClipData.newRawUri(title, uris.get(0));
            for (int i = 1; i < uris.size(); i++) {
                clipData.addItem(new ClipData.Item(uris.get(i)));
            }
            shareIntent.setClipData(clipData);

            boolean wechatInstalled = checkPackageInstalled(WECHAT_PACKAGE);
            boolean fallbackUsed = false;
            String actualMode = "system";

            if ("wechat".equals(target) && wechatInstalled) {
                try {
                    for (Uri uri : uris) {
                        context.grantUriPermission(
                            WECHAT_PACKAGE,
                            uri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                        );
                    }
                    Intent wechatIntent = new Intent(shareIntent);
                    wechatIntent.setComponent(new ComponentName(WECHAT_PACKAGE, WECHAT_SHARE_ACTIVITY));
                    wechatIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getActivity().startActivity(wechatIntent);
                    actualMode = "wechat";
                } catch (Exception ex) {
                    // Fallback to system chooser if WeChat activity signature differs on a specific ROM/version
                    fallbackUsed = true;
                    Intent chooser = Intent.createChooser(shareIntent, title);
                    chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    getActivity().startActivity(chooser);
                    actualMode = "system";
                }
            } else {
                fallbackUsed = "wechat".equals(target) && !wechatInstalled;
                Intent chooser = Intent.createChooser(shareIntent, title);
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(chooser);
                actualMode = "system";
            }

            JSObject ret = new JSObject();
            ret.put("mode", actualMode);
            ret.put("fallbackUsed", fallbackUsed);
            ret.put("wechatInstalled", wechatInstalled);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Share failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void saveStagedFileToDownloads(PluginCall call) {
        String rawSessionId = call.getString("sessionId");
        String rawFileName = call.getString("fileName");
        String mimeType = call.getString("mimeType", "application/zip");

        if (rawSessionId == null || rawFileName == null) {
            call.reject("Missing sessionId or fileName");
            return;
        }

        try {
            File sessionDir = getSessionDir(rawSessionId);
            File src = resolveSafeFile(sessionDir, rawFileName);
            if (!src.exists()) {
                call.reject("Staged file not found");
                return;
            }

            String displayName = src.getName();
            String savedPath;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, displayName);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_SUBDIR);
                values.put(MediaStore.Downloads.IS_PENDING, 1);

                Uri itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (itemUri == null) {
                    throw new IOException("MediaStore returned null URI");
                }
                try (InputStream in = new FileInputStream(src);
                     OutputStream out = resolver.openOutputStream(itemUri)) {
                    if (out == null) throw new IOException("Cannot open output stream");
                    copyStream(in, out);
                }
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                resolver.update(itemUri, values, null, null);
                savedPath = "Download/" + DOWNLOAD_SUBDIR + "/" + displayName;
            } else {
                File downloadsRoot = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                File appDir = new File(downloadsRoot, DOWNLOAD_SUBDIR);
                if (!appDir.exists() && !appDir.mkdirs()) {
                    throw new IOException("Cannot create download folder");
                }
                File dest = new File(appDir, displayName);
                try (InputStream in = new FileInputStream(src);
                     OutputStream out = new FileOutputStream(dest)) {
                    copyStream(in, out);
                }
                savedPath = dest.getAbsolutePath();
            }

            JSObject ret = new JSObject();
            ret.put("savedPath", savedPath);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Save to Downloads failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void cleanupStaging(PluginCall call) {
        String rawSessionId = call.getString("sessionId");
        if (rawSessionId != null) {
            try {
                deleteRecursive(getSessionDir(rawSessionId));
            } catch (Exception ignored) {
            }
        }
        call.resolve();
    }

    private boolean checkPackageInstalled(String pkg) {
        try {
            PackageManager pm = getContext().getPackageManager();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0));
            } else {
                pm.getPackageInfo(pkg, 0);
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private File getSessionDir(String rawSessionId) throws IOException {
        String safeSession = rawSessionId.replaceAll("[^a-zA-Z0-9_-]", "_");
        File root = new File(getContext().getCacheDir(), STAGING_ROOT);
        File sessionDir = new File(root, safeSession);
        String rootCanonical = root.getCanonicalPath();
        String sessionCanonical = sessionDir.getCanonicalPath();
        if (!sessionCanonical.startsWith(rootCanonical + File.separator)) {
            throw new SecurityException("Invalid session path");
        }
        return sessionDir;
    }

    private File resolveSafeFile(File sessionDir, String rawFileName) throws IOException {
        String safeName = new File(rawFileName).getName()
            .replaceAll("[\\\\/:*?\"<>|\\x00-\\x1F]", "_")
            .trim();
        if (safeName.isEmpty() || ".".equals(safeName) || "..".equals(safeName)) {
            safeName = "file.bin";
        }
        File target = new File(sessionDir, safeName);
        String dirCanonical = sessionDir.getCanonicalPath();
        String fileCanonical = target.getCanonicalPath();
        if (!fileCanonical.startsWith(dirCanonical + File.separator)) {
            throw new SecurityException("Invalid file path");
        }
        return target;
    }

    private void pruneOldStagingDirs() {
        File root = new File(getContext().getCacheDir(), STAGING_ROOT);
        File[] children = root.listFiles();
        if (children == null) return;
        long cutoff = System.currentTimeMillis() - STAGING_TTL_MS;
        for (File child : children) {
            if (child.lastModified() < cutoff) {
                deleteRecursive(child);
            }
        }
    }

    private void deleteRecursive(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteRecursive(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    private static void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[16384];
        int len;
        while ((len = in.read(buf)) != -1) {
            out.write(buf, 0, len);
        }
        out.flush();
    }
}
