package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ImportableSession
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

@Serializable
data class ImportCandidate(
    val dedupeKey: String,
    val harnessId: String,
    val acpSessionId: String,
    val imported: Boolean,
    val agentId: String? = null,
    val remoteSessionId: String? = null,
    val title: String? = null,
    val firstPrompt: String? = null,
    val updatedAt: String? = null,
    val messageCount: Int? = null,
    val cwd: String? = null,
    val attributedProjectPath: String? = null,
    val configDir: String? = null,
    val tier: String? = null,
    val held: Boolean? = null,
    val tooLarge: Boolean? = null,
    val earlierVersion: Boolean? = null,
) {
    val projectPath get() = attributedProjectPath ?: cwd

    fun canSelectAll(copies: CopySnapshot?, errors: Map<String, ImportFailure>) =
        !imported && tooLarge != true && dedupeKey !in errors && (held != true || copies != null) && copies?.get(this) == null
}

fun ImportableSession.candidate(agentId: String, projectPath: String) = ImportCandidate(
    dedupeKey = "$agentId\n$acpSessionId",
    harnessId = agentId,
    agentId = agentId,
    acpSessionId = acpSessionId,
    imported = imported,
    cwd = projectPath,
    held = held,
)

@Serializable
private data class SourceWarning(val harnessId: String)

@Serializable
private data class ImportPage(
    val sessions: List<ImportCandidate>,
    val total: Int,
    val nextCursor: String? = null,
    val warnings: List<SourceWarning>? = null,
    val unreadable: List<SourceWarning>? = null,
)

data class ImportListing(val rows: List<ImportCandidate>, val incomplete: Boolean)

data class ReconciledImports(
    val rows: List<ImportCandidate>,
    val unavailable: List<ImportCandidate>,
    val selected: Set<String>,
)

fun ImportListing.reconcile(previous: List<ImportCandidate>, selected: Set<String>, copies: CopySnapshot?): ReconciledImports {
    val prior = previous.associateBy { it.dedupeKey }
    val found = rows.mapTo(mutableSetOf()) { it.dedupeKey }
    val missing = if (incomplete) previous.filterNot { it.dedupeKey in found } else emptyList()
    val retained = rows.filter { row ->
        val old = prior[row.dedupeKey]
        row.dedupeKey in selected && row.tooLarge != true && copies?.get(row) == null &&
            old != null && old.projectPath == row.projectPath && old.agentId == row.agentId &&
            (row.held != true || (old.held == true && copies != null))
    }
    return ReconciledImports(rows, missing, retained.mapTo(mutableSetOf()) { it.dedupeKey })
}

internal suspend fun <T : Any> importRequest(block: suspend () -> T): T =
    withTimeoutOrNull(120_000) { block() } ?: throw HostRpcException("timeout", "Import request timed out")

/** Null means a legacy host. A failed read never means an empty list. */
suspend fun HostClient.discoverSessionImports(): ImportListing? {
    if (importRequest { hostDetails() }.sessionImportV2 != true) return null
    val found = linkedMapOf<String, ImportCandidate>()
    val cursors = mutableSetOf<String>()
    val totals = mutableSetOf<Int>()
    var incomplete = false
    var cursor: String? = null
    do {
        currentCoroutineContext().ensureActive()
        val params = buildJsonObject {
            put("hideEmpty", true)
            put("hideImported", true)
            put("limit", 200)
            cursor?.let { put("cursor", it) }
        }
        val page = importRequest { call<ImportPage>("sessions.discoverImportable", params) }
        totals.add(page.total)
        if (!page.warnings.isNullOrEmpty() || !page.unreadable.isNullOrEmpty()) incomplete = true
        for (row in page.sessions) {
            require(row.dedupeKey.isNotEmpty() && row.harnessId.isNotBlank() && row.acpSessionId.isNotBlank())
            found[row.dedupeKey] = row
        }
        cursor = page.nextCursor?.also { require(it.isNotBlank() && cursors.add(it)) }
    } while (cursor != null)
    return ImportListing(found.values.filterNot { it.imported }, incomplete || totals != setOf(found.size))
}

@Serializable
private data class ImportReply(val results: List<Receipt>) {
    @Serializable
    data class Receipt(val clientKey: String, val ok: Boolean, val error: ImportFailure? = null)
}

