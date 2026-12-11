package com.freekiosk

import android.app.ActivityManager
import android.app.ActivityOptions
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import android.util.Log

/**
 * BroadcastReceiver to detect volume changes from hardware buttons
 * Used to track volume state for REST API and 5-tap gesture detection.
 * 
 * The 5-tap gesture works by detecting rapid volume CHANGES (up or down).
 * If volume is at max, press Volume Down 5 times.
 * If volume is at min, press Volume Up 5 times.
 * Any rapid sequence of 5 volume changes in 2 seconds triggers the PIN screen.
 * 
 * NOTE: This gesture only works when kiosk mode (lock task) is active.
 * When not in lock task mode, users can access settings normally.
 */
class VolumeChangeReceiver : BroadcastReceiver() {
    
    companion object {
        private const val TAG = "VolumeChangeReceiver"
        
        // Track volume changes for 5-tap gesture (any direction)
        private var volumeChangeTapCount = 0
        private var volumeChangeLastTapTime = 0L
        private val volumeChangeTapTimeout = 2000L // 2 seconds timeout
        private val volumeChangeMinInterval = 100L // Minimum ms between counted taps (filters hold/auto-repeat)
        private var lastVolume = -1
    }
    
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == "android.media.VOLUME_CHANGED_ACTION") {
            try {
                val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                val currentVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
                val maxVolume = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                val volumePercent = (currentVolume * 100) / maxVolume
                
                Log.d(TAG, "Volume changed to $volumePercent% (raw: $currentVolume/$maxVolume)")
                
                // Check for 5-tap gesture (any volume change direction)
                checkVolume5Tap(context, currentVolume)
                
            } catch (e: Exception) {
                Log.e(TAG, "Failed to read volume: ${e.message}")
            }
        }
    }
    
    private fun checkVolume5Tap(context: Context, currentVolume: Int) {
        if (MainActivity.isActivityResumed) {
            lastVolume = currentVolume
            return
        }

        val returnMode = getAsyncStorageValue(context, "@kiosk_return_mode", "tap_anywhere")
        val isVolumeOnly = returnMode == "volume_only"

        // When AccessibilityService is active, it intercepts raw hardware KEYCODE_VOLUME_UP
        // events directly (even at 100% or locked volume), so skip broadcast fallback counting
        // to prevent double counting.
        if (isVolumeOnly && FreeKioskAccessibilityService.isRunning()) {
            lastVolume = currentVolume
            return
        }

        // Check if feature is enabled — user-controlled toggle, OR forced active in volume_only mode.
        val volumeUp5TapEnabled = getAsyncStorageValue(context, "@kiosk_volume_up_5tap_enabled", "true") == "true"

        if (!isVolumeOnly && !volumeUp5TapEnabled) {
            Log.d(TAG, "Volume N-tap feature is disabled")
            lastVolume = currentVolume
            return
        }
        
        // Get required tap count and timeout from storage (defaults 5 taps / 2000ms)
        val requiredTaps = try {
            getAsyncStorageValue(context, "@kiosk_return_tap_count", "5").toInt().coerceIn(2, 20)
        } catch (e: Exception) {
            5
        }
        val tapTimeoutMs = try {
            getAsyncStorageValue(context, "@kiosk_return_tap_timeout", "2000").toLong().coerceIn(500L, 5000L)
        } catch (e: Exception) {
            volumeChangeTapTimeout
        }
        
        // In regular mode, only listen when kiosk lock-task is active.
        // In volume_only mode, Volume+ is the sole PIN escape path so never block it.
        if (!isVolumeOnly && !isInLockTaskMode(context)) {
            Log.d(TAG, "Not in lock task mode, skipping N-tap detection")
            lastVolume = currentVolume
            return
        }
        
        // Check if volume actually changed (not just a duplicate event)
        if (lastVolume >= 0 && currentVolume != lastVolume) {
            if (isVolumeOnly && currentVolume < lastVolume) {
                // In volume_only fallback mode, only Volume UP counts; Volume DOWN resets sequence.
                volumeChangeTapCount = 0
                lastVolume = currentVolume
                return
            }

            val currentTime = System.currentTimeMillis()
            val timeSinceLastTap = currentTime - volumeChangeLastTapTime
            
            // Reset counter if timeout exceeded
            if (timeSinceLastTap > tapTimeoutMs) {
                volumeChangeTapCount = 0
            }
            
            // Ignore rapid volume changes from holding the button (auto-repeat).
            // When holding, events arrive every ~50-100ms. Deliberate separate
            // presses are at least ~250ms apart.
            if (volumeChangeTapCount > 0 && timeSinceLastTap < volumeChangeMinInterval) {
                val direction = if (currentVolume > lastVolume) "UP" else "DOWN"
                Log.d(TAG, "Volume $direction ignored (too fast: ${timeSinceLastTap}ms < ${volumeChangeMinInterval}ms, likely held)")
                lastVolume = currentVolume
                return
            }
            
            volumeChangeTapCount++
            volumeChangeLastTapTime = currentTime
            
            val direction = if (currentVolume > lastVolume) "UP" else "DOWN"
            Log.d(TAG, "Volume $direction detected! Count: $volumeChangeTapCount/$requiredTaps (was: $lastVolume, now: $currentVolume)")
            
            if (volumeChangeTapCount >= requiredTaps) {
                volumeChangeTapCount = 0
                Log.d(TAG, "$requiredTaps-tap Volume detected! Navigating to PIN screen")
                
                // Set flag to block auto-relaunch
                MainActivity.blockAutoRelaunch = true
                
                // Launch MainActivity with navigateToPin flag
                navigateToPin(context)
            }
        }
        
        lastVolume = currentVolume
    }
    
    private fun navigateToPin(context: Context) {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            putExtra("navigateToPin", true)
            putExtra("voluntaryReturn", true)
            putExtra("pinEventAlreadySent", false)
        }
        try {
            val creatorOptions = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ActivityOptions.makeBasic()
                    .setPendingIntentCreatorBackgroundActivityStartMode(
                        ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                    )
                    .toBundle()
            } else {
                null
            }
            val pendingIntent = PendingIntent.getActivity(
                context,
                10044,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                creatorOptions
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val sendOptions = ActivityOptions.makeBasic()
                    .setPendingIntentBackgroundActivityStartMode(
                        ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                    )
                pendingIntent.send(context, 0, null, null, null, null, sendOptions.toBundle())
            } else {
                pendingIntent.send()
            }
            Log.d(TAG, "Launched MainActivity with navigateToPin PendingIntent")
        } catch (e: Exception) {
            try {
                context.startActivity(intent)
                Log.d(TAG, "Launched MainActivity with navigateToPin fallback intent")
            } catch (e2: Exception) {
                Log.e(TAG, "Failed to launch MainActivity: ${e2.message}")
            }
        }
    }
    
    private fun getAsyncStorageValue(context: Context, key: String, defaultValue: String): String {
        try {
            val dbPath = context.getDatabasePath("RKStorage").absolutePath
            val db = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READONLY)
            val cursor = db.rawQuery("SELECT value FROM catalystLocalStorage WHERE key = ?", arrayOf(key))
            
            val value = if (cursor.moveToFirst()) {
                cursor.getString(0) ?: defaultValue
            } else {
                defaultValue
            }
            
            cursor.close()
            db.close()
            return value
        } catch (e: Exception) {
            return defaultValue
        }
    }
    
    private fun isInLockTaskMode(context: Context): Boolean {
        return try {
            val activityManager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            activityManager.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
        } catch (e: Exception) {
            Log.e(TAG, "Failed to check lock task mode: ${e.message}")
            false
        }
    }
}
