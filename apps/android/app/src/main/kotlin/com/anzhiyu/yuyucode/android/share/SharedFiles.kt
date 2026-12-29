package com.anzhiyu.yuyucode.android.share

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.SharedAttachmentUpload
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.ui.composer.AttachmentPickMode
import com.anzhiyu.yuyucode.android.ui.composer.MAX_ATTACHMENTS_PER_MESSAGE
import com.anzhiyu.yuyucode.android.ui.composer.preparePickedAttachmentBytes
import com.anzhiyu.yuyucode.kit.remote.MAX_UPLOAD_BYTES
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.nio.file.Files
import java.util.UUID

/** What a share's files came to: the copies, and the names of those left out. */
data class SharedCopies(
    val files: List<SharedFile> = emptyList(),
    val tooLarge: List<String> = emptyList(),
    val unreadable: List<String> = emptyList(),
    val skippedOverLimit: Int = 0,
)

/** Metadata and stream provider for a single incoming shared item. */
internal data class SharedFileSource(
    val displayName: String?,
    val reportedSize: Long?,
    val mimeType: String?,
    val openStream: () -> InputStream?,
)

private const val FOLDER = "shared-in"
private const val PERSISTENT_FOLDER = "pending-share-files"

internal fun sharedCopyRoot(context: Context): File = File(context.cacheDir, FOLDER)

/** An unclaimed incoming copy can be removed after a day. */
private const val STALE_AFTER_MS = 24L * 60 * 60 * 1000

/**
 * Copies what was shared into the cache, one folder each so two files of one name keep it. The
 * grant to read a shared address ends with the share screen, so this runs while it is open. What is
 * not another app's file is never opened and counts as unreadable.
 * Stops copying once [maxFiles] copies have been created so excess files never hit disk cache.
 */
internal fun copySharedFiles(
    context: Context,
    uris: List<Uri>,
    maxFiles: Int = MAX_ATTACHMENTS_PER_MESSAGE,
    protectedPaths: () -> Set<String>?,
): SharedCopies {
    val root = sharedCopyRoot(context)
    val resolver = context.contentResolver
    val ownProviders = ownProviderNames(context)
    val sources = uris.map { uri ->
        source@{
            var name = uri.lastPathSegment?.substringAfterLast('/')
            if (!acceptsShareFrom(shareSourceOf(uri, ownProviders))) {
                return@source SharedFileSource(name, null, null) { null }
            }
            var size: Long? = null
            runCatching {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
                    ?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            val nameAt = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (nameAt >= 0) cursor.getString(nameAt)?.takeIf { it.isNotBlank() }?.let { name = it }
                            val sizeAt = cursor.getColumnIndex(OpenableColumns.SIZE)
                            if (sizeAt >= 0 && !cursor.isNull(sizeAt)) size = cursor.getLong(sizeAt)
                        }
                    }
            }
            SharedFileSource(
                displayName = name,
                reportedSize = size,
                mimeType = resolver.getType(uri),
                openStream = { resolver.openInputStream(uri) },
            )
        }
    }
    return copySharedSources(root, sources, maxFiles, protectedPaths)
}

/**
 * Core copy loop enforcing [maxFiles] before opening or copying excess shared items.
 */
internal fun copySharedSources(
    root: File,
    sources: List<() -> SharedFileSource>,
    maxFiles: Int = MAX_ATTACHMENTS_PER_MESSAGE,
    protectedPaths: () -> Set<String>? = { null },
): SharedCopies {
    removeStaleCopies(root, protectedPaths)
    val limit = maxFiles.coerceAtLeast(0)
    val files = mutableListOf<SharedFile>()
    val tooLarge = mutableListOf<String>()
    val unreadable = mutableListOf<String>()
    var skippedOverLimit = 0
    for (index in sources.indices) {
        if (files.size >= limit) {
            skippedOverLimit = sources.size - index
            break
        }
        val source = try {
            sources[index]()
        } catch (_: Exception) {
            unreadable += "File"
            continue
        }
        val safeName = fileName(source.displayName)
        if ((source.reportedSize ?: 0L) > MAX_UPLOAD_BYTES) {
            tooLarge += safeName
            continue
        }
        val place = File(root, UUID.randomUUID().toString())
        val copy = File(place, safeName)
        try {
            place.mkdirs()
            val input = source.openStream() ?: throw FileNotFoundException(safeName)
            val copied = input.use { copyAtMost(it, copy, MAX_UPLOAD_BYTES) }
            when {
                copied == null -> {
                    place.deleteRecursively()
                    tooLarge += safeName
                }
                copied == 0L -> {
                    place.deleteRecursively()
                    unreadable += safeName
                }
                else -> files += SharedFile(path = copy.path, name = safeName, mimeType = source.mimeType)
            }
        } catch (_: Exception) {
            place.deleteRecursively()
            unreadable += safeName
        }
    }
    return SharedCopies(files, tooLarge, unreadable, skippedOverLimit)
}

/**
 * Copies a cached share file into a persistent directory so offline pending shares survive cache
 * eviction, while keeping the original cache copy intact so ShareActivity retries or target
 * switches never lose attachments.
 */
