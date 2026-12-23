package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger

class PairingGrantTest {
    private val feature = "pairing-rollback-v2"

    private suspend fun paired(
        supported: Boolean = true,
        advertised: String = feature,
        test: suspend (RemoteChannel, NoiseChannel, MemoryTransport) -> Unit,
    ) = coroutineScope {
        val dials = AtomicInteger()
        val key = NoiseKeyPair.generate()
        val phone = NoiseKeyPair.generate()
        val secret = ByteArray(32) { 9 }
        val (client, server) = MemoryTransport.pair()
        val channel = RemoteChannel(
            pairingCode = PairingCode.create(key.publicKey, secret, listOf(DirectAddress("127.0.0.1", 12345))),
            device = PairingDevice("Phone", "Test"),
            client = ClientInfo(version = "1", platform = "android"),
            deviceKey = { phone },
            connect = { dials.incrementAndGet(); client },
        )
        try {
            withTimeout(10_000) {
                val pairing = async { channel.pair() }
                val handshake = NoiseHandshake(
                    pattern = NoisePattern.IKpsk1,
                    role = NoiseHandshake.Role.Responder { true },
                    staticKey = key,
                    psk = secret,
                )
                handshake.readMessage(server.receive())
                server.send(handshake.writeMessage())
                val noise = NoiseChannel(handshake.split())
                val hello = (noise.open(server.receive()) as NoiseChannel.Message.Json).value
                assertTrue(JsonPrimitive(feature) in hello.arr("features")!!)
                val welcome = jsonObj(
                    "type" to "welcome", "protocol" to 4,
                    "features" to if (supported) listOf(advertised) else emptyList<String>(),
                    "host" to jsonObj("name" to "local", "platform" to "linux", "version" to "1"),
                    "device" to jsonObj("id" to "same-id", "name" to "Phone"), "terminal" to false,
                )
                noise.seal(NoiseChannel.Message.Json(welcome)).forEach(server::send)
                pairing.await()
                test(channel, noise, server)
            }
        } finally {
            channel.stop()
            server.close()
        }
        assertEquals(1, dials.get())
    }

    @Test
    fun `two aborts send one empty rollback and cannot commit while it is outstanding`() = runBlocking {
        paired { channel, noise, server ->
            val dir = Files.createTempDirectory("pairing-grant").toFile()
            try {
                val store = KnownHostStore(dir.resolve("hosts.json"))
                val cleanup = checkNotNull(channel.abortPairing())
                assertTrue(cleanup === channel.abortPairing())
                assertTrue(runCatching { channel.commitPairing(store, null) }.isFailure)
                assertFalse(store.file.exists())
                val request = nextRequest(noise, server)
                assertEquals("pairing.rollback", request.str("method"))
                assertEquals(jsonObj(), request["params"])
                val preserved = jsonObj("type" to "response", "id" to request.int("id"), "result" to "preserved")
                noise.seal(NoiseChannel.Message.Json(preserved)).forEach(server::send)
                assertEquals(PairingRollbackOutcome.PRESERVED, cleanup.await())
                assertTrue(cleanup === channel.abortPairing())
                assertTrue(server.isClosed)
                assertTrue(runCatching { nextRequest(noise, server) }.exceptionOrNull() is TransportException)
            } finally {
                dir.deleteRecursively()
            }
        }
    }

    @Test
    fun `late abort after successful storage leaves the adopted session live`() = runBlocking {
        paired { channel, _, server ->
            val dir = Files.createTempDirectory("pairing-grant").toFile()
            try {
                val file = dir.resolve("hosts.json")
                val saved = channel.commitPairing(KnownHostStore(file), null)
                assertNull(channel.abortPairing())
                assertEquals(saved, KnownHostStore(file).hosts.single())
                assertFalse(server.isClosed)
            } finally {
                dir.deleteRecursively()
            }
        }
    }

    @Test
    fun `pairing a saved computer again keeps its name here and its self-hosted relay`() = runBlocking {
        paired { channel, _, _ ->
            val dir = Files.createTempDirectory("pairing-grant").toFile()
            try {
                val store = KnownHostStore(dir.resolve("hosts.json"))
                val relay = HostRelay(
                    id = Relay.hostId(channel.host.publicKey),
                    urls = emptyList(),
                    own = OwnRelayEndpoint("https://203.0.113.42:7443", Base64Url.encode(ByteArray(32) { 0x3f })),
                )
                store.save(channel.host.copy(displayName = "Desk", relay = relay))
                val saved = channel.commitPairing(store, null)
                assertEquals("Desk", saved.effectiveName)
                assertEquals(relay.own, saved.relay?.own)
                assertEquals(saved, store.hosts.single())
            } finally {
                dir.deleteRecursively()
            }
        }
    }

