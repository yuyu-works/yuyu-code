package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.DraftStore
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

enum class CopyStatus { POSSIBLE, CONFIRMED }

@Serializable
internal data class CopyAttempts(val pending: Set<String>, val confirmed: Boolean)

class CopySnapshot internal constructor(internal val attempts: Map<String, CopyAttempts>) {
    operator fun get(row: ImportCandidate): CopyStatus? {
        if (attempts.isEmpty()) return null
        val records = row.copyKeys().mapNotNull { attempts[it] }
        return when {
            records.any { it.pending.isNotEmpty() } -> CopyStatus.POSSIBLE
            records.any { it.confirmed } -> CopyStatus.CONFIRMED
            else -> null
        }
    }
}

// The project picker only knows the registered agent and session IDs. Also
// retain the host's stable source key when available, without storing paths.
private fun ImportCandidate.copyKeys() = buildSet {
    add(DeviceCache.hashId("source:$dedupeKey"))
    if (agentId != null) add(DeviceCache.hashId("agent:${agentId.length}:$agentId$acpSessionId"))
}

/** A fork leaves its original importable. Record each attempt before dispatch, even across sheet dismissal. */
class SessionCopyHistory(drafts: DraftStore, hostId: String, accountId: String?) {
    private val owner = File(drafts.folder, DeviceCache.hashId(hostId))
    private val file = File(owner, "imports/${DeviceCache.hashId(accountId.orEmpty())}/import-copies.json")

    suspend fun read(): CopySnapshot = update()

    internal suspend fun begin(rows: List<ImportCandidate>, attempt: String, expected: CopySnapshot?): Boolean {
        var started = false
        update { records ->
            if (expected != null && rows.any { row -> row.copyKeys().any { records[it] != expected.attempts[it] } }) {
                return@update
            }
            started = true
            for (row in rows) for (key in row.copyKeys()) {
                val record = records[key] ?: CopyAttempts(emptySet(), false)
                records[key] = record.copy(pending = record.pending + attempt)
            }
        }
        return started
    }

    internal suspend fun settle(rows: List<ImportCandidate>, attempt: String, errors: Map<String, ImportFailure>?) {
        update { records ->
            for (row in rows) {
                val code = errors?.get(row.dedupeKey)?.code
                if (code != null && code !in PREFLIGHT) continue
                for (key in row.copyKeys()) {
                    val record = records[key] ?: continue
                    if (attempt !in record.pending) continue
                    val pending = record.pending - attempt
                    val confirmed = record.confirmed || (errors != null && code == null)
                    if (!confirmed && pending.isEmpty()) records.remove(key)
                    else records[key] = CopyAttempts(pending, confirmed)
                }
            }
        }
    }

    private suspend fun update(change: ((MutableMap<String, CopyAttempts>) -> Unit)? = null) =
        withContext(Dispatchers.IO) {
            synchronized(lock) {
                val records = if (Files.notExists(file.toPath())) {
                    mutableMapOf<String, CopyAttempts>()
                } else {
                    val text = file.readText()
                    try {
                        Json.decodeFromString<MutableMap<String, CopyAttempts>>(text)
                    } catch (_: IllegalArgumentException) {
                        Files.move(file.toPath(), file.toPath().resolveSibling("${file.name}.bad-${UUID.randomUUID()}"))
                        mutableMapOf()
                    }
                }
                if (change != null) {
                    val previous = records.toMap()
                    change(records)
                    if (records == previous) return@synchronized CopySnapshot(records)
                    val parent = requireNotNull(file.parentFile)
                    Files.createDirectories(parent.toPath())
                    val temp = File.createTempFile("import-", ".tmp", parent)
                    try {
                        temp.outputStream().use {
                            it.write(Json.encodeToString(records).toByteArray())
                            it.fd.sync()
                        }
                        Files.move(temp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
                    } finally {
                        temp.delete()
                    }
                }
                CopySnapshot(records)
            }
        }

    private companion object {
        val lock = Any()
        val PREFLIGHT = setOf("cwd_missing", "held_outside", "unregistered_config_dir")
    }
}