internal fun promoteShareFileToPersistentDir(
    sharedFile: SharedFile,
    cacheRoot: File,
    persistentRoot: File,
): SharedFile {
    val src = File(sharedFile.path)
    val persistentCanonical = persistentRoot.canonicalPath + File.separator
    if (src.canonicalPath.startsWith(persistentCanonical)) return sharedFile
    val cacheCanonical = cacheRoot.canonicalPath + File.separator
    if (!src.canonicalPath.startsWith(cacheCanonical) || !src.isFile) return sharedFile
    val targetDir = File(persistentRoot, UUID.randomUUID().toString()).apply { mkdirs() }
    val target = File(targetDir, src.name)
    return try {
        src.copyTo(target, overwrite = true)
        sharedFile.copy(path = target.path)
    } catch (_: Exception) {
        targetDir.deleteRecursively()
        sharedFile
    }
}

/**
 * Copies a cached share copy into [filesRoot], the folder of the server it waits for, so offline pending
 * shares survive cache eviction.
 */
internal fun SharedFile.promoteToPersistentShareCopy(context: Context, filesRoot: File): SharedFile =
    promoteShareFileToPersistentDir(
        sharedFile = this,
        cacheRoot = sharedCopyRoot(context),
        persistentRoot = File(filesRoot, PERSISTENT_FOLDER),
    )

private fun isAllowedShareCopy(context: Context, filesRoot: File, target: File): Boolean {
    val canonical = runCatching { target.canonicalPath }.getOrNull() ?: return false
    val cacheRoot = sharedCopyRoot(context).canonicalPath + File.separator
    val persistentRoot = File(filesRoot, PERSISTENT_FOLDER).canonicalPath + File.separator
    return canonical.startsWith(cacheRoot) || canonical.startsWith(persistentRoot)
}

/**
 * Reads a shared copy, telling its format and shrinking a large picture, into the bytes, MIME type and
 * name to upload. [filesRoot] is the folder of the server the share waits for. A copy that is still in
 * the cache belongs to no server, so any does.
 */
internal fun SharedFile.readPrepared(
    context: Context,
    filesRoot: File = context.filesDir,
): Triple<ByteArray, String, String> {
    val file = File(path)
    require(isAllowedShareCopy(context, filesRoot, file)) { "Not a shared copy" }
    return prepareCopy(file)
}

internal fun SharedFile.readPreparedIn(root: File): Triple<ByteArray, String, String> {
    val file = File(path)
    val rootPath = root.canonicalPath + File.separator
    require(file.canonicalPath.startsWith(rootPath)) { "Not a shared copy" }
    return prepareCopy(file)
}

private fun SharedFile.prepareCopy(file: File): Triple<ByteArray, String, String> {
    val bytes = file.readBytes()
    return preparePickedAttachmentBytes(
        bytes = bytes,
        reportedMime = mimeType,
        fileName = name,
        mode = AttachmentPickMode.FILE,
    )
}

/** 读取已复制的分享文件字节与 MIME 类型（大图自动缩放压缩）。 */
internal fun SharedFile.read(context: Context): Pair<ByteArray, String> {
    val (bytes, resolvedMime, _) = readPrepared(context)
    return bytes to resolvedMime
}

/** Removes a copy with its folder, once it is uploaded or no longer wanted. See [readPrepared] for [filesRoot]. */
internal fun SharedFile.discard(context: Context, filesRoot: File = context.filesDir) {
    val folder = File(path).parentFile ?: return
    if (isAllowedShareCopy(context, filesRoot, folder)) folder.deleteRecursively()
}

internal fun SharedFile.discardIn(root: File) {
    val folder = File(path).parentFile ?: return
    val rootPath = root.canonicalPath + File.separator
    if (folder.canonicalPath.startsWith(rootPath)) folder.deleteRecursively()
}

/** Builds an upload that only reads the copy; the caller discards it after upload succeeds. */
internal fun SharedFile.toAttachmentUpload(context: Context): SharedAttachmentUpload =
    toAttachmentUploadIn(sharedCopyRoot(context))

internal fun SharedFile.toAttachmentUploadIn(
    root: File,
    ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
): SharedAttachmentUpload = SharedAttachmentUpload(
    load = {
        if (ioDispatcher == Dispatchers.Unconfined) {
            readPreparedIn(root)
        } else {
            withContext(ioDispatcher) { readPreparedIn(root) }
        }
    },
    discard = { discardIn(root) },
)

/** A name the copy can take: no folders in it, and "." and ".." name folders. */
private fun fileName(raw: String?): String {
    val safe = raw.orEmpty().replace('/', '-').replace(':', '-')
    return if (safe.trim('.').isBlank()) "File" else safe
}

/** Copies up to [limit] bytes, returning how many, or null once the stream runs past it. */
private fun copyAtMost(input: InputStream, target: File, limit: Int): Long? {
    var total = 0L
    target.outputStream().use { out ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            total += read
            if (total > limit) return null
            out.write(buffer, 0, read)
        }
    }
    return total
}

private fun removeStaleCopies(root: File, protectedPaths: () -> Set<String>?) {
    if (Files.isSymbolicLink(root.toPath())) return
    val now = System.currentTimeMillis()
    val stale = root.listFiles()?.filter { now - it.lastModified() > STALE_AFTER_MS } ?: return
    if (stale.isEmpty()) return

    // Each incoming file owns one flat directory. Read the draft indexes only if needed.
    val held = runCatching {
        protectedPaths()?.mapTo(HashSet()) { File(it).canonicalFile.parentFile }
    }.getOrNull() ?: return
    for (folder in stale) {
        if (Files.isSymbolicLink(folder.toPath())) continue
        val directory = runCatching { folder.canonicalFile }.getOrNull() ?: continue
        if (directory in held) continue
        val files = folder.listFiles() ?: continue
        if (files.any { !it.isFile || Files.isSymbolicLink(it.toPath()) }) continue
        files.forEach { it.delete() }
        folder.delete()
    }
}
