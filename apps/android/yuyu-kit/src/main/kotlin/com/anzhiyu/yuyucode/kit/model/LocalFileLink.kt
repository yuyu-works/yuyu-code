package com.anzhiyu.yuyucode.kit.model

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.util.Locale

/**
 * Platform-independent parser and classifier for local file-path links inside agent replies and
 * Markdown previews, aligned with desktop (`local-links.ts`) and iOS (`LocalFileLink.swift`).
 *
 * Classifies `file:` URIs, POSIX/Windows absolute paths, and relative paths into project files,
 * media/audio targets, or unreadable paths with explicit security-boundary reasons, while leaving
 * external web/mailto URLs and in-page fragments untouched.
 */
object LocalFileLink {
    enum class UnreadableReason {
        OUTSIDE_PROJECT,
        TRAVERSAL,
        INVALID,
    }

    sealed class Action {
        /** Image or video target opened in the in-app media viewer via `media.read`. */
        data class Media(val path: String, val kind: MediaKind) : Action()

        /** Audio target referenced by path via `media.read`. */
        data class Audio(val path: String) : Action()

        /** Safe project-relative file opened in `FileViewerScreen` via `files.read`. */
        data class ProjectFile(val relativePath: String, val line: Int? = null) : Action()

        /** Local target that cannot be opened directly as a project file. */
        data class Unreadable(val path: String, val reason: UnreadableReason) : Action()
    }

    private data class ParsedFileUri(
        val path: String,
        val fragment: String?,
        val mediaRawPath: String,
    )

    private sealed class SegmentNormalization {
        data class Ok(val normalized: String) : SegmentNormalization()
        data object Traversal : SegmentNormalization()
        data object Empty : SegmentNormalization()
    }

    private val SCHEME_REGEX = Regex("""^[a-zA-Z][a-zA-Z\d+.-]*:""")
    private val DRIVE_REGEX = Regex("""^[a-zA-Z]:[\\/]""")
    private val LINE_SUFFIX_REGEX =
        Regex("""^(.*?)(?::(\d+)(?:(?::\d+)|(?:[-–]\d+))?|#L(\d+)(?:-L?\d+)?)$""")
    private val FRAGMENT_LINE_REGEX = Regex("""^L(\d+)(?:-L?\d+)?$""")

    /**
     * Returns true when [raw] represents a local file link (`file:` URI, Windows drive path, or
     * schemeless path) rather than an external URL, mailto link, fragment, or protocol-relative URL.
     */
    fun isLocalTarget(raw: String): Boolean {
        val value = raw.trim()
        if (value.isEmpty() || value.startsWith("#") || value.startsWith("//")) return false
        if (isFileUri(value)) return true
        if (hasDrive(value)) return true
        return !hasScheme(value)
    }

    /**
     * Returns true when [raw] is an external link safe to confirm and hand to the system handler
     * (`http://`, `https://`, or `mailto:`).
     */
    fun isExternalLink(raw: String): Boolean {
        val value = raw.trim()
        if (value.isEmpty() || value.any { it == '\n' || it == '\r' || it == '\u0000' }) return false
        val lower = value.lowercase(Locale.ROOT)
        return (lower.startsWith("http://") && value.length > 7) ||
            (lower.startsWith("https://") && value.length > 8) ||
            (lower.startsWith("mailto:") && value.length > 7)
    }

