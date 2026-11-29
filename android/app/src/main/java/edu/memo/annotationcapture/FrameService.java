package edu.memo.annotationcapture;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.*;
import android.hardware.display.*;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.*;
import android.os.*;
import android.view.WindowManager;
import java.io.*;
import java.nio.ByteBuffer;
import java.util.UUID;

public final class FrameService extends Service {
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private HandlerThread thread;
    private Handler worker;
    private ResultReceiver result;
    private boolean finished;
    private final MediaProjection.Callback stopped = new MediaProjection.Callback() {
        @Override public void onStop() { complete(null); }
    };
    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) { stopSelf(); return START_NOT_STICKY; }
        ResultReceiver next = intent.getParcelableExtra("callback");
        if (thread != null) {
            if (next != null) next.send(Activity.RESULT_CANCELED, Bundle.EMPTY);
            return START_NOT_STICKY;
        }
        result = next;
        NotificationChannel channel = new NotificationChannel("capture", "屏幕截图", NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        Notification notification = new Notification.Builder(this, "capture").setSmallIcon(R.drawable.tile)
                .setContentTitle("批注工具正在获取本次截图").setOngoing(true).build();
        startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        thread = new HandlerThread("capture-one-frame");
        thread.start();
        worker = new Handler(thread.getLooper());
        worker.post(() -> {
            try {
                projection = getSystemService(MediaProjectionManager.class).getMediaProjection(
                        intent.getIntExtra("result", Activity.RESULT_CANCELED), intent.getParcelableExtra("permission"));
                projection.registerCallback(stopped, worker);
                Rect size = getSystemService(WindowManager.class).getMaximumWindowMetrics().getBounds();
                int width = size.width(), height = size.height();
                reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2);
                display = projection.createVirtualDisplay("AnnotationCapture", width, height,
                    getResources().getConfiguration().densityDpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    reader.getSurface(), null, worker);
                // Allow the consent dialog and the Quick Settings shade to leave the frame.
                worker.postDelayed(() -> {
                    if (finished) return;
                    reader.setOnImageAvailableListener(this::take, worker);
                    take(reader);
                }, 400);
                worker.postDelayed(() -> complete(null), 7000);
            } catch (RuntimeException error) { complete(null); }
        });
        return START_NOT_STICKY;
    }

    private void take(ImageReader source) {
        if (finished) return;
        String name = null;
        try (Image image = source.acquireLatestImage()) {
            if (image == null) return;
            int w = image.getWidth(), h = image.getHeight();
            Image.Plane plane = image.getPlanes()[0];
            int stride = plane.getRowStride();
            ByteBuffer bytes = plane.getBuffer();
            Bitmap bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            try {
                // Some drivers omit the padding of the final row.
                ByteBuffer packed = ByteBuffer.allocateDirect(w * h * 4);
                for (int y = 0; y < h; y++) {
                    bytes.limit(Math.min(bytes.capacity(), y * stride + w * 4)).position(y * stride);
                    packed.put(bytes);
                }
                packed.flip();
                bitmap.copyPixelsFromBuffer(packed);
                name = UUID.randomUUID().toString() + ".png";
                try (OutputStream file = openFrame(name)) {
                    if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, file)) throw new IOException("PNG");
                }
            } finally { bitmap.recycle(); }
        } catch (IOException | RuntimeException e) { name = null; }
        complete(name);
    }
    private OutputStream openFrame(String name) throws IOException {
        return new FileOutputStream(new File(getCacheDir(), name));
    }
    private void complete(String name) {
        if (finished) return;
        finished = true;
        if (reader != null) reader.setOnImageAvailableListener(null, null);
        if (display != null) display.release();
        if (reader != null) reader.close();
        if (projection != null) { projection.unregisterCallback(stopped); projection.stop(); }
        Bundle reply = new Bundle();
        reply.putString("frame", name);
        if (result != null) result.send(name == null ? Activity.RESULT_CANCELED : Activity.RESULT_OK, reply);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }
    @Override public void onDestroy() {
        if (worker != null) worker.post(() -> { complete(null); thread.quitSafely(); });
        super.onDestroy();
    }
}
