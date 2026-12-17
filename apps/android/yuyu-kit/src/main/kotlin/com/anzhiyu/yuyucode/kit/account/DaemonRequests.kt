package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/** Captured synchronously at the target button, before the handshake can queue or suspend. */
class DaemonApproval internal constructor(
    internal val owner: YuyuAccount,
    internal val generation: Long,
    internal val key: String,
    internal val epoch: Any,
) {
    internal val used = AtomicBoolean()
}

enum class DaemonReapproval { EXPIRED, REVOKED }

/** A persisted conflict stops unattended retries. Only a live prepare reply can prove revocation. */
internal class DaemonRequests(private val secrets: SecretStore) {
    // Keep the read, authorization check and conditional write together across vault wrappers.
    private companion object {
        val storageLock = Mutex()
        const val WEEK_MS = 7 * 24 * 60 * 60 * 1000L
        const val NORMAL = 0
        const val CONFLICT = 1
        const val REVOKED = 2
        const val LIMIT = 3
        const val EXPIRED = 4
    }

    private class State {
        @Volatile var epoch = Any()
        var active = 0
        var unsaved = false
    }

    private val states = ConcurrentHashMap<String, State>()

    fun review(owner: YuyuAccount, generation: Long, key: String) =
        DaemonApproval(owner, generation, key, states.getOrPut(key, ::State).epoch)

    inner class Attempt(
        private val owner: YuyuAccount,
        private val generation: Long,
        private val key: String,
        private val approval: DaemonApproval?,
        private val nowMs: () -> Long,
    ) {
        private val state = states.getOrPut(key, ::State)
        private var opened = false
        private var blocked = false
        private var replaced = false
        private var sent = false
        private lateinit var record: ByteArray
        private val flag get() = if (record.size == 41) record.last().toInt() else EXPIRED

        // Nonce, original wall-clock timestamp and restriction are one atomic secret.
        // Neither legacy format (32 or 33 bytes) proves an issuance time.
        private fun fresh(reason: Int) = ByteBuffer.allocate(41)
            .put(CryptoPrimitives.randomBytes(32)).putLong(nowMs()).put(reason.toByte()).array()

        private fun expired(): Boolean {
            if (flag == EXPIRED) return true
            val created = ByteBuffer.wrap(record).getLong(32)
            val now = nowMs()
            return created < 0 || now < created || now - created >= WEEK_MS
        }

        private fun save(value: ByteArray) {
            state.unsaved = true
            secrets.write(value, key)
            check(secrets.read(key)?.contentEquals(value) == true)
            record = value
            state.unsaved = false
        }

        suspend fun open() = withContext(Dispatchers.IO) {
            storageLock.withLock {
                if (approval != null) {
                    check(approval.owner === owner && approval.generation == generation && approval.key == key)
                    check(approval.used.compareAndSet(false, true) && approval.epoch === state.epoch)
                }
                record = secrets.read(key) ?: run {
                    check(!state.unsaved)
                    secrets.add(fresh(NORMAL), key)
                }
                check(record.size == 32 || record.size == 33 || (record.size == 41 && flag in NORMAL..EXPIRED))
                if (expired() && flag != EXPIRED) save(record.copyOf().also { it[40] = EXPIRED.toByte() })
                blocked = flag != NORMAL || state.unsaved
                if (blocked && approval == null) {
                    val code = when (flag) {
                        LIMIT -> "device_limit"
                        EXPIRED -> "request_expired"
                        else -> "device_conflict"
                    }
                    throw AccountServiceException(code, "User confirmation required", 409,
                        reason = if (flag == REVOKED) "request_revoked" else null)
                }
                check(!blocked || state.active == 0)
                state.active++
                opened = true
            }
        }

        fun needsReplacement() = flag == EXPIRED

        /** The question runs outside both locks. Revalidate the exact record before replacing it. */
        suspend fun replace(
            reason: DaemonReapproval,
            ask: suspend (DaemonReapproval) -> Boolean,
            validate: () -> Unit,
        ): Boolean {
            if (approval == null || replaced) return false
            val epoch = storageLock.withLock {
                if (state.active != 1 || state.unsaved) return false
                state.epoch
            }
            validate()
            val started = nowMs()
            if (!ask(reason)) return false
            storageLock.withLock {
                check(state.active == 1 && epoch === state.epoch && !state.unsaved)
                check(withContext(Dispatchers.IO) { secrets.read(key)?.contentEquals(record) == true })
                validate()
                check(nowMs() - started in 0L until 60_000L)
                state.epoch = Any()
                replaced = true
                sent = false
                blocked = true
                withContext(Dispatchers.IO) {
                    checkNotNull(owner.commitIfCurrent(generation) {
                        validate()
                        check(nowMs() - started in 0L until 60_000L)
                        save(fresh(CONFLICT))
                    })
                }
            }
            return true
        }

        /** A bearer retry never renews or rotates the request. */
        suspend fun prepareId(validate: () -> Unit): String = storageLock.withLock {
            check(withContext(Dispatchers.IO) { secrets.read(key)?.contentEquals(record) == true })
            validate()
            if (expired()) throw AccountServiceException("request_expired", "Request expired", 409)
            check(blocked || !state.unsaved)
            if (blocked && !sent && !replaced) {
                check(approval != null && approval.epoch === state.epoch)
                state.epoch = Any()
            }
            sent = true
            "d1_" + Base64Url.encode(CryptoPrimitives.sha256(key.toByteArray(), record.copyOf(32)))
        }

        /** Only the caller that actually received this prepare refusal may ask for replacement. */
        suspend fun conflict(error: AccountServiceException, livePrepare: Boolean): Boolean {
            if (error.status != 409 || !sent) return false
            val reason = when {
                error.code == "device_limit" -> LIMIT
                error.code == "device_conflict" && error.reason == "request_revoked" && livePrepare -> REVOKED
                else -> CONFLICT
            }
            return withContext(NonCancellable + Dispatchers.IO) {
                storageLock.withLock {
                    state.epoch = Any()
                    blocked = true
                    state.unsaved = true
                    if (secrets.read(key)?.contentEquals(record) != true) return@withLock false
                    save(record.copyOf().also { it[40] = reason.toByte() })
                    reason == REVOKED && state.active == 1 && owner.sessionGeneration == generation
                }
            }
        }

        suspend fun finish() {
            if (!opened) return
            withContext(NonCancellable) {
                storageLock.withLock {
                    state.active--
                    if (blocked) state.epoch = Any()
                }
            }
        }
    }
}