    /**
     * Classifies a local link target for in-app routing. Returns `null` when [rawTarget] is not a
     * local link (for example `https://...`, `mailto:...`, `#anchor`, or `//cdn...`).
     */
    fun classify(
        rawTarget: String,
        projectPath: String?,
        relativeToFile: String? = null,
    ): Action? {
        val trimmed = rawTarget.trim()
        if (!isLocalTarget(trimmed)) return null
        if (containsInvalidControlChars(trimmed) || containsGlob(trimmed)) {
            return Action.Unreadable(path = trimmed, reason = UnreadableReason.INVALID)
        }

        val decodedPath: String
        val fragment: String?
        val mediaRawPath: String
        if (isFileUri(trimmed)) {
            val parsed = parseFileUri(trimmed)
                ?: return Action.Unreadable(path = trimmed, reason = UnreadableReason.INVALID)
            decodedPath = parsed.path
            fragment = parsed.fragment
            mediaRawPath = parsed.mediaRawPath
        } else {
            val hashIdx = trimmed.indexOf('#')
            val rawWithoutFragment: String
            val rawFragment: String?
            if (hashIdx >= 0) {
                rawWithoutFragment = trimmed.substring(0, hashIdx)
                rawFragment = trimmed.substring(hashIdx + 1)
            } else {
                rawWithoutFragment = trimmed
                rawFragment = null
            }
            val decoded = percentDecode(rawWithoutFragment) ?: rawWithoutFragment
            if (isUncPath(decoded)) {
                return Action.Unreadable(path = decoded, reason = UnreadableReason.INVALID)
            }
            decodedPath = decoded
            fragment = rawFragment?.let { percentDecode(it) ?: it }
            mediaRawPath = decoded
        }

        val fragmentLine = fragment?.let(::parseFragmentLine)
        val (cleanPath, suffixLine) = splitLineSuffix(decodedPath)
        val line = fragmentLine ?: suffixLine
        if (cleanPath.isEmpty() || containsInvalidControlChars(cleanPath) || containsGlob(cleanPath)) {
            return Action.Unreadable(path = cleanPath.ifEmpty { trimmed }, reason = UnreadableReason.INVALID)
        }

        // Media files route to `media.read`, which supports both project files and out-of-project
        // files explicitly named by the active session's thread.
        val mediaKind = FilePath.mediaKind(cleanPath)
            ?: if (FilePath.isDocument(cleanPath)) MediaKind.DOCUMENT else null
        if (mediaKind != null) {
            val mediaPath = if (
                relativeToFile != null &&
                !projectPath.isNullOrBlank() &&
                !isAbsolute(cleanPath) &&
                !isHomeRelative(cleanPath)
            ) {
                resolveRelativeMedia(cleanPath, relativeToFile = relativeToFile, projectPath = projectPath)
                    ?: cleanPath
            } else if (isFileUri(mediaRawPath)) {
                mediaRawPath
            } else {
                cleanPath
            }
            when (mediaKind) {
                MediaKind.IMAGE, MediaKind.VIDEO, MediaKind.DOCUMENT -> return Action.Media(path = mediaPath, kind = mediaKind)
                MediaKind.AUDIO -> return Action.Audio(path = mediaPath)
                MediaKind.OTHER -> Unit
            }
        }

        // Non-media files open in `FileViewerScreen` via `files.read`, which strictly requires a
        // normalized project-relative path inside `projectPath`.
        if (projectPath.isNullOrBlank()) {
            return Action.Unreadable(path = cleanPath, reason = UnreadableReason.OUTSIDE_PROJECT)
        }
        return resolveProjectFile(
            cleanPath = cleanPath,
            line = line,
            projectPath = projectPath,
            relativeToFile = relativeToFile,
        )
    }

    /**
     * Resolves a local path written inside a previewed Markdown file ([relativeToFile], relative to
     * [projectPath]) into a normalized project-relative path with `/`, or returns `null` when it
     * escapes the project root, uses a non-local scheme, or is invalid.
     */
    fun resolveRelativeMedia(
        written: String,
        relativeToFile: String,
        projectPath: String,
    ): String? = resolveInsideProject(
        raw = written,
        projectPath = projectPath,
        relativeToFile = relativeToFile,
    )

    /**
     * Resolves a local path into a normalized project-relative path with `/`, or returns `null`
     * when it points outside [projectPath] or traverses above the project root.
     */
    fun resolveProjectRelativePath(
        raw: String,
        projectPath: String?,
        relativeToFile: String? = null,
    ): String? {
        if (projectPath.isNullOrBlank()) return null
        return resolveInsideProject(
            raw = raw,
            projectPath = projectPath,
            relativeToFile = relativeToFile,
        )
    }

    /**
     * Strips `:line`, `:line:col`, `:line-end`, or `#Lline(-Lend)` suffixes from a local file path.
     */
    fun splitLineSuffix(path: String): Pair<String, Int?> {
        val match = LINE_SUFFIX_REGEX.matchEntire(path) ?: return path to null
        val head = match.groupValues[1]
        if (head.isEmpty()) return path to null
        val lineText = match.groupValues[2].ifEmpty { match.groupValues[3] }
        val line = lineText.toIntOrNull()?.takeIf { it > 0 }
        return head to line
    }

