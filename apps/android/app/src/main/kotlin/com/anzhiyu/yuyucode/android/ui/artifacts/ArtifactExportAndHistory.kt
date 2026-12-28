package com.anzhiyu.yuyucode.android.ui.artifacts

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.writeExportFileSafely
import com.anzhiyu.yuyucode.android.ui.common.visibleReplyMarkdown
import com.anzhiyu.yuyucode.android.ui.common.sanitizeExportFileName as sanitizeCommonExportFileName
import com.anzhiyu.yuyucode.kit.client.artifactFile
import com.anzhiyu.yuyucode.kit.client.exportArtifact
import com.anzhiyu.yuyucode.kit.client.printArtifactPdf
import com.anzhiyu.yuyucode.kit.client.readArtifact
import com.anzhiyu.yuyucode.kit.model.ArtifactContent
import com.anzhiyu.yuyucode.kit.model.ArtifactExportFiles
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.ArtifactPaths
import com.anzhiyu.yuyucode.kit.model.ArtifactSummary
import com.anzhiyu.yuyucode.kit.model.ArtifactTypeName
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/** Export format choices supported by desktop and mobile Artifact viewers. */
internal enum class ArtifactExportFormat(
    val wireFormat: String,
    val extension: String,
    val mimeType: String,
) {
    PDF("pdf", "pdf", "application/pdf"),
    WORD("docx", "docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    MARKDOWN("md", "md", "text/markdown"),
    POWERPOINT("pptx", "pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    EXCEL("xlsx", "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    CSV("csv", "csv", "text/csv"),
}

/** Returns export options matching desktop/iOS per artifact kind. */
internal fun exportFormatsForKind(kind: ArtifactKind): List<ArtifactExportFormat> = when (kind) {
    ArtifactKind.DOCUMENT -> listOf(ArtifactExportFormat.WORD, ArtifactExportFormat.MARKDOWN)
    ArtifactKind.SLIDES -> listOf(ArtifactExportFormat.POWERPOINT)
    ArtifactKind.SHEET -> listOf(ArtifactExportFormat.EXCEL, ArtifactExportFormat.CSV, ArtifactExportFormat.PDF)
    ArtifactKind.WEB, ArtifactKind.CANVAS -> listOf(ArtifactExportFormat.PDF)
    ArtifactKind.DIAGRAM, ArtifactKind.UNKNOWN -> emptyList()
}

/** Forwarding came with the personal agent: a computer without it keeps the viewer it had. */
internal fun canForwardArtifact(supportsPersonalAgent: Boolean, isOpen: Boolean, isDeleted: Boolean): Boolean =
    supportsPersonalAgent && isOpen && !isDeleted

/**
 * Returns system-share forwarding formats for an artifact kind, including PDF for typed documents
 * and slide decks so phones can forward a universally readable file to messaging apps.
 */
internal fun forwardFormatsForKind(
    kind: ArtifactKind,
    isRemoteProxy: Boolean = false,
): List<ArtifactExportFormat> = when (kind) {
    ArtifactKind.DOCUMENT -> if (isRemoteProxy) {
        listOf(ArtifactExportFormat.WORD, ArtifactExportFormat.MARKDOWN)
    } else {
        listOf(ArtifactExportFormat.WORD, ArtifactExportFormat.PDF, ArtifactExportFormat.MARKDOWN)
    }
    ArtifactKind.SLIDES -> if (isRemoteProxy) {
        listOf(ArtifactExportFormat.POWERPOINT)
    } else {
        listOf(ArtifactExportFormat.POWERPOINT, ArtifactExportFormat.PDF)
    }
    ArtifactKind.SHEET -> if (isRemoteProxy) {
        listOf(ArtifactExportFormat.EXCEL, ArtifactExportFormat.CSV)
    } else {
        listOf(ArtifactExportFormat.EXCEL, ArtifactExportFormat.PDF, ArtifactExportFormat.CSV)
    }
    ArtifactKind.WEB, ArtifactKind.CANVAS -> listOf(ArtifactExportFormat.PDF)
    ArtifactKind.DIAGRAM, ArtifactKind.UNKNOWN -> emptyList()
}

internal fun exportActionLabel(format: ArtifactExportFormat): String = when (format) {
    ArtifactExportFormat.WORD -> YuyuStrings.t("Export as Word…")
    ArtifactExportFormat.MARKDOWN -> YuyuStrings.t("Export as Markdown…")
    ArtifactExportFormat.POWERPOINT -> YuyuStrings.t("Export as PowerPoint…")
    ArtifactExportFormat.EXCEL -> YuyuStrings.t("Export as Excel…")
    ArtifactExportFormat.CSV -> YuyuStrings.t("Export as CSV…")
    ArtifactExportFormat.PDF -> YuyuStrings.t("Export as PDF…")
}

/** Builds a filesystem-safe export filename from an artifact title and target extension. */
internal fun sanitizeExportFileName(title: String, extension: String): String =
    sanitizeCommonExportFileName(rawName = title, extension = extension, defaultStem = "artifact")

/**
 * Tracks when artifacts were last opened on this device so "Recently opened" sort matches iOS.
 */
internal object ArtifactOpenHistory {
    private const val PREFS_NAME = "kettu_artifact_opens"
    private val cache = ConcurrentHashMap<String, Long>()
    @Volatile
    private var loadedFromDisk = false

    private fun key(hostId: String, artifactId: String): String = "$hostId/$artifactId"

    private fun ensureLoaded(context: Context) {
        if (loadedFromDisk) return
        synchronized(this) {
            if (loadedFromDisk) return
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.all.forEach { (k, v) ->
                val ts = (v as? Number)?.toLong()
                if (ts != null && ts > 0L) cache[k] = ts
            }
            loadedFromDisk = true
        }
    }

    fun recordOpened(context: Context, hostId: String, artifactId: String, nowMs: Long = System.currentTimeMillis()) {
        ensureLoaded(context)
        val k = key(hostId, artifactId)
        cache[k] = nowMs
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putLong(k, nowMs)
            .apply()
    }

    fun openedAt(context: Context, hostId: String, artifactId: String): Long? {
        ensureLoaded(context)
        return cache[key(hostId, artifactId)]
    }

    fun snapshot(context: Context): Map<String, Long> {
        ensureLoaded(context)
        return HashMap(cache)
    }
}

/** Execution route for exporting an artifact version in a requested format. */
internal enum class ArtifactExportRoute {
    /** Render WEB or CANVAS locally on Android in a sandboxed WebView and print via PrintManager. */
    LOCAL_WEBVIEW_PDF,
    /** Ask the desktop host's typed-only `artifacts.printPdf` RPC (document / slides / sheet). */
    HOST_TYPED_PRINT_PDF,
    /** Ask the host's typed `artifacts.export` RPC (docx / md / pptx / xlsx / csv). */
    HOST_TYPED_EXPORT,
}

/**
 * Resolves the export route for `(kind, format)`.
 * `WEB` and `CANVAS` PDF exports MUST stay local and never call the typed-only `artifacts.printPdf`.
 */
internal fun resolveArtifactExportRoute(
    kind: ArtifactKind,
    format: ArtifactExportFormat,
): ArtifactExportRoute? = when (format) {
    ArtifactExportFormat.PDF -> when (kind) {
        ArtifactKind.WEB, ArtifactKind.CANVAS -> ArtifactExportRoute.LOCAL_WEBVIEW_PDF
        ArtifactKind.DOCUMENT, ArtifactKind.SLIDES, ArtifactKind.SHEET -> ArtifactExportRoute.HOST_TYPED_PRINT_PDF
        ArtifactKind.DIAGRAM, ArtifactKind.UNKNOWN -> null
    }
    ArtifactExportFormat.WORD,
    ArtifactExportFormat.MARKDOWN,
    -> if (kind == ArtifactKind.DOCUMENT) ArtifactExportRoute.HOST_TYPED_EXPORT else null
    ArtifactExportFormat.POWERPOINT -> if (kind == ArtifactKind.SLIDES) ArtifactExportRoute.HOST_TYPED_EXPORT else null
    ArtifactExportFormat.EXCEL,
    ArtifactExportFormat.CSV,
    -> if (kind == ArtifactKind.SHEET) ArtifactExportRoute.HOST_TYPED_EXPORT else null
}

/** Derives the authoritative [ArtifactKind] of a loaded version from its wire [ArtifactContent]. */
internal fun resolveArtifactKindFromContent(
    content: ArtifactContent,
    fallback: ArtifactKind,
): ArtifactKind {
    if (content.isUnknown) return ArtifactKind.UNKNOWN
    val typed = content.type?.let { ArtifactTypeName.fromRaw(it.name) }
    if (typed != null) return typed.kind
    return when {
        content.isCanvasDocument -> ArtifactKind.CANVAS
        fallback == ArtifactKind.CANVAS -> ArtifactKind.CANVAS
        else -> ArtifactKind.WEB
    }
}

/** Dependency seam separating export dispatch logic from Android UI and host transport. */
internal interface ArtifactExportBackend {
    suspend fun readArtifact(artifactId: String, version: Int): ArtifactContent
    suspend fun fetchArtifactFile(artifactId: String, version: Int, path: String): ByteArray
    suspend fun printTypedPdf(artifactId: String, version: Int): ByteArray
    suspend fun exportTypedFile(artifactId: String, version: Int, wireFormat: String): ArtifactExportFiles
    suspend fun printLocalWebViewPdf(document: LocalPdfPrintDocument)
    suspend fun shareExportedBytes(fileName: String, bytes: ByteArray, title: String, mimeType: String)
}

/**
 * Dispatches artifact export along the matching path:
 * - `WEB` / `CANVAS` + `PDF` -> local sandboxed WebView + PrintManager (never `artifacts.printPdf`).
 * - Typed (`DOCUMENT` / `SLIDES` / `SHEET`) + `PDF` -> host `artifacts.printPdf` -> share sheet.
 * - Typed non-PDF formats -> host `artifacts.export` -> share sheet.
 */
internal suspend fun executeArtifactExport(
    backend: ArtifactExportBackend,
    artifactId: String,
    title: String,
    version: Int,
    kind: ArtifactKind,
    format: ArtifactExportFormat,
    hostId: String = "",
    entryPath: String = ArtifactPaths.ENTRY,
    runtimeScript: String = "",
    fileCache: CoalescingArtifactFileCache? = null,
    nothingToExportMessage: String = "Nothing to export",
    unsupportedExportMessage: String = "Export failed",
) {
    val route = resolveArtifactExportRoute(kind, format)
        ?: throw IllegalArgumentException(unsupportedExportMessage)
    when (route) {
        ArtifactExportRoute.LOCAL_WEBVIEW_PDF -> {
            val content = backend.readArtifact(artifactId, version)
            val effectiveKind = resolveArtifactKindFromContent(content, fallback = kind)
            val effectiveRoute = resolveArtifactExportRoute(effectiveKind, format)
            when (effectiveRoute) {
                ArtifactExportRoute.LOCAL_WEBVIEW_PDF -> {
                    val cache = fileCache ?: CoalescingArtifactFileCache { ver, path ->
                        backend.fetchArtifactFile(artifactId, ver, path)
                    }
                    val printDocument = buildLocalPdfPrintDocument(
                        content = content,
                        title = title,
                        hostId = hostId,
                        artifactId = artifactId,
                        entryPath = entryPath,
                        runtimeScript = runtimeScript,
                        fileCache = cache,
                        nothingToExportMessage = nothingToExportMessage,
                    )
                    backend.printLocalWebViewPdf(printDocument)
                }
                ArtifactExportRoute.HOST_TYPED_PRINT_PDF -> {
                    val effectiveTitle = title.ifBlank { content.title }
                    val pdfBytes = backend.printTypedPdf(artifactId, content.version)
                    backend.shareExportedBytes(
                        fileName = sanitizeExportFileName(effectiveTitle, format.extension),
                        bytes = pdfBytes,
                        title = effectiveTitle,
                        mimeType = format.mimeType,
                    )
                }
                else -> throw IllegalArgumentException(unsupportedExportMessage)
            }
        }
        ArtifactExportRoute.HOST_TYPED_PRINT_PDF -> {
            val pdfBytes = backend.printTypedPdf(artifactId, version)
            backend.shareExportedBytes(
                fileName = sanitizeExportFileName(title, format.extension),
                bytes = pdfBytes,
                title = title,
                mimeType = format.mimeType,
            )
        }
        ArtifactExportRoute.HOST_TYPED_EXPORT -> {
            val exported = backend.exportTypedFile(artifactId, version, format.wireFormat)
            val primary = exported.files.firstOrNull {
                it.path.endsWith(".${format.extension}", ignoreCase = true)
            } ?: exported.files.firstOrNull()
                ?: throw IllegalStateException(nothingToExportMessage)
            val baseName = primary.path.substringAfterLast('/').substringAfterLast('\\')
            val chosenName = if (baseName.isNotBlank()) {
                sanitizeExportFileName(baseName.substringBeforeLast('.', baseName), format.extension)
            } else {
                sanitizeExportFileName(exported.title.ifBlank { title }, format.extension)
            }
            backend.shareExportedBytes(
                fileName = chosenName,
                bytes = primary.data,
                title = title,
                mimeType = format.mimeType,
            )
        }
    }
}

/**
 * Exports an artifact version and either prints it locally via WebView + PrintManager (`WEB` /
 * `CANVAS` PDF) or fetches the converted/printed bytes from the host and opens the Android share
 * sheet (typed artifacts).
 */
internal suspend fun exportAndShareArtifact(
    context: Context,
    host: HostModel,
    artifactId: String,
    title: String,
    version: Int,
    kind: ArtifactKind,
    format: ArtifactExportFormat,
    entryPath: String = ArtifactPaths.ENTRY,
    runtimeScript: String = "",
    fileCache: CoalescingArtifactFileCache? = null,
    sourceHostId: String? = null,
    sourceSessionId: String? = null,
    includeNullHostId: Boolean = false,
): Result<Unit> = runCatching {
    val supportsProxyParams = host.state.value.supportsPersonalAgent
    val effectiveHostId = if (supportsProxyParams) sourceHostId else null
    val effectiveSessionId = if (supportsProxyParams) sourceSessionId else null
    val effectiveIncludeNullHost = supportsProxyParams && includeNullHostId

    val resolvedRuntimeScript = if (runtimeScript.isNotEmpty()) {
        runtimeScript
    } else if (resolveArtifactExportRoute(kind, format) == ArtifactExportRoute.LOCAL_WEBVIEW_PDF) {
        withContext(Dispatchers.IO) {
            runCatching {
                context.assets.open("page-runtime.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
            }.getOrNull().orEmpty()
        }
    } else {
        ""
    }

    val backend = object : ArtifactExportBackend {
        override suspend fun readArtifact(artifactId: String, version: Int): ArtifactContent =
            withContext(Dispatchers.IO) {
                host.client.readArtifact(
                    id = artifactId,
                    version = version,
                    hostId = effectiveHostId,
                    sessionId = effectiveSessionId,
                    includeNullHostId = effectiveIncludeNullHost,
                )
            }

        override suspend fun fetchArtifactFile(artifactId: String, version: Int, path: String): ByteArray =
            withContext(Dispatchers.IO) {
                host.client.artifactFile(
                    id = artifactId,
                    version = version,
                    path = path,
                    hostId = effectiveHostId,
                    sessionId = effectiveSessionId,
                    includeNullHostId = effectiveIncludeNullHost,
                )
            }

        override suspend fun printTypedPdf(artifactId: String, version: Int): ByteArray =
            withContext(Dispatchers.IO) {
                require(effectiveHostId.isNullOrBlank()) { YuyuStrings.t("Export failed") }
                host.client.printArtifactPdf(artifactId, version)
            }

        override suspend fun exportTypedFile(artifactId: String, version: Int, wireFormat: String): ArtifactExportFiles =
            withContext(Dispatchers.IO) {
                host.client.exportArtifact(
                    id = artifactId,
                    version = version,
                    format = wireFormat,
                    hostId = effectiveHostId,
                    sessionId = effectiveSessionId,
                    includeNullHostId = effectiveIncludeNullHost,
                )
            }

        override suspend fun printLocalWebViewPdf(document: LocalPdfPrintDocument) {
            printLocalArtifactWebViewPdf(context, document)
        }

        override suspend fun shareExportedBytes(fileName: String, bytes: ByteArray, title: String, mimeType: String) {
            shareArtifactFileBytes(
                context = context,
                fileName = fileName,
                bytes = bytes,
                title = title,
                mimeType = mimeType,
            )
        }
    }

    executeArtifactExport(
        backend = backend,
        artifactId = artifactId,
        title = title,
        version = version,
        kind = kind,
        format = format,
        hostId = effectiveHostId ?: host.id,
        entryPath = entryPath,
        runtimeScript = resolvedRuntimeScript,
        fileCache = fileCache,
        nothingToExportMessage = YuyuStrings.t("Nothing to export"),
        unsupportedExportMessage = YuyuStrings.t("Export failed"),
    )
}.onFailure { err ->
    if (err is kotlinx.coroutines.CancellationException) throw err
}

/** Writes exported bytes to the shared cache directory and opens Android's native share chooser. */
internal suspend fun shareArtifactFileBytes(
    context: Context,
    fileName: String,
    bytes: ByteArray,
    title: String,
    mimeType: String,
) {
    val outFile = withContext(Dispatchers.IO) {
        writeExportFileSafely(
            dir = File(context.serverCacheDir, "exports"),
            rawName = fileName,
            extension = fileName.substringAfterLast('.', "").ifBlank { "bin" },
            defaultStem = "artifact",
            bytes = bytes,
        )
    }
    val uri = FileProvider.getUriForFile(
        context,
        "${context.packageName}.fileprovider",
        outFile,
    )
    val shareIntent = Intent(Intent.ACTION_SEND).apply {
        type = mimeType
        putExtra(Intent.EXTRA_STREAM, uri)
        putExtra(Intent.EXTRA_SUBJECT, title)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(shareIntent, title).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    withContext(Dispatchers.Main) {
        context.startActivity(chooser)
    }
}

/** Strips common Markdown markers so copied or shared summaries read as clean plain text. */
internal fun stripMarkdownToPlainText(markdown: String): String {
    if (markdown.isBlank()) return ""
    var out = markdown.visibleReplyMarkdown().replace("\r\n", "\n")
    // Fenced code blocks: keep inner content, drop fence markers.
    out = out.replace(Regex("(?m)^```[^\\n]*\\n?"), "")
    // Images ![alt](url) -> alt, links [label](url) -> label.
    out = out.replace(Regex("!\\[([^\\]]*)\\]\\([^)]*\\)"), "$1")
    out = out.replace(Regex("\\[([^\\]]+)\\]\\([^)]*\\)"), "$1")
    // Headings, blockquotes, and horizontal rules.
    out = out.replace(Regex("(?m)^\\s{0,3}#{1,6}\\s+"), "")
    out = out.replace(Regex("(?m)^\\s{0,3}>\\s?"), "")
    out = out.replace(Regex("(?m)^\\s*([-*_]){3,}\\s*$"), "")
    // Inline emphasis, strikethrough, and inline code.
    out = out.replace(Regex("`([^`]+)`"), "$1")
    out = out.replace(Regex("\\*\\*([^*]+)\\*\\*"), "$1")
    out = out.replace(Regex("__([^_]+)__"), "$1")
    out = out.replace(Regex("~~([^~]+)~~"), "$1")
    out = out.replace(Regex("(?<!\\*)\\*([^*\\n]+)\\*(?!\\*)"), "$1")
    out = out.replace(Regex("(?<![A-Za-z0-9_])_([^_\\n]+)_(?![A-Za-z0-9_])"), "$1")
    // Collapse excess blank lines.
    out = out.replace(Regex("\\n{3,}"), "\n\n")
    return out.trim()
}

/**
 * Exports a typed artifact to a cached file without launching a chooser yet, so callers can bundle
 * multiple deliverables into one `Intent.ACTION_SEND_MULTIPLE` share sheet.
 */
internal suspend fun exportArtifactToFile(
    context: Context,
    host: HostModel,
    artifactId: String,
    title: String,
    version: Int,
    kind: ArtifactKind,
    format: ArtifactExportFormat,
    sourceHostId: String? = null,
    sourceSessionId: String? = null,
    includeNullHostId: Boolean = false,
): Result<Pair<File, String>> = runCatching {
    val supportsProxyParams = host.state.value.supportsPersonalAgent
    val effectiveHostId = if (supportsProxyParams) sourceHostId else null
    val effectiveSessionId = if (supportsProxyParams) sourceSessionId else null
    val effectiveIncludeNullHost = supportsProxyParams && includeNullHostId
    val route = resolveArtifactExportRoute(kind, format)
        ?: throw IllegalArgumentException(YuyuStrings.t("Export failed"))
    val (fileName, bytes) = when (route) {
        ArtifactExportRoute.HOST_TYPED_PRINT_PDF -> {
            require(effectiveHostId.isNullOrBlank()) { YuyuStrings.t("Export failed") }
            val pdf = withContext(Dispatchers.IO) { host.client.printArtifactPdf(artifactId, version) }
            sanitizeExportFileName(title, format.extension) to pdf
        }
        ArtifactExportRoute.HOST_TYPED_EXPORT -> {
            val exported = withContext(Dispatchers.IO) {
                host.client.exportArtifact(
                    id = artifactId,
                    version = version,
                    format = format.wireFormat,
                    hostId = effectiveHostId,
                    sessionId = effectiveSessionId,
                    includeNullHostId = effectiveIncludeNullHost,
                )
            }
            val primary = exported.files.firstOrNull {
                it.path.endsWith(".${format.extension}", ignoreCase = true)
            } ?: exported.files.firstOrNull()
                ?: throw IllegalStateException(YuyuStrings.t("Nothing to export"))
            val baseName = primary.path.substringAfterLast('/').substringAfterLast('\\')
            val chosenName = if (baseName.isNotBlank()) {
                sanitizeExportFileName(baseName.substringBeforeLast('.', baseName), format.extension)
            } else {
                sanitizeExportFileName(exported.title.ifBlank { title }, format.extension)
            }
            chosenName to primary.data
        }
        ArtifactExportRoute.LOCAL_WEBVIEW_PDF -> {
            val content = withContext(Dispatchers.IO) {
                host.client.readArtifact(
                    id = artifactId,
                    version = version,
                    hostId = effectiveHostId,
                    sessionId = effectiveSessionId,
                    includeNullHostId = effectiveIncludeNullHost,
                )
            }
            require(resolveArtifactKindFromContent(content, kind) in setOf(ArtifactKind.WEB, ArtifactKind.CANVAS)) {
                YuyuStrings.t("Export failed")
            }
            sanitizeExportFileName(title.ifBlank { content.title }, "html") to content.html.toByteArray(Charsets.UTF_8)
        }
    }
    val outFile = withContext(Dispatchers.IO) {
        writeExportFileSafely(
            dir = File(context.serverCacheDir, "exports"),
            rawName = fileName,
            extension = fileName.substringAfterLast('.', "").ifBlank { "bin" },
            defaultStem = "artifact",
            bytes = bytes,
        )
    }
    val mime = if (route == ArtifactExportRoute.LOCAL_WEBVIEW_PDF) "text/html" else format.mimeType
    outFile to mime
}.onFailure { err ->
    if (err is kotlinx.coroutines.CancellationException) throw err
}

/** Shares one or more local files together via Android's native share chooser. */
internal suspend fun shareMultipleFiles(
    context: Context,
    files: List<Pair<File, String>>,
    title: String,
) {
    if (files.isEmpty()) return
    val uris = ArrayList<Uri>(files.size)
    files.forEach { (file, _) ->
        uris += FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            file,
        )
    }
    val shareIntent = if (uris.size == 1) {
        Intent(Intent.ACTION_SEND).apply {
            type = files.first().second.ifBlank { "*/*" }
            putExtra(Intent.EXTRA_STREAM, uris.first())
            putExtra(Intent.EXTRA_SUBJECT, title)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    } else {
        val distinctMimes = files.mapTo(HashSet()) { it.second.ifBlank { "*/*" } }
        Intent(Intent.ACTION_SEND_MULTIPLE).apply {
            type = if (distinctMimes.size == 1) distinctMimes.first() else "*/*"
            putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            putExtra(Intent.EXTRA_SUBJECT, title)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
    val chooser = Intent.createChooser(shareIntent, title).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    withContext(Dispatchers.Main) {
        context.startActivity(chooser)
    }
}

/** Shares a plain-text summary or Markdown snippet via Android's native system share sheet. */
internal fun shareArtifactPlainText(
    context: Context,
    title: String,
    text: String,
) {
    val cleanText = stripMarkdownToPlainText(text)
    if (cleanText.isEmpty()) return
    val shareIntent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_SUBJECT, title)
        putExtra(Intent.EXTRA_TEXT, cleanText)
    }
    val chooser = Intent.createChooser(shareIntent, title).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(chooser)
}

/** Resolves the sort order for artifacts matching iOS `ArtifactSort`. */
internal enum class ArtifactSortKey {
    RECENTLY_OPENED,
    RECENTLY_UPDATED,
    NAME,
}

internal fun sortArtifactsList(
    items: List<Pair<String, ArtifactSummary>>,
    sortKey: ArtifactSortKey,
    openedTimestamps: Map<String, Long>,
): List<Pair<String, ArtifactSummary>> = when (sortKey) {
    ArtifactSortKey.RECENTLY_OPENED -> items.sortedWith(
        compareByDescending<Pair<String, ArtifactSummary>> { (hostId, art) ->
            openedTimestamps["$hostId/${art.id}"]?.toDouble() ?: art.updatedAt
        }.thenByDescending { (_, art) -> art.updatedAt },
    )
    ArtifactSortKey.RECENTLY_UPDATED -> items.sortedByDescending { (_, art) ->
        art.deletedAt ?: art.updatedAt
    }
    ArtifactSortKey.NAME -> items.sortedBy { (_, art) ->
        art.title.lowercase()
    }
}
