package com.anzhiyu.yuyucode.kit.model

/** Only an actual attachment can open a session copy or a computer path outside the project. */
sealed interface SentFile {
    data class Saved(val hash: String) : SentFile
    data class Host(val path: String) : SentFile
    data class Folder(val path: String) : SentFile
    data class Local(val target: String) : SentFile
}

fun Attachment.sentFile(roots: List<String>): SentFile? {
    blob?.trim()?.takeIf { it.isNotEmpty() }?.let { return SentFile.Saved(it) }
    val target = uri?.trim() ?: return null
    val path = safeAttachmentPath(target) ?: return null
    val normalized = path.replace('\\', '/')
    val explicit = normalized.startsWith('/') || normalized.startsWith("~/") || LocalFileLink.hasDrive(path)
    if (type == "folder" || normalized.endsWith('/')) {
        if (explicit) {
            val folder = if (normalized == "/" || normalized.matches(Regex("[A-Za-z]:/"))) path else path.trimEnd('/', '\\')
            return SentFile.Folder(folder)
        }
        val root = roots.firstOrNull { it.isNotBlank() } ?: return null
        val parts = normalized.split('/').filter { it.isNotEmpty() && it != "." }
        return SentFile.Folder(if (parts.isEmpty()) root else root.trimEnd('/', '\\') + "/" + parts.joinToString("/"))
    }
    val classified = LocalFileLink.classifyFilePath(target, roots) ?: return null
    val action = classified.action
    if (action is LocalFileLink.Action.Unreadable) {
        return if (explicit && action.reason == LocalFileLink.UnreadableReason.OUTSIDE_PROJECT) SentFile.Host(path) else null
    }
    if (roots.none { it.isNotBlank() } && explicit) return SentFile.Host(path)
    return SentFile.Local(target)
}

/** Keep the original target for other surfaces which only support local file links. */
fun Attachment.sentFileTarget(): String? {
    if (!blob.isNullOrBlank() || type == "folder") return null
    val target = uri?.trim() ?: return null
    val path = safeAttachmentPath(target) ?: return null
    return target.takeUnless { path.endsWith('/') || path.endsWith('\\') }
}

private fun safeAttachmentPath(target: String): String? {
    if (!LocalFileLink.isLocalTarget(target) || LocalFileLink.containsGlob(target)) return null
    val path = if (LocalFileLink.isFileUri(target)) {
        LocalFileLink.parseFileUriPath(target) ?: return null
    } else {
        LocalFileLink.percentDecode(target) ?: target
    }
    val normalized = path.replace('\\', '/')
    if (normalized.isBlank() || normalized.startsWith("//") || !LocalFileLink.isLocalTarget(path) ||
        normalized.any { it.isISOControl() } || LocalFileLink.containsGlob(normalized) ||
        normalized.split('/').any { it == ".." }
    ) return null
    return path
}

private val concreteMime = Regex("[a-z0-9!#\$&^_.+-]+/[a-z0-9!#\$&^_.+-]+")

/** The host can omit the MIME type from file.read. An unknown type cannot select a viewer. */
fun sentFileMimeType(
    attachmentType: String?,
    fileName: String,
    fromExtension: (String) -> String?,
): String? {
    fun concrete(value: String?) = value?.substringBefore(';')?.trim()?.lowercase()?.takeIf {
        it != "application/octet-stream" && it != "binary/octet-stream" && concreteMime.matches(it)
    }
    return concrete(attachmentType) ?: fileName.substringAfterLast('.', "")
        .takeIf { it.isNotBlank() }?.let { concrete(fromExtension(it.lowercase())) }
}
