package com.anzhiyu.yuyucode.kit.update

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AppUpdateTest {
    @Test
    fun `semver comparison handles multi-digit versions and prereleases`() {
        assertTrue(AppUpdateHelper.isNewer("0.0.3", "0.0.2"))
        assertTrue(AppUpdateHelper.isNewer("0.0.10", "0.0.2"))
        assertTrue(AppUpdateHelper.isNewer("0.1.0", "0.0.99"))
        assertTrue(AppUpdateHelper.isNewer("v1.0.0", "0.9.9"))
        assertFalse(AppUpdateHelper.isNewer("0.0.2", "0.0.2"))
        assertFalse(AppUpdateHelper.isNewer("0.0.1", "0.0.2"))
        assertTrue(AppUpdateHelper.isNewer("0.0.3", "0.0.3-beta.1"))
        assertFalse(AppUpdateHelper.isNewer("0.0.3-beta.1", "0.0.3"))
        assertFalse(AppUpdateHelper.isNewer("not-a-version", "0.0.2"))
    }

    @Test
    fun `parseLatestJson validates trusted host and sha256`() {
        val validSha = "a".repeat(64)
        val json = """
            {
              "version": "0.0.3",
              "tag": "v0.0.3",
              "publishedAt": 1795620000000,
              "url": "https://yuyu-code-download.anzhiyu.com/android/download/v0.0.3/YuyuCode.apk",
              "size": 15518548,
              "sha256": "$validSha",
              "notes": "## English\n- **In-app updates**: Check and install.\n\n## 简体中文\n- **在线更新**：自动检查并安装。"
            }
        """.trimIndent()
        val parsed = AppUpdateHelper.parseLatestJson(json)
        assertNotNull(parsed)
        assertEquals("0.0.3", parsed!!.version)
        assertEquals("v0.0.3", parsed.tag)
        assertEquals(15518548L, parsed.sizeBytes)
        assertEquals(validSha, parsed.sha256)
        assertEquals(listOf("In-app updates: Check and install."), parsed.localizedHighlights(chinese = false))
        assertEquals(listOf("在线更新：自动检查并安装。"), parsed.localizedHighlights(chinese = true))

        // 非官方域名必须拒绝
        val untrusted = json.replace("yuyu-code-download.anzhiyu.com", "evil.example")
        assertNull(AppUpdateHelper.parseLatestJson(untrusted))

        // HTTP 明文下载必须拒绝
        val insecure = json.replace("https://", "http://")
        assertNull(AppUpdateHelper.parseLatestJson(insecure))

        // 非法 SHA-256 必须拒绝
        val badSha = json.replace(validSha, "short")
        assertNull(AppUpdateHelper.parseLatestJson(badSha))
    }

    @Test
    fun `a redirect may lead to the hosts downloads are served from`() {
        for (host in listOf(
            "yuyu-code-download.anzhiyu.com",
            "codestatic.anzhiyu.site",
            "github.com",
            "release-assets.githubusercontent.com",
            "objects.githubusercontent.com",
        )) {
            assertTrue(AppUpdateHelper.isTrustedRedirectUrl("https://$host/dl/YuyuCode.apk"), host)
        }
        // The feed itself may still name only the download service.
        assertFalse(AppUpdateHelper.isTrustedDownloadUrl("https://github.com/YuyuCode.apk"))
    }

    @Test
    fun `a redirect to a lookalike host is refused`() {
        for (host in listOf(
            "anzhiyu.site",
            "evil.codestatic.anzhiyu.site",
            "codestatic.anzhiyu.site.evil.example",
            "gist.github.com",
            "notgithub.com",
            "raw.githubusercontent.com",
            "github.com@evil.example",
        )) {
            assertFalse(AppUpdateHelper.isTrustedRedirectUrl("https://$host/dl/YuyuCode.apk"), host)
        }
    }

    @Test
    fun `a redirect to plain http is refused`() {
        assertFalse(AppUpdateHelper.isTrustedRedirectUrl("http://github.com/YuyuCode.apk"))
        assertFalse(AppUpdateHelper.isTrustedRedirectUrl("http://codestatic.anzhiyu.site/dl/YuyuCode.apk"))
    }

    @Test
    fun `sha256 verification and updater user agent`() {
        val actual = AppUpdateHelper.sha256Hex("hello kettu".toByteArray())
        assertTrue(AppUpdateHelper.verifySha256(actual, actual.uppercase()))
        assertFalse(AppUpdateHelper.verifySha256(actual, "0".repeat(64)))
        assertFalse(AppUpdateHelper.verifySha256(actual, null))

        assertEquals(
            "Yuyu-Code/0.0.3 (android; arm64_v8a)",
            AppUpdateHelper.buildUserAgent("v0.0.3", "arm64-v8a"),
        )
    }

    @Test
    fun `rejects over-long numeric version segments and compares prereleases by semver rules`() {
        val overflowVersion = "99999999999999999999.0.0"
        assertFalse(AppUpdateHelper.isValidVersion(overflowVersion))
        assertFalse(AppUpdateHelper.isNewer(overflowVersion, "0.0.42"))
        assertFalse(AppUpdateHelper.isValidVersion("1.0.0-alpha..1"))
        assertFalse(AppUpdateHelper.isValidVersion("1.0.0-.alpha"))
        assertFalse(AppUpdateHelper.isValidVersion("1.0.0-alpha."))
        assertFalse(AppUpdateHelper.isValidVersion("1.0.0-"))

        val validSha = "b".repeat(64)
        val overflowJson = """
            {
              "version": "$overflowVersion",
              "tag": "v$overflowVersion",
              "publishedAt": 1795620000000,
              "url": "https://yuyu-code-download.anzhiyu.com/android/download/v1/YuyuCode.apk",
              "size": 1024,
              "sha256": "$validSha"
            }
        """.trimIndent()
        assertNull(AppUpdateHelper.parseLatestJson(overflowJson))

        // SemVer 2.0.0 section 11.4 precedence chain.
        val ordered = listOf(
            "1.0.0-1",
            "1.0.0-alpha",
            "1.0.0-alpha.1",
            "1.0.0-alpha.beta",
            "1.0.0-beta",
            "1.0.0-beta.2",
            "1.0.0-beta.10",
            "1.0.0-beta.11",
            "1.0.0-beta.99999999999999999999",
            "1.0.0-rc.1",
            "1.0.0",
        )
        for (i in ordered.indices) {
            assertEquals(0, AppUpdateHelper.compareVersions(ordered[i], ordered[i]))
            for (j in (i + 1) until ordered.size) {
                assertTrue(
                    AppUpdateHelper.compareVersions(ordered[j], ordered[i]) > 0,
                    "Expected ${ordered[j]} > ${ordered[i]}",
                )
                assertTrue(
                    AppUpdateHelper.compareVersions(ordered[i], ordered[j]) < 0,
                    "Expected ${ordered[i]} < ${ordered[j]}",
                )
                assertTrue(AppUpdateHelper.isNewer(ordered[j], ordered[i]))
                assertFalse(AppUpdateHelper.isNewer(ordered[i], ordered[j]))
            }
        }
    }
}
