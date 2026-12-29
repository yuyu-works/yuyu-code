package com.anzhiyu.yuyucode.android.system

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.settings.formatReportFailure
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountNetworkException
import com.anzhiyu.yuyucode.kit.account.AccountNotSignedInException
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountServiceException
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.submitReport
import com.anzhiyu.yuyucode.kit.model.ReportNotBuiltException
import com.anzhiyu.yuyucode.kit.model.ReportNotSubmittedException
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Path
import java.util.zip.ZipInputStream

class DiagnosticBundleTest {

    private lateinit var savedLocale: String

    @BeforeEach
    fun setUp() {
        savedLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedLocale
    }

    @Test
    fun `packDiagnosticBundle writes device json and starts with zip local file header when no logs exist`(@TempDir tempDir: Path) {
        val missingLog = File(tempDir.toFile(), "app.log")
        val missingCrash = File(tempDir.toFile(), "last_crash.txt")
        val facts = mapOf(
            "app" to "0.0.11 (11)",
            "system" to "Android 15 (API 35)",
            "model" to "Google Pixel 9",
        )

        val zip = packDiagnosticBundle(
            deviceFacts = facts,
            logFile = missingLog,
            crashFile = missingCrash,
            includeLog = true,
            includeCrash = false,
        )

        assertZipLocalHeader(zip)
        val entries = unzipEntries(zip)
        assertEquals(setOf("device.json"), entries.keys)
        val parsed = Json.parseToJsonElement(entries.getValue("device.json").toString(Charsets.UTF_8)).jsonObject
        assertEquals("0.0.11 (11)", parsed["app"]?.jsonPrimitive?.content)
        assertEquals("Android 15 (API 35)", parsed["system"]?.jsonPrimitive?.content)
        assertEquals("Google Pixel 9", parsed["model"]?.jsonPrimitive?.content)
    }

    @Test
    fun `packDiagnosticBundle respects includeLog and includeCrash toggles`(@TempDir tempDir: Path) {
        val logFile = File(tempDir.toFile(), "app.log").apply { writeText("12:00:00 [relay] connected\n") }
        val crashFile = File(tempDir.toFile(), "last_crash.txt").apply { writeText("java.lang.IllegalStateException\n") }
        val facts = mapOf("app" to "0.0.11 (11)", "system" to "Android 15", "model" to "Pixel")

        val factsOnly = packDiagnosticBundle(
            deviceFacts = facts,
            logFile = logFile,
            crashFile = crashFile,
            includeLog = false,
            includeCrash = false,
        )
        assertZipLocalHeader(factsOnly)
        assertEquals(setOf("device.json"), unzipEntries(factsOnly).keys)

        val logOnly = packDiagnosticBundle(
            deviceFacts = facts,
            logFile = logFile,
            crashFile = crashFile,
            includeLog = true,
            includeCrash = false,
        )
        assertZipLocalHeader(logOnly)
        val logOnlyEntries = unzipEntries(logOnly)
        assertEquals(setOf("device.json", "android.log"), logOnlyEntries.keys)
        assertEquals("12:00:00 [relay] connected\n", logOnlyEntries.getValue("android.log").toString(Charsets.UTF_8))

        val full = packDiagnosticBundle(
            deviceFacts = facts,
            logFile = logFile,
            crashFile = crashFile,
            includeLog = true,
            includeCrash = true,
        )
        assertZipLocalHeader(full)
        val fullEntries = unzipEntries(full)
        assertEquals(setOf("device.json", "android.log", "crash.txt"), fullEntries.keys)
        assertEquals("java.lang.IllegalStateException\n", fullEntries.getValue("crash.txt").toString(Charsets.UTF_8))
    }

    @Test
    fun `packDiagnosticBundle takes the credentials of company sign-ins out`(@TempDir tempDir: Path) {
        val line = "refused: Bearer yca_1a-B_2 for refresh_token=ycr_3%2F4"
        val logFile = File(tempDir.toFile(), "app.log").apply { writeText("12:00:00 [account] $line\n") }
        val crashFile = File(tempDir.toFile(), "last_crash.txt").apply { writeText("IllegalStateException: $line\n") }
        val zip = packDiagnosticBundle(
            deviceFacts = mapOf("app" to "0.0.11 (11)"),
            logFile = logFile,
            crashFile = crashFile,
            includeLog = true,
            includeCrash = true,
        )
        val entries = unzipEntries(zip).mapValues { it.value.toString(Charsets.UTF_8) }
        val masked = "refused: Bearer yca_*** for refresh_token=ycr_***"
        assertEquals("12:00:00 [account] $masked\n", entries["android.log"])
        assertEquals("IllegalStateException\n", entries["crash.txt"])
    }

