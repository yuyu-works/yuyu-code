package com.anzhiyu.yuyucode.android.ui.changes

import android.app.Application
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CommitFileRowTest {
    @Test
    fun theRowOpensTheCommitsChangesAndTheButtonTheCurrentFile() {
        val opened = mutableListOf<String>()
        val files = listOf(
            ChangedFile(path = "src/Kept.kt", status = ChangeStatus.MODIFIED, insertions = 2, deletions = 1),
            ChangedFile(path = "src/Gone.kt", status = ChangeStatus.DELETED, deletions = 9),
        )
        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
            Column {
                files.forEach { file ->
                    CommitFileRow(file, { opened += "diff ${file.path}" }, { opened += "file ${file.path}" })
                }
            }
        }) {
            fun press(node: SemanticsNode) =
                assertTrue(clickableAncestor(node).config[SemanticsActions.OnClick].action!!.invoke())
            press(findTextNode("src/Kept.kt").first)
            // Only the file that still exists has the button.
            press(allNodes().single { node ->
                YuyuStrings.t("Open current file") in
                    node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()
            })
            press(findTextNode("src/Gone.kt").first)
        }
        assertEquals(listOf("diff src/Kept.kt", "file src/Kept.kt", "diff src/Gone.kt"), opened)
    }
}
