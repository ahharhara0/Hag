package com.btcpuzzle.offline;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

public class ScannerForegroundService extends Service {
    public static final String CHANNEL_PROGRESS_ID = "btc_puzzle_scanner_progress";
    public static final String CHANNEL_MATCH_ID = "btc_puzzle_scanner_match";
    public static final int PROGRESS_NOTIFICATION_ID = 1001;
    public static final int MATCH_NOTIFICATION_ID = 1002;

    public static final String ACTION_START = "com.btcpuzzle.offline.ACTION_START";
    public static final String ACTION_UPDATE = "com.btcpuzzle.offline.ACTION_UPDATE";
    public static final String ACTION_STOP = "com.btcpuzzle.offline.ACTION_STOP";
    public static final String ACTION_STOP_FROM_NOTIFICATION = "com.btcpuzzle.offline.ACTION_STOP_FROM_NOTIFICATION";
    public static final String ACTION_NOTIFY_MATCH = "com.btcpuzzle.offline.ACTION_NOTIFY_MATCH";
    public static final String BROADCAST_STOP_REQUESTED = "com.btcpuzzle.offline.BROADCAST_STOP_REQUESTED";

    public static final String EXTRA_LABEL = "label";
    public static final String EXTRA_WORKERS = "workers";
    public static final String EXTRA_SPEED = "speed";
    public static final String EXTRA_CHECKED = "checked";
    public static final String EXTRA_PROGRESS = "progress";
    public static final String EXTRA_ELAPSED = "elapsed";
    public static final String EXTRA_FOUND_COUNT = "foundCount";
    public static final String EXTRA_ADDRESS = "address";

    private PowerManager.WakeLock wakeLock;
    private boolean isForegroundStarted = false;

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannels();
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            releaseWakeLock();
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_STOP_FROM_NOTIFICATION.equals(action)) {
            Intent broadcast = new Intent(BROADCAST_STOP_REQUESTED);
            broadcast.setPackage(getPackageName());
            sendBroadcast(broadcast);
            releaseWakeLock();
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_NOTIFY_MATCH.equals(action)) {
            postMatchNotification(intent);
            return START_NOT_STICKY;
        }

        if (ACTION_START.equals(action) || ACTION_UPDATE.equals(action)) {
            acquireWakeLock();
            Notification notification = buildProgressNotification(intent);
            if (!isForegroundStarted) {
                startForegroundCompat(notification);
                isForegroundStarted = true;
            } else {
                NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (manager != null) {
                    manager.notify(PROGRESS_NOTIFICATION_ID, notification);
                }
            }
            return START_STICKY;
        }

        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        isForegroundStarted = false;
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;

            NotificationChannel progressChannel = new NotificationChannel(
                CHANNEL_PROGRESS_ID,
                "Background Verification",
                NotificationManager.IMPORTANCE_LOW
            );
            progressChannel.setDescription("Persistent live progress indicator while scanning keys in background");
            progressChannel.setShowBadge(false);
            progressChannel.enableLights(false);
            progressChannel.enableVibration(false);
            manager.createNotificationChannel(progressChannel);

            NotificationChannel matchChannel = new NotificationChannel(
                CHANNEL_MATCH_ID,
                "Match Found Alerts",
                NotificationManager.IMPORTANCE_HIGH
            );
            matchChannel.setDescription("High-priority alert when a matching key is found and saved to History");
            manager.createNotificationChannel(matchChannel);
        }
    }

    private void startForegroundCompat(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                PROGRESS_NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            );
        } else {
            startForeground(PROGRESS_NOTIFICATION_ID, notification);
        }
    }

    private void stopForegroundCompat() {
        isForegroundStarted = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
    }

    private Notification buildProgressNotification(Intent intent) {
        String label = intent.getStringExtra(EXTRA_LABEL);
        if (label == null || label.isEmpty()) {
            label = "BTC Puzzle Scan";
        }
        int workers = intent.getIntExtra(EXTRA_WORKERS, 1);
        long speed = intent.getLongExtra(EXTRA_SPEED, 0);
        long checked = intent.getLongExtra(EXTRA_CHECKED, 0);
        String progress = intent.getStringExtra(EXTRA_PROGRESS);
        if (progress == null || progress.isEmpty()) {
            progress = "0.00%";
        }
        String elapsed = intent.getStringExtra(EXTRA_ELAPSED);
        if (elapsed == null || elapsed.isEmpty()) {
            elapsed = "00:00";
        }
        int foundCount = intent.getIntExtra(EXTRA_FOUND_COUNT, 0);

        String speedFormatted = formatCompactRate(speed);
        String checkedFormatted = String.format(java.util.Locale.US, "%,d", checked);

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent stopIntent = new Intent(this, ScannerForegroundService.class);
        stopIntent.setAction(ACTION_STOP_FROM_NOTIFICATION);
        PendingIntent stopPendingIntent = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String collapsedTitle = "BTC Puzzle · " + workers + (workers == 1 ? " thread" : " threads");
        String collapsedLine = speedFormatted + " · " + checkedFormatted + " keys · " + elapsed;

        String expandedBody =
            "Target: " + label + "\n" +
            "Rate: " + speedFormatted + " (" + workers + " CPU threads)\n" +
            "Checked: " + checkedFormatted + " · Progress: " + progress + "\n" +
            "Elapsed: " + elapsed + " · Vault Found: " + foundCount;

        return new NotificationCompat.Builder(this, CHANNEL_PROGRESS_ID)
            .setSmallIcon(R.drawable.ic_stat_scanner)
            .setContentTitle(collapsedTitle)
            .setContentText(collapsedLine)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(expandedBody))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(contentPendingIntent)
            .addAction(0, "Stop", stopPendingIntent)
            .build();
    }

    private void postMatchNotification(Intent intent) {
        String label = intent.getStringExtra(EXTRA_LABEL);
        String address = intent.getStringExtra(EXTRA_ADDRESS);
        int foundCount = intent.getIntExtra(EXTRA_FOUND_COUNT, 1);

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPendingIntent = PendingIntent.getActivity(
            this,
            2,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String body = (label != null ? label : "Target") +
            (address != null ? " (" + address + ")" : "") +
            " — Saved permanently to History Vault (" + foundCount + " total).";

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_MATCH_ID)
            .setSmallIcon(R.drawable.ic_stat_scanner)
            .setContentTitle("Key Match Found & Saved")
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(contentPendingIntent)
            .build();

        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) {
            manager.notify(MATCH_NOTIFICATION_ID, notification);
        }
    }

    private String formatCompactRate(long rate) {
        if (rate >= 1_000_000) {
            return String.format(java.util.Locale.US, "%.2f M/s", rate / 1_000_000.0);
        }
        if (rate >= 1_000) {
            return String.format(java.util.Locale.US, "%.1f K/s", rate / 1_000.0);
        }
        return rate + " keys/s";
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "btcpuzzle:scan_wakelock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null) {
                wakeLock.acquire(10 * 60 * 1000L);
            }
        } catch (Exception ignored) {
            // Keep running even if wake lock acquisition is restricted by OEM ROM
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
            // Ignore release errors
        }
    }
}
