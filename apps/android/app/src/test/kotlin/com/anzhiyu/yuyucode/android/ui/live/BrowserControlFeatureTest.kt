package com.anzhiyu.yuyucode.android.ui.live

import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.model.BrowserPageSizePreset
import com.anzhiyu.yuyucode.kit.model.answerSurfaceAsk
import com.anzhiyu.yuyucode.kit.model.browserBack
import com.anzhiyu.yuyucode.kit.model.browserCloseTab
import com.anzhiyu.yuyucode.kit.model.browserForward
import com.anzhiyu.yuyucode.kit.model.browserNavigate
import com.anzhiyu.yuyucode.kit.model.browserNewTab
import com.anzhiyu.yuyucode.kit.model.browserReload
import com.anzhiyu.yuyucode.kit.model.browserRevokeAccess
import com.anzhiyu.yuyucode.kit.model.browserSelectTab
import com.anzhiyu.yuyucode.kit.model.browserSetPageSize
import com.anzhiyu.yuyucode.kit.model.browserTakeOver
import com.anzhiyu.yuyucode.kit.remote.BROWSER_CONTROL_FEATURE
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.KnownHost

/** The live browser's control calls, which no released host takes: they wait for the host's feature. */
@OptIn(ExperimentalCoroutinesApi::class)
class BrowserControlFeatureTest {

    @Test
    fun `a host without browser control is sent none of its calls`() = runTest {
        val channel = FixtureChannel(features = emptySet()) { _, _ -> JsonNull }
        val host = HostModel(
            knownHost = KnownHost(name = "WorkPC", publicKey = ByteArray(32) { 9 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
            onToast = {},
        )
        val errors = mutableListOf<String>()
        val controller = BrowserLiveControlController(
            scope = this,
            api = HostClientBrowserLiveControlApi(host.client, "s"),
            canControl = { host.state.value.supportsBrowserControl },
            onError = { errors += it },
        )
        fun sent() = channel.recorded.map { it.method }.filter { it.startsWith("browser.") || it.startsWith("control.") }
        try {
            assertFalse(controller.takeOver("t"))
            assertFalse(controller.handBack("t"))
            assertFalse(controller.revokeAccess("t"))
            assertFalse(controller.closeTab("t"))
            assertFalse(controller.runControl { host.client.browserReload("s", "t") })
            advanceUntilIdle()
            assertEquals(emptyList<String>(), sent())
            assertEquals(emptyList<String>(), errors)

            // What the agent asks is still answered from the phone.
            assertTrue(controller.runRpc { host.client.answerSurfaceAsk("s", "e", done = true) })
            advanceUntilIdle()
            assertEquals(listOf("control.answerAsk", "browser.tabs"), sent())

            host.handleChannelMessage(ChannelMessage.Features(setOf(BROWSER_CONTROL_FEATURE)))
            assertTrue(controller.takeOver("t"))
            advanceUntilIdle()
            assertTrue("browser.takeOver" in sent())

            host.handleChannelMessage(ChannelMessage.Features(emptySet()))
            assertFalse(controller.closeTab("t"))
        } finally {
            host.stop()
        }
    }

    @Test
    fun `the host announces browser control once it takes every call`() = runTest {
        val channel = FixtureChannel { _, _ -> JsonNull }
        val client = HostClient(channel)
        client.browserTakeOver("s", "t")
        client.browserSelectTab("s", "t")
        client.browserNewTab("s")
        client.browserCloseTab("s", "t")
        client.browserNavigate("s", "t", "https://example.com")
        client.browserReload("s", "t")
        client.browserBack("s", "t")
        client.browserForward("s", "t")
        client.browserSetPageSize("s", "t", BrowserPageSizePreset.PHONE)
        client.browserRevokeAccess("s", "t")
        val calls = channel.recorded.map { it.method }
        assertEquals(10, calls.size)

        val methods = File(repoRoot(), "src/shared/agent-host.ts").readText()
        assertTrue("'browser.tabs': {" in methods)
        val missing = calls.filter { "'$it': {" !in methods }
        val announced = listOf("src/remote-host/server.ts", "src/shared/remote/protocol.ts")
            .any { "'$BROWSER_CONTROL_FEATURE'" in File(repoRoot(), it).readText() }
        assertEquals(missing.isEmpty(), announced, "$BROWSER_CONTROL_FEATURE is missing $missing")
    }

    private fun repoRoot(): File =
        generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "src/shared/agent-host.ts").isFile }
}
