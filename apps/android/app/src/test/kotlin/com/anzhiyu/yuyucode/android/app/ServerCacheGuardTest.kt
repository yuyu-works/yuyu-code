package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class ServerCacheGuardTest {
    /** Files that may use the app's own cache folder, and what for. */
    private val allowed = setOf(
        "app/AppModel.kt", // the picture cache of the official server
        "app/InstanceManager.kt", // the folders of every server
        "app/ServerCache.kt", // the folder of the server in use
        "share/SharedFiles.kt", // what another app shared, before a server is chosen for it
        "system/ApkInstallController.kt", // where a file to install may be
        "system/ApkInstaller.kt", // where a file to install may be
        "system/AppUpdateController.kt", // the app's own updates
        "theme/ThemeSoundManager.kt", // sounds of the theme
        "ui/composer/ComposerAttachments.kt", // photos taken for a message
        "ui/newsession/NewSessionAttachmentsController.kt", // files picked for a message
    )

    @Test
    fun `files from a computer are kept with its server`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        assertTrue(root.isDirectory, "sources not found from ${File("").absolutePath}")
        val others = root.walkTopDown()
            .filter { it.extension == "kt" && Regex("""\.cacheDir\b""").containsMatchIn(it.readText()) }
            .map { it.relativeTo(root).invariantSeparatorsPath }
            .filterNot { it in allowed }
            .sorted()
            .toList()
        assertEquals(emptyList<String>(), others)
    }
}
