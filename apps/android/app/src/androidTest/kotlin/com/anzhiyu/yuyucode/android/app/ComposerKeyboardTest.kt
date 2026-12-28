package com.anzhiyu.yuyucode.android.app

import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.WindowInsets
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import com.anzhiyu.yuyucode.android.theme.YuyuTheme
import com.anzhiyu.yuyucode.android.ui.composer.ComposerTray
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BackgroundTask
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.QueuedPrompt
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.sessionBoardWork
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Run on a disposable API 30+ emulator with a software keyboard and -e isolatedComposer true. */
@SdkSuppress(minSdkVersion = 30)
class ComposerKeyboardTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Test fun compactScreen() = checkControls(1f)
    @Test fun largeText() = checkControls(1.6f)

    private fun checkControls(fontScale: Float) {
        assumeTrue(InstrumentationRegistry.getArguments().getString("isolatedComposer") == "true")
        val intent = Intent(instrumentation.targetContext, MainActivity::class.java)
            .putExtra("kettu_demo", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = instrumentation.startActivitySync(intent) as MainActivity
        val app = (activity.application as YuyuApplication).appModel
        try {
            check(app.isDemoMode)
            val density = activity.resources.displayMetrics.density
            val tasks = listOf(BackgroundTask("build", "shell", "Build"))
            val board = sessionBoardWork("fixture", emptyList(), tasks, true)
            val mode = ConfigOption("mode", "Mode", category = ConfigOption.Category.MODE,
                type = "select", value = ConfigValue.Text("Review"), choices = listOf(ConfigOption.Choice("Review", "Review")))
            val view = SessionView("fixture", "codex", "/demo", SessionStatus.RUNNING, config = listOf(mode),
                queue = listOf(QueuedPrompt("q", listOf(UserContent.Text("Check changes")))), background = tasks)
            instrumentation.runOnMainSync {
                val host = app.state.value.hosts.first()
                val model = host.sessionModel(view.id)
                // Seed a local frame without opening a connection or dispatching a prompt.
                @Suppress("UNCHECKED_CAST")
                val state = SessionModel::class.java.getDeclaredField("_state").apply { isAccessible = true }
                    .get(model) as MutableStateFlow<SessionUiState>
                state.value = state.value.copy(sessionView = view, draft = "Review the build output.\n".repeat(7),
                    attachments = listOf(Attachment("sample", "file", "report.txt", size = 128)))
                activity.setContent {
                    YuyuTheme {
                        CompositionLocalProvider(LocalDensity provides Density(density, fontScale)) {
                            Box(Modifier.fillMaxSize().imePadding(), contentAlignment = Alignment.BottomCenter) {
                                ComposerTray(board, {}, model, host, {}, {},
                                    modifier = Modifier.widthIn(max = 340.dp).heightIn(max = 300.dp))
                            }
                        }
                    }
                }
            }
            until { nodes().firstOrNull { it.isEditable }?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true }
            val decor = activity.window.decorView
            until { decor.rootWindowInsets?.isVisible(WindowInsets.Type.ime()) == true }
            SystemClock.sleep(600)
            val keyboard = decor.height - requireNotNull(decor.rootWindowInsets).getInsets(WindowInsets.Type.ime()).bottom
            for (label in listOf(YuyuStrings.tf("Mode, %@", "Review"), YuyuStrings.t("Stop"), YuyuStrings.t("Queue it"))) {
                val bounds = Rect()
                nodes().firstOrNull { it.contentDescription?.toString() == label && it.isVisibleToUser }?.getBoundsInScreen(bounds)
                assertTrue("$label at $bounds, keyboard starts at $keyboard, scale $fontScale",
                    bounds.height() >= 38 * density && bounds.bottom <= keyboard)
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            instrumentation.waitForIdleSync()
        }
    }

    private fun nodes(node: AccessibilityNodeInfo? = instrumentation.uiAutomation.rootInActiveWindow):
        Sequence<AccessibilityNodeInfo> = sequence {
        if (node == null) return@sequence
        yield(node)
        for (index in 0 until node.childCount) yieldAll(nodes(node.getChild(index)))
    }

    private fun until(ready: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + 8_000
        while (!ready()) {
            check(SystemClock.elapsedRealtime() < end) { "Expected an editable draft and the software keyboard" }
            SystemClock.sleep(100)
        }
    }
}