    /**
     * Extracts a human-readable file path from a `file:` URI or percent-encoded local path.
     */
    fun displayPath(raw: String): String {
        val trimmed = raw.trim()
        if (isFileUri(trimmed)) {
            parseFileUri(trimmed)?.let { return it.path }
        }
        return percentDecode(trimmed) ?: trimmed
    }

    fun isFileUri(text: String): Boolean =
        text.length >= 5 && text.regionMatches(0, "file:", 0, 5, ignoreCase = true)

    internal fun hasScheme(text: String): Boolean = SCHEME_REGEX.containsMatchIn(text)

    internal fun hasDrive(text: String): Boolean = DRIVE_REGEX.containsMatchIn(text)

    internal fun containsGlob(text: String): Boolean = '*' in text || '?' in text

    internal fun parseFileUriPath(raw: String): String? = parseFileUri(raw)?.path

    /**
     * RFC 3986 percent-decoding into UTF-8 without converting `+` to space. Returns `null` when
     * [input] contains malformed `%` escape sequences or invalid UTF-8 byte sequences.
     */
    fun percentDecode(input: String): String? {
        if ('%' !in input) return input
        val out = StringBuilder(input.length)
        val bytes = ByteArray(input.length)
        var i = 0
        while (i < input.length) {
            val ch = input[i]
            if (ch != '%') {
                out.append(ch)
                i += 1
                continue
            }
            var byteCount = 0
            while (i < input.length && input[i] == '%') {
                if (i + 2 >= input.length) return null
                val hi = hexDigit(input[i + 1])
                val lo = hexDigit(input[i + 2])
                if (hi < 0 || lo < 0) return null
                bytes[byteCount++] = ((hi shl 4) or lo).toByte()
                i += 3
            }
            val decoded = decodeUtf8Strict(bytes, byteCount) ?: return null
            out.append(decoded)
        }
        return out.toString()
    }

