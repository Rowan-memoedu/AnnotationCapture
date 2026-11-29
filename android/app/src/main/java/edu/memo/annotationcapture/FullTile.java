package edu.memo.annotationcapture;

import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import android.service.quicksettings.TileService;

public class FullTile extends TileService {
    String mode() { return "full"; }

    @Override public void onClick() {
        super.onClick();
        Runnable capture = () -> {
            Intent intent = new Intent(this, "academy".equals(mode()) ? EditorActivity.class : ProjectionActivity.class)
                    .putExtra("mode", mode()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (Build.VERSION.SDK_INT >= 34) {
                startActivityAndCollapse(PendingIntent.getActivity(this, mode().hashCode(), intent,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
            } else {
                startActivityAndCollapse(intent);
            }
        };
        if (isLocked()) unlockAndRun(capture);
        else capture.run();
    }
}
