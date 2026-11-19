package app.fuel.diary;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

public final class FuelActivity extends Activity {
    private static final String HOST = "resalecommunity.store";
    private static final String ORIGIN = "https://" + HOST;
    private static final String ROOT = "/fuel-private/";
    private static final String SHELL = ROOT + "app-shell/";
    private static final int PICK_CLARITY_FILE = 10;
    private static final int PAPER = Color.rgb(244, 246, 239);
    private static final Set<String> DEXCOM = new HashSet<>(Arrays.asList(
            "api.dexcom.com", "api.dexcom.eu", "api.dexcom.jp", "sandbox-api.dexcom.com",
            "uam1.dexcom.com", "uam2.dexcom.com", "uam.dexcom.com"));
    private static final Pattern BUNDLED = Pattern.compile("assets/[a-zA-Z0-9_-]+\\.(css|js)|icons/fuel-(192|512)\\.png");
    private static final Map<String, String> ASSET_HEADERS = new HashMap<>();
    static {
        ASSET_HEADERS.put("Cache-Control", "no-store");
        ASSET_HEADERS.put("X-Content-Type-Options", "nosniff");
        ASSET_HEADERS.put("Content-Security-Policy",
                "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; "
                + "form-action 'self' https://sandbox-api.dexcom.com https://api.dexcom.com https://api.dexcom.eu https://api.dexcom.jp; "
                + "base-uri 'none'");
    }

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private Uri capturedPhoto;
    private WebMessagePort sharePort;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(PAPER);
        web = new WebView(this);
        web.setBackgroundColor(PAPER);
        frame.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(frame);
        applyInsets(frame);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new FuelClient());
        web.setWebChromeClient(new FuelChrome());
        web.setDownloadListener((url, userAgent, disposition, mime, length) -> download(Uri.parse(url), userAgent));
        web.loadUrl(ORIGIN + SHELL);
    }

    private void applyInsets(FrameLayout frame) {
        if (Build.VERSION.SDK_INT < 30) return;
        getWindow().setDecorFitsSystemWindows(false);
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) {
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controller.setSystemBarsAppearance(light, light);
        }
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets system = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
            view.setPadding(system.left, system.top, system.right, Math.max(system.bottom, keyboard));
            return insets;
        });
        frame.requestApplyInsets();
    }

    private static boolean secure(Uri uri) {
        return "https".equals(uri.getScheme()) && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private static boolean fuel(Uri uri) {
        return secure(uri) && HOST.equals(uri.getHost()) && uri.getEncodedPath() != null
                && uri.getEncodedPath().startsWith(ROOT);
    }

    private WebResourceResponse bundle(String path) {
        String extension = path.substring(path.lastIndexOf('.') + 1);
        String mime = switch (extension) {
            case "js" -> "text/javascript";
            case "css" -> "text/css";
            case "png" -> "image/png";
            default -> "text/html";
        };
        try {
            InputStream data = getAssets().open(path);
            return new WebResourceResponse(mime, extension.equals("png") ? null : "UTF-8", 200, "OK", ASSET_HEADERS, data);
        } catch (IOException missing) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", ASSET_HEADERS, null);
        }
    }

    private final class FuelClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!fuel(uri) || !"GET".equals(request.getMethod())) return null;
            if (SHELL.equals(uri.getEncodedPath())) return bundle("index.html");
            String assetPath = uri.getEncodedPath().substring(ROOT.length());
            return BUNDLED.matcher(assetPath).matches() ? bundle(assetPath) : null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!request.isForMainFrame()) return false;
            if (fuel(uri) || (secure(uri) && DEXCOM.contains(uri.getHost()))) return false;
            if (secure(uri) && request.hasGesture()) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                catch (ActivityNotFoundException ignored) { }
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            closeSharePort();
            Uri uri = Uri.parse(url);
            if (!fuel(uri) || !ROOT.equals(uri.getEncodedPath())) return;
            view.stopLoading();
            if (uri.getEncodedQuery() == null) view.loadUrl(ORIGIN + SHELL);
            else view.loadUrl(ORIGIN + SHELL + "?" + uri.getEncodedQuery());
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            CookieManager.getInstance().flush();
            if (shell(Uri.parse(url)) && shell(Uri.parse(view.getUrl() == null ? "" : view.getUrl()))) connectSharePort();
        }
    }

    private static boolean shell(Uri uri) {
        return fuel(uri) && SHELL.equals(uri.getEncodedPath());
    }

    private void closeSharePort() {
        if (sharePort == null) return;
        sharePort.close();
        sharePort = null;
    }

    private void connectSharePort() {
        closeSharePort();
        WebMessagePort[] ports = web.createWebMessageChannel();
        sharePort = ports[0];
        sharePort.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort port, WebMessage message) {
                String current = web.getUrl();
                if (port == sharePort && current != null && shell(Uri.parse(current))) shareMeal(message.getData());
            }
        });
        web.postWebMessage(new WebMessage("fuel-meal-share", new WebMessagePort[] { ports[1] }), Uri.parse(ORIGIN));
    }

    private void shareMeal(String payload) {
        if (payload == null || payload.length() > 741_000) return;
        try {
            JSONObject data = new JSONObject(payload);
            String prompt = data.getString("prompt");
            String photo = data.getString("photo");
            String prefix = "data:image/jpeg;base64,";
            if (prompt.trim().isEmpty() || prompt.length() > 2500 || !photo.startsWith(prefix)) return;
            byte[] bytes = Base64.decode(photo.substring(prefix.length()), Base64.DEFAULT);
            if (bytes.length < 3 || bytes.length > 550_000
                    || bytes[0] != (byte) 0xff || bytes[1] != (byte) 0xd8 || bytes[2] != (byte) 0xff) return;
            Uri image = MealPhotoProvider.allocate(this);
            try (OutputStream output = getContentResolver().openOutputStream(image, "w")) {
                if (output == null) throw new IOException("Image cache is unavailable");
                output.write(bytes);
            }
            Intent share = new Intent(Intent.ACTION_SEND).setType("image/jpeg")
                    .putExtra(Intent.EXTRA_TEXT, prompt)
                    .putExtra(Intent.EXTRA_STREAM, image)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            share.setClipData(ClipData.newRawUri("Meal photo", image));
            startActivity(Intent.createChooser(share, null));
        } catch (IOException | JSONException | RuntimeException unavailable) {
            Toast.makeText(this, R.string.share_unavailable, Toast.LENGTH_SHORT).show();
        }
    }

    private final class FuelChrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (!fuel(Uri.parse(view.getUrl() == null ? "" : view.getUrl()))) return false;
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            boolean wantImage = Arrays.stream(params.getAcceptTypes()).anyMatch(type -> type.startsWith("image/"));
            if (wantImage && params.isCaptureEnabled()) {
                try {
                    capturedPhoto = MealPhotoProvider.allocate(FuelActivity.this);
                    Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    camera.putExtra(MediaStore.EXTRA_OUTPUT, capturedPhoto);
                    camera.setClipData(ClipData.newRawUri("Meal photo", capturedPhoto));
                    camera.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    startActivityForResult(camera, PICK_CLARITY_FILE);
                    return true;
                } catch (ActivityNotFoundException | IOException unavailable) {
                    capturedPhoto = null;
                }
            }
            try {
                Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                picker.setType(wantImage ? "image/*" : "*/*");
                picker.addCategory(Intent.CATEGORY_OPENABLE);
                startActivityForResult(picker, PICK_CLARITY_FILE);
                return true;
            } catch (ActivityNotFoundException unavailable) {
                fileCallback = null;
                callback.onReceiveValue(null);
                return true;
            }
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_CLARITY_FILE || fileCallback == null) return;
        Uri uri = result == RESULT_OK ? (capturedPhoto != null ? capturedPhoto : data == null ? null : data.getData()) : null;
        capturedPhoto = null;
        fileCallback.onReceiveValue(uri != null && "content".equals(uri.getScheme()) ? new Uri[] { uri } : null);
        fileCallback = null;
    }

    private void download(Uri uri, String userAgent) {
        if (!fuel(uri) || !(ROOT + "api/export").equals(uri.getEncodedPath())) return;
        String format = uri.getQueryParameter("format");
        if (!"csv".equals(format) && !"json".equals(format)) return;
        String session = CookieManager.getInstance().getCookie(uri.toString());
        if (session == null || session.trim().isEmpty()) return;
        String stamp = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss", Locale.ROOT));
        String title = "Fuel-" + stamp + "." + format;
        DownloadManager.Request request = new DownloadManager.Request(uri)
                .addRequestHeader("Cookie", session)
                .addRequestHeader("User-Agent", userAgent)
                .setTitle(title)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, title);
        try {
            getSystemService(DownloadManager.class).enqueue(request);
            Toast.makeText(this, title, Toast.LENGTH_SHORT).show();
        } catch (RuntimeException unavailable) {
            Toast.makeText(this, R.string.export_unavailable, Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    public void onBackPressed() {
        Uri uri = Uri.parse(web.getUrl() == null ? "" : web.getUrl());
        if (!fuel(uri) || !SHELL.equals(uri.getEncodedPath())) {
            if (web.canGoBack()) web.goBack(); else super.onBackPressed();
            return;
        }
        web.evaluateJavascript("(() => {const sheet = document.querySelector('dialog[open]'); "
                + "if (!sheet) return false; sheet.close(); return true;})()", handled -> {
            if ("true".equals(handled)) return;
            if (uri.getFragment() != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
        });
    }

    @Override
    protected void onDestroy() {
        closeSharePort();
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
