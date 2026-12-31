package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class ExternalLinkGuardTest {
    /** Files that may start a viewer themselves, and what they hand it. */
    private val allowed = setOf(
        "ui/common/ExternalLinks.kt", // web links, after asking the active server's policy
        "app/AppModel.kt", // the sign-in page of the active server
        "system/AppShortcutsController.kt", // links back into this app
        "system/ApkInstaller.kt", // a downloaded update
        "ui/hosts/HostRemoteFilesAndSyncScreens.kt", // a downloaded file
        "ui/session/SentFiles.kt", // a file the agent sent
    )

    @Test
    fun `every web link leaves through the opener that asks the policy`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        assertTrue(root.isDirectory, "sources not found from ${File("").absolutePath}")
        val launchers = Regex("""\bACTION_VIEW\)|\bCustomTabsIntent\b|\bLocalUriHandler\b|\.ACTION_VIEW,""")
        val others = root.walkTopDown()
            .filter { it.extension == "kt" && launchers.containsMatchIn(it.readText()) }
            .map { it.relativeTo(root).invariantSeparatorsPath }
            .filterNot { it in allowed }
            .sorted()
            .toList()
        assertEquals(emptyList<String>(), others)
    }
}
