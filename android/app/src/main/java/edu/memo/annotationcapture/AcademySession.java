package edu.memo.annotationcapture;

import android.app.*;
import android.content.*;
import android.os.PersistableBundle;
import java.net.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.java_websocket.WebSocket;
import org.java_websocket.drafts.Draft_6455;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.WebSocketServer;
import org.json.*;

/** A one-question, loopback-only channel opened by the Android user. */
final class AcademySession extends WebSocketServer {
    private final String key;
    private final Map<WebSocket,String> nonces = new ConcurrentHashMap<>();
    private final CompletableFuture<JSONObject> capture = new CompletableFuture<>();
    private final Map<String,CompletableFuture<JSONObject>> fills = new ConcurrentHashMap<>();
    private volatile WebSocket peer;
    private volatile JSONObject target;
    private volatile boolean closed;

    AcademySession(Context context) throws IOException {
        super(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 43781), 1,
            List.of(new Draft_6455(List.of(), 24 * 1024 * 1024)));
        key = context.getSharedPreferences("academy",0).getString("pair", "");
        if (key.isEmpty()) throw new IOException("请先在批注工具首页配对浏览器");
        setReuseAddr(true);
        setConnectionLostTimeout(20);
    }
    static synchronized void showPairing(Activity activity) {
        var prefs = activity.getSharedPreferences("academy",0);
        String existing = prefs.getString("pair", "");
        if (existing.isEmpty()) {
            byte[] random = new byte[24];
            new SecureRandom().nextBytes(random);
            existing = android.util.Base64.encodeToString(random,android.util.Base64.URL_SAFE|android.util.Base64.NO_WRAP|android.util.Base64.NO_PADDING);
            if (!prefs.edit().putString("pair", existing).commit()) return;
        }
        final String secret = existing;
        new AlertDialog.Builder(activity).setTitle("配对 Math Academy 扩展")
            .setMessage("在这台手机的扩展中粘贴配对码。每次先在原题选择「选择此题」，然后打开「原题批注」图块。")
            .setPositiveButton("复制配对码",(d,w) -> {
                ClipData clip = ClipData.newPlainText("Math Academy 配对码",secret);
                PersistableBundle privacy = new PersistableBundle();
                privacy.putBoolean("android.content.extra.IS_SENSITIVE",true);
                clip.getDescription().setExtras(privacy);
                activity.getSystemService(ClipboardManager.class).setPrimaryClip(clip);
            }).setNegativeButton("关闭",null).show();
    }
    File bind(CaptureFiles files) throws Exception {
        start();
        JSONObject data;
        try { data = capture.get(35,TimeUnit.SECONDS); }
        catch (TimeoutException e) { throw new IOException("未收到已选原题，请在浏览器扩展中选择本题后重试"); }
        String token = CaptureFiles.id(data.getString("token"));
        JSONObject context = data.getJSONObject("context");
        JSONArray fields = context.getJSONArray("fields");
        if (context.getString("question").length()>16000 || fields.length()<1 || fields.length()>64) throw new IOException("题目格式无效");
        File frame = files.frame(UUID.randomUUID()+".png");
        Files.write(frame.toPath(),CaptureFiles.png(data.getString("png")));
        target = new JSONObject().put("token",token).put("context",context).put("fieldBoxes",data.optJSONArray("fieldBoxes"));
        return frame;
    }
    JSONObject binding() throws Exception {
        if (target == null || peer == null || !peer.isOpen()) return new JSONObject().put("reason","与原题的连接已断开，请从题目重新开始");
        return target;
    }
    synchronized int fill(String token, JSONArray answers) throws Exception {
        if (!token.equals(binding().optString("token"))) throw new IOException("原题已变化");
        String id = UUID.randomUUID().toString();
        CompletableFuture<JSONObject> future = new CompletableFuture<>();
        fills.put(id,future);
        try {
            peer.send(new JSONObject().put("kind","fill").put("id",id).put("token",token).put("answers",answers).toString());
            JSONObject response = future.get(12,TimeUnit.SECONDS);
            if (response.has("error")) throw new IOException(response.getString("error"));
            JSONObject receipt = response.getJSONObject("result");
            JSONArray readback = receipt.getJSONArray("readback");
            if (answers.length() == 0 || receipt.getInt("filled") != answers.length() || readback.length() != answers.length())
                throw new IOException("网页没有确认全部答案，请返回原题核对");
            Set<String> ids = new HashSet<>();
            for (int i=0;i<answers.length();i++) ids.add(answers.getJSONObject(i).getString("id"));
            for (int i=0;i<readback.length();i++) {
                JSONObject field = readback.getJSONObject(i);
                if (!ids.remove(field.getString("id")) || field.getString("value").isEmpty()) throw new IOException("网页回读的空位不匹配");
            }
            if (!ids.isEmpty()) throw new IOException("网页回读缺少空位");
            return readback.length();
        } catch (TimeoutException e) { throw new IOException("网页未回读，请返回原题核对后再试"); }
        finally { fills.remove(id); }
    }
    private String proof(String text) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.US_ASCII),"HmacSHA256"));
        return android.util.Base64.encodeToString(mac.doFinal(text.getBytes(StandardCharsets.UTF_8)),android.util.Base64.NO_WRAP);
    }
    @Override public void onOpen(WebSocket ws, ClientHandshake hs) {
        String origin = hs.getFieldValue("Origin");
        if (closed || !"/academy".equals(hs.getResourceDescriptor()) || peer != null || nonces.size() >= 4 ||
            !origin.matches("(?:chrome-extension://[a-p]{32}|moz-extension://[a-f0-9-]{36})")) { ws.close(1008); return; }
        nonces.put(ws,UUID.randomUUID().toString());
    }
    @Override public void onMessage(WebSocket ws,String text) {
        try {
            if (closed || (peer != ws && text.length()>1024)) { ws.close(1008); return; }
            JSONObject data = new JSONObject(text);
            String kind = data.getString("kind");
            if (peer != ws) {
                String server = nonces.get(ws);
                String client = CaptureFiles.id(data.getString("nonce"));
                if (server == null || peer != null) { ws.close(1008); return; }
                if ("hello".equals(kind)) {
                    ws.send(new JSONObject().put("kind","challenge").put("nonce",server)
                        .put("proof",proof("host/"+client+"/"+server)).toString());
                } else if ("pair".equals(kind) && MessageDigest.isEqual(proof("browser/"+client+"/"+server).getBytes(StandardCharsets.UTF_8),
                        data.getString("proof").getBytes(StandardCharsets.UTF_8))) {
                    peer = ws;
                    nonces.remove(ws);
                    ws.send("{\"kind\":\"bind\"}");
                } else ws.close(1008);
                return;
            }
            if ("bound".equals(kind) && !capture.isDone()) capture.complete(data);
            else if ("error".equals(kind) && !capture.isDone()) capture.completeExceptionally(new IOException(data.optString("error","原题不可用")));
            else if ("receipt".equals(kind)) {
                CompletableFuture<JSONObject> waiter = fills.get(data.getString("id"));
                if (waiter != null) waiter.complete(data);
            }
        } catch (Exception e) { ws.close(1008); }
    }
    @Override public void onClose(WebSocket ws,int code,String reason,boolean remote) {
        nonces.remove(ws);
        if (peer == ws) {
            peer = null;
            IOException lost = new IOException("浏览器已断开，请返回原题核对");
            capture.completeExceptionally(lost);
            fills.values().forEach(f -> f.completeExceptionally(lost));
        }
    }
    @Override public void onError(WebSocket ws,Exception e) {
        if (ws == null) capture.completeExceptionally(new IOException("无法打开本机浏览器连接"));
    }
    @Override public void onStart() {}
    void close() {
        closed = true;
        new Thread(() -> { try { stop(750); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } },"close-academy").start();
    }
}
