package com.anzhiyu.yuyucode.android.ui.changes

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import com.anzhiyu.yuyucode.kit.model.FileDiffTooLargeReason
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class LargeFileDiffUiTest {
    private val originalLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = originalLocale
    }

    @Test
    fun `explains each tooLargeReason distinctly in English and Chinese and keeps legacy wording`() {
        YuyuStrings.currentLocale = "en"
        assertTrue(fileDiffTooLargeMessage(FileDiffTooLargeReason.DIFF_TOO_LARGE).contains("256 KB"))
        assertTrue(fileDiffTooLargeMessage(FileDiffTooLargeReason.LONG_LINES).contains("4,000"))
        assertEquals(
            "One side of this change is over 1 MB, so it is only described here.",
            fileDiffTooLargeMessage(FileDiffTooLargeReason.FILE_TOO_LARGE),
        )
        assertTrue(fileDiffPartialPatchNotice().contains("1 MB"))
        assertEquals("Show more (1 line left)", fileDiffShowMoreLinesLabel(1))
        assertEquals("Show more (120 lines left)", fileDiffShowMoreLinesLabel(120))

        YuyuStrings.currentLocale = "zh-CN"
        assertTrue(fileDiffTooLargeMessage(FileDiffTooLargeReason.DIFF_TOO_LARGE).contains("256 KB"))
        assertTrue(fileDiffTooLargeMessage(FileDiffTooLargeReason.LONG_LINES).contains("4,000"))
        assertEquals(
            "这处更改有一侧超过 1 MB，这里只作说明。",
            fileDiffTooLargeMessage(FileDiffTooLargeReason.FILE_TOO_LARGE),
        )
        assertTrue(fileDiffPartialPatchNotice().contains("1 MB"))
        assertEquals("显示更多（剩余 120 行）", fileDiffShowMoreLinesLabel(120))
    }

    @Test
    fun `passes oldPath to git fileDiff for renamed files without leaking it to other files`() = runTest {
        val channel = FixtureChannel()
        channel.respondJson(
            "git.fileDiff",
            """{"path":"src/New.kt","oldText":"line1\n","newText":"line1\nline2\n"}""",
        )
        val client = HostClient(channel)
        val changed = listOf(
            ChangedFile(path = "src/New.kt", oldPath = "src/Old.kt", status = ChangeStatus.RENAMED),
            ChangedFile(path = "src/OtherNew.kt", oldPath = "src/OtherOld.kt", status = ChangeStatus.RENAMED),
            ChangedFile(path = "src/Plain.kt", oldPath = null, status = ChangeStatus.MODIFIED),
        )

        // Opened from Changes before git.changes finishes loading: uses route oldPath.
        loadDiffViewerFileDiff(
            client = client,
            projectPath = "/repo",
            path = "src/New.kt",
            initialPath = "src/New.kt",
            initialOldPath = "src/Old.kt",
            changedFiles = emptyList(),
        )
        assertEquals("src/Old.kt", channel.lastRequest?.params?.str("oldPath"))

        // Opened from Files (route oldPath == null) once git.changes loads: uses changedFiles oldPath.
        loadDiffViewerFileDiff(
            client = client,
            projectPath = "/repo",
            path = "src/New.kt",
            initialPath = "src/New.kt",
            initialOldPath = null,
            changedFiles = changed,
        )
        assertEquals("src/Old.kt", channel.lastRequest?.params?.str("oldPath"))

        // Prev/next navigation to another renamed file uses that file's oldPath.
        loadDiffViewerFileDiff(
            client = client,
            projectPath = "/repo",
            path = "src/OtherNew.kt",
            initialPath = "src/New.kt",
            initialOldPath = "src/Old.kt",
            changedFiles = changed,
        )
        assertEquals("src/OtherOld.kt", channel.lastRequest?.params?.str("oldPath"))

        // Prev/next navigation to a non-renamed file sends JsonNull instead of leaking initialOldPath.
        loadDiffViewerFileDiff(
            client = client,
            projectPath = "/repo",
            path = "src/Plain.kt",
            initialPath = "src/New.kt",
            initialOldPath = "src/Old.kt",
            changedFiles = changed,
        )
        assertEquals(JsonNull, channel.lastRequest?.params?.get("oldPath"))
        val route = AppRoute.DiffViewer("host-1", "/repo", "src/New.kt", oldPath = "src/Old.kt")
        assertEquals("src/Old.kt", route.oldPath)
        assertNull(AppRoute.DiffViewer("host-1", "/repo", "src/New.kt").oldPath)
    }
}
