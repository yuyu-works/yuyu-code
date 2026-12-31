package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/** Foreground visibility target claimed by a Bot screen (home page has `botId`; chat adds `chatSessionId`). */
data class BotScreenTarget(
    val botId: String,
    val chatSessionId: String? = null,
)

/**
 * Pure value state machine tracking a stack of foreground Bot screen claims keyed by screen token
 * (`UUID`), preventing a disappearing screen's cleanup from clobbering a newly pushed Bot screen's
 * `bots.show` state.
 */
class BotScreenClaims {
    private data class Entry(
        val screen: UUID,
        val target: BotScreenTarget,
    )

    private val entries = mutableListOf<Entry>()

    /** Topmost visible Bot target, or null when no Bot screen is on screen. */
    val active: BotScreenTarget? get() = entries.lastOrNull()?.target

    /** All Bot IDs currently claimed by any foreground screen. */
    val shownBotIds: Set<String> get() = entries.mapTo(LinkedHashSet()) { it.target.botId }

    /** True when at least one foreground screen is currently viewing [botId]. */
    fun isShowing(botId: String): Boolean = entries.any { it.target.botId == botId }

    /** Registers or updates [screen]'s target, lifts it to the top of the stack, and returns [active]. */
    fun appear(screen: UUID, botId: String, chatSessionId: String? = null): BotScreenTarget? {
        val target = BotScreenTarget(botId = botId, chatSessionId = chatSessionId)
        entries.removeAll { it.screen == screen }
        entries.add(Entry(screen = screen, target = target))
        return active
    }

    /** Releases [screen]'s claim and returns the remaining topmost target (or null when empty). */
    fun disappear(screen: UUID): BotScreenTarget? {
        entries.removeAll { it.screen == screen }
        return active
    }
}

/**
 * Coordinates foreground Bot visibility claims with the host's `bots.show` RPC:
 * - Uses [BotScreenClaims] keyed by screen token to eliminate push/pop `showBot(null)` races.
 * - Serializes all `bots.show` calls so concurrent coroutines never reorder host state.
 * - Tracks connection state and synced snapshots to resync automatically on reconnect or resume.
 */
class BotScreens(
    private val client: HostClient,
    private val scope: CoroutineScope,
) {
    private sealed class Synced {
        data object Unknown : Synced()
        data class Sent(val target: BotScreenTarget?) : Synced()
    }

    private val lock = Any()
    private val claims = BotScreenClaims()
    private var connected = false
    private var synced: Synced = Synced.Unknown
    private var generation = 0
    private var showTail: Job? = null

    /** Topmost visible Bot target, or null when no Bot screen is on screen. */
    val active: BotScreenTarget? get() = synchronized(lock) { claims.active }

    /** All Bot IDs currently claimed by any foreground screen. */
    val shownBotIds: Set<String> get() = synchronized(lock) { claims.shownBotIds }

    /** True when at least one foreground screen is currently viewing [botId]. */
    fun isShowing(botId: String): Boolean = synchronized(lock) { claims.isShowing(botId) }

    /** Registers or updates [screen]'s foreground claim; syncs `bots.show` if connected and topmost changed. */
    fun appear(screen: UUID, botId: String, chatSessionId: String? = null) {
        synchronized(lock) {
            claims.appear(screen, botId = botId, chatSessionId = chatSessionId)
            syncIfNeededLocked()
        }
    }

    /** Releases [screen]'s foreground claim; syncs `bots.show` if connected and topmost changed. */
    fun disappear(screen: UUID) {
        synchronized(lock) {
            claims.disappear(screen)
            syncIfNeededLocked()
        }
    }

    /** Pauses sending when the host connection drops until reconnect or resume. */
    fun disconnected() {
        synchronized(lock) {
            connected = false
        }
    }

    /**
     * Called on a fresh host connection where the host starts with empty `shownBots` state:
     * resets the synced snapshot to null and immediately resends `bots.show` if a Bot screen is active.
     */
    fun reconnected() {
        synchronized(lock) {
            connected = true
            synced = Synced.Sent(null)
            syncIfNeededLocked()
        }
    }

    /**
     * Called when an existing connection resumes:
     * resends if any Bot screen is currently visible, if visibility changed while offline,
     * or if a previous sync failed; avoids redundant RPCs when no Bot was or is shown.
     */
    fun resumed() {
        synchronized(lock) {
            connected = true
            if (claims.active != null || synced != Synced.Sent(null)) {
                synced = Synced.Unknown
            }
            syncIfNeededLocked()
        }
    }

    /**
     * Waits up to [limitMs] for queued `bots.show` RPCs so list fetches normally follow visibility
     * updates without blocking indefinitely when the host stalls. Does not cancel in-flight calls.
     */
    suspend fun settle(limitMs: Long = DEFAULT_SETTLE_LIMIT_MS) {
        withTimeoutOrNull(limitMs) { flush() }
    }

    /** Suspends until all queued `bots.show` RPCs have completed (used by tests). */
    suspend fun flush() {
        while (true) {
            val tail = synchronized(lock) { showTail } ?: break
            tail.join()
            if (synchronized(lock) { showTail === tail }) break
        }
    }

    private fun syncIfNeededLocked() {
        if (!connected) return
        val target = claims.active
        val desired = Synced.Sent(target)
        if (synced == desired) return
        synced = desired
        generation += 1
        val currentGen = generation
        val previous = showTail
        val job = scope.launch {
            previous?.join()
            try {
                withTimeout(SHOW_TIMEOUT_MS) {
                    client.showBot(target?.botId, target?.chatSessionId)
                }
            } catch (_: TimeoutCancellationException) {
                synchronized(lock) {
                    if (generation == currentGen) {
                        synced = Synced.Unknown
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                synchronized(lock) {
                    if (generation == currentGen) {
                        synced = Synced.Unknown
                    }
                }
            }
        }
        showTail = job
    }

    companion object {
        const val DEFAULT_SETTLE_LIMIT_MS: Long = 3_000L
        const val SHOW_TIMEOUT_MS: Long = 60_000L
    }
}
