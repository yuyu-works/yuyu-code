package com.anzhiyu.yuyucode.kit.voice

import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/** One connection per recording. The capture worker serializes append and finish. */
class VolcengineAsrClient internal constructor(
    private val credentials: VolcengineCredentials,
    private val polish: VolcenginePolishOptions,
    private val factory: WebSocket.Factory,
) {
    constructor(
        credentials: VolcengineCredentials,
        polish: VolcenginePolishOptions = VolcenginePolishOptions(),
    ) : this(credentials, polish, http)

    private val opened = CompletableDeferred<Unit>()
    private val result = CompletableDeferred<String>()
    private val buffer = ByteArray(VolcengineAsrProtocol.CHUNK_BYTES)
    private var buffered = 0
    private var sequence = 2
    private var finishing = false
    private var socket: WebSocket? = null
    private var failure: VolcengineAsrException? = null
    private var owner: YuyuAccount.Session? = null

    /**
     * Last words received by this recording, even if the UI queue is already gone.
     * Only [finish] can return a successful recognition for sending.
     */
    @Volatile
    var latestTranscript: String? = null
        private set

    suspend fun start(
        onPartial: (String) -> Unit,
        onError: (VolcengineErrorKind) -> Unit = {},
        account: YuyuAccount.Session? = null,
    ) {
        if (account?.allowsCloudVoice == false) throw CancellationException()
        val request = VolcengineAsrProtocol.upgrade(credentials)
        // Close the socket synchronously, even if the recording UI has not recomposed yet.
        if (account != null) {
            val observer = account.onCloudVoiceEnd { cancel() }
            result.invokeOnCompletion { observer.dispose() }
        }
        try {
            synchronized(this) {
                if (result.isCancelled || account?.allowsCloudVoice == false) throw CancellationException()
                check(socket == null && !result.isCompleted)
                owner = account
                socket = factory.newWebSocket(request, Listener(onPartial, onError))
            }
            withTimeoutOrNull(12_000) { opened.await() } ?: throw VolcengineAsrException(VolcengineErrorKind.NETWORK)
            synchronized(this) { send(VolcengineAsrProtocol.configuration(polish)) }
        } catch (e: Exception) {
            cancel()
            if (e is CancellationException || e is VolcengineAsrException) throw e
            throw VolcengineAsrException(VolcengineErrorKind.NETWORK)
        }
    }

    @Synchronized
    fun append(pcm: ByteArray) {
        failure?.let { throw it }
        if (finishing || result.isCompleted) return
        var offset = 0
        while (offset < pcm.size) {
            val n = minOf(buffer.size - buffered, pcm.size - offset)
            pcm.copyInto(buffer, buffered, offset, offset + n)
            offset += n
            buffered += n
            if (buffered == buffer.size) {
                send(VolcengineAsrProtocol.audio(sequence++, buffer))
                buffered = 0
            }
        }
    }

    suspend fun finish(): String {
        try {
            synchronized(this) {
                if (!finishing && !result.isCompleted) {
                    finishing = true
                    send(VolcengineAsrProtocol.audio(-sequence, buffer.copyOf(buffered)))
                }
            }
            val text = withTimeoutOrNull(8_000) { result.await() } ?: throw VolcengineAsrException(VolcengineErrorKind.NETWORK)
            if (owner?.allowsCloudVoice == false) throw CancellationException()
            return text
        } finally {
            cancel()
        }
    }

    @Synchronized
    fun cancel() {
        opened.cancel()
        result.cancel()
        socket?.cancel()
        socket = null
    }

    suspend fun test(account: YuyuAccount.Session? = null) {
        try {
            start(onPartial = {}, account = account)
            val sample = VolcengineAsrProtocol.testAudio()
            for (offset in sample.indices step buffer.size) {
                if (account?.allowsCloudVoice == false) throw CancellationException()
                append(sample.copyOfRange(offset, offset + buffer.size))
                delay(200)
            }
            finish()
        } finally {
            cancel()
        }
    }

    private fun send(frame: ByteString) {
        if (owner?.allowsCloudVoice == false) throw CancellationException()
        failure?.let { throw it }
        if (socket?.send(frame) != true) throw VolcengineAsrException(VolcengineErrorKind.NETWORK)
    }

    private inner class Listener(
        val onPartial: (String) -> Unit,
        val onError: (VolcengineErrorKind) -> Unit,
    ) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            opened.complete(Unit)
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            val reply = try {
                VolcengineAsrProtocol.decode(bytes)
            } catch (e: VolcengineAsrException) {
                fail(e)
                return
            }
            synchronized(this@VolcengineAsrClient) {
                if (result.isCompleted) return
                if (owner?.allowsCloudVoice == false) return cancel()
                val words = reply.text?.takeIf { it.isNotBlank() }
                if (words != null) latestTranscript = words
                if (reply.final) {
                    webSocket.close(1000, null)
                    socket = null
                    result.complete(reply.text.orEmpty())
                } else if (words != null) {
                    onPartial(words)
                }
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            fail(VolcengineAsrException(VolcengineErrorKind.SERVER))
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (response == null) {
                fail(VolcengineAsrException(VolcengineErrorKind.NETWORK))
            } else {
                fail(
                    VolcengineAsrProtocol.failure(
                        http = response.code,
                        code = response.header("X-Api-Status-Code")?.toIntOrNull(),
                        message = response.header("X-Api-Message"),
                    ),
                )
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            fail(VolcengineAsrException(VolcengineErrorKind.NETWORK))
        }

        private fun fail(e: VolcengineAsrException) {
            synchronized(this@VolcengineAsrClient) {
                if (result.isCompleted) return
                failure = e
                result.completeExceptionally(e)
                opened.completeExceptionally(e)
                socket?.cancel()
                socket = null
            }
            onError(e.kind)
        }
    }

    private companion object {
        // Custom X-Api-* credentials must never follow a redirect to another origin.
        val http: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .build()
        }
    }
}
