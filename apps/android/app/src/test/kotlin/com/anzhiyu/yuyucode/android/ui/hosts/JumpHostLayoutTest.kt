package com.anzhiyu.yuyucode.android.ui.hosts

import android.app.Application
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.kit.model.SshVaultServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w320dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class JumpHostLayoutTest {
    @Test
    fun longJumpHostNameLeavesTheWholeAddressVisibleAt320dp() {
        val server = SshVaultServer(
            id = "jump",
            name = "Production gateway ".repeat(6),
            username = "deploy",
            host = "gateway.production.private.example.org",
            port = 2222,
        )
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        try {
            val activity = controller.get()
            activity.setContent { JumpHostFact(server) }
            shadowOf(Looper.getMainLooper()).idle()
            val window = activity.window.decorView as ViewGroup
            fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
            window.measure(exact(320), exact(640))
            window.layout(0, 0, 320, 640)

            val root = window.descendants.filterIsInstance<RootForTest>().single().semanticsOwner.unmergedRootSemanticsNode
            val texts = mutableMapOf<SemanticsNode, TextLayoutResult>()
            fun collect(node: SemanticsNode) {
                val layouts = mutableListOf<TextLayoutResult>()
                node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(layouts)
                layouts.singleOrNull()?.let { texts[node] = it }
                node.children.forEach(::collect)
            }
            collect(root)
            val name = texts.values.single { it.layoutInput.text.text.contains(server.name!!.trim()) }
            assertTrue(name.lineCount > 1)
            val (node, address) = texts.entries.single { it.value.layoutInput.text.text.contains(server.endpoint) }
            assertTrue(node.boundsInRoot.height >= address.size.height)
            assertTrue(node.boundsInRoot.width >= address.size.width)
            val lines = (0 until address.lineCount).joinToString { line ->
                "${address.getLineEnd(line, visibleEnd = true)} at ${address.getLineRight(line)}"
            }
            val details = "${address.layoutInput.text}, ${address.size}, ${node.boundsInRoot}, line ends: $lines"
            assertEquals(details, server.endpoint, address.layoutInput.text.text)
            assertEquals(details, server.endpoint.length, address.getLineEnd(address.lineCount - 1, visibleEnd = true))
            for (line in 0 until address.lineCount) {
                assertFalse(details, address.isLineEllipsized(line))
                assertTrue(details, address.getLineRight(line) <= node.boundsInRoot.width)
            }
            assertTrue(details, address.getLineBottom(address.lineCount - 1) <= node.boundsInRoot.height)
        } finally {
            controller.close()
        }
    }
}