    /**
     * Percent-encodes spaces and non-ASCII characters inside a `file:` URI while leaving URI
     * delimiters and existing percent escapes intact.
     */
    internal fun encodeFileUri(text: String): String? {
        if (!isFileUri(text)) return null
        val out = StringBuilder(text.length + 16)
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            val charCount = Character.charCount(cp)
            if (cp < 0x80 && isAllowedInFileUri(cp.toChar())) {
                out.append(cp.toChar())
            } else {
                val utf8 = text.substring(i, i + charCount).toByteArray(StandardCharsets.UTF_8)
                for (b in utf8) {
                    val unsigned = b.toInt() and 0xFF
                    out.append('%')
                    out.append(HEX_CHARS[unsigned ushr 4])
                    out.append(HEX_CHARS[unsigned and 0x0F])
                }
            }
            i += charCount
        }
        return out.toString()
    }

    /**
     * Percent-encodes path segments (preserving `/` and `:`) for fallback `media.read` matching.
     */
    internal fun encodePathForMediaFallback(path: String): String {
        val out = StringBuilder(path.length + 16)
        var i = 0
        while (i < path.length) {
            val cp = path.codePointAt(i)
            val charCount = Character.charCount(cp)
            if (cp < 0x80 && isAllowedInUrlPath(cp.toChar())) {
                out.append(cp.toChar())
            } else {
                val utf8 = path.substring(i, i + charCount).toByteArray(StandardCharsets.UTF_8)
                for (b in utf8) {
                    val unsigned = b.toInt() and 0xFF
                    out.append('%')
                    out.append(HEX_CHARS[unsigned ushr 4])
                    out.append(HEX_CHARS[unsigned and 0x0F])
                }
            }
            i += charCount
        }
        return out.toString()
    }

    private fun resolveInsideProject(
        raw: String,
        projectPath: String,
        relativeToFile: String?,
    ): String? {
        val trimmed = raw.trim()
        if (!isLocalTarget(trimmed) || containsInvalidControlChars(trimmed) || containsGlob(trimmed)) {
            return null
        }
        var value = if (isFileUri(trimmed)) {
            parseFileUri(trimmed)?.path ?: return null
        } else {
            val hashIdx = trimmed.indexOf('#')
            val withoutFragment = if (hashIdx >= 0) trimmed.substring(0, hashIdx) else trimmed
            percentDecode(withoutFragment) ?: withoutFragment
        }
        value = splitLineSuffix(value).first
        value = stripLeadingSlashBeforeDrive(value)
        if (value.isEmpty() || isHomeRelative(value) || isUncPath(value) || value.endsWith("/") || value.endsWith("\\")) {
            return null
        }
        val segments = if (isAbsolute(value)) {
            val inside = insideRoot(value, projectPath) ?: return null
            inside.split('/', '\\')
        } else {
            val baseSegments = baseFolderSegments(relativeToFile)
            baseSegments + value.split('/', '\\')
        }
        return when (val normalized = normalizeSegments(segments)) {
            is SegmentNormalization.Ok -> normalized.normalized
            SegmentNormalization.Traversal, SegmentNormalization.Empty -> null
        }
    }

    private fun resolveProjectFile(
        cleanPath: String,
        line: Int?,
        projectPath: String,
        relativeToFile: String?,
    ): Action {
        val value = stripLeadingSlashBeforeDrive(cleanPath)
        if (isHomeRelative(value)) {
            return Action.Unreadable(path = value, reason = UnreadableReason.OUTSIDE_PROJECT)
        }
        if (isUncPath(value) || value.endsWith("/") || value.endsWith("\\")) {
            return Action.Unreadable(path = value, reason = UnreadableReason.INVALID)
        }

        if (isAbsolute(value)) {
            val inside = insideRoot(value, projectPath)
                ?: return Action.Unreadable(path = value, reason = UnreadableReason.OUTSIDE_PROJECT)
            return when (val normalized = normalizeSegments(inside.split('/', '\\'))) {
                is SegmentNormalization.Ok -> Action.ProjectFile(relativePath = normalized.normalized, line = line)
                SegmentNormalization.Traversal -> Action.Unreadable(path = value, reason = UnreadableReason.TRAVERSAL)
                SegmentNormalization.Empty -> Action.Unreadable(path = value, reason = UnreadableReason.INVALID)
            }
        }

        val baseSegments = baseFolderSegments(relativeToFile)
        val rawSegments = value.split('/', '\\')
        return when (val normalized = normalizeSegments(baseSegments + rawSegments)) {
            is SegmentNormalization.Ok -> Action.ProjectFile(relativePath = normalized.normalized, line = line)
            SegmentNormalization.Traversal -> Action.Unreadable(path = value, reason = UnreadableReason.TRAVERSAL)
            SegmentNormalization.Empty -> Action.Unreadable(path = value, reason = UnreadableReason.INVALID)
        }
    }

    private fun parseFileUri(raw: String): ParsedFileUri? {
        if (!isFileUri(raw)) return null
        val hashIdx = raw.indexOf('#')
        val rawWithoutFragment = if (hashIdx >= 0) raw.substring(0, hashIdx) else raw
        val rawFragment = if (hashIdx >= 0) raw.substring(hashIdx + 1) else null

        val afterScheme = rawWithoutFragment.substring(5)
        val queryIdx = afterScheme.indexOf('?')
        val authorityAndPath = if (queryIdx >= 0) afterScheme.substring(0, queryIdx) else afterScheme

        val rawPath = when {
            authorityAndPath.startsWith("//") -> {
                val afterSlashes = authorityAndPath.substring(2)
                val slashIdx = afterSlashes.indexOf('/')
                if (slashIdx < 0) return null
                val rawHost = afterSlashes.substring(0, slashIdx)
                val host = percentDecode(rawHost) ?: return null
                if (host.isNotEmpty() && !host.equals("localhost", ignoreCase = true)) {
                    return null
                }
                afterSlashes.substring(slashIdx)
            }
            authorityAndPath.startsWith("/") -> authorityAndPath
            else -> return null
        }

        var decodedPath = percentDecode(rawPath) ?: return null
        if (decodedPath.isEmpty()) return null
        decodedPath = stripLeadingSlashBeforeDrive(decodedPath)
        if (isUncPath(decodedPath)) return null

        val decodedFragment = rawFragment?.let { percentDecode(it) ?: it }
        return ParsedFileUri(
            path = decodedPath,
            fragment = decodedFragment,
            mediaRawPath = rawWithoutFragment,
        )
    }

    private fun parseFragmentLine(fragment: String): Int? {
        val match = FRAGMENT_LINE_REGEX.matchEntire(fragment) ?: return null
        return match.groupValues[1].toIntOrNull()?.takeIf { it > 0 }
    }

    private fun baseFolderSegments(relativeToFile: String?): List<String> {
        if (relativeToFile.isNullOrBlank()) return emptyList()
        val baseFolder = FilePath.folder(relativeToFile.replace('\\', '/'))
        return if (baseFolder.isEmpty()) emptyList() else baseFolder.split('/')
    }

    private fun isAbsolute(path: String): Boolean =
        path.startsWith("/") || path.startsWith("\\") || hasDrive(path)

    private fun isHomeRelative(path: String): Boolean =
        path == "~" || path.startsWith("~/") || path.startsWith("~\\")

    private fun isUncPath(path: String): Boolean =
        path.startsWith("\\\\") || path.startsWith("//")

    private fun stripLeadingSlashBeforeDrive(path: String): String =
        if (path.length >= 4 && path[0] == '/' && hasDrive(path.substring(1))) {
            path.substring(1)
        } else {
            path
        }

    private fun insideRoot(path: String, projectPath: String): String? {
        val isWindowsRoot = hasDrive(projectPath) || projectPath.startsWith("\\\\")
        var root = projectPath
        while (root.length > 1 && (root.endsWith('/') || root.endsWith('\\'))) {
            if (isWindowsRoot && root.length == 3 && root[1] == ':') break
            root = root.dropLast(1)
        }
        if (!isWindowsRoot) {
            if (root == "/") {
                return if (path.startsWith("/") && path.length > 1) path.substring(1) else null
            }
            val slashPrefix = "$root/"
            val backslashPrefix = "$root\\"
            return when {
                path.startsWith(slashPrefix) && path.length > slashPrefix.length ->
                    path.substring(slashPrefix.length)
                path.startsWith(backslashPrefix) && path.length > backslashPrefix.length ->
                    path.substring(backslashPrefix.length)
                else -> null
            }
        }
        val normalizedRoot = root.replace('\\', '/').trimEnd('/')
        val prefix = "$normalizedRoot/"
        val slashed = path.replace('\\', '/')
        if (slashed.length <= prefix.length) return null
        if (!slashed.regionMatches(0, prefix, 0, prefix.length, ignoreCase = true)) return null
        return slashed.substring(prefix.length)
    }

    private fun normalizeSegments(segments: List<String>): SegmentNormalization {
        val resolved = ArrayList<String>(segments.size)
        for (segment in segments) {
            if (segment.isEmpty() || segment == ".") continue
            if (segment == "..") {
                if (resolved.isEmpty()) return SegmentNormalization.Traversal
                resolved.removeAt(resolved.lastIndex)
            } else {
                resolved.add(segment)
            }
        }
        return if (resolved.isEmpty()) {
            SegmentNormalization.Empty
        } else {
            SegmentNormalization.Ok(resolved.joinToString("/"))
        }
    }

    private fun containsInvalidControlChars(value: String): Boolean =
        value.any { it == '\n' || it == '\r' || it == '\u0000' }

    private fun hexDigit(c: Char): Int = when (c) {
        in '0'..'9' -> c - '0'
        in 'a'..'f' -> c - 'a' + 10
        in 'A'..'F' -> c - 'A' + 10
        else -> -1
    }

    private fun decodeUtf8Strict(bytes: ByteArray, length: Int): String? {
        val decoder = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        return try {
            decoder.decode(ByteBuffer.wrap(bytes, 0, length)).toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private fun isAllowedInFileUri(ch: Char): Boolean =
        ch in 'A'..'Z' ||
            ch in 'a'..'z' ||
            ch in '0'..'9' ||
            ch in "-._~:/?#[]@!$&'()*+,;=%"

    private fun isAllowedInUrlPath(ch: Char): Boolean =
        ch in 'A'..'Z' ||
            ch in 'a'..'z' ||
            ch in '0'..'9' ||
            ch in "-._~:/@!$&'()*+,;="

    private val HEX_CHARS = charArrayOf(
        '0', '1', '2', '3', '4', '5', '6', '7',
        '8', '9', 'A', 'B', 'C', 'D', 'E', 'F',
    )
}