    @Test
    fun `only removed on the pending session confirms revocation`() = runBlocking {
        for (reason in listOf("removed", "unavailable", "stopping", "rejected", "unknown")) {
            paired { channel, noise, server ->
                val cleanup = checkNotNull(channel.abortPairing())
                nextRequest(noise, server)
                send(noise, server, jsonObj("type" to "closing", "reason" to reason))
                val expected = if (reason == "removed") PairingRollbackOutcome.REVOKED else PairingRollbackOutcome.UNCONFIRMED
                assertEquals(expected, cleanup.await())
                assertTrue(cleanup === channel.abortPairing())
            }
        }
    }

    @Test
    fun `unsupported peer never receives a cleanup call`() = runBlocking {
        paired(supported = false) { channel, noise, server ->
            val cleanup = checkNotNull(channel.abortPairing())
            assertEquals(PairingRollbackOutcome.UNCONFIRMED, cleanup.await())
            assertTrue(runCatching { nextRequest(noise, server) }.exceptionOrNull() is TransportException)
        }
    }

    @Test
    fun `lost connection before or during rollback never confirms removal or redials`() = runBlocking {
        paired { channel, _, server ->
            server.close()
            channel.stop()
            assertEquals(PairingRollbackOutcome.UNCONFIRMED, channel.abortPairing()?.await())
        }
        paired { channel, noise, server ->
            val cleanup = checkNotNull(channel.abortPairing())
            nextRequest(noise, server)
            server.close()
            assertEquals(PairingRollbackOutcome.UNCONFIRMED, cleanup.await())
        }
    }

    @Test
    fun `unrecognized replies and RPC errors are not proof of cleanup`() = runBlocking {
        for (result in listOf(JsonPrimitive("unknown"), JsonPrimitive("removed"), jsonObj("status" to "preserved"), null)) {
            paired { channel, noise, server ->
                val cleanup = checkNotNull(channel.abortPairing())
                val id = nextRequest(noise, server).int("id")!!
                send(noise, server, jsonObj("type" to "response", "id" to id + 1, "result" to "preserved"))
                val message = if (result == null) {
                    jsonObj("type" to "error", "id" to id, "error" to jsonObj("code" to "unknown"))
                } else {
                    jsonObj("type" to "response", "id" to id, "result" to result)
                }
                send(noise, server, message)
                assertEquals(PairingRollbackOutcome.UNCONFIRMED, cleanup.await())
            }
        }
    }

    @Test
    fun `a silent peer times out without retry or a successful verdict`() = runBlocking {
        paired { channel, noise, server ->
            val cleanup = checkNotNull(channel.abortPairing())
            nextRequest(noise, server)
            assertEquals(PairingRollbackOutcome.UNCONFIRMED, cleanup.await())
            assertTrue(server.isClosed)
            assertTrue(cleanup === channel.abortPairing())
            assertTrue(runCatching { nextRequest(noise, server) }.exceptionOrNull() is TransportException)
        }
    }

    private fun send(noise: NoiseChannel, server: Transport, message: JsonObject) =
        noise.seal(NoiseChannel.Message.Json(message)).forEach(server::send)

    private suspend fun nextRequest(noise: NoiseChannel, server: Transport): JsonObject {
        while (true) {
            val message = (noise.open(server.receive()) as NoiseChannel.Message.Json).value.jsonObject
            if (message.str("type") == "request") return message
        }
    }

    @Test
    fun failureBeforeSendingAHelloDoesNotLeaveAccess() = runBlocking {
        val channel = RemoteChannel(
            pairingCode = PairingCode.create(
                NoiseKeyPair.generate().publicKey, ByteArray(32) { 9 }, listOf(DirectAddress("127.0.0.1", 1)),
            ),
            device = PairingDevice("Phone", "Test"),
            client = ClientInfo(version = "1", platform = "android"),
            deviceKey = { NoiseKeyPair.generate() },
            connect = { throw java.io.IOException("offline") },
            timing = RemoteChannel.Timing(pairingMs = 100),
        )
        try {
            withTimeout(10_000) { runCatching { channel.pair() } }
            assertEquals("NOT_GRANTED", channel.abortPairing()?.await()?.name)
        } finally {
            channel.stop()
        }
    }


    @Test
    fun legacyReceiptCannotCertifyRemoval() = runBlocking {
        paired(advertised = "pairing-rollback-v1") { channel, _, server ->
            assertEquals(PairingRollbackOutcome.UNCONFIRMED, channel.abortPairing()?.await())
            assertTrue(server.isClosed)
        }
    }

}
