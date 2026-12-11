package com.freekiosk

import android.content.Context
import android.content.pm.PackageManager
import android.os.SystemClock

/**
 * Centralized whitelist of safe Android/Google system helper packages allowed
 * inside Lock Task mode and exempted from kiosk foreground-relaunch guards.
 *
 * Allows Google Sign-In flows, runtime permission dialogs, credential manager,
 * document pickers, WebView, captive portal login, and package installer dialogs
 * without exposing Settings, OEM launchers, or SystemUI.
 */
object SystemHelperPackages {

    private const val CACHE_TTL_MS = 5 * 60 * 1000L

    private val HELPER_PACKAGES: Set<String> = setOf(
        "com.google.android.gms",
        "com.google.android.gsf",
        "com.google.android.gsf.login",
        "com.google.android.ext.services",
        "com.android.credentialmanager",
        "com.google.android.permissioncontroller",
        "com.android.permissioncontroller",
        "com.google.android.documentsui",
        "com.android.documentsui",
        "com.google.android.providers.media.module",
        "com.android.providers.media.module",
        "com.google.android.webview",
        "com.android.webview",
        "com.google.android.captiveportallogin",
        "com.android.captiveportallogin",
        "com.google.android.packageinstaller",
        "com.android.packageinstaller",
    )

    @Volatile
    private var cachedInstalled: List<String>? = null

    @Volatile
    private var cachedAtElapsedMs: Long = 0L

    fun isSafeSystemHelper(packageName: String?): Boolean {
        return !packageName.isNullOrEmpty() && HELPER_PACKAGES.contains(packageName)
    }

    fun getInstalledPackages(context: Context): List<String> {
        val now = SystemClock.elapsedRealtime()
        val existing = cachedInstalled
        if (existing != null && now - cachedAtElapsedMs < CACHE_TTL_MS) {
            return existing
        }

        val pm = context.packageManager
        val installed = mutableListOf<String>()
        for (pkg in HELPER_PACKAGES) {
            try {
                pm.getPackageInfo(pkg, 0)
                installed.add(pkg)
            } catch (_: PackageManager.NameNotFoundException) {
                // Not present on this device/ROM
            } catch (_: Exception) {
                // Best-effort check
            }
        }
        cachedInstalled = installed
        cachedAtElapsedMs = now
        return installed
    }
}
