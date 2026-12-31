package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.jsonObj
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

internal class InMemoryDataLaneHarness(
    val lane: ClientDataLane,
    val hostMux: StreamMux,
    private val closeFn: () -> Unit,
) {
    fun close() = closeFn()
}

internal suspend fun createInMemoryDataLaneHarness(
    scope: CoroutineScope,
    routeKind: DataLaneRouteKind = DataLaneRouteKind.P2P,
    drain: suspend () -> Unit = {},
    afterSend: () -> Unit = {},
    media: Boolean = false,
    onIncoming: (MuxIncomingRequest) -> Unit,
): InMemoryDataLaneHarness {
    val hostKey = NoiseKeyPair.generate()
    val deviceKey = NoiseKeyPair.generate()
    val pipe = InMemoryTransportPair()
    val hostMuxDeferred = CompletableDeferred<StreamMux>()

    val hostJob = scope.launch {
        try {
            val hs = NoiseHandshake(
                pattern = NoisePattern.IK,
                role = NoiseHandshake.Role.Responder { true },
                staticKey = hostKey,
            )
            hs.readMessage(pipe.right.receive())
            pipe.right.send(hs.writeMessage())
            val ciphers = hs.split()
            val sendCh = NoiseChannel(ciphers)
            val recvCh = NoiseChannel(ciphers)

            recvCh.open(pipe.right.receive()) as NoiseChannel.Message.Json
            val muxTransport = NoiseStreamMuxTransport(pipe.right, sendCh)
            muxTransport.sendRawJson(
                jsonObj(
                    "type" to "welcome",
                    "protocol" to PROTOCOL_VERSION,
                    "host" to jsonObj("name" to "Test Host", "platform" to "darwin", "version" to "1.0.0"),
                    "features" to JsonArray(buildList {
                        add(JsonPrimitive(DATA_LANE_FEATURE))
                        if (media) add(JsonPrimitive("remote-desktop-media"))
                    }),
                    "terminal" to false,
                    "addresses" to JsonArray(emptyList()),
                ),
            )
            val mux = StreamMux(
                role = StreamMuxRole.RESPONDER,
                transport = muxTransport,
                onIncoming = onIncoming,
            )
            hostMuxDeferred.complete(mux)
            try {
                while (true) {
                    val message = recvCh.open(pipe.right.receive()) ?: continue
                    when (message) {
                        is NoiseChannel.Message.Bytes -> mux.handleBytes(message.stream, message.data)
                        is NoiseChannel.Message.Json -> mux.handleJson(message.value)
                    }
                }
            } finally {
                mux.close()
            }
        } catch (_: Throwable) {
            if (!hostMuxDeferred.isCompleted) {
                hostMuxDeferred.cancel()
            }
        }
    }

    val lane = ClientDataLane.handshake(
        transport = object : Transport by pipe.left {
            override suspend fun drained(below: Int) = drain()
            override fun send(message: ByteArray) {
                pipe.left.send(message)
                afterSend()
            }
        },
        hostKey = hostKey.publicKey,
        deviceKey = deviceKey,
        client = ClientInfo(version = "0.0.36"),
        routeKind = routeKind,
    )
    val hostMux = withTimeout(2_000L) { hostMuxDeferred.await() }
    return InMemoryDataLaneHarness(
        lane = lane,
        hostMux = hostMux,
        closeFn = {
            lane.close()
            pipe.left.close()
            pipe.right.close()
            hostMux.close()
            hostJob.cancel()
        },
    )
}

internal class InMemoryTransportPair {
    private val leftToRight = Channel<ByteArray>(Channel.UNLIMITED)
    private val rightToLeft = Channel<ByteArray>(Channel.UNLIMITED)

    val left: Transport = PipeTransport(sendCh = leftToRight, recvCh = rightToLeft)
    val right: Transport = PipeTransport(sendCh = rightToLeft, recvCh = leftToRight)

    private class PipeTransport(
        private val sendCh: Channel<ByteArray>,
        private val recvCh: Channel<ByteArray>,
    ) : Transport {
        @Volatile
        private var closed = false
        override fun send(message: ByteArray) {
            if (closed || !sendCh.trySend(message.copyOf()).isSuccess) {
                throw TransportException(TransportException.Reason.CLOSED, "Pipe closed")
            }
        }
        override suspend fun receive(): ByteArray {
            val res = recvCh.receiveCatching()
            return res.getOrNull() ?: throw TransportException(TransportException.Reason.CLOSED, "Pipe closed")
        }
        override fun close() {
            closed = true
            sendCh.close()
            recvCh.close()
        }
    }
}
