package com.freekiosk

import android.app.admin.DevicePolicyManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LockTaskPolicyHelperTest {

  @Test
  fun `shouldDisableStatusBar follows inverse of allowNotifications`() {
    assertTrue(LockTaskPolicyHelper.shouldDisableStatusBar(false))
    assertFalse(LockTaskPolicyHelper.shouldDisableStatusBar(true))
  }

  @Test
  fun `shouldEnableMultiAppHome only in external_app multi mode with defaultLauncher`() {
    assertTrue(LockTaskPolicyHelper.shouldEnableMultiAppHome("external_app", "multi", true))
    assertFalse(LockTaskPolicyHelper.shouldEnableMultiAppHome("external_app", "single", true))
    assertFalse(LockTaskPolicyHelper.shouldEnableMultiAppHome("webview", "multi", true))
    assertFalse(LockTaskPolicyHelper.shouldEnableMultiAppHome("external_app", "multi", false))
  }

  @Test
  fun `multi-app mode enables Home and Overview without exposing Notifications when notifications are disabled`() {
    val features = LockTaskPolicyHelper.computeLockTaskFeatures(
      allowPowerButton = true,
      allowNotifications = false,
      allowSystemInfo = true,
      allowMultiAppHome = true,
      screenLockCompat = false,
    )

    assertTrue((features and DevicePolicyManager.LOCK_TASK_FEATURE_HOME) != 0)
    assertTrue((features and DevicePolicyManager.LOCK_TASK_FEATURE_OVERVIEW) != 0)
    assertTrue((features and DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS) != 0)
    assertTrue((features and DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO) != 0)
    assertEquals(0, features and DevicePolicyManager.LOCK_TASK_FEATURE_NOTIFICATIONS)
    assertEquals(0, features and DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD)
  }

  @Test
  fun `disabling notifications without multi-app home hides Home and Notifications`() {
    val features = LockTaskPolicyHelper.computeLockTaskFeatures(
      allowPowerButton = false,
      allowNotifications = false,
      allowSystemInfo = false,
      allowMultiAppHome = false,
      screenLockCompat = false,
    )

    assertEquals(0, features and DevicePolicyManager.LOCK_TASK_FEATURE_HOME)
    assertEquals(0, features and DevicePolicyManager.LOCK_TASK_FEATURE_OVERVIEW)
    assertEquals(0, features and DevicePolicyManager.LOCK_TASK_FEATURE_NOTIFICATIONS)
    assertEquals(0, features and DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS)
    assertEquals(0, features and DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO)
  }

  @Test
  fun `enabling notifications includes Home, Notifications, and Keyguard when requested`() {
    val features = LockTaskPolicyHelper.computeLockTaskFeatures(
      allowPowerButton = true,
      allowNotifications = true,
      allowSystemInfo = false,
      allowMultiAppHome = false,
      screenLockCompat = true,
    )

    assertTrue((features and DevicePolicyManager.LOCK_TASK_FEATURE_NOTIFICATIONS) != 0)
    assertTrue((features and DevicePolicyManager.LOCK_TASK_FEATURE_HOME) != 0)
    assertTrue((features and DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD) != 0)
  }
}
