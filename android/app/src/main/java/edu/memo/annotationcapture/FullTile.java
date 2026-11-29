package edu.memo.annotationcapture;

import android.app.PendingIntent;
import android.content.Intent;
import android.service.quicksettings.TileService;
import androidx.core.service.quicksettings.PendingIntentActivityWrapper;
import androidx.core.service.quicksettings.TileServiceCompat;

public class FullTile extends TileService {
    String mode() { return "full"; }

    @Override public void onClick() {
        super.onClick();
        Runnable capture = () -> {
            Intent intent = new Intent(this, "academy".equals(mode()) ? EditorActivity.class : ProjectionActivity.class)
                    .putExtra("mode", mode()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            TileServiceCompat.startActivityAndCollapse(this, new PendingIntentActivityWrapper(
                    this, mode().hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT, false));
        };
        if (isLocked()) unlockAndRun(capture);
        else capture.run();
    }
}
