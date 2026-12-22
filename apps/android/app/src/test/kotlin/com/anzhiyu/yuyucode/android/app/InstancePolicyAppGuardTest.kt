package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.system.AppUpdateController
import com.anzhiyu.yuyucode.android.system.AppUpdatePrefs
import com.anzhiyu.yuyucode.android.system.AppUpdateState
import com.anzhiyu.yuyucode.kit.update.AndroidReleaseInfo
import kotlinx.coroutines.Dispatchers
import okhttp3.Call
import okhttp3.Request
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

class InstancePolicyAppGuardTest {

    private class MemoryUpdatePrefs : AppUpdatePrefs {
        private val longs = HashMap<String, Long>()
        private val strings = HashMap<String, String>()
        override fun getLong(key: String, defaultValue: Long): Long = longs[key] ?: defaultValue
        override fun putLong(key: String, value: Long) {
            longs[key] = value
        }
        override fun getString(key: String, defaultValue: String?): String? = strings[key] ?: defaultValue
        override fun putString(key: String, value: String) {
            strings[key] = value
        }
        override fun remove(key: String) {
            longs.remove(key)
            strings.remove(key)
        }
    }

    @Test
    fun `update controller makes zero HTTP requests when updatesAllowed is false`(@TempDir tempDir: File) {
        val httpCalls = AtomicInteger(0)
        val controller = AppUpdateController(
            updatesDir = File(tempDir, "updates"),
            latestUrl = "https://yuyu-code-download.anzhiyu.com/android/latest.json",
            callFactoryProvider = {
                Call.Factory { _: Request ->
                    httpCalls.incrementAndGet()
                    throw AssertionError("HTTP call should never be issued on a private company instance")
                }
            },
            mainDispatcher = Dispatchers.Unconfined,
            ioDispatcher = Dispatchers.Unconfined,
            prefs = MemoryUpdatePrefs(),
            canInstallPackages = { true },
            launchInstaller = { _, _ -> Result.success(Unit) },
            openPermissionSettingsAction = {},
            userAgentProvider = { "test" },
            currentVersionProvider = { "0.10.0" },
            autoCleanupOnInit = false,
            autoRestoreOnInit = false,
            updatesAllowed = { false },
        )

        // Cold-start auto check must be a complete no-op with zero HTTP requests.
        controller.checkForUpdates(manual = false)
        assertEquals(0, httpCalls.get())
        assertEquals(AppUpdateState.Idle, controller.state.value)

        // Manual check must report disabled without making any HTTP request.
        controller.checkForUpdates(manual = true)
        assertEquals(0, httpCalls.get())
        assertTrue(controller.state.value is AppUpdateState.Failed)

        // Download attempt must also make zero HTTP requests.
        controller.downloadAndInstall(
            AndroidReleaseInfo(
                version = "9.9.9",
                tag = "v9.9.9",
                publishedAtMs = 1_750_000_000_000L,
                url = "https://yuyu-code-download.anzhiyu.com/android/yuyu.apk",
                sizeBytes = 1024L,
                sha256 = "a".repeat(64),
                notes = "",
            ),
        )
        assertEquals(0, httpCalls.get())
    }
}
