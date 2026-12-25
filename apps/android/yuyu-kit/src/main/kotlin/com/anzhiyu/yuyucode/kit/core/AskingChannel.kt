package com.anzhiyu.yuyucode.kit.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** Told of the requests that one press of a button sends, from each one's start to its answer. */
interface AskFollower {
    fun began()
    fun ended()
}

/**
 * A host's channel that follows what the user waits for: the button pressed hears that its answer
 * is on the way, and the connection is looked at while an answer is long in coming. Done where the
 * requests go out, so that no screen has to see to it.
 */
class AskingChannel(
    private val channel: HostChannel,
    private val scope: CoroutineScope,
) : HostChannel by channel {
    private val _slow = MutableStateFlow(false)
    private val _awaited = MutableStateFlow(false)

    /** Whether the connection is slow, as long as an answer is awaited. */
    val slow: StateFlow<Boolean> = _slow.asStateFlow()
    /** Whether a user action is waiting for a host reply. */
    val awaited: StateFlow<Boolean> = _awaited.asStateFlow()

    private val lock = Any()
    private var waiting = 0
    private var watch: Job? = null

    override suspend fun request(method: String, params: JsonObject): JsonElement? =
        awaited(method) { channel.request(method, params) }

    override suspend fun requestPlaced(method: String, params: JsonObject): PlacedAnswer =
        awaited(method) { channel.requestPlaced(method, params) }

    override suspend fun requestNull(method: String): JsonElement? =
        awaited(method) { channel.requestNull(method) }

    override suspend fun request(
        method: String,
        params: JsonObject,
        binaryUploads: Map<String, ByteArray>,
    ): JsonElement? = awaited(method) { channel.request(method, params, binaryUploads) }

    private suspend inline fun <T> awaited(method: String, ask: () -> T): T {
        val follower = pressed.get()
        if (follower == null && method !in WAITS) return ask()
        follower?.began()
        begin()
        try {
            return ask()
        } finally {
            end()
            follower?.ended()
        }
    }

    private fun begin() = synchronized(lock) {
        waiting++
        if (waiting == 1) _awaited.value = true
        if (watch == null) watch = scope.launch { watch() }
    }

    private fun end() = synchronized(lock) {
        waiting--
        if (waiting == 0) {
            _awaited.value = false
            watch?.cancel()
            watch = null
            _slow.value = false
        }
    }

    /**
     * Looks at the connection now and then until every answer is there. A ping tells a slow
     * connection from a computer that takes its time.
     */
    private suspend fun watch() {
        var late: Job? = null
        while (true) {
            delay(LOOK_MS)
            // One still on its way says it all: another would only wait behind it.
            if (late != null && !ends(late)) continue
            // A refusal is an answer too.
            val ping = scope.launch { runCatching { channel.request("projects.noProject") } }
            val slow = !ends(ping)
            late = if (slow) ping else null
            synchronized(lock) { if (waiting > 0) _slow.value = slow }
        }
    }

    private suspend fun ends(ping: Job): Boolean = withTimeoutOrNull(PING_MS) { ping.join() } != null

    companion object {
        /** What the user waits for without a button that could say so. */
        private val WAITS = setOf(
            "permissions.respond",
            "sessions.create",
            "sessions.open",
            "sessions.snapshot",
            "sessions.prompt",
            "sessions.queue",
            "sessions.steer",
            "sessions.switchAgent",
            "tasks.start",
            "bots.sendMain",
            "bots.sendChat",
        )

        /** How long an answer may take before the connection is looked at, and then between two looks. */
        private const val LOOK_MS = 2_500L

        /** What a host has at hand takes longer than this only over a slow connection. */
        private const val PING_MS = 1_500L

        private val pressed = ThreadLocal<AskFollower?>()

        /**
         * Runs a button's [action], whose requests [follower] then hears of: what it launches on
         * this thread's immediate dispatcher runs in place up to its first request.
         */
        fun follow(follower: AskFollower, action: () -> Unit) {
            val outer = pressed.get()
            pressed.set(follower)
            try {
                action()
            } finally {
                pressed.set(outer)
            }
        }
    }
}
