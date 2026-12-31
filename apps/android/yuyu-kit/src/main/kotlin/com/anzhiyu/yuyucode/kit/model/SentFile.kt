package com.anzhiyu.yuyucode.kit.model

/** Keep raw filenames intact for the session router. A saved blob takes precedence over a live path. */
fun Attachment.sentFileTarget(): String? {
    if (!blob.isNullOrBlank() || type == "folder") return null
    val target = uri?.trim() ?: return null
    if (!LocalFileLink.isLocalTarget(target) || LocalFileLink.containsGlob(target)) return null
    val path = if (LocalFileLink.isFileUri(target)) {
        LocalFileLink.parseFileUriPath(target) ?: return null
    } else {
        LocalFileLink.percentDecode(target) ?: target
    }
    val normalized = path.replace('\\', '/')
    if (normalized.isBlank() || normalized.startsWith("//") || normalized.endsWith('/') ||
        normalized.any { it.isISOControl() } || LocalFileLink.containsGlob(normalized) ||
        normalized.split('/').any { it == ".." }
    ) return null
    return target
}
