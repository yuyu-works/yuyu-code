package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class HostBotMemorySwitchTest {
    @Test
    fun `old computers hide the switch and never receive a change`() = runTest {
        val channel = FixtureChannel().respondJson("memory.overview", """{"enabled":true}""")
        val controls = HostMemoryControls(HostClient(channel))
        controls.reload()
        assertNull(controls.botEnabled)
        controls.setBotEnabled(true)
        assertEquals(listOf("memory.overview"), channel.recorded.map { it.method })
    }

    @Test
    fun `a pending change only locks this computer and saves once even with host memory off`() = runTest {
        val started = CompletableDeferred<Unit>()
        val finish = CompletableDeferred<Unit>()
        var saved = true
        val channel = FixtureChannel()
            .handle("memory.overview") {
                buildJsonObject {
                    put("enabled", false)
                    put("botEnabled", saved)
                }
            }
            .handle("memory.setBotEnabled") {
                started.complete(Unit)
                finish.await()
                saved = false
                JsonNull
            }
        val client = HostClient(channel)
        val other = HostClient(
            FixtureChannel().respondJson("memory.overview", """{"enabled":true,"botEnabled":true}"""),
        )
        var active by mutableStateOf(client)
        lateinit var controls: HostMemoryControls
        withComposition(content = { controls = rememberHostMemoryControls(active) }) { pumpFrame ->
            val first = controls
            first.reload()
            assertEquals(true, first.botEnabled)
            val change = async { first.setBotEnabled(false) }
            started.await()
            assertTrue(first.savingBots)
            assertEquals(false, first.botEnabled)
            first.setBotEnabled(false)

            active = other
            pumpFrame()
            controls.reload()
            assertEquals(false, controls.savingBots)
            finish.complete(Unit)
            change.await()
            assertEquals(true, controls.botEnabled)
            assertEquals(false, first.botEnabled)
            assertEquals(false, first.overview?.enabled)
            assertEquals(
                listOf("memory.overview", "memory.setBotEnabled", "memory.overview"),
                channel.recorded.map { it.method },
            )

            active = client
            pumpFrame()
            assertNull(controls.botEnabled)
            controls.reload()
            assertEquals(false, controls.botEnabled)
        }
    }

    @Test
    fun `a confirmed write survives a failed refresh and a late pre-write read`() = runTest {
        val channel = FixtureChannel()
            .respondJson("memory.overview", """{"enabled":true,"botEnabled":true}""")
            .respondOk("memory.setBotEnabled")
        val controls = HostMemoryControls(HostClient(channel))
        controls.reload()
        val started = CompletableDeferred<Unit>()
        val finish = CompletableDeferred<Unit>()
        channel.handle("memory.overview") {
            started.complete(Unit)
            finish.await()
            buildJsonObject {
                put("enabled", true)
                put("botEnabled", true)
            }
        }
        val previous = async { controls.reload() }
        started.await()
        channel.fail("memory.overview", "offline")
        assertTrue(runCatching { controls.setBotEnabled(false) }.exceptionOrNull() is HostRpcException)
        finish.complete(Unit)
        previous.await()
        assertEquals(false, controls.botEnabled)
        assertEquals(false, controls.savingBots)
    }

    @Test
    fun `a failed change restores the confirmed value and lets the user retry`() = runTest {
        val channel = FixtureChannel()
            .respondJson("memory.overview", """{"enabled":true,"botEnabled":false}""")
            .fail("memory.setBotEnabled", "offline")
        val controls = HostMemoryControls(HostClient(channel))
        controls.reload()
        assertEquals(false, controls.botEnabled)
        assertTrue(runCatching { controls.setBotEnabled(true) }.exceptionOrNull() is HostRpcException)
        assertEquals(false, controls.savingBots)
        assertEquals(false, controls.botEnabled)
        channel.respondOk("memory.setBotEnabled")
            .respondJson("memory.overview", """{"enabled":true,"botEnabled":true}""")
        controls.setBotEnabled(true)
        assertEquals(true, controls.botEnabled)
        assertEquals(true, controls.overview?.enabled)
    }
}