@Serializable
data class ImportFailure(val code: String, private val message: String? = null) {
    val detail get() = message?.trim()?.take(160)?.lineSequence()?.firstOrNull()?.takeIf { it.isNotBlank() }
}

private suspend fun HostClient.importBatch(rows: List<ImportCandidate>): Map<String, ImportFailure> {
    val pending = rows.indices.associateBy { it.toString() }.toMutableMap()
    val reply = call<ImportReply>("sessions.importBatch", buildJsonObject {
        put("autoAddProject", true)
        putJsonArray("items") {
            for ((index, row) in rows.withIndex()) addJsonObject {
                put("clientKey", index.toString())
                put("harnessId", row.harnessId)
                put("acpSessionId", row.acpSessionId)
                row.agentId?.let { put("agentId", it) }
                row.projectPath?.let { put("projectPath", it) }
                row.configDir?.let { put("configDir", it) }
                row.remoteSessionId?.let { put("remoteSessionId", it) }
                row.tier?.let { put("tier", it) }
                if (row.held == true) put("fork", true)
            }
        }
    })
    val errors = mutableMapOf<String, ImportFailure>()
    for (item in reply.results) {
        val row = rows[requireNotNull(pending.remove(item.clientKey))]
        if (!item.ok) errors[row.dedupeKey] = item.error ?: ImportFailure("internal")
    }
    require(pending.isEmpty())
    return errors
}

data class ImportResult(
    val imported: Set<String>,
    val errors: Map<String, ImportFailure>,
    val interrupted: Boolean,
)

/** Only an entire batch refused before execution may be split into individual requests. */
suspend fun HostClient.runSessionImports(
    chosen: List<ImportCandidate>,
    history: SessionCopyHistory?,
    projectOnly: Boolean = false,
    expectedCopies: CopySnapshot? = null,
    current: () -> Boolean = { true },
    progress: (Set<String>, Map<String, ImportFailure>) -> Unit = { _, _ -> },
): ImportResult {
    val imported = mutableSetOf<String>()
    val errors = mutableMapOf<String, ImportFailure>()
    val rows = chosen.distinctBy { it.dedupeKey }.filterNot { it.imported || it.tooLarge == true }
    var offset = 0
    var splitUntil = 0
    while (offset < rows.size) {
        currentCoroutineContext().ensureActive()
        if (!current()) return ImportResult(imported, errors, true)
        val size = if (projectOnly || offset < splitUntil) 1 else 20
        val end = minOf(offset + size, rows.size)
        val batch = rows.subList(offset, end)
        val copies = batch.filter { it.held == true }
        val attempt = UUID.randomUUID().toString()
        if (copies.isNotEmpty() && history?.begin(copies, attempt, expectedCopies) != true) {
            return ImportResult(imported, errors, true)
        }
        currentCoroutineContext().ensureActive()
        if (!current()) {
            if (copies.isNotEmpty()) history?.settle(copies, attempt, null)
            return ImportResult(imported, errors, true)
        }
        val failures = try {
            importRequest {
                if (projectOnly) {
                    val row = batch.single()
                    importSession(requireNotNull(row.agentId), requireNotNull(row.projectPath), row.acpSessionId, row.held == true)
                    emptyMap()
                } else importBatch(batch)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val rpc = e as? HostRpcException ?: return ImportResult(imported, errors, true)
            if (rpc.notSent || (!projectOnly && rpc.code == "invalid_params")) {
                if (copies.isNotEmpty()) history?.settle(copies, attempt, null)
                if (rpc.notSent) return ImportResult(imported, errors, true)
                if (batch.size > 1) {
                    splitUntil = end
                    continue
                }
            } else if (!projectOnly || rpc.reason == HostRpcException.REASON_MALFORMED_RESPONSE ||
                (rpc.importCode == null && rpc.code in LOST_REPLY)
            ) {
                return ImportResult(imported, errors, true)
            }
            val code = if (projectOnly) rpc.importCode ?: rpc.code else rpc.code
            mapOf(batch.single().dedupeKey to ImportFailure(code, rpc.hostMessage))
        }
        errors.putAll(failures)
        for (row in batch) if (row.dedupeKey !in failures) imported.add(row.dedupeKey)
        progress(imported, errors)
        if (copies.isNotEmpty()) history?.settle(copies, attempt, failures)
        offset = end
    }
    return ImportResult(imported, errors, false)
}

private val LOST_REPLY = setOf("timeout", "offline", "host_restarted", "connection_dropped")
