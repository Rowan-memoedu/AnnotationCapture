package edu.memo.annotationcapture;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import org.json.JSONObject;
import java.io.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.time.*;
import java.util.*;

final class CaptureFiles {
    private final File archive;
    private final File cache;
    CaptureFiles(Context context) {
        archive = new File(context.getFilesDir(), "Archive");
        cache = context.getCacheDir();
    }
    static String id(String value) {
        if (value == null || !value.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"))
            throw new IllegalArgumentException("批注标识无效");
        return value;
    }
    File frame(String name) {
        if (name == null || !name.endsWith(".png")) throw new IllegalArgumentException("未选择截图");
        return new File(cache, id(name.substring(0, name.length()-4)) + ".png");
    }
    static byte[] png(String data) throws IOException {
        String prefix = "data:image/png;base64,";
        if (!data.startsWith(prefix) || data.length() > 64 * 1024 * 1024) throw new IOException("截图格式或大小无效");
        byte[] bytes = Base64.decode(data.substring(prefix.length()), Base64.DEFAULT);
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (!"image/png".equals(options.outMimeType) || options.outWidth < 1 || options.outHeight < 1 ||
                (long) options.outWidth * options.outHeight > 24000000L) throw new IOException("无效的 PNG 截图");
        return bytes;
    }
    File importFrame(android.content.ContentResolver resolver, android.net.Uri uri) throws IOException {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        try (InputStream in = resolver.openInputStream(uri)) { BitmapFactory.decodeStream(in, null, options); }
        if (options.outWidth < 1 || options.outHeight < 1) throw new IOException("无法解码图片");
        options.inSampleSize = 1;
        while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > 4096) options.inSampleSize *= 2;
        options.inJustDecodeBounds = false;
        Bitmap image;
        try (InputStream in = resolver.openInputStream(uri)) { image = BitmapFactory.decodeStream(in, null, options); }
        if (image == null) throw new IOException("无法读取图片");
        return storeFrame(image);
    }
    File storeFrame(Bitmap image) throws IOException {
        File file = frame(UUID.randomUUID() + ".png");
        try (OutputStream out = new FileOutputStream(file)) {
            if (!image.compress(Bitmap.CompressFormat.PNG, 100, out)) throw new IOException("无法保存图像");
        } finally { image.recycle(); }
        return file;
    }
    synchronized JSONObject archive(JSONObject data) throws Exception {
        String uuid = id(data.getString("id"));
        String time = data.getString("capturedAt");
        String day = Instant.parse(time).atZone(ZoneId.systemDefault()).toLocalDate().toString();
        Path parent = new File(archive, day).toPath();
        Files.createDirectories(parent);
        Path target = parent.resolve(uuid);
        byte[] bytes = png(data.getString("png"));
        StringBuilder hash = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) hash.append(String.format(Locale.ROOT, "%02x", b & 255));
        JSONObject record = new JSONObject().put("id", uuid).put("capturedAt", time)
                .put("path", target.resolve("capture.png").toString()).put("sha256", hash.toString())
                .put("rect", data.getJSONObject("rect")).put("screenId", data.getInt("screenId"));
        if (Files.exists(target)) {
            JSONObject existing = new JSONObject(new String(Files.readAllBytes(target.resolve("capture.json")), java.nio.charset.StandardCharsets.UTF_8));
            if (hash.toString().equals(existing.getString("sha256")) && time.equals(existing.getString("capturedAt"))) return existing;
            throw new IOException("批注标识冲突");
        }
        Path pending = Files.createTempDirectory(parent, ".pending-");
        try {
            Files.write(pending.resolve("capture.png"), bytes);
            Files.write(pending.resolve("annotations.json"), data.getJSONObject("annotations").toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            Files.write(pending.resolve("capture.json"), record.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            Files.move(pending, target, StandardCopyOption.ATOMIC_MOVE);
        } finally {
            if (Files.isDirectory(pending)) {
                for (String file : new String[]{"capture.png","annotations.json","capture.json"}) Files.deleteIfExists(pending.resolve(file));
                Files.deleteIfExists(pending);
            }
        }
        return record;
    }
    List<File> records() {
        List<File> captures = new ArrayList<>();
        File[] days = archive.listFiles((dir, name) -> name.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}"));
        if (days != null) for (File day : days) {
            File[] children = day.listFiles();
            if (children != null) for (File item : children) {
                File png = new File(item, "capture.png");
                if (!item.getName().startsWith(".") && png.isFile() && new File(item,"capture.json").isFile()) captures.add(png);
            }
        }
        captures.sort((a,b) -> Long.compare(b.lastModified(), a.lastModified()));
        return captures;
    }
    void result(String archiveId, String selection, JSONObject result) throws Exception {
        String uuid = id(archiveId);
        for (File file : records()) {
            if (file.getParentFile().getName().equals(uuid)) {
                Path folder = file.getParentFile().toPath();
                String name = "formula-" + UUID.randomUUID();
                Files.write(folder.resolve(name + ".png"), png(selection));
                Files.write(folder.resolve(name + ".json"), result.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                return;
            }
        }
        throw new IOException("找不到已保存的批注");
    }
}
