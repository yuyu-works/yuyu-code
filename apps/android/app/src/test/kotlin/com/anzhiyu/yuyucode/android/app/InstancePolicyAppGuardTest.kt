package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.system.AppUpdateController
import com.anzhiyu.yuyucode.android.system.AppUpdatePrefs
import com.anzhiyu.yuyucode.android.system.AppUpdateState
import com.anzhiyu.yuyucode.kit.update.AndroidReleaseInfo
import kotlinx.coroutines.Dispatchers
import okhttp3.Call
import okhttp3.Request
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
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

    @Test
    fun `instance string catalog formats bilingual placeholders cleanly`() {
        val prev = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "zh-CN"
            val zhValidity = YuyuInstanceStrings.tf("Issued to %@, valid until %@.", "yuyu.co", "2027-01-01")
            assertEquals("签给 yuyu.co，2027-01-01 到期。", zhValidity)
            assertEquals("本次登录还剩约 12 分钟", YuyuInstanceStrings.tf("Session expires in %d min", 12))
            assertEquals("添加公司服务器", YuyuInstanceStrings.t("Add company server"))
            assertEquals("团队自己选", YuyuInstanceStrings.t("Each team decides"))

            YuyuStrings.currentLocale = "en"
            val enValidity = YuyuInstanceStrings.tf("Issued to %@, valid until %@.", "yuyu.co", "2027-01-01")
            assertEquals("Issued to yuyu.co, valid until 2027-01-01.", enValidity)
            assertEquals("Session expires in 12 min", YuyuInstanceStrings.tf("Session expires in %d min", 12))
            assertEquals("Add company server", YuyuInstanceStrings.t("Add company server"))
            assertEquals("Each team decides", YuyuInstanceStrings.t("Each team decides"))
        } finally {
            YuyuStrings.currentLocale = prev
        }
    }

    @Test
    fun `external link policy blocks public URLs on private company servers`() {
        val prev = InstanceExternalLinkPolicy.isAllowed
        try {
            val companyOrigin = "https://yuyu.corp.example"
            val inst = com.anzhiyu.yuyucode.kit.instance.ServerInstance(
                key = com.anzhiyu.yuyucode.kit.instance.ServerInstance.deriveCompanyKey(companyOrigin, "inst-001"),
                instanceId = "inst-001",
                origin = companyOrigin,
                mode = com.anzhiyu.yuyucode.kit.instance.InstanceMode.SELF_HOSTED,
                name = "Corp",
            )
            val policy = com.anzhiyu.yuyucode.kit.instance.InstancePolicyEvaluator.evaluate(
                instance = inst,
                clientVersion = "0.10.0",
                nowMs = 1_750_000_000_000L,
            )
            InstanceExternalLinkPolicy.isAllowed = { url ->
                com.anzhiyu.yuyucode.kit.instance.InstanceEgressGuard.check(
                    url = url,
                    category = com.anzhiyu.yuyucode.kit.instance.EgressCategory.EXTERNAL_LINK,
                    instance = inst,
                    policy = policy,
                ) is com.anzhiyu.yuyucode.kit.instance.EgressDecision.Allowed
            }
            assertFalse(InstanceExternalLinkPolicy.canOpen("https://code.anzhiyu.com/docs/relay/"))
            assertFalse(InstanceExternalLinkPolicy.canOpen("https://github.com/yuyu-works/yuyu-code"))
            assertTrue(InstanceExternalLinkPolicy.canOpen("https://yuyu.corp.example/docs"))
        } finally {
            InstanceExternalLinkPolicy.isAllowed = prev
        }
    }
}