    @Test
    fun `report keeps event times and stack frames with diagnostic details only`(@TempDir dir: Path) {
        val log = dir.resolve("app.log").toFile().apply {
            writeText(
                "12:00:00.123 [relay] connected direct sample.example 51760 via workstation.local direct samplebox 51234\n" +
                    "12:00:00.124 [relay] [fd00::51]:8000 fe80::42%wlan0 10.0.0.1 wss://relay.example/p?q=1\n" +
                    "12:00:00.125 [relay] /home/demo/test C:\\Users\\Example\\test user@example.org\n" +
                    "12:00:00.126 [notifications] Could not read the notification choices: sample details\n" +
                    "another line of details\n",
            )
        }
        val crash = dir.resolve("last_crash.txt").toFile().apply {
            writeText(
                "2026-12-01 12:00:01 [private thread name]\n" +
                    "java.lang.IllegalArgumentException: custom message\nmore message text\n" +
                    "\tat example.Screen.load(Screen.kt:42)\n" +
                    "Caused by: java.io.IOException: sample cause\n",
            )
        }
        val facts = mapOf("computers" to "0.2.17, mirror.local")
        val entries = unzipEntries(packDiagnosticBundle(facts, log, crash, true, true))
        val device = entries.getValue("device.json").decodeToString()
        assertTrue(device.contains("0.2.17"))
        assertFalse(device.contains("mirror.local"))
        val events = entries.getValue("android.log").decodeToString()
        assertTrue(events.contains("12:00:00.123 [relay] connected"))
        val privateDetails = listOf(
            "sample", "workstation", "fd00", "fe80", "wlan0", "10.0", "relay.example",
            "/home", "demo", "Example", "user@", "details",
        )
        for (text in privateDetails) {
            assertFalse(events.contains(text), text)
        }
        val stack = entries.getValue("crash.txt").decodeToString()
        assertTrue(stack.contains("java.lang.IllegalArgumentException"))
        assertTrue(stack.contains("at example.Screen.load(Screen.kt:42)"))
        assertTrue(stack.contains("Caused by: java.io.IOException"))
        for (text in listOf("message", "sample cause", "private thread")) {
            assertFalse(stack.contains(text), text)
        }
    }

