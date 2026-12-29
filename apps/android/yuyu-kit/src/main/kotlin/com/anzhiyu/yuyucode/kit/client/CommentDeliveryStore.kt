package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.ModelJson
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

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
    hostId: String,
    accountId: String?,
    private val isCurrent: () -> Boolean = { true },
    deviceId: () -> String?,
) {
    private val directory = File(drafts, DeviceCache.hashId(hostId))
    private val pairing by lazy {
        val device = checkNotNull(deviceId()?.takeIf { it.isNotBlank() })
        PendingSend.fingerprint(listOf(hostId, accountId.orEmpty(), device))
    }

    private suspend fun <T> access(document: String, run: (File) -> T): T {
        if (!isCurrent()) throw CancellationException()
        val result = withContext(Dispatchers.IO) {
            try {
                run(File(directory, PendingSend.fingerprint(listOf(pairing, document)) + ".comments"))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                throw CommentStorageFailure()
            }
        }
        if (!isCurrent()) throw CancellationException()
        return result
    }

    internal suspend fun load(document: String): List<CommentBatch> = access(document) { file ->
        if (Files.notExists(file.toPath())) return@access emptyList()
        ModelJson.decodeFromString<List<CommentBatch>>(file.readText()).also { batches ->
            check(batches.isNotEmpty() && batches.all { batch ->
                batch.send.scope.isNotBlank() && batch.send.requestId.isNotBlank() && batch.threads.isNotEmpty() &&
                    batch.threads.all { it.id.isNotBlank() && (it.comments.isNotEmpty() || it.history != null || it.legacyFingerprint != null) }
            })
        }
    }

    internal suspend fun save(document: String, batches: List<CommentBatch>) = access(document) { file ->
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
