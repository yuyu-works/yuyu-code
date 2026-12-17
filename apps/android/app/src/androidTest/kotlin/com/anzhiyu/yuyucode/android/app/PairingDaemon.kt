package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.NoiseChannel
import com.anzhiyu.yuyucode.kit.remote.NoiseHandshake
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.NoisePattern
import com.anzhiyu.yuyucode.kit.remote.PairingCode
import com.anzhiyu.yuyucode.kit.remote.TcpTransport
import com.anzhiyu.yuyucode.kit.remote.TransportException
import com.anzhiyu.yuyucode.kit.remote.pongMessage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import java.io.Closeable
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.security.SecureRandom
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/** A real loopback TCP/Noise peer. The attach barrier delays the response after receipt. */
internal class PairingDaemon : Closeable {
    private val server = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
    private val scope = CoroutineScope(Dispatchers.IO)
    private val key = NoiseKeyPair.generate()
    private val secret = ByteArray(32).also(SecureRandom()::nextBytes)
    private val address = DirectAddress("127.0.0.1", server.localPort)
    val code = PairingCode.create(key.publicKey, secret, listOf(address))
    val host = KnownHost("trusted", key.publicKey, listOf(address))
    val connections = AtomicInteger()
    val attached = CopyOnWriteArrayList<Int>()
    val closed = CopyOnWriteArrayList<Int>()
    val removed = AtomicInteger()
    val offered = CopyOnWriteArrayList<Int>()
    val rollbacks = CopyOnWriteArrayList<Int>()
    val rolledBack = CopyOnWriteArrayList<Int>()
    val preserved = CopyOnWriteArrayList<Int>()
    val invalidRollbacks = AtomicInteger()
    // One synthetic key. Zero means absent, -1 existing trust, otherwise the creating session.
    private val grant = AtomicInteger()
    val trusted get() = grant.get() != 0
    fun trustBeforePairing() = grant.set(-1)
    @Volatile var supportsRollback = true
    @Volatile var rollbackBarrier: CompletableDeferred<Unit>? = null
    @Volatile var disconnectOnRollback = false
    val reply = CompletableDeferred<Unit>()
    @Volatile var reconnect = false
    @Volatile var knownAccount: String? = null
    @Volatile private var liveTransport: TcpTransport? = null
    fun disconnect() = checkNotNull(liveTransport).close()
    @Volatile var onAttach: (suspend (Int) -> String)? = null
    @Volatile var attachedAccount = "fixture"
    @Volatile var attachStatus = "attached"

    init {
        scope.launch {
            while (!server.isClosed) {
                val socket = try {
                    server.accept()
                } catch (e: SocketException) {
                    if (server.isClosed) break else throw e
                }
                val number = connections.incrementAndGet()
                val known = reconnect
                launch {
                    val tcp = TcpTransport.wrap(socket)
                    try {
                        serve(tcp, number, known)
                    } catch (_: TransportException) {
                        // Cancellation closes the client socket.
                    } finally {
                        tcp.close()
                        closed += number
                    }
                }
            }
        }
    }

    private suspend fun serve(tcp: TcpTransport, number: Int, known: Boolean) {
        liveTransport = tcp
        val handshake = NoiseHandshake(
            pattern = if (known) NoisePattern.IK else NoisePattern.IKpsk1,
            role = NoiseHandshake.Role.Responder { true },
            staticKey = key,
            psk = if (known) null else secret,
        )
        handshake.readMessage(tcp.receive())
        tcp.send(handshake.writeMessage())
        val channel = NoiseChannel(handshake.split())
        fun send(message: JsonObject) = channel.seal(NoiseChannel.Message.Json(message)).forEach(tcp::send)
        val hello = (channel.open(tcp.receive()) as NoiseChannel.Message.Json).value
        check(hello.str("type") == "hello")
        val feature = "pairing-rollback-v2"
        val advertised = JsonPrimitive(feature) in (hello.jsonObject["features"] as JsonArray)
        if (advertised) offered += number
        val negotiated = !known && supportsRollback && advertised
        // A second approval supersedes the first, including one at the same timestamp.
        if (known) grant.compareAndSet(0, -1)
        else grant.updateAndGet { if (it == 0 && negotiated) number else -1 }
        send(jsonObj(
            "type" to "welcome", "protocol" to 4,
            "account" to if (known) knownAccount else null,
            "host" to jsonObj("name" to "attempt-$number", "platform" to "linux", "version" to "1"),
            "features" to listOfNotNull("account-attach", feature.takeIf { negotiated }), "terminal" to false,
            "device" to jsonObj("id" to "fixture", "name" to "Phone"),
            "daemon" to jsonObj(
                "ownRelayOnly" to false,
                "clientInfo" to jsonObj("kind" to "daemon", "name" to "loopback", "os" to "Linux", "arch" to "arm64"),
            ),
        ))
        while (true) {
            val message = (channel.open(tcp.receive()) as? NoiseChannel.Message.Json)?.value ?: continue
            when (message.str("type")) {
                "ping" -> send(pongMessage())
                "request" -> {
                    val result = when (message.str("method")) {
                        "account.attach" -> {
                            val params = message.jsonObject["params"]!!.jsonObject
                            check(params.keys == setOf("account", "subscription", "refreshToken"))
                            val token = params.str("refreshToken")!!
                            val credential = token.removePrefix("fixture-").toInt()
                            attached += credential
                            reply.await()
                            val status = onAttach?.invoke(credential) ?: attachStatus
                            if (status == "disconnect") {
                                // An erroneous redial now uses IK, not another code handshake.
                                reconnect = true
                                return
                            }
                            if (status == "error") {
                                send(jsonObj(
                                    "type" to "error", "id" to message.int("id"),
                                    "error" to jsonObj("code" to "internal", "message" to "fixture failure"),
                                ))
                                continue
                            }
                            if (status == "silent") continue
                            jsonObj("status" to status, "accountId" to attachedAccount)
                        }
                        "test.probe" -> jsonObj("connection" to number)
                        "pairing.rollback" -> {
                            rollbacks += number
                            rollbackBarrier?.await()
                            if (disconnectOnRollback) {
                                reconnect = true
                                return
                            }
                            if (!negotiated || message.int("id") == null || message.jsonObject["params"] != jsonObj()) {
                                invalidRollbacks.incrementAndGet()
                                JsonPrimitive("unknown")
                            } else if (grant.compareAndSet(number, 0)) {
                                rolledBack += number
                                send(jsonObj("type" to "closing", "reason" to "removed"))
                                continue
                            } else {
                                preserved += number
                                JsonPrimitive("preserved")
                            }
                        }
                        "remote.removeDevice" -> {
                            grant.set(0)
                            removed.incrementAndGet()
                            jsonObj()
                        }
                        "test.rename" -> {
                            send(jsonObj("type" to "host.renamed", "name" to "updated"))
                            jsonObj()
                        }
                        else -> continue
                    }
                    send(jsonObj(
                        "type" to "response", "id" to message.int("id"),
                        "result" to result,
                    ))
                }
            }
        }
    }

    override fun close() {
        server.close()
        scope.cancel()
    }
}