    @Test
    fun `packDiagnosticBundle packages screenshots under screenshots directory and enforces limits`(@TempDir tempDir: Path) {
        val logFile = File(tempDir.toFile(), "app.log").apply { writeText("12:00:00 [ui] opened\n") }
        val facts = mapOf("app" to "0.0.16 (16)", "system" to "Android 15 (API 35)", "model" to "Pixel 9")
        val pngBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2)
        val jpgBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 3, 4)

        val zip = packDiagnosticBundle(
            deviceFacts = facts,
            logFile = logFile,
            crashFile = null,
            includeLog = true,
            includeCrash = false,
            screenshots = listOf(
                DiagnosticScreenshot(fileExtension = "png", bytes = pngBytes),
                DiagnosticScreenshot(fileExtension = "jpeg", bytes = jpgBytes),
                DiagnosticScreenshot(fileExtension = "jpg", bytes = byteArrayOf()), // skipped empty
                DiagnosticScreenshot(fileExtension = "png", bytes = byteArrayOf(5, 6)),
                DiagnosticScreenshot(fileExtension = "jpg", bytes = byteArrayOf(7, 8)),
                DiagnosticScreenshot(fileExtension = "jpg", bytes = byteArrayOf(9, 10)), // 5th valid truncated
            ),
        )

        assertZipLocalHeader(zip)
        val entries = unzipEntries(zip)
        assertEquals(
            setOf(
                "device.json",
                "android.log",
                "screenshots/screenshot-1.png",
                "screenshots/screenshot-2.jpg",
                "screenshots/screenshot-3.png",
                "screenshots/screenshot-4.jpg",
            ),
            entries.keys,
        )
        assertArrayEquals(pngBytes, entries.getValue("screenshots/screenshot-1.png"))
        assertArrayEquals(jpgBytes, entries.getValue("screenshots/screenshot-2.jpg"))
        assertArrayEquals(byteArrayOf(5, 6), entries.getValue("screenshots/screenshot-3.png"))
        assertArrayEquals(byteArrayOf(7, 8), entries.getValue("screenshots/screenshot-4.jpg"))

        // Every packaged path matches the backend relative-path convention.
        for (path in entries.keys) {
            assertFalse(path.startsWith("/"))
            assertFalse(path.contains("\\"))
            assertFalse(path.split("/").any { it.isEmpty() || it == "." || it == ".." })
        }

        // Oversized screenshot (> 2 MB) is rejected defensively.
        assertThrows(IllegalArgumentException::class.java) {
            packDiagnosticBundle(
                deviceFacts = facts,
                logFile = null,
                crashFile = null,
                includeLog = false,
                includeCrash = false,
                screenshots = listOf(
                    DiagnosticScreenshot(
                        fileExtension = "jpg",
                        bytes = ByteArray(MAX_REPORT_SCREENSHOT_BYTES + 1) { 1 },
                    ),
                ),
            )
        }
    }

    @Test
    fun `phone and host report quotas prefer the server message and otherwise use the app language`() = runTest {
        suspend fun failures(message: String?): List<Throwable> {
            val detail = message?.let { ",\"message\":\"$it\"" }.orEmpty()
            val service = AccountService(fetcher = {
                val body = """{"error":"report_quota_exceeded","error_description":"Forbidden"$detail}"""
                AccountHttpResponse(403, body.toByteArray())
            })
            val channel = FixtureChannel().respondJson(
                "host.submitReport", """{"ok":false,"reason":"report_quota_exceeded"$detail}""",
            )
            return listOf(
                runCatching { service.submitReport("token", byteArrayOf(), "test", "1", "android") }.exceptionOrNull()!!,
                runCatching { HostClient(channel).submitReport("ref") }.exceptionOrNull()!!,
            )
        }
        for (error in failures("Delete a report.")) {
            assertEquals("Delete a report.", formatReportFailure(error))
        }
        for (error in failures(null) + failures(" ") + failures("report_quota_exceeded")) {
            YuyuStrings.currentLocale = "en"
            assertTrue(formatReportFailure(error).contains("My account › Feedback"))
            YuyuStrings.currentLocale = "zh-CN"
            assertTrue(formatReportFailure(error).contains("我的账号 › 反馈"))
        }
    }

    @Test
    fun `formatReportFailure maps account and host submission errors to localized copy`() {
        assertEquals(
            "Too many reports for now. Try again later.",
            formatReportFailure(AccountServiceException("rate_limited", "Slow down", 429)),
        )
        assertEquals(
            "The bundle is too large to send.",
            formatReportFailure(AccountServiceException("report_too_large", "Too big", 413)),
        )
        assertEquals(
            "The report wasn't sent. Try again.",
            formatReportFailure(AccountServiceException("invalid_request", "bad zip", 400)),
        )
        assertEquals(
            "Couldn't reach Yuyu Code. Try again.",
            formatReportFailure(AccountNetworkException("timeout")),
        )
        assertEquals(
            "Sign in to Yuyu Code under You to send a report from this device.",
            formatReportFailure(AccountNotSignedInException()),
        )
        val hostSignedOut = formatReportFailure(ReportNotSubmittedException("signed_out"), hostName = "Mac Studio")
        assertTrue(hostSignedOut.contains("Mac Studio"))
        assertFalse(hostSignedOut.contains("提交诊断报告失败"))

        val hostPackFailed = formatReportFailure(ReportNotBuiltException("too_large"), hostName = "Mac Studio")
        assertEquals("The bundle is too large. Pick a shorter range or fewer extras.", hostPackFailed)
    }

    private fun assertZipLocalHeader(bytes: ByteArray) {
        assertTrue(bytes.size >= 4, "ZIP archive must contain at least 4 bytes")
        assertEquals(0x50.toByte(), bytes[0], "Expected ZIP local file header byte 0 ('P')")
        assertEquals(0x4b.toByte(), bytes[1], "Expected ZIP local file header byte 1 ('K')")
        assertEquals(0x03.toByte(), bytes[2], "Expected ZIP local file header byte 2 (0x03)")
        assertEquals(0x04.toByte(), bytes[3], "Expected ZIP local file header byte 3 (0x04)")
    }

    private fun unzipEntries(bytes: ByteArray): Map<String, ByteArray> {
        val entries = LinkedHashMap<String, ByteArray>()
        ZipInputStream(ByteArrayInputStream(bytes)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                entries[entry.name] = zis.readBytes()
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
        return entries
    }
}
