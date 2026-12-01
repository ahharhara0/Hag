package com.btcpuzzle.offline;

import android.Manifest;
import android.app.ActivityManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(
    name = "NativeScanner",
    permissions = {
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class NativeScannerPlugin extends Plugin {
    private static final String PREFS_NAME = "btc_puzzle_durable_vault";
    private static final String KEY_FOUND_VAULT = "found_keys_vault_json";
    private static final String KEY_CHECKPOINT = "scan_checkpoint_json";
    private static final String VAULT_FILE_NAME = "found_keys_vault.json";
    private static final String CHECKPOINT_FILE_NAME = "scan_checkpoint.json";
    private static final String BASE58_ALPHABET =
        "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

    private static final boolean NATIVE_LIB_LOADED;

    static {
        boolean loaded = false;
        try {
            System.loadLibrary("btcpuzzle_native");
            loaded = true;
        } catch (Throwable ignored) {
            loaded = false;
        }
        NATIVE_LIB_LOADED = loaded;
    }

    private native String nativeGetCapabilitiesJson();

    private native boolean nativeStartScan(
        String rangeStartHex,
        String rangeEndHex,
        byte[] targetHash20,
        int strategy,
        int threadCount,
        int batchSize,
        String permutationSeedHex,
        long baseKeysChecked,
        long baseElapsedMillis,
        int[] workerIndices,
        String[] sliceStarts,
        String[] sliceEnds,
        String[] sliceCursors,
        long[] sliceKeysBase
    );

    private native void nativeRequestStop();

    private native void nativeWaitAndReset();

    private native boolean nativeIsRunning();

    private native String nativeGetSnapshotJson();

    private BroadcastReceiver stopReceiver;
    private boolean receiverRegistered = false;
    private ScheduledExecutorService nativeMonitorExec;
    private ScheduledFuture<?> nativeMonitorFuture;

    // Active native scan metadata for direct notification & durable vault saves
    private volatile String activeLabel = "BTC Puzzle Scan";
    private volatile String activeAddress = "";
    private volatile String activeStartHex = "";
    private volatile String activeEndHex = "";
    private volatile String activeStrategyName = "Zero-Overlap";
    private volatile String activeModeName = "Ultra";
    private volatile int activeWorkerCount = 1;
    private volatile int activeFoundCount = 0;

    @Override
    public void load() {
        super.load();
        registerStopReceiver();
        nativeMonitorExec = Executors.newSingleThreadScheduledExecutor();
    }

    @Override
    protected void handleOnDestroy() {
        stopNativeMonitor();
        if (NATIVE_LIB_LOADED) {
            try {
                nativeRequestStop();
            } catch (Throwable ignored) {
            }
        }
        if (nativeMonitorExec != null) {
            nativeMonitorExec.shutdownNow();
            nativeMonitorExec = null;
        }
        if (receiverRegistered && stopReceiver != null) {
            try {
                getContext().unregisterReceiver(stopReceiver);
            } catch (Exception ignored) {
            }
            receiverRegistered = false;
        }
        super.handleOnDestroy();
    }

    private void registerStopReceiver() {
        if (receiverRegistered) return;
        stopReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (ScannerForegroundService.BROADCAST_STOP_REQUESTED.equals(intent.getAction())) {
                    if (NATIVE_LIB_LOADED) {
                        try {
                            nativeRequestStop();
                        } catch (Throwable ignored) {
                        }
                    }
                    JSObject payload = new JSObject();
                    payload.put("reason", "notification_action");
                    notifyListeners("stopRequested", payload);
                }
            }
        };
        IntentFilter filter = new IntentFilter(ScannerForegroundService.BROADCAST_STOP_REQUESTED);
        ContextCompat.registerReceiver(
            getContext(),
            stopReceiver,
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
        receiverRegistered = true;
    }

    @PluginMethod
    public void getDeviceHardwareProfile(PluginCall call) {
        JSObject res = new JSObject();
        int cpuCores = Math.max(1, Runtime.getRuntime().availableProcessors());
        boolean hasArmCryptoSha2 = false;
        boolean is64Bit = Build.SUPPORTED_64_BIT_ABIS != null && Build.SUPPORTED_64_BIT_ABIS.length > 0;
        String abi = (Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0)
            ? Build.SUPPORTED_ABIS[0]
            : "unknown";

        if (NATIVE_LIB_LOADED) {
            try {
                JSONObject nativeCaps = new JSONObject(nativeGetCapabilitiesJson());
                cpuCores = Math.max(cpuCores, nativeCaps.optInt("cpuCores", cpuCores));
                hasArmCryptoSha2 = nativeCaps.optBoolean("hasArmCryptoSha2", false);
                is64Bit = nativeCaps.optBoolean("is64Bit", is64Bit);
                String nativeAbi = nativeCaps.optString("abi", abi);
                if (!nativeAbi.isEmpty()) {
                    abi = nativeAbi;
                }
            } catch (Throwable ignored) {
            }
        }

        long totalRamMb = 0;
        try {
            ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                totalRamMb = Math.max(0L, mi.totalMem / (1024L * 1024L));
            }
        } catch (Throwable ignored) {
        }

        int recommendedBatchSize = 2048;
        String engineTier;
        if (NATIVE_LIB_LOADED && is64Bit && hasArmCryptoSha2) {
            engineTier = "ARM64 ASM + 4x HW Crypto";
        } else if (NATIVE_LIB_LOADED && "x86_64".equals(abi)) {
            engineTier = "Native x86_64 AVX2 + Sym";
        } else if (NATIVE_LIB_LOADED && is64Bit) {
            engineTier = "Native ARM64 NEON + Sym";
        } else if (NATIVE_LIB_LOADED) {
            engineTier = "Native C++ Engine";
        } else {
            engineTier = "Web Workers";
        }

        res.put("nativeAvailable", NATIVE_LIB_LOADED);
        res.put("cpuCores", cpuCores);
        res.put("hasArmCryptoSha2", hasArmCryptoSha2);
        res.put("is64Bit", is64Bit);
        res.put("abi", abi);
        res.put("totalRamMb", totalRamMb);
        res.put("recommendedBatchSize", recommendedBatchSize);
        res.put("engineTier", engineTier);
        call.resolve(res);
    }

    @PluginMethod
    public void startNativeScan(PluginCall call) {
        if (!NATIVE_LIB_LOADED) {
            JSObject res = new JSObject();
            res.put("started", false);
            res.put("reason", "native_library_unavailable");
            call.resolve(res);
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "nativeScanNotificationsCallback");
            return;
        }

        executeNativeScanStart(call);
    }

    @PermissionCallback
    private void nativeScanNotificationsCallback(PluginCall call) {
        executeNativeScanStart(call);
    }

    private void executeNativeScanStart(PluginCall call) {
        try {
            String rangeStartHex = call.getString("rangeStartHex", "1");
            String rangeEndHex = call.getString("rangeEndHex", "1");
            String targetHash160Hex = call.getString("targetHash160Hex", "");
            byte[] targetHash20 = hexToBytes(targetHash160Hex);
            if (targetHash20.length != 20) {
                JSObject err = new JSObject();
                err.put("started", false);
                err.put("reason", "invalid_target_hash160");
                call.resolve(err);
                return;
            }

            int strategy = call.getInt("strategy", 1);
            int threadCount = Math.max(1, call.getInt("threadCount", 1));
            int batchSize = call.getInt("batchSize", 2048);
            String permSeedHex = call.getString("permutationSeedHex", "");
            long baseKeysChecked = Math.max(0L, call.getLong("baseKeysChecked", 0L));
            long baseElapsedMillis = Math.max(0L, call.getLong("baseElapsedMillis", 0L));

            activeLabel = call.getString("label", "BTC Puzzle Scan");
            activeAddress = call.getString("targetAddress", "");
            activeStartHex = rangeStartHex;
            activeEndHex = rangeEndHex;
            activeStrategyName = strategy == 1 ? "Zero-Overlap" : (strategy == 2 ? "Random" : "Linear");
            activeModeName = call.getString("modeName", "Ultra");
            activeWorkerCount = threadCount;
            activeFoundCount = call.getInt("foundCount", 0);

            JSArray slicesArr = call.getArray("slices");
            if (slicesArr == null || slicesArr.length() == 0) {
                JSObject err = new JSObject();
                err.put("started", false);
                err.put("reason", "empty_slices");
                call.resolve(err);
                return;
            }

            int count = slicesArr.length();
            int[] workerIndices = new int[count];
            String[] sliceStarts = new String[count];
            String[] sliceEnds = new String[count];
            String[] sliceCursors = new String[count];
            long[] sliceKeysBase = new long[count];

            for (int i = 0; i < count; i++) {
                JSONObject s = slicesArr.getJSONObject(i);
                workerIndices[i] = s.optInt("workerIndex", i);
                sliceStarts[i] = s.optString("startHex", rangeStartHex);
                sliceEnds[i] = s.optString("endHex", rangeEndHex);
                sliceCursors[i] = s.optString("cursorHex", sliceStarts[i]);
                sliceKeysBase[i] = Math.max(0L, s.optLong("keysCheckedBase", 0L));
            }

            Intent startSvc = new Intent(getContext(), ScannerForegroundService.class);
            startSvc.setAction(ScannerForegroundService.ACTION_START);
            startSvc.putExtra(ScannerForegroundService.EXTRA_LABEL, activeLabel);
            startSvc.putExtra(ScannerForegroundService.EXTRA_WORKERS, threadCount);
            startSvc.putExtra(ScannerForegroundService.EXTRA_SPEED, 0L);
            startSvc.putExtra(ScannerForegroundService.EXTRA_CHECKED, baseKeysChecked);
            startSvc.putExtra(ScannerForegroundService.EXTRA_PROGRESS, "0.00%");
            startSvc.putExtra(ScannerForegroundService.EXTRA_ELAPSED, formatElapsed(baseElapsedMillis));
            startSvc.putExtra(ScannerForegroundService.EXTRA_FOUND_COUNT, activeFoundCount);
            ContextCompat.startForegroundService(getContext(), startSvc);

            boolean started = nativeStartScan(
                rangeStartHex,
                rangeEndHex,
                targetHash20,
                strategy,
                threadCount,
                batchSize,
                permSeedHex,
                baseKeysChecked,
                baseElapsedMillis,
                workerIndices,
                sliceStarts,
                sliceEnds,
                sliceCursors,
                sliceKeysBase
            );

            if (started) {
                startNativeMonitor();
            } else {
                stopForegroundServiceQuietly();
            }

            JSObject res = new JSObject();
            res.put("started", started);
            call.resolve(res);
        } catch (Throwable t) {
            JSObject err = new JSObject();
            err.put("started", false);
            err.put("reason", t.getMessage() != null ? t.getMessage() : "native_start_error");
            call.resolve(err);
        }
    }

    @PluginMethod
    public void getNativeScanSnapshot(PluginCall call) {
        if (!NATIVE_LIB_LOADED) {
            JSObject res = new JSObject();
            res.put("json", "");
            call.resolve(res);
            return;
        }
        String json = nativeGetSnapshotJson();
        JSObject res = new JSObject();
        res.put("json", json);
        call.resolve(res);
    }

    @PluginMethod
    public void stopNativeScan(PluginCall call) {
        if (NATIVE_LIB_LOADED) {
            try {
                nativeRequestStop();
            } catch (Throwable ignored) {
            }
        }
        call.resolve();
    }

    private void startNativeMonitor() {
        stopNativeMonitor();
        if (nativeMonitorExec == null || nativeMonitorExec.isShutdown()) {
            nativeMonitorExec = Executors.newSingleThreadScheduledExecutor();
        }
        nativeMonitorFuture = nativeMonitorExec.scheduleWithFixedDelay(() -> {
            if (!NATIVE_LIB_LOADED) return;
            try {
                String json = nativeGetSnapshotJson();
                JSONObject snap = new JSONObject(json);
                boolean running = snap.optBoolean("running", false);
                if (!running) return;

                long totalChecked = snap.optLong("totalKeysChecked", 0L);
                long speed = snap.optLong("keysPerSecond", 0L);
                long elapsedMillis = snap.optLong("elapsedMillis", 0L);
                int bucketsCount = snap.optInt("visitedBucketsCount", 0);
                String progressLabel = activeStrategyName.equals("Linear")
                    ? String.format(Locale.US, "%,d keys", totalChecked)
                    : String.format(Locale.US, "%d/100 zones", bucketsCount);

                Intent upd = new Intent(getContext(), ScannerForegroundService.class);
                upd.setAction(ScannerForegroundService.ACTION_UPDATE);
                upd.putExtra(ScannerForegroundService.EXTRA_LABEL, activeLabel);
                upd.putExtra(ScannerForegroundService.EXTRA_WORKERS, activeWorkerCount);
                upd.putExtra(ScannerForegroundService.EXTRA_SPEED, speed);
                upd.putExtra(ScannerForegroundService.EXTRA_CHECKED, totalChecked);
                upd.putExtra(ScannerForegroundService.EXTRA_PROGRESS, progressLabel);
                upd.putExtra(ScannerForegroundService.EXTRA_ELAPSED, formatElapsed(elapsedMillis));
                upd.putExtra(ScannerForegroundService.EXTRA_FOUND_COUNT, activeFoundCount);
                getContext().startService(upd);
            } catch (Throwable ignored) {
            }
        }, 1000, 1000, TimeUnit.MILLISECONDS);
    }

    private void stopNativeMonitor() {
        if (nativeMonitorFuture != null) {
            nativeMonitorFuture.cancel(false);
            nativeMonitorFuture = null;
        }
    }

    // Called from C++ JNI thread when a matching key is found
    @SuppressWarnings("unused")
    public void onNativeMatch(String matchedHex, long totalKeysChecked, long elapsedMillis) {
        stopNativeMonitor();
        String wif = "";
        try {
            wif = deriveCompressedWif(matchedHex);
            persistMatchDirectlyToVault(matchedHex, wif, totalKeysChecked);
        } catch (Throwable ignored) {
        }

        stopForegroundServiceQuietly();

        try {
            Intent alert = new Intent(getContext(), ScannerForegroundService.class);
            alert.setAction(ScannerForegroundService.ACTION_NOTIFY_MATCH);
            alert.putExtra(ScannerForegroundService.EXTRA_LABEL, activeLabel);
            alert.putExtra(ScannerForegroundService.EXTRA_ADDRESS, activeAddress);
            alert.putExtra(ScannerForegroundService.EXTRA_FOUND_COUNT, activeFoundCount + 1);
            getContext().startService(alert);
        } catch (Throwable ignored) {
        }

        JSObject payload = new JSObject();
        payload.put("matchedHex", matchedHex);
        payload.put("wifCompressed", wif);
        payload.put("totalKeysChecked", totalKeysChecked);
        payload.put("elapsedMillis", elapsedMillis);
        if (NATIVE_LIB_LOADED) {
            try {
                payload.put("snapshotJson", nativeGetSnapshotJson());
            } catch (Throwable ignored) {
            }
        }
        notifyListeners("nativeMatch", payload);
    }

    // Called from C++ JNI thread when workers stop or finish range without match
    @SuppressWarnings("unused")
    public void onNativeComplete(boolean stopped, long totalKeysChecked, long elapsedMillis) {
        stopNativeMonitor();
        stopForegroundServiceQuietly();

        JSObject payload = new JSObject();
        payload.put("stopped", stopped);
        payload.put("totalKeysChecked", totalKeysChecked);
        payload.put("elapsedMillis", elapsedMillis);
        if (NATIVE_LIB_LOADED) {
            try {
                payload.put("snapshotJson", nativeGetSnapshotJson());
            } catch (Throwable ignored) {
            }
        }
        notifyListeners("nativeComplete", payload);
    }

    private void stopForegroundServiceQuietly() {
        try {
            Intent stopSvc = new Intent(getContext(), ScannerForegroundService.class);
            stopSvc.setAction(ScannerForegroundService.ACTION_STOP);
            getContext().startService(stopSvc);
        } catch (Throwable ignored) {
        }
    }

    private synchronized void persistMatchDirectlyToVault(
        String matchedHex,
        String wifCompressed,
        long totalKeysChecked
    ) {
        try {
            String existingJson = readDurableJson(VAULT_FILE_NAME, KEY_FOUND_VAULT, "[]");
            JSONArray arr = new JSONArray(existingJson);
            String dedupKey = (activeAddress + ":" + matchedHex).toLowerCase(Locale.US);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj != null) {
                    String k = (obj.optString("address") + ":" + obj.optString("privateKeyHex"))
                        .toLowerCase(Locale.US);
                    if (k.equals(dedupKey)) {
                        return;
                    }
                }
            }
            long now = System.currentTimeMillis();
            JSONObject record = new JSONObject();
            record.put("id", "native-" + now);
            record.put("foundAtMillis", now);
            record.put("label", activeLabel);
            record.put("address", activeAddress);
            record.put("privateKeyHex", matchedHex);
            record.put("wifCompressed", wifCompressed);
            record.put("startHex", activeStartHex);
            record.put("endHex", activeEndHex);
            record.put("strategyName", activeStrategyName + " (" + activeModeName + ")");
            record.put("keysChecked", totalKeysChecked);

            JSONArray next = new JSONArray();
            next.put(record);
            for (int i = 0; i < arr.length(); i++) {
                next.put(arr.get(i));
            }
            writeDurableJson(VAULT_FILE_NAME, KEY_FOUND_VAULT, next.toString());
            // Clear stale checkpoint on verified match
            writeDurableJson(CHECKPOINT_FILE_NAME, KEY_CHECKPOINT, "");
        } catch (Throwable ignored) {
        }
    }

    private static byte[] hexToBytes(String hex) {
        if (hex == null) return new byte[0];
        String clean = hex.trim();
        if (clean.length() % 2 != 0) clean = "0" + clean;
        int len = clean.length() / 2;
        byte[] out = new byte[len];
        for (int i = 0; i < len; i++) {
            int hi = Character.digit(clean.charAt(i * 2), 16);
            int lo = Character.digit(clean.charAt(i * 2 + 1), 16);
            if (hi < 0 || lo < 0) return new byte[0];
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }

    private static String deriveCompressedWif(String privHex64) throws Exception {
        String padded = String.format(Locale.US, "%64s", privHex64).replace(' ', '0');
        byte[] keyBytes = hexToBytes(padded);
        if (keyBytes.length != 32) {
            throw new IllegalArgumentException("Expected 32-byte key");
        }
        byte[] payload = new byte[34];
        payload[0] = (byte) 0x80;
        System.arraycopy(keyBytes, 0, payload, 1, 32);
        payload[33] = 0x01;

        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        byte[] h1 = sha.digest(payload);
        byte[] h2 = sha.digest(h1);

        byte[] full = new byte[38];
        System.arraycopy(payload, 0, full, 0, 34);
        System.arraycopy(h2, 0, full, 34, 4);

        BigInteger value = new BigInteger(1, full);
        BigInteger base = BigInteger.valueOf(58);
        StringBuilder sb = new StringBuilder();
        while (value.compareTo(BigInteger.ZERO) > 0) {
            BigInteger[] divRem = value.divideAndRemainder(base);
            value = divRem[0];
            sb.append(BASE58_ALPHABET.charAt(divRem[1].intValue()));
        }
        for (byte b : full) {
            if (b == 0) sb.append('1');
            else break;
        }
        return sb.reverse().toString();
    }

    private static String formatElapsed(long millis) {
        long totalSec = Math.max(0L, millis / 1000L);
        long hrs = totalSec / 3600L;
        long mins = (totalSec % 3600L) / 60L;
        long secs = totalSec % 60L;
        if (hrs > 0) {
            return String.format(Locale.US, "%d:%02d:%02d", hrs, mins, secs);
        }
        return String.format(Locale.US, "%02d:%02d", mins, secs);
    }

    @PluginMethod
    public void startForegroundScan(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
            return;
        }
        launchService(ScannerForegroundService.ACTION_START, call);
        call.resolve();
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        launchService(ScannerForegroundService.ACTION_START, call);
        call.resolve();
    }

    @PluginMethod
    public void updateNotification(PluginCall call) {
        launchService(ScannerForegroundService.ACTION_UPDATE, call);
        call.resolve();
    }

    @PluginMethod
    public void stopForegroundScan(PluginCall call) {
        stopForegroundServiceQuietly();
        call.resolve();
    }

    @PluginMethod
    public void notifyMatchFound(PluginCall call) {
        Intent intent = new Intent(getContext(), ScannerForegroundService.class);
        intent.setAction(ScannerForegroundService.ACTION_NOTIFY_MATCH);
        intent.putExtra(ScannerForegroundService.EXTRA_LABEL, call.getString("label", "Match Found"));
        intent.putExtra(ScannerForegroundService.EXTRA_ADDRESS, call.getString("address", ""));
        intent.putExtra(ScannerForegroundService.EXTRA_FOUND_COUNT, call.getInt("foundCount", 1));
        getContext().startService(intent);
        call.resolve();
    }

    @PluginMethod
    public void saveFoundKeys(PluginCall call) {
        String json = call.getString("json", "[]");
        boolean ok = writeDurableJson(VAULT_FILE_NAME, KEY_FOUND_VAULT, json);
        JSObject res = new JSObject();
        res.put("saved", ok);
        call.resolve(res);
    }

    @PluginMethod
    public void loadFoundKeys(PluginCall call) {
        String json = readDurableJson(VAULT_FILE_NAME, KEY_FOUND_VAULT, "[]");
        JSObject res = new JSObject();
        res.put("json", json);
        call.resolve(res);
    }

    @PluginMethod
    public void saveCheckpointNative(PluginCall call) {
        String json = call.getString("json", "");
        boolean ok = writeDurableJson(CHECKPOINT_FILE_NAME, KEY_CHECKPOINT, json);
        JSObject res = new JSObject();
        res.put("saved", ok);
        call.resolve(res);
    }

    @PluginMethod
    public void loadCheckpointNative(PluginCall call) {
        String json = readDurableJson(CHECKPOINT_FILE_NAME, KEY_CHECKPOINT, "");
        JSObject res = new JSObject();
        res.put("json", json);
        call.resolve(res);
    }

    @PluginMethod
    public void clearCheckpointNative(PluginCall call) {
        writeDurableJson(CHECKPOINT_FILE_NAME, KEY_CHECKPOINT, "");
        call.resolve();
    }

    private void launchService(String action, PluginCall call) {
        Intent intent = new Intent(getContext(), ScannerForegroundService.class);
        intent.setAction(action);
        intent.putExtra(ScannerForegroundService.EXTRA_LABEL, call.getString("label", "BTC Puzzle Scan"));
        intent.putExtra(ScannerForegroundService.EXTRA_WORKERS, call.getInt("workerCount", 1));
        Double speedVal = call.getDouble("keysPerSecond", 0.0);
        Double checkedVal = call.getDouble("keysChecked", 0.0);
        intent.putExtra(ScannerForegroundService.EXTRA_SPEED, speedVal != null ? speedVal.longValue() : 0L);
        intent.putExtra(ScannerForegroundService.EXTRA_CHECKED, checkedVal != null ? checkedVal.longValue() : 0L);
        intent.putExtra(ScannerForegroundService.EXTRA_PROGRESS, call.getString("progressLabel", "0.00%"));
        intent.putExtra(ScannerForegroundService.EXTRA_ELAPSED, call.getString("elapsedText", "00:00"));
        intent.putExtra(ScannerForegroundService.EXTRA_FOUND_COUNT, call.getInt("foundCount", 0));

        if (ScannerForegroundService.ACTION_START.equals(action)) {
            ContextCompat.startForegroundService(getContext(), intent);
        } else {
            getContext().startService(intent);
        }
    }

    private boolean writeDurableJson(String fileName, String prefKey, String json) {
        boolean prefOk = false;
        boolean fileOk = false;
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefOk = prefs.edit().putString(prefKey, json).commit();
        } catch (Exception ignored) {
        }

        try {
            File targetFile = new File(getContext().getFilesDir(), fileName);
            File tempFile = new File(getContext().getFilesDir(), fileName + ".tmp");
            try (FileOutputStream fos = new FileOutputStream(tempFile, false)) {
                fos.write(json.getBytes(StandardCharsets.UTF_8));
                fos.flush();
                fos.getFD().sync();
            }
            if (targetFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                targetFile.delete();
            }
            fileOk = tempFile.renameTo(targetFile);
        } catch (Exception ignored) {
        }
        return prefOk || fileOk;
    }

    private String readDurableJson(String fileName, String prefKey, String fallback) {
        try {
            File targetFile = new File(getContext().getFilesDir(), fileName);
            if (targetFile.exists() && targetFile.length() > 0) {
                try (FileInputStream fis = new FileInputStream(targetFile);
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[4096];
                    int n;
                    while ((n = fis.read(buffer)) != -1) {
                        bos.write(buffer, 0, n);
                    }
                    String fromFile = bos.toString(StandardCharsets.UTF_8.name());
                    if (!fromFile.isEmpty()) {
                        return fromFile;
                    }
                }
            }
        } catch (Exception ignored) {
        }

        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String fromPref = prefs.getString(prefKey, fallback);
            return fromPref != null ? fromPref : fallback;
        } catch (Exception ignored) {
            return fallback;
        }
    }
}
