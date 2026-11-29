package edu.memo.annotationcapture;

import android.content.Context;
import android.security.keystore.*;
import android.util.Base64;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import java.net.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import org.json.*;

final class Gateway {
    private static final String ALIAS = "AnnotationCapture.session";
    private final Context context;
    private final Map<String,HttpsURLConnection> calls = new ConcurrentHashMap<>();
    Gateway(Context context) { this.context = context; }
    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    synchronized String load() throws Exception {
        String entry = context.getSharedPreferences("account",0).getString("session", null);
        if (entry == null) return "null";
        String[] parts = entry.split(":", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], 0)));
        return new String(cipher.doFinal(Base64.decode(parts[1], 0)), StandardCharsets.UTF_8);
    }
    synchronized void save(String value) throws Exception {
        var edit = context.getSharedPreferences("account",0).edit();
        if ("null".equals(value)) edit.remove("session");
        else {
            JSONObject session = new JSONObject(value);
            if (!session.getString("token").matches("[A-Za-z0-9_-]{32,256}") || value.length() > 4096) throw new IOException("登录数据无效");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            String iv = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP);
            String payload = Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
            edit.putString("session", iv + ":" + payload);
        }
        if (!edit.commit()) throw new IOException("未能保存登录状态");
    }
    JSONObject request(String id, String path, String body, String authorization) throws Exception {
        CaptureFiles.id(id);
        if (!Set.of("/login","/session","/recognize","/whitespace","/answer-fields").contains(path)) throw new IOException("识别接口无效");
        String endpoint;
        try (InputStream in = context.getAssets().open("gateway.json")) { endpoint = new JSONObject(read(in, 1024)).getString("url"); }
        HttpsURLConnection connection = (HttpsURLConnection) new URL(endpoint + path).openConnection();
        calls.put(id, connection);
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(12000);
            connection.setReadTimeout(85000);
            if (!path.equals("/login")) {
                String session = load();
                if ("null".equals(session)) throw new IOException("请先使用邀请码登录");
                String expected = "Bearer " + new JSONObject(session).getString("token");
                if (!expected.equals(authorization)) throw new IOException("登录状态已变化，请重新打开批注");
                connection.setRequestProperty("Authorization", expected);
            }
            if (body != null) {
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Content-Type","application/json");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = connection.getOutputStream()) { out.write(bytes); }
            }
            int status = connection.getResponseCode();
            String text = "";
            if (status >= 200 && status < 300) try (InputStream in = connection.getInputStream()) { text = read(in, 1024*1024); }
            if (authorization != null) {
                String session = load();
                if ("null".equals(session) || !authorization.equals("Bearer " + new JSONObject(session).getString("token")))
                    throw new IOException("登录状态已变化，请重新识别");
            }
            return new JSONObject().put("status",status).put("text",text);
        } finally { calls.remove(id); connection.disconnect(); }
    }
    static String read(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = in.read(buffer)) != -1) {
            if (out.size() + count > max) throw new IOException("响应超过大小限制");
            out.write(buffer,0,count);
        }
        return out.toString("UTF-8");
    }
    void cancel(String id) { HttpsURLConnection active = calls.get(id); if (active != null) active.disconnect(); }
    void close() { for (HttpsURLConnection call : calls.values()) call.disconnect(); }
}
