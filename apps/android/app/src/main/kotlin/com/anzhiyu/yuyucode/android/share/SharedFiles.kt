package com.anzhiyu.yuyucode.android.share

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.ui.composer.AttachmentPickMode
import com.anzhiyu.yuyucode.android.ui.composer.preparePickedAttachmentBytes
import com.anzhiyu.yuyucode.kit.remote.MAX_UPLOAD_BYTES
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.util.UUID

/** What a share's files came to: the copies, and the names of those left out. */
data class SharedCopies(
    val files: List<SharedFile> = emptyList(),
    val tooLarge: List<String> = emptyList(),
    val unreadable: List<String> = emptyList(),
)

private const val FOLDER = "shared-in"
private const val PERSISTENT_FOLDER = "pending-share-files"

/** A copy this old was never sent, as when New session was closed without sending. */
private const val STALE_AFTER_MS = 24L * 60 * 60 * 1000

/**
 * Copies what was shared into the cache, one folder each so two files of one name keep it. The
 * grant to read a shared address ends with the share screen, so this runs while it is open. What is
 * not another app's file is never opened and counts as unreadable.
 */
internal fun copySharedFiles(context: Context, uris: List<Uri>): SharedCopies {
    val root = File(context.cacheDir, FOLDER)
    removeStaleCopies(root)
    val resolver = context.contentResolver
    val ownProviders = ownProviderNames(context)
    val files = mutableListOf<SharedFile>()
    val tooLarge = mutableListOf<String>()
    val unreadable = mutableListOf<String>()
    for (uri in uris) {
        var name = uri.lastPathSegment?.substringAfterLast('/')
        if (!acceptsShareFrom(shareSourceOf(uri, ownProviders))) {
            unreadable += fileName(name)
            continue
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
        val safeName = fileName(name)
        if ((size ?: 0L) > MAX_UPLOAD_BYTES) {
            tooLarge += safeName
            continue
        }
        val place = File(root, UUID.randomUUID().toString())
        val copy = File(place, safeName)
        try {
            place.mkdirs()
            val input = resolver.openInputStream(uri) ?: throw FileNotFoundException(uri.toString())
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
                else -> files += SharedFile(path = copy.path, name = safeName, mimeType = resolver.getType(uri))
            }
        } catch (_: Exception) {
            place.deleteRecursively()
            unreadable += safeName
        }
    }
    return SharedCopies(files, tooLarge, unreadable)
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
        cacheRoot = File(context.cacheDir, FOLDER),
        persistentRoot = File(filesRoot, PERSISTENT_FOLDER),
    )

private fun isAllowedShareCopy(context: Context, filesRoot: File, target: File): Boolean {
    val canonical = runCatching { target.canonicalPath }.getOrNull() ?: return false
    val cacheRoot = File(context.cacheDir, FOLDER).canonicalPath + File.separator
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

private fun removeStaleCopies(root: File) {
    val now = System.currentTimeMillis()
    root.listFiles()?.forEach { folder ->
        if (now - folder.lastModified() > STALE_AFTER_MS) folder.deleteRecursively()
    }
}
