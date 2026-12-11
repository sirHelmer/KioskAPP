package com.freekiosk

import android.app.PendingIntent
import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipFile

/**
 * Installs a *managed third-party APK* pushed by FreeKiosk Cloud (OTA).
 *
 * Distinct from [UpdateModule], which self-updates FreeKiosk from GitHub and is
 * gated by ENABLE_SELF_UPDATE. This module downloads an arbitrary APK over an
 * authenticated URL and installs it **silently via the PackageInstaller session
 * API**, which only succeeds in Device Owner mode (a kiosk cannot show the
 * system install prompt). The silent-install path mirrors UpdateModule.installApk().
 */
class ManagedAppInstallerModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "ManagedAppInstaller"

    companion object {
        private const val TAG = "ManagedAppInstaller"
        private const val INSTALL_ACTION = "com.freekiosk.MANAGED_APP_INSTALL_RESULT"
        private const val UNINSTALL_ACTION = "com.freekiosk.MANAGED_APP_UNINSTALL_RESULT"
        private const val MIN_APK_BYTES = 50_000L // anything smaller is almost certainly an HTML error page
        private val PACKAGE_NAME_REGEX = Regex("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+$")
        private val PROTECTED_PACKAGES = setOf(
            "android",
            "com.android.systemui",
            "com.android.settings",
            "com.android.vending",
            "com.google.android.gms",
            "com.android.providers.settings",
        )
        private const val MAX_SPLIT_ENTRIES = 32
        private const val MAX_SPLIT_UNCOMPRESSED_BYTES = 512L * 1024L * 1024L
    }

    @ReactMethod
    fun isDeviceOwner(promise: Promise) {
        try {
            val dpm = reactApplicationContext
                .getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
            promise.resolve(dpm.isDeviceOwnerApp(reactApplicationContext.packageName))
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    /**
     * Download [downloadUrl] (with an optional `Authorization: Bearer <authToken>`
     * header) and install it silently. Rejects if not Device Owner, on download
     * failure, or on install failure. Resolves with `{status, package}` on success.
     */
    @ReactMethod
    fun installFromUrl(
        downloadUrl: String,
        authToken: String?,
        expectedPackage: String?,
        promise: Promise,
    ) {
        Thread {
            var apkFile: File? = null
            try {
                val dpm = reactApplicationContext
                    .getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
                if (!dpm.isDeviceOwnerApp(reactApplicationContext.packageName)) {
                    promise.reject(
                        "NOT_DEVICE_OWNER",
                        "Silent install requires Device Owner mode.",
                    )
                    return@Thread
                }
                if (downloadUrl.isEmpty()) {
                    promise.reject("BAD_URL", "Download URL is empty.")
                    return@Thread
                }
                // A silent Device Owner install is a full-privilege operation, so the caller
                // must declare which package it expects; we verify the downloaded APK against
                // it below before committing (defends against a swapped/malicious APK).
                if (expectedPackage.isNullOrEmpty()) {
                    promise.reject("BAD_PACKAGE", "expectedPackage is required for a silent install.")
                    return@Thread
                }

                apkFile = downloadApk(downloadUrl, authToken)
                // Support both standalone .apk and Split APK bundles (.apks/.xapk/.zip)
                val (apkFiles, cleanupDir) = prepareApkFiles(apkFile, expectedPackage)
                // installSilently owns the promise and file cleanup from here (async via receiver).
                installSilently(apkFiles, cleanupDir, apkFile, expectedPackage, promise)
            } catch (e: Exception) {
                android.util.Log.e(TAG, "Install error: ${e.message}", e)
                apkFile?.delete()
                promise.reject("INSTALL_ERROR", e.message ?: "Unknown install error", e)
            }
        }.start()
    }

    private fun downloadApk(downloadUrl: String, authToken: String?): File {
        // Enforce HTTPS: this APK is installed silently with Device Owner privileges, so a
        // cleartext download (which the app otherwise permits) would let a network MITM swap
        // in a malicious APK. HttpURLConnection does not auto-follow cross-protocol redirects
        // (https -> http), so validating the initial scheme is sufficient; a downgrade redirect
        // surfaces as a non-2xx response and is rejected below.
        val parsed = URL(downloadUrl)
        if (!parsed.protocol.equals("https", ignoreCase = true)) {
            throw RuntimeException("Refusing non-HTTPS APK download URL (scheme: ${parsed.protocol}).")
        }
        val conn = (parsed.openConnection() as HttpURLConnection).apply {
            connectTimeout = 30_000
            readTimeout = 120_000
            requestMethod = "GET"
            instanceFollowRedirects = true
            if (!authToken.isNullOrEmpty()) {
                setRequestProperty("Authorization", "Bearer $authToken")
            }
            setRequestProperty("Accept", "application/vnd.android.package-archive")
            setRequestProperty("User-Agent", "FreeKiosk-ManagedInstaller")
        }

        try {
            conn.connect()
            if (conn.responseCode !in 200..299) {
                throw RuntimeException("Download failed: HTTP ${conn.responseCode}")
            }

            val dir = File(reactApplicationContext.cacheDir, "managed_apks").apply { mkdirs() }
            dir.listFiles()?.forEach { it.delete() } // clean up previous downloads
            val outFile = File(dir, "managed-${System.currentTimeMillis()}.apk")

            conn.inputStream.use { input ->
                outFile.outputStream().use { output -> input.copyTo(output) }
            }

            if (outFile.length() < MIN_APK_BYTES) {
                val size = outFile.length()
                outFile.delete()
                throw RuntimeException("Downloaded file too small ($size bytes); likely not an APK.")
            }
            return outFile
        } finally {
            conn.disconnect()
        }
    }

    /**
     * Validate [downloadedFile] as either a single APK or a Split APK ZIP archive (.apks/.xapk/.zip).
     * Every split APK inside an archive is verified against [expectedPackage] before commit.
     */
    private fun prepareApkFiles(
        downloadedFile: File,
        expectedPackage: String?,
    ): Pair<List<File>, File?> {
        if (expectedPackage.isNullOrEmpty()) {
            throw RuntimeException("expectedPackage is required for a silent install.")
        }
        val pm = reactApplicationContext.packageManager
        val singleInfo = pm.getPackageArchiveInfo(downloadedFile.absolutePath, 0)
        if (singleInfo != null) {
            if (singleInfo.packageName != expectedPackage) {
                throw RuntimeException(
                    "APK package mismatch: downloaded ${singleInfo.packageName}, expected $expectedPackage.",
                )
            }
            return Pair(listOf(downloadedFile), null)
        }

        val extractDir = File(
            reactApplicationContext.cacheDir,
            "managed_apks/split-${System.currentTimeMillis()}",
        ).apply { mkdirs() }
        val extractRootCanonical = extractDir.canonicalPath + File.separator
        val extractedApks = mutableListOf<File>()

        try {
            ZipFile(downloadedFile).use { zip ->
                val entries = zip.entries()
                var totalBytes = 0L
                val seenNames = mutableSetOf<String>()

                while (entries.hasMoreElements()) {
                    val entry = entries.nextElement()
                    if (entry.isDirectory) continue
                    val baseName = File(entry.name).name
                    if (!baseName.endsWith(".apk", ignoreCase = true)) continue
                    if (extractedApks.size >= MAX_SPLIT_ENTRIES) {
                        throw RuntimeException("Too many APK entries in split archive (max $MAX_SPLIT_ENTRIES).")
                    }
                    if (!seenNames.add(baseName)) {
                        throw RuntimeException("Duplicate APK entry name in split archive: $baseName")
                    }

                    val outFile = File(extractDir, baseName)
                    if (!outFile.canonicalPath.startsWith(extractRootCanonical)) {
                        throw RuntimeException("Blocked unsafe ZIP entry path: ${entry.name}")
                    }

                    zip.getInputStream(entry).use { input ->
                        outFile.outputStream().use { output ->
                            val buffer = ByteArray(16 * 1024)
                            while (true) {
                                val read = input.read(buffer)
                                if (read <= 0) break
                                totalBytes += read
                                if (totalBytes > MAX_SPLIT_UNCOMPRESSED_BYTES) {
                                    throw RuntimeException("Split archive exceeds maximum uncompressed size.")
                                }
                                output.write(buffer, 0, read)
                            }
                        }
                    }

                    val splitInfo = pm.getPackageArchiveInfo(outFile.absolutePath, 0)
                        ?: throw RuntimeException("Invalid split APK inside archive: $baseName")
                    if (splitInfo.packageName != expectedPackage) {
                        throw RuntimeException(
                            "Split APK mismatch ($baseName): found ${splitInfo.packageName}, expected $expectedPackage.",
                        )
                    }
                    extractedApks.add(outFile)
                }
            }

            if (extractedApks.isEmpty()) {
                throw RuntimeException("Downloaded file is not a valid APK and contains no .apk splits.")
            }

            return Pair(extractedApks, extractDir)
        } catch (e: Exception) {
            extractDir.deleteRecursively()
            throw e
        }
    }

    private fun installSilently(
        apkFiles: List<File>,
        cleanupDir: File?,
        downloadedFile: File,
        expectedPackage: String?,
        promise: Promise,
    ) {
        val context = reactApplicationContext
        val packageInstaller = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(
            PackageInstaller.SessionParams.MODE_FULL_INSTALL
        )
        if (!expectedPackage.isNullOrEmpty()) {
            params.setAppPackageName(expectedPackage)
        }

        val sessionId = packageInstaller.createSession(params)
        val session = packageInstaller.openSession(sessionId)
        try {
            for (apk in apkFiles) {
                session.openWrite(apk.name, 0, apk.length()).use { output ->
                    apk.inputStream().use { input -> input.copyTo(output) }
                    session.fsync(output)
                }
            }
        } catch (e: Exception) {
            session.abandon()
            cleanupDir?.deleteRecursively()
            downloadedFile.delete()
            throw e
        }

        // Per-session broadcast carries the PackageInstaller result back to us so
        // we can resolve/reject the JS promise.
        val action = "$INSTALL_ACTION.$sessionId"
        val settled = AtomicBoolean(false)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context?, intent: Intent?) {
                if (!settled.compareAndSet(false, true)) return
                try { context.unregisterReceiver(this) } catch (_: Exception) {}
                cleanupDir?.deleteRecursively()
                downloadedFile.delete()

                val status = intent?.getIntExtra(
                    PackageInstaller.EXTRA_STATUS,
                    PackageInstaller.STATUS_FAILURE,
                ) ?: PackageInstaller.STATUS_FAILURE
                val message = intent?.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""

                if (status == PackageInstaller.STATUS_SUCCESS) {
                    val result = Arguments.createMap().apply {
                        putString("status", "success")
                        putString("package", expectedPackage ?: "")
                    }
                    promise.resolve(result)
                } else {
                    promise.reject("INSTALL_FAILED", "Install failed (status $status): $message")
                }
            }
        }
        val filter = IntentFilter(action)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(receiver, filter)
        }

        val intent = Intent(action).setPackage(context.packageName)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE
        } else {
            0
        }
        val pendingIntent = PendingIntent.getBroadcast(context, sessionId, intent, flags)
        session.commit(pendingIntent.intentSender)
        session.close()
    }

    /**
     * Silently uninstall [packageName] via PackageInstaller (requires Device Owner).
     * Refuses own package and core protected system packages.
     */
    @ReactMethod
    fun uninstallPackage(packageName: String, promise: Promise) {
        Thread {
            try {
                val context = reactApplicationContext
                val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
                if (!dpm.isDeviceOwnerApp(context.packageName)) {
                    promise.reject(
                        "NOT_DEVICE_OWNER",
                        "Silent uninstall requires Device Owner mode.",
                    )
                    return@Thread
                }

                val target = packageName.trim()
                if (target.isEmpty() || !PACKAGE_NAME_REGEX.matches(target)) {
                    promise.reject("BAD_PACKAGE", "Invalid package name.")
                    return@Thread
                }

                if (target == context.packageName || target in PROTECTED_PACKAGES) {
                    promise.reject(
                        "PROTECTED_PACKAGE",
                        "Refusing to uninstall protected or own package: $target",
                    )
                    return@Thread
                }

                try {
                    context.packageManager.getPackageInfo(target, 0)
                } catch (_: PackageManager.NameNotFoundException) {
                    promise.reject("PACKAGE_NOT_FOUND", "Package is not installed: $target")
                    return@Thread
                }

                val action = "$UNINSTALL_ACTION.${System.currentTimeMillis()}.${target.hashCode()}"
                val settled = AtomicBoolean(false)
                val receiver = object : BroadcastReceiver() {
                    override fun onReceive(c: Context?, intent: Intent?) {
                        if (!settled.compareAndSet(false, true)) return
                        try { context.unregisterReceiver(this) } catch (_: Exception) {}

                        val status = intent?.getIntExtra(
                            PackageInstaller.EXTRA_STATUS,
                            PackageInstaller.STATUS_FAILURE,
                        ) ?: PackageInstaller.STATUS_FAILURE
                        val message = intent?.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""

                        if (status == PackageInstaller.STATUS_SUCCESS) {
                            val result = Arguments.createMap().apply {
                                putString("status", "success")
                                putString("package", target)
                            }
                            promise.resolve(result)
                        } else {
                            promise.reject("UNINSTALL_FAILED", "Uninstall failed (status $status): $message")
                        }
                    }
                }

                val filter = IntentFilter(action)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
                } else {
                    context.registerReceiver(receiver, filter)
                }

                val intent = Intent(action).setPackage(context.packageName)
                val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    PendingIntent.FLAG_MUTABLE
                } else {
                    0
                }
                val pendingIntent = PendingIntent.getBroadcast(
                    context,
                    target.hashCode(),
                    intent,
                    flags,
                )
                context.packageManager.packageInstaller.uninstall(target, pendingIntent.intentSender)
            } catch (e: Exception) {
                android.util.Log.e(TAG, "Uninstall error: ${e.message}", e)
                promise.reject("UNINSTALL_ERROR", e.message ?: "Unknown uninstall error", e)
            }
        }.start()
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for RN built-in EventEmitter calls
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for RN built-in EventEmitter calls
    }
}
