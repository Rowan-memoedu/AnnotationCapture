package edu.memo.annotationcapture;

import android.app.Activity;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.ResultReceiver;
import android.widget.Toast;

public final class ProjectionActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state == null) {
            MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
            startActivityForResult(manager.createScreenCaptureIntent(), 1);
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != 1 || result != RESULT_OK || data == null) { finish(); return; }
        String mode = "region".equals(getIntent().getStringExtra("mode")) ? "region" : "full";
        ResultReceiver callback = new ResultReceiver(new Handler(getMainLooper())) {
            @Override protected void onReceiveResult(int status, Bundle reply) {
                if (isFinishing() || isDestroyed()) return;
                if (status == RESULT_OK) {
                    startActivity(new Intent(ProjectionActivity.this, EditorActivity.class)
                        .putExtra("frame", reply.getString("frame")).putExtra("mode", mode)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } else {
                    Toast.makeText(ProjectionActivity.this, "未取得截图，可从快捷设置重试", Toast.LENGTH_LONG).show();
                }
                finish();
            }
        };
        startForegroundService(new Intent(this, FrameService.class)
            .putExtra("permission", data).putExtra("result", result).putExtra("callback", callback));
    }
}
