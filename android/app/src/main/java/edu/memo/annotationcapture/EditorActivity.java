package edu.memo.annotationcapture;

import android.app.*;
import android.app.StatusBarManager;
import android.content.*;
import android.content.pm.ApplicationInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

public class EditorActivity extends ComponentActivity {
    static final String ORIGIN = "https://appassets.androidplatform.net";
    private WebView web;
    private File frame;
    private String mode;
    private CaptureFiles files;
    private Gateway gateway;
    private AcademySession academy;
    private final ExecutorService tasks = Executors.newFixedThreadPool(3);
    private boolean editor;
    boolean home() { return false; }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        files = new CaptureFiles(this);
        gateway = new Gateway(getApplicationContext());
        mode = getIntent().getStringExtra("mode");
        editor = !home();
        if (editor) {
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                @Override public void handleOnBackPressed() { back(); }
            });
        }
        if (home()) { showWeb("home.html"); return; }
        if ("academy".equals(mode)) { openAcademy(); return; }
        try {
            frame = files.frame(getIntent().getStringExtra("frame"));
            if (!frame.isFile()) throw new IOException("此次截图已失效，请重新截图");
            showWeb("capture.html?mode=" + ("region".equals(mode) ? "region" : "full"));
        } catch (Exception error) { failure(error.getMessage()); }
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus || !editor) return;
        WindowInsetsController bars = getWindow().getInsetsController();
        if (bars != null) {
            bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            bars.hide(WindowInsets.Type.systemBars());
        }
    }

    private void openAcademy() {
        TextView wait = new TextView(this);
        wait.setGravity(Gravity.CENTER); wait.setText("正在连接刚刚选定的 Math Academy 原题…");
        setContentView(wait);
        tasks.execute(() -> {
            try {
                academy = new AcademySession(this);
                frame = academy.bind(files);
                runOnUiThread(() -> { if (!isDestroyed() && !isFinishing()) showWeb("capture.html?mode=full"); });
            } catch (Exception error) { runOnUiThread(() -> failure(error.getMessage())); }
        });
    }
    private void failure(String message) {
        if (isDestroyed() || isFinishing()) return;
        new AlertDialog.Builder(this).setTitle("无法开始批注").setMessage(message)
            .setPositiveButton("返回", (d,w) -> finish()).setOnCancelListener(d -> finish()).show();
    }
    private void showWeb(String page) {
        web = new WebView(this);
        if (home()) {
            web.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setTextZoom(100);
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/",new WebViewAssetLoader.AssetsPathHandler(this)).build();
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return request.isForMainFrame() || !"https".equals(uri.getScheme())
                    || !"appassets.androidplatform.net".equals(uri.getEncodedAuthority())
                    || !"/mathjax/index.html".equals(uri.getPath());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"https".equals(uri.getScheme()) || !"appassets.androidplatform.net".equals(uri.getEncodedAuthority()) || !"GET".equals(request.getMethod())) return denied();
                if ("/frame.png".equals(uri.getPath())) {
                    try { if (frame != null) return new WebResourceResponse("image/png",null,200,"OK",Map.of("Cache-Control","no-store"),new FileInputStream(frame)); }
                    catch (IOException ignored) { }
                    return denied();
                }
                WebResourceResponse resource = loader.shouldInterceptRequest(uri);
                if (resource == null) return denied();
                if (uri.getPath().endsWith(".mjs")) resource.setMimeType("application/javascript");
                if (uri.getPath().endsWith(".html") && !uri.getPath().equals("/mathjax/index.html")) {
                    resource.setResponseHeaders(Map.of("Content-Security-Policy",
                        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"));
                }
                return resource;
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidCapture");
        web.loadUrl(ORIGIN + "/" + page);
    }
    private WebResourceResponse denied() {
        return new WebResourceResponse("text/plain","UTF-8",404,"Not Found",Map.of(),new ByteArrayInputStream(new byte[0]));
    }
    private void back() {
        if (!editor || web == null) { finish(); return; }
        new AlertDialog.Builder(this).setMessage("退出前保存这次批注？")
            .setPositiveButton("归档并退出", (d,w) -> web.evaluateJavascript("dispatchEvent(new Event('ac-android-finish'))", null))
            .setNeutralButton("继续批注", null).setNegativeButton("放弃本次", (d,w) -> finish()).show();
    }

    public final class Bridge {
        @JavascriptInterface public String loadSession() {
            try { return gateway.load(); } catch (Exception e) { throw new IllegalStateException("无法读取本机登录状态"); }
        }
        @JavascriptInterface public void saveSession(String value) {
            try { gateway.save(value); } catch (Exception e) { throw new IllegalStateException("无法保存本机登录状态"); }
        }
        @JavascriptInterface public void call(String id, String method, String arguments) {
            if (isDestroyed() || isFinishing()) return;
            try { CaptureFiles.id(id); } catch (RuntimeException e) { return; }
            tasks.execute(() -> {
                try { reply(id,true,dispatch(method,new JSONArray(arguments))); }
                catch (Exception e) { String note = e.getMessage(); reply(id,false,note == null ? "操作未完成" : note); }
            });
        }
    }
    private void reply(String id, boolean ok, Object value) {
        runOnUiThread(() -> {
            if (web == null || isFinishing() || isDestroyed()) return;
            JSONArray args = new JSONArray().put(id).put(ok).put(value == null ? JSONObject.NULL : value);
            web.evaluateJavascript("window.captureReply(..." + args + ")", null);
        });
    }
    private Object dispatch(String method, JSONArray args) throws Exception {
        switch (method) {
            case "request": return gateway.request(args.getString(0),args.getString(1),args.isNull(2) ? null : args.getString(2),
                    args.isNull(3) ? null : args.getString(3));
            case "cancelRequest": gateway.cancel(args.getString(0)); return null;
            case "archive": return files.archive(args.getJSONObject(0));
            case "academyBinding": return academy == null ? new JSONObject().put("reason","在原题中点扩展的「选择此题」，然后打开「原题批注」图块") : academy.binding();
            case "academyFill":
                if (academy == null) throw new IOException("当前截图没有绑定原题");
                return academy.fill(args.getString(0),args.getJSONArray(1));
            case "formulaResult":
                files.result(args.getString(0),args.getString(1),args.getJSONObject(2));
                String text = args.getJSONObject(2).getString("latex");
                runOnUiThread(() -> { if (hasWindowFocus()) copyText(text); });
                return null;
            case "clipboardText": runOnUiThread(() -> copyText(args.optString(0))); return null;
            case "clipboardImage":
                File directory = new File(getCacheDir(),"clipboard");
                Files.createDirectories(directory.toPath());
                File image = new File(directory,UUID.randomUUID() + ".png");
                Files.write(image.toPath(),CaptureFiles.png(args.getString(0)));
                Uri uri = shareUri(image);
                runOnUiThread(() -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newUri(getContentResolver(),"批注",uri)));
                return null;
            case "close": runOnUiThread(this::finish); return null;
            case "error": runOnUiThread(() -> failure(args.optString(0))); return null;
            default: if (!home()) throw new IOException("请从批注工具首页操作");
        }
        switch (method) {
            case "tile": runOnUiThread(() -> tile(args.optString(0))); return null;
            case "pair": runOnUiThread(() -> AcademySession.showPairing(this)); return null;
            case "academy": runOnUiThread(() -> startActivity(new Intent(this,EditorActivity.class).putExtra("mode","academy"))); return null;
            case "archives": {
                List<File> records = files.records();
                runOnUiThread(() -> showArchive(records)); return null;
            }
            case "blank": {
                RectSize size = uiSize();
                Bitmap blank = Bitmap.createBitmap(size.w,size.h,Bitmap.Config.ARGB_8888);
                blank.eraseColor(Color.WHITE);
                File png = files.storeFrame(blank); runOnUiThread(() -> launch(png)); return null;
            }
            case "import": runOnUiThread(() -> startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType("image/*"),7)); return null;
            default: throw new IOException("未知操作");
        }
    }
    private static class RectSize { final int w,h; RectSize(int w,int h){this.w=w;this.h=h;} }
    private RectSize uiSize() {
        android.graphics.Rect r = getWindowManager().getMaximumWindowMetrics().getBounds();
        return new RectSize(r.width(),r.height());
    }
    private void copyText(String value) { getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("批注",value)); }
    private Uri shareUri(File file) { return FileProvider.getUriForFile(this,getPackageName()+".shared",file); }
    private void showArchive(List<File> records) {
        if (records.isEmpty()) { Toast.makeText(this,"还没有已归档的批注",Toast.LENGTH_LONG).show(); return; }
        String[] names = records.stream().map(f -> android.text.format.DateFormat.format("yyyy-MM-dd HH:mm:ss",f.lastModified()).toString()).toArray(String[]::new);
        new AlertDialog.Builder(this).setTitle("批注归档").setItems(names, (dialog,i) -> {
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(shareUri(records.get(i)),"image/png").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(view,"打开已归档的批注"));
        }).show();
    }
    private void tile(String mode) {
        if (Build.VERSION.SDK_INT < 33) { Toast.makeText(this,"请下拉快捷设置，点编辑并添加批注图块",Toast.LENGTH_LONG).show(); return; }
        boolean region = "region".equals(mode), original = "academy".equals(mode);
        getSystemService(StatusBarManager.class).requestAddTileService(
            new ComponentName(this, original ? AcademyTile.class : region ? RegionTile.class : FullTile.class),
            original ? "原题批注" : region ? "区域批注" : "全屏批注",Icon.createWithResource(this,R.drawable.tile),
            getMainExecutor(), result -> {});
    }
    private void launch(File png) {
        startActivity(new Intent(this,EditorActivity.class).putExtra("frame",png.getName()).putExtra("mode","full"));
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (request == 7 && result == RESULT_OK && data != null && data.getData() != null) {
            tasks.execute(() -> {
                try { File png = files.importFrame(getContentResolver(),data.getData()); runOnUiThread(() -> launch(png)); }
                catch (Exception e) { runOnUiThread(() -> Toast.makeText(this,"无法读取所选图片",Toast.LENGTH_LONG).show()); }
            });
        }
    }
    @Override protected void onDestroy() {
        if (academy != null) academy.close();
        gateway.close();
        tasks.shutdownNow();
        if (web != null) { web.removeJavascriptInterface("AndroidCapture"); web.destroy(); web = null; }
        if (isFinishing() && frame != null) frame.delete();
        super.onDestroy();
    }
}
