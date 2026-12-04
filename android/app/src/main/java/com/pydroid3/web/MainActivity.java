package com.pydroid3.web;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Point;
import android.graphics.Rect;
import android.graphics.drawable.ColorDrawable;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.View;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private WindowInsetsCompat latestInsets;
    private int lastPadLeft = -1;
    private int lastPadTop = -1;
    private int lastPadRight = -1;
    private int lastPadBottom = -1;
    private ActivityResultLauncher<Intent> openEditableFileLauncher;

    private int[] getScreenSizePx() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Rect bounds = getWindowManager().getCurrentWindowMetrics().getBounds();
                return new int[]{bounds.width(), bounds.height()};
            } else {
                Point size = new Point();
                getWindowManager().getDefaultDisplay().getRealSize(size);
                return new int[]{size.x, size.y};
            }
        } catch (Exception e) {
            return new int[]{0, 0};
        }
    }

    private void applySmartInsets(View targetView, WindowInsetsCompat windowInsets) {
        if (targetView == null || windowInsets == null) return;
        latestInsets = windowInsets;

        Insets sysBars = windowInsets.getInsets(
            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
        );
        Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());

        int[] screen = getScreenSizePx();
        int screenW = screen[0];
        int screenH = screen[1];

        int[] loc = new int[2];
        targetView.getLocationOnScreen(loc);
        int targetW = targetView.getWidth();
        int targetH = targetView.getHeight();

        // Detect how much space DecorView/adjustResize has ALREADY subtracted from screen bounds
        int alreadyTop = Math.max(0, loc[1]);
        int alreadyLeft = Math.max(0, loc[0]);
        int alreadyBottom = (targetH > 0 && screenH > 0)
            ? Math.max(0, screenH - (loc[1] + targetH))
            : 0;
        int alreadyRight = (targetW > 0 && screenW > 0)
            ? Math.max(0, screenW - (loc[0] + targetW))
            : 0;

        int desiredBottom = Math.max(sysBars.bottom, ime.bottom);

        int padLeft = Math.max(0, sysBars.left - alreadyLeft);
        int padTop = Math.max(0, sysBars.top - alreadyTop);
        int padRight = Math.max(0, sysBars.right - alreadyRight);
        int padBottom = Math.max(0, desiredBottom - alreadyBottom);

        if (padLeft != lastPadLeft || padTop != lastPadTop || padRight != lastPadRight || padBottom != lastPadBottom) {
            lastPadLeft = padLeft;
            lastPadTop = padTop;
            lastPadRight = padRight;
            lastPadBottom = padBottom;
            targetView.setPadding(padLeft, padTop, padRight, padBottom);
        }
    }

    public class AndroidFileBridge {
        private final Context context;

        public AndroidFileBridge(Context context) {
            this.context = context;
        }

        @JavascriptInterface
        public boolean saveFile(String fileName, String content) {
            try {
                if (fileName == null || fileName.trim().isEmpty()) {
                    fileName = "untitled.py";
                }
                if (!fileName.endsWith(".py")) {
                    fileName += ".py";
                }

                boolean saved = false;

                // 1. Try MediaStore Downloads on Android 10+ (Q+)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);

                        Uri uri = context.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (uri != null) {
                            try (OutputStream os = context.getContentResolver().openOutputStream(uri)) {
                                if (os != null) {
                                    os.write(content.getBytes(StandardCharsets.UTF_8));
                                    os.flush();
                                    saved = true;
                                }
                            }
                        }
                    } catch (Exception e) {
                        saved = false;
                    }
                }

                // 2. Fallback to standard public Downloads folder
                if (!saved) {
                    File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                    if (!downloadsDir.exists()) {
                        downloadsDir.mkdirs();
                    }
                    File targetFile = new File(downloadsDir, fileName);
                    try (FileOutputStream fos = new FileOutputStream(targetFile)) {
                        fos.write(content.getBytes(StandardCharsets.UTF_8));
                        fos.flush();
                        saved = true;
                        MediaScannerConnection.scanFile(context, new String[]{targetFile.getAbsolutePath()}, null, null);
                    }
                }

                if (saved) {
                    final String finalName = fileName;
                    runOnUiThread(() -> Toast.makeText(context, "✓ Đã lưu " + finalName + " vào thư mục Download của điện thoại!", Toast.LENGTH_LONG).show());
                    return true;
                }
            } catch (Exception e) {
                final String errorMsg = e.getMessage();
                runOnUiThread(() -> Toast.makeText(context, "Lỗi khi lưu file: " + errorMsg, Toast.LENGTH_SHORT).show());
            }
            return false;
        }

        @JavascriptInterface
        public boolean shareFile(String fileName, String content) {
            try {
                if (fileName == null || fileName.trim().isEmpty()) {
                    fileName = "untitled.py";
                }
                if (!fileName.endsWith(".py")) {
                    fileName += ".py";
                }
                File cacheDir = new File(context.getCacheDir(), "shared_files");
                if (!cacheDir.exists()) {
                    cacheDir.mkdirs();
                }
                File file = new File(cacheDir, fileName);
                try (FileOutputStream fos = new FileOutputStream(file)) {
                    fos.write(content.getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                }

                Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.setType("text/plain");
                shareIntent.putExtra(Intent.EXTRA_STREAM, uri);
                shareIntent.putExtra(Intent.EXTRA_SUBJECT, fileName);
                shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                Intent chooser = Intent.createChooser(shareIntent, "Lưu hoặc chia sẻ " + fileName);
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(chooser);
                return true;
            } catch (Exception e) {
                final String errorMsg = e.getMessage();
                runOnUiThread(() -> Toast.makeText(context, "Lỗi khi chia sẻ: " + errorMsg, Toast.LENGTH_SHORT).show());
                return false;
            }
        }

        @JavascriptInterface
        public boolean openExternalBrowser(String url) {
            try {
                if (url == null || url.trim().isEmpty()) return false;
                final String cleanUrl = url.trim();
                runOnUiThread(() -> {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(cleanUrl));
                        intent.addCategory(Intent.CATEGORY_BROWSABLE);
                        MainActivity.this.startActivity(intent);
                    } catch (Exception ex) {
                        try {
                            Intent fallbackIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(cleanUrl));
                            fallbackIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            context.startActivity(fallbackIntent);
                        } catch (Exception ignored) {
                            Toast.makeText(context, "Không thể mở trình duyệt: " + ex.getMessage(), Toast.LENGTH_SHORT).show();
                        }
                    }
                });
                return true;
            } catch (Exception e) {
                final String errorMsg = e.getMessage();
                runOnUiThread(() -> Toast.makeText(context, "Không thể mở trình duyệt: " + errorMsg, Toast.LENGTH_SHORT).show());
                return false;
            }
        }

        @JavascriptInterface
        public boolean openEditableFile() {
            try {
                if (openEditableFileLauncher == null) return false;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"text/x-python", "text/plain", "application/octet-stream"});
                intent.addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                );
                runOnUiThread(() -> openEditableFileLauncher.launch(intent));
                return true;
            } catch (Exception e) {
                final String errorMsg = e.getMessage();
                runOnUiThread(() -> Toast.makeText(context, "Không thể mở trình chọn tệp: " + errorMsg, Toast.LENGTH_SHORT).show());
                return false;
            }
        }

        @JavascriptInterface
        public String overwriteUriFile(String uriString, String content) {
            JSONObject res = new JSONObject();
            try {
                if (uriString == null || uriString.trim().isEmpty()) {
                    res.put("ok", false);
                    res.put("error", "Không tìm thấy đường dẫn tệp gốc để ghi đè.");
                    return res.toString();
                }
                Uri uri = Uri.parse(uriString);
                byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
                boolean written = false;
                Exception lastErr = null;

                // 1. Preferred mode "wt" (write + truncate)
                try (OutputStream os = context.getContentResolver().openOutputStream(uri, "wt")) {
                    if (os != null) {
                        os.write(bytes);
                        os.flush();
                        written = true;
                    }
                } catch (Exception e) {
                    lastErr = e;
                }

                // 2. ParcelFileDescriptor "rw" with explicit channel truncate(0)
                if (!written) {
                    try (ParcelFileDescriptor pfd = context.getContentResolver().openFileDescriptor(uri, "rw")) {
                        if (pfd != null) {
                            try (FileOutputStream fos = new FileOutputStream(pfd.getFileDescriptor())) {
                                fos.getChannel().truncate(0);
                                fos.write(bytes);
                                fos.flush();
                                written = true;
                            }
                        }
                    } catch (Exception e) {
                        lastErr = e;
                    }
                }

                // 3. Fallback mode "w"
                if (!written) {
                    try (OutputStream os = context.getContentResolver().openOutputStream(uri, "w")) {
                        if (os != null) {
                            os.write(bytes);
                            os.flush();
                            written = true;
                        }
                    } catch (Exception e) {
                        lastErr = e;
                    }
                }

                if (!written) {
                    res.put("ok", false);
                    res.put("error", lastErr != null && lastErr.getMessage() != null
                        ? lastErr.getMessage()
                        : "Thiết bị từ chối quyền ghi đè trực tiếp lên tệp này.");
                    return res.toString();
                }

                res.put("ok", true);
                return res.toString();
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("error", e.getMessage() != null ? e.getMessage() : "Lỗi khi ghi đè tệp.");
                } catch (Exception ignored) {}
                return res.toString();
            }
        }

        @JavascriptInterface
        public boolean saveGoogleAuthSession(String sessionJson) {
            return saveGoogleAuthSessionInternal(sessionJson);
        }

        @JavascriptInterface
        public String loadGoogleAuthSession() {
            return loadGoogleAuthSessionInternal();
        }

        @JavascriptInterface
        public boolean clearGoogleAuthSession() {
            pendingAuthFragment = null;
            return clearGoogleAuthSessionInternal();
        }
    }

    private static final String AUTH_PREFS_NAME = "pydroid3_auth_secure";
    private static final String AUTH_PREFS_KEY = "google_session_enc_v1";
    private static final String KEYSTORE_ALIAS = "pydroid3_google_session_key";

    private SecretKey getOrCreateSessionSecretKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (keyStore.containsAlias(KEYSTORE_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(KEYSTORE_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    private synchronized boolean saveGoogleAuthSessionInternal(String sessionJson) {
        try {
            if (sessionJson == null || sessionJson.trim().isEmpty()) {
                return clearGoogleAuthSessionInternal();
            }
            SecretKey key = getOrCreateSessionSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(sessionJson.getBytes(StandardCharsets.UTF_8));
            JSONObject wrapper = new JSONObject();
            wrapper.put("iv", Base64.encodeToString(iv, Base64.NO_WRAP));
            wrapper.put("data", Base64.encodeToString(encrypted, Base64.NO_WRAP));

            SharedPreferences prefs = getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putString(AUTH_PREFS_KEY, wrapper.toString()).apply();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private synchronized String loadGoogleAuthSessionInternal() {
        try {
            SharedPreferences prefs = getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
            String raw = prefs.getString(AUTH_PREFS_KEY, null);
            if (raw == null || raw.trim().isEmpty()) {
                return "";
            }
            JSONObject wrapper = new JSONObject(raw);
            byte[] iv = Base64.decode(wrapper.getString("iv"), Base64.NO_WRAP);
            byte[] encrypted = Base64.decode(wrapper.getString("data"), Base64.NO_WRAP);
            SecretKey key = getOrCreateSessionSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            byte[] decrypted = cipher.doFinal(encrypted);
            return new String(decrypted, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    private synchronized boolean clearGoogleAuthSessionInternal() {
        try {
            SharedPreferences prefs = getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().remove(AUTH_PREFS_KEY).apply();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void persistAuthSessionFromFragment(String fragment) {
        try {
            if (fragment == null || fragment.trim().isEmpty()) return;
            String clean = fragment.startsWith("#") ? fragment.substring(1) : fragment;
            String accessToken = "";
            String uid = "apk_google_user";
            String name = "";
            String email = "";
            String photo = "";
            long now = System.currentTimeMillis();
            long expiresAt = now + (55L * 60L * 1000L);

            for (String pair : clean.split("&")) {
                int eq = pair.indexOf('=');
                if (eq <= 0) continue;
                String k = URLDecoder.decode(pair.substring(0, eq), "UTF-8");
                String v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                switch (k) {
                    case "access_token":
                        accessToken = v;
                        break;
                    case "uid":
                        if (!v.isEmpty()) uid = v;
                        break;
                    case "name":
                        name = v;
                        break;
                    case "email":
                        email = v;
                        break;
                    case "photo":
                        photo = v;
                        break;
                    case "expires_at":
                        try {
                            long parsed = Long.parseLong(v);
                            if (parsed > now) expiresAt = parsed;
                        } catch (Exception ignored) {}
                        break;
                }
            }

            if (accessToken.isEmpty()) return;
            String displayName = !name.isEmpty() ? name : (!email.isEmpty() ? email : "Tài khoản Google");

            JSONObject session = new JSONObject();
            session.put("accessToken", accessToken);
            session.put("uid", uid);
            session.put("displayName", displayName);
            session.put("email", email);
            session.put("photoURL", photo);
            session.put("savedAt", now);
            session.put("expiresAt", expiresAt);
            saveGoogleAuthSessionInternal(session.toString());
        } catch (Exception ignored) {}
    }

    private String getDisplayNameFromUri(Uri uri) {
        String name = null;
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    name = cursor.getString(idx);
                }
            }
        } catch (Exception ignored) {}
        if (name == null || name.trim().isEmpty()) {
            String segment = uri.getLastPathSegment();
            if (segment != null && !segment.trim().isEmpty()) {
                int slash = segment.lastIndexOf('/');
                name = slash >= 0 ? segment.substring(slash + 1) : segment;
            }
        }
        return (name == null || name.trim().isEmpty()) ? "untitled.py" : name.trim();
    }

    private void dispatchOpenedSafFile(Uri uri) {
        try {
            String fileName = getDisplayNameFromUri(uri);
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            try (InputStream is = getContentResolver().openInputStream(uri)) {
                if (is == null) {
                    runOnUiThread(() -> Toast.makeText(this, "Không thể đọc nội dung tệp đã chọn.", Toast.LENGTH_SHORT).show());
                    return;
                }
                byte[] chunk = new byte[8192];
                int read;
                while ((read = is.read(chunk)) != -1) {
                    buffer.write(chunk, 0, read);
                }
            }
            String content = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
            JSONObject payload = new JSONObject();
            payload.put("uri", uri.toString());
            payload.put("name", fileName);
            payload.put("content", content);

            final String js = "if (window.__handleApkOpenedFile) { window.__handleApkOpenedFile(" + payload.toString() + "); }";
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(js, null));
            }
        } catch (Exception e) {
            final String msg = e.getMessage();
            runOnUiThread(() -> Toast.makeText(this, "Lỗi đọc tệp: " + msg, Toast.LENGTH_SHORT).show());
        }
    }

    public void registerBridgeInterfaceForBridge(Bridge targetBridge) {
        try {
            if (targetBridge != null && targetBridge.getWebView() != null) {
                targetBridge.getWebView().addJavascriptInterface(new AndroidFileBridge(this), "AndroidFileBridge");

                // Also attach standard DownloadListener to catch any download requests
                targetBridge.getWebView().setDownloadListener(new DownloadListener() {
                    @Override
                    public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                        try {
                            Intent intent = new Intent(Intent.ACTION_VIEW);
                            intent.setData(Uri.parse(url));
                            startActivity(intent);
                        } catch (Exception ignored) {}
                    }
                });
            }
        } catch (Exception ignored) {}
    }

    private void registerBridgeInterface() {
        registerBridgeInterfaceForBridge(getBridge());
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PydroidBridgePlugin.class);
        super.onCreate(savedInstanceState);

        openEditableFileLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null && result.getData().getData() != null) {
                    Uri uri = result.getData().getData();
                    try {
                        int takeFlags = result.getData().getFlags()
                            & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                        if (takeFlags == 0) {
                            takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
                        }
                        getContentResolver().takePersistableUriPermission(uri, takeFlags);
                    } catch (Exception ignored) {}
                    dispatchOpenedSafFile(uri);
                }
            }
        );

        int bgDark = Color.parseColor("#13131c");
        getWindow().setBackgroundDrawable(new ColorDrawable(bgDark));
        getWindow().setStatusBarColor(bgDark);
        getWindow().setNavigationBarColor(bgDark);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        View decorView = getWindow().getDecorView();
        decorView.setBackgroundColor(bgDark);

        WindowInsetsControllerCompat insetsController = WindowCompat.getInsetsController(getWindow(), decorView);
        if (insetsController != null) {
            insetsController.setAppearanceLightStatusBars(false);
            insetsController.setAppearanceLightNavigationBars(false);
        }

        View contentView = findViewById(android.R.id.content);
        View insetTarget = contentView != null ? contentView : decorView;
        insetTarget.setBackgroundColor(bgDark);

        ViewCompat.setOnApplyWindowInsetsListener(insetTarget, (view, windowInsets) -> {
            applySmartInsets(view, windowInsets);
            return WindowInsetsCompat.CONSUMED;
        });

        // Re-check insets if adjustResize resizes insetTarget height after inset dispatch (prevents double padding)
        insetTarget.addOnLayoutChangeListener((v, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (latestInsets != null && (bottom - top != oldBottom - oldTop || right - left != oldRight - oldLeft)) {
                v.post(() -> applySmartInsets(v, latestInsets));
            }
        });

        ViewCompat.requestApplyInsets(insetTarget);

        registerBridgeInterface();

        // Delay slightly to ensure Capacitor WebView is fully initialized
        decorView.postDelayed(this::registerBridgeInterface, 500);
        decorView.postDelayed(this::registerBridgeInterface, 1500);
        handleDeepLinkIntent(getIntent());
    }

    private String pendingAuthFragment = null;

    private void dispatchPendingAuthFragment() {
        if (pendingAuthFragment == null) return;
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                final String fragmentToSend = pendingAuthFragment;
                final String js = "(function(){ if (window.__handleApkGoogleAuthCallback) { return window.__handleApkGoogleAuthCallback(" + JSONObject.quote(fragmentToSend) + ") || 'ok'; } return 'pending'; })();";
                getBridge().getWebView().post(() ->
                    getBridge().getWebView().evaluateJavascript(js, value -> {
                        if (value != null && !value.contains("pending")) {
                            pendingAuthFragment = null;
                        }
                    })
                );
            }
        } catch (Exception ignored) {}
    }

    private void handleDeepLinkIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return;
        Uri data = intent.getData();
        if ("com.pydroid3.web".equals(data.getScheme()) && "auth-callback".equals(data.getHost())) {
            String fragment = data.getEncodedFragment();
            if (fragment == null || fragment.isEmpty()) {
                fragment = data.getEncodedQuery();
            }
            if (fragment != null && !fragment.isEmpty()) {
                persistAuthSessionFromFragment(fragment);
                pendingAuthFragment = fragment;
                dispatchPendingAuthFragment();
                View decorView = getWindow().getDecorView();
                decorView.postDelayed(this::dispatchPendingAuthFragment, 600);
                decorView.postDelayed(this::dispatchPendingAuthFragment, 1500);
                decorView.postDelayed(this::dispatchPendingAuthFragment, 3000);
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLinkIntent(intent);
    }

    @Override
    public void onStart() {
        super.onStart();
        registerBridgeInterface();
        dispatchPendingAuthFragment();
    }

    @Override
    public void onResume() {
        super.onResume();
        registerBridgeInterface();
        dispatchPendingAuthFragment();
    }
}
