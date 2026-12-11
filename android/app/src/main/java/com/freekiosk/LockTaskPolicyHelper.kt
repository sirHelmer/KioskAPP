package com.freekiosk

import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.os.Build

/**
 * Centralizes Device Owner Lock Task feature flags and system status-bar
 * suppression across MainActivity, KioskModule, AppLauncherModule, and BootLockActivity.
 */
object LockTaskPolicyHelper {

    fun shouldDisableStatusBar(allowNotifications: Boolean): Boolean = !allowNotifications

    fun shouldEnableMultiAppHome(
        displayMode: String,
        externalAppMode: String,
        defaultLauncher: Boolean,
    ): Boolean = displayMode == "external_app" && externalAppMode == "multi" && defaultLauncher

    fun computeLockTaskFeatures(
        allowPowerButton: Boolean,
        allowNotifications: Boolean,
        allowSystemInfo: Boolean,
        allowMultiAppHome: Boolean,
        screenLockCompat: Boolean,
    ): Int {
        var lockTaskFeatures = DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS
        if (!allowPowerButton) {
            lockTaskFeatures =
                lockTaskFeatures and DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS.inv()
        }
        if (allowSystemInfo) {
            lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO
        }
        if (allowMultiAppHome) {
            // Expose Home and Recents for the managed Multi-App launcher.
            lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_HOME
            lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_OVERVIEW
        }
        if (allowNotifications) {
            lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_NOTIFICATIONS
            // Android requires HOME when NOTIFICATIONS is enabled
            lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_HOME
        }
        if (screenLockCompat) {
            lockTaskFeatures = lockTaskFeatures or DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD
        }
        return lockTaskFeatures
    }

    fun applyStatusBarPolicy(
        dpm: DevicePolicyManager,
        adminComponent: ComponentName,
        allowNotifications: Boolean,
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        try {
            dpm.setStatusBarDisabled(adminComponent, shouldDisableStatusBar(allowNotifications))
        } catch (e: Exception) {
            android.util.Log.w("LockTaskPolicyHelper", "Failed to apply status bar policy: ${e.message}")
        }
    }
}
