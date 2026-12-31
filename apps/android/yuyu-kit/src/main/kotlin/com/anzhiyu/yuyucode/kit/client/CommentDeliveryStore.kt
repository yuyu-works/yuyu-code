package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.ModelJson
import java.io.File
import java.nio.file.Files
import java.util.logging.Logger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

/** Only the request identity and exact comment ranges survive a restart, never comment bodies. */
@Serializable
internal data class CommentBatch(
    val send: PendingSend,
    val threads: List<SentThread>,
    val received: Boolean = false,
)

@Serializable
internal data class SentThread(
    val id: String,
    val comments: List<SentComment>,
    val legacyCount: Int = 0,
    val legacyFingerprint: String? = null,
    val history: String? = null,
)

@Serializable
internal data class SentComment(val n: Int, val createdAt: Double)

class UnconfirmedComments internal constructor() : Exception()
class CommentStorageFailure internal constructor() : Exception()

/**
 * One atomic file per document, under the paired host's draft directory. Host removal
 * also removes these records. A new device pairing never takes over the previous one.
 */
class CommentDeliveryStore(
    drafts: File,
    private val hostId: String,
    accountId: String?,
    private val isCurrent: () -> Boolean = { true },
    private val currentAccount: () -> String? = { accountId },
    deviceId: () -> String?,
) {
    private val directory = File(drafts, DeviceCache.hashId(hostId))
    private val device by lazy { checkNotNull(deviceId()?.takeIf { it.isNotBlank() }) }
    internal val account get() = currentAccount()
    internal fun current(owner: String?) = isCurrent() && owner == account

    private suspend fun <T> access(document: String, owner: String?, run: (File) -> T): T {
        if (!current(owner)) throw CancellationException()
        val result = withContext(Dispatchers.IO) {
            try {
                val pairing = PendingSend.fingerprint(listOf(hostId, owner.orEmpty(), device))
                run(File(directory, PendingSend.fingerprint(listOf(pairing, document)) + ".comments"))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                throw CommentStorageFailure()
            }
        }
        if (!current(owner)) throw CancellationException()
        return result
    }

    private fun decodeBatch(row: JsonObject): CommentBatch? {
        val rows = row["threads"] as? JsonArray ?: return null
        val threads = rows.mapNotNull { value ->
            try {
                ModelJson.decodeFromJsonElement<SentThread>(value).takeIf { thread ->
                    thread.id.isNotBlank() && thread.legacyCount >= 0 &&
                        (thread.comments.isNotEmpty() || thread.history != null || thread.legacyFingerprint != null)
                }
            } catch (_: IllegalArgumentException) {
                null
            }
        }
        if (threads.isEmpty()) return null
        // Decode the shared request independently so one broken thread cannot invalidate its siblings.
        val header = JsonObject(row + ("threads" to JsonArray(emptyList())))
        val batch = ModelJson.decodeFromJsonElement<CommentBatch>(header)
        if (batch.send.scope.isBlank() || batch.send.requestId.isBlank()) return null
        return batch.copy(threads = threads)
    }

    internal suspend fun load(document: String, owner: String? = account): List<CommentBatch> = access(document, owner) { file ->
        if (Files.notExists(file.toPath())) return@access emptyList()
        val contents = file.readText()
        try {
            // A broken batch must not discard a neighboring receipt and queue its text again.
            val rows = ModelJson.parseToJsonElement(contents)
            require(rows is JsonArray)
            val batches = rows.mapNotNull { row ->
                try {
                    (row as? JsonObject)?.let(::decodeBatch)
                } catch (_: IllegalArgumentException) {
                    null
                }
            }
            require(batches.isNotEmpty())
            batches
        } catch (_: IllegalArgumentException) {
            Files.deleteIfExists(file.toPath())
            Logger.getLogger(CommentDeliveryStore::class.java.name).warning("Discarded an invalid comment delivery record")
            emptyList()
        }
    }

    internal suspend fun save(
        document: String,
        batches: List<CommentBatch>,
        owner: String? = account,
    ) = access(document, owner) { file ->
        if (batches.isEmpty()) {
            Files.deleteIfExists(file.toPath())
        } else {
            directory.mkdirs()
            val temp = File.createTempFile("comments-", ".tmp", directory)
            try {
                temp.outputStream().use { output ->
                    output.write(ModelJson.encodeToString(batches).toByteArray())
                    output.fd.sync()
                }
                atomicMoveFile(temp, file)
            } finally {
                temp.delete()
            }
        }
        Unit
    }
}
