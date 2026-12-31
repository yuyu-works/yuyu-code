package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.content.Intent
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.test.platform.app.InstrumentationRegistry
import com.anzhiyu.yuyucode.android.app.MainActivity
import com.anzhiyu.yuyucode.android.app.YuyuApplication
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuTheme
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Run on a disposable emulator with -e isolatedShortcuts true. */
class RemoteDesktopShortcutStripTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Test
    fun largeTextButtonsAnnounceTheirNamesAndLongPressOnlyEdits() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("isolatedShortcuts") == "true")
        val intent = Intent(instrumentation.targetContext, MainActivity::class.java)
            .putExtra("kettu_demo", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = instrumentation.startActivitySync(intent) as MainActivity
        try {
            check((activity.application as YuyuApplication).appModel.isDemoMode)
            val density = activity.resources.displayMetrics.density
            val actions = CopyOnWriteArrayList<String>()
            instrumentation.runOnMainSync {
                activity.setContent {
                    YuyuTheme {
                        CompositionLocalProvider(LocalDensity provides Density(density, RemoteDesktopMetrics.MAX_FONT_SCALE)) {
                            Box(Modifier.fillMaxSize()) {
                                RemoteDesktopShortcutStrip(
                                    bounds = Rect(0f, 80f, 280f, 124f),
                                    sideways = false,
                                    items = RemoteShortcut.defaults.take(1),
                                    mac = true,
                                    onSend = { actions.add(it.id) },
                                    onEdit = { actions.add("edit") },
                                )
                            }
                        }
                    }
                }
            }
            fun perform(description: String, action: Int) {
                val end = SystemClock.elapsedRealtime() + 8_000
                do {
                    val node = nodes().firstOrNull { it.isVisibleToUser && it.contentDescription?.toString() == description }
                    if (node != null) {
                        val bounds = android.graphics.Rect()
                        node.getBoundsInScreen(bounds)
                        assertTrue("$description at $bounds", minOf(bounds.width(), bounds.height()) >= 44 * density - 1)
                        assertTrue(node.performAction(action))
                        instrumentation.waitForIdleSync()
                        return
                    }
                    SystemClock.sleep(100)
                } while (SystemClock.elapsedRealtime() < end)
                error("Missing accessible button: $description")
            }
            val copy = if (YuyuStrings.isChinese()) "快捷键，复制" else "Shortcut, Copy"
            perform(copy, AccessibilityNodeInfo.ACTION_CLICK)
            perform(copy, AccessibilityNodeInfo.ACTION_LONG_CLICK)
            perform(YuyuStrings.t("Shortcuts"), AccessibilityNodeInfo.ACTION_CLICK)
            assertEquals(listOf("copy", "edit", "edit"), actions.toList())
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
}
