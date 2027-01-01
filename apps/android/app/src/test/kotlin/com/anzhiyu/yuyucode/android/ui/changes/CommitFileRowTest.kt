package com.anzhiyu.yuyucode.android.ui.changes

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.testing.ActivityFrames
import com.anzhiyu.yuyucode.android.testing.press
import com.anzhiyu.yuyucode.android.testing.pressables
import com.anzhiyu.yuyucode.android.testing.words
import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w360dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CommitFileRowTest {
    @Test
    fun theRowOpensTheCommitsChangesAndTheButtonTheCurrentFile() {
        val opened = mutableListOf<String>()
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        try {
            val activity = controller.get()
            val files = listOf(
                ChangedFile(path = "src/Kept.kt", status = ChangeStatus.MODIFIED, insertions = 2, deletions = 1),
                ChangedFile(path = "src/Gone.kt", status = ChangeStatus.DELETED, deletions = 9),
            )
            ActivityFrames(activity) {
                Column {
                    files.forEach { file ->
                        CommitFileRow(file, { opened += "diff ${file.path}" }, { opened += "file ${file.path}" })
                    }
                }
            }.advance(100)
            val targets = activity.window.decorView.pressables()
            val openFile = YuyuStrings.t("Open current file")

            targets.single { "src/Kept.kt" in it.words() }.press()
            targets.single { openFile in it.words() }.press()
            targets.single { "src/Gone.kt" in it.words() }.press()

            assertEquals(listOf("diff src/Kept.kt", "file src/Kept.kt", "diff src/Gone.kt"), opened)
            assertEquals(3, targets.size)
        } finally {
            controller.close()
        }
    }
}
