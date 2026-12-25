package com.anzhiyu.yuyucode.kit.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel

class AskingChannelReadAheadTest {
    @Test
    fun `wait state follows user snapshots and finishes with the host response`() = runBlocking {
        val response = CompletableDeferred<kotlinx.serialization.json.JsonElement?>()
        val channel = FixtureChannel().handle("sessions.snapshot") { response.await() }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val asking = AskingChannel(channel, scope)
        try {
            val request = async { asking.request("sessions.snapshot", buildJsonObject {}) }
            assertTrue(asking.awaited.first { it })
            response.complete(JsonNull)
            request.await()
            assertFalse(asking.awaited.value)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `wait state follows requestPlaced user snapshots and preserves event order`() = runBlocking {
        val response = CompletableDeferred<kotlinx.serialization.json.JsonElement?>()
        val base = FixtureChannel()
        val channel = object : HostChannel by base {
            override suspend fun requestPlaced(
                method: String,
                params: kotlinx.serialization.json.JsonObject,
            ): PlacedAnswer = PlacedAnswer(response.await(), 42L)
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val asking = AskingChannel(channel, scope)
        try {
            val request = async { asking.requestPlaced("sessions.snapshot", buildJsonObject {}) }
            assertTrue(asking.awaited.first { it })
            response.complete(JsonNull)
            val answer = request.await()
            assertEquals(42L, answer.place)
            assertEquals(JsonNull, answer.result)
            assertFalse(asking.awaited.value)
        } finally {
            scope.cancel()
        }
    }
}
