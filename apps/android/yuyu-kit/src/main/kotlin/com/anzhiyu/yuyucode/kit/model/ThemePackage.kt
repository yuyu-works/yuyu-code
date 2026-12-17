package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.text.Normalizer
import java.util.Locale
import java.util.zip.ZipInputStream

// Format 1 & format 2 theme package validation, ZIP extraction, value token clamping,
// font/background/sound resolution, and single-mode color policy matching desktop
// `src/shared/themes.ts`, `src/shared/theme-tokens.ts`, and `src/shared/theme-package.ts`.

enum class YuyuThemeAssetKind {
    IMAGE,
    SVG,
    VIDEO,
    FONT,
    AUDIO,
    CODE,
}

/** Path safety, asset classification, and magic-byte validation helpers for theme packages. */
object YuyuThemePath {
    private val THEME_ID_REGEX = Regex("""^[a-z0-9][a-z0-9-]{0,63}$""")
    private val WINDOWS_RESERVED = Regex("""^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)""", RegexOption.IGNORE_CASE)
    private val URL_SCHEME = Regex("""^[a-zA-Z][a-zA-Z0-9+.-]*:""")
    private val FORBIDDEN_PATH_CHARS = Regex("""[\\:*?"<>|]""")

    private val IMAGE_EXTENSIONS = setOf(".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif")
    private val VIDEO_EXTENSIONS = setOf(".mp4", ".webm")
    private val FONT_EXTENSIONS = setOf(".woff2", ".ttf", ".otf")
    private val ANDROID_FONT_EXTENSIONS = setOf(".ttf", ".otf")
    private val DISALLOWED_FONT_EXTENSIONS = setOf(".woff", ".eot", ".ttc", ".dfont")
    private val AUDIO_EXTENSIONS = setOf(".wav", ".mp3", ".ogg", ".m4a", ".flac")

    private val FORBIDDEN_SVG_TAGS = setOf(
        "script", "foreignobject", "iframe", "object", "embed", "applet", "frame", "frameset",
        "meta", "link", "base", "form", "input", "button", "textarea", "select", "audio",
        "video", "html", "body", "head", "handler", "listener",
    )
    private val SVG_URL_ATTRS = setOf(
        "href", "xlink:href", "src", "action", "formaction", "from", "to", "values", "by",
    )
    private val ALLOWED_SVG_XMLNS = setOf(
        "http://www.w3.org/2000/svg",
        "http://www.w3.org/1999/xlink",
        "http://www.w3.org/XML/1998/namespace",
    )
    private val ALLOWED_SVG_CSS_AT_RULES = setOf(
        "media", "supports", "container", "keyframes", "-webkit-keyframes",
        "font-face", "layer", "starting-style", "scope", "property",
    )
    private val FORBIDDEN_SVG_CSS_FUNCTIONS = setOf(
        "src", "image-set", "-webkit-image-set", "expression", "element",
        "-moz-element", "image-rect", "-moz-image-rect",
    )
    private val FORBIDDEN_SVG_CSS_PROPERTIES = setOf("behavior", "-moz-binding")
    private val DANGEROUS_URI = Regex("""^(?:javascript|vbscript|data|http|https|file|blob|ftp):|^//""", RegexOption.IGNORE_CASE)
    private val SVG_SAFE_FRAGMENT = Regex("""^#[A-Za-z_][A-Za-z0-9_.:-]*$""")
    private val SVG_URL_CALL = Regex("""url\s*\(([^)]*)\)""", RegexOption.IGNORE_CASE)
    private val SVG_ANIM_UNSAFE_ATTR = Regex("""^(?:href|xlink:href|src|style|on[a-z]+)$""", RegexOption.IGNORE_CASE)
    private val SVG_XML_PI_HEADER = Regex("""^xml(?:\s|$)""", RegexOption.IGNORE_CASE)
    private val SVG_TAG_NAME_PREFIX = Regex("""^([A-Za-z_][A-Za-z0-9_.:-]*)""")
    private val SVG_ATTR_PREFIX = Regex("""^([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
    private val SVG_STYLE_CLOSE = Regex("""</\s*(?:[A-Za-z_][A-Za-z0-9_.-]*:)?style\s*>""", RegexOption.IGNORE_CASE)
    private val SVG_CDATA_SPLIT = Regex("""(<!\[CDATA\[[\s\S]*?]]>)""")
    private val XML_ENTITY_REGEX = Regex("""&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));""")
    private val CSS_HTML_BREAKOUT = Regex("""<\s*/?\s*(?:style|script)\b""", RegexOption.IGNORE_CASE)
    private val WHITESPACE_RUN = Regex("""\s+""")

    fun isValidThemeId(id: String): Boolean = THEME_ID_REGEX.matches(id)

    fun themeSlug(name: String): String {
        val nfkd = Normalizer.normalize(name, Normalizer.Form.NFKD)
        val ascii = buildString(nfkd.length) {
            for (ch in nfkd) {
                if (ch.code in 0x20..0x7E) append(ch.lowercaseChar())
            }
        }
        return ascii
            .replace(Regex("""[^a-z0-9]+"""), "-")
            .trim('-')
            .take(48)
            .trimEnd('-')
    }

    /** Whether a POSIX relative path stays strictly inside a theme package on all platforms. */
    fun safePackagePath(file: String): Boolean {
        if (file.isEmpty() || file.length > 512) return false
        if (FORBIDDEN_PATH_CHARS.containsMatchIn(file)) return false
        if (file.any { it.code < 0x20 || it.code == 0x7F || Character.getType(it) == Character.CONTROL.toInt() }) {
            return false
        }
        val parts = file.split('/')
        return parts.all { part ->
            part.isNotEmpty() &&
                part != "." &&
                part != ".." &&
                !part.endsWith('.') &&
                !part.endsWith(' ') &&
                !WINDOWS_RESERVED.containsMatchIn(part)
        }
    }

    /**
     * Normalizes a relative asset reference (`assets/...` or `./assets/...`) to its package-relative
     * path, rejecting absolute paths, URL schemes, queries, fragments, backslashes, or traversal.
     */
    fun normalizeAssetPath(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (URL_SCHEME.containsMatchIn(trimmed)) return null
        if (trimmed.startsWith("//") || trimmed.startsWith("/") || trimmed.startsWith("\\")) return null
        if ('?' in trimmed || '#' in trimmed || '\\' in trimmed) return null
        val withoutDot = if (trimmed.startsWith("./")) trimmed.substring(2) else trimmed
        if (!withoutDot.startsWith("assets/")) return null
        return if (safePackagePath(withoutDot)) withoutDot else null
    }

    fun fileExtension(path: String): String {
        val slash = path.lastIndexOf('/')
        val name = if (slash >= 0) path.substring(slash + 1) else path
        val dot = name.lastIndexOf('.')
        return if (dot > 0) name.substring(dot).lowercase(Locale.ROOT) else ""
    }

    fun isDisallowedFont(path: String): Boolean = fileExtension(path) in DISALLOWED_FONT_EXTENSIONS

    fun classifyAsset(path: String): Pair<YuyuThemeAssetKind, String>? {
        val ext = fileExtension(path)
        if (ext in DISALLOWED_FONT_EXTENSIONS) return null
        return when {
            ext in IMAGE_EXTENSIONS -> YuyuThemeAssetKind.IMAGE to ext
            ext == ".svg" -> YuyuThemeAssetKind.SVG to ext
            ext in VIDEO_EXTENSIONS -> YuyuThemeAssetKind.VIDEO to ext
            ext in FONT_EXTENSIONS -> YuyuThemeAssetKind.FONT to ext
            ext in AUDIO_EXTENSIONS -> YuyuThemeAssetKind.AUDIO to ext
            ext == ".json" -> YuyuThemeAssetKind.CODE to ext
            else -> null
        }
    }

    /** Android natively loads `.ttf` and `.otf` font files; `.woff2` falls back silently. */
    fun isAndroidLoadableFont(path: String): Boolean = fileExtension(path) in ANDROID_FONT_EXTENSIONS

    /** Static/animated raster image formats supported for Android backgrounds; video and SVG are ignored. */
    fun isSupportedBackgroundImage(path: String): Boolean = fileExtension(path) in IMAGE_EXTENSIONS

    /** Audio formats supported by Android MediaPlayer / notification playback. */
    fun isPlayableAudioOnAndroid(path: String): Boolean = fileExtension(path) in AUDIO_EXTENSIONS

    fun maxBytes(kind: YuyuThemeAssetKind): Int = when (kind) {
        YuyuThemeAssetKind.IMAGE -> YuyuThemeConstants.MAX_IMAGE_BYTES
        YuyuThemeAssetKind.SVG -> YuyuThemeConstants.MAX_SVG_BYTES
        YuyuThemeAssetKind.VIDEO -> YuyuThemeConstants.MAX_VIDEO_BYTES
        YuyuThemeAssetKind.FONT -> YuyuThemeConstants.MAX_FONT_BYTES
        YuyuThemeAssetKind.AUDIO -> YuyuThemeConstants.MAX_AUDIO_BYTES
        YuyuThemeAssetKind.CODE -> YuyuThemeConstants.MAX_CODE_BYTES
    }

    fun validAssetMagic(kind: YuyuThemeAssetKind, ext: String, data: ByteArray): Boolean = when (kind) {
        YuyuThemeAssetKind.IMAGE -> validRasterMagic(ext, data)
        YuyuThemeAssetKind.VIDEO -> validVideoMagic(ext, data)
        YuyuThemeAssetKind.FONT -> validFontMagic(ext, data)
        YuyuThemeAssetKind.AUDIO -> validAudioMagic(ext, data)
        YuyuThemeAssetKind.SVG -> isSafeSvg(data)
        YuyuThemeAssetKind.CODE -> isValidUtf8JsonObject(data)
    }

    private fun asciiAt(data: ByteArray, offset: Int, text: String): Boolean {
        if (offset < 0 || offset + text.length > data.size) return false
        for (i in text.indices) {
            if ((data[offset + i].toInt() and 0xFF) != text[i].code) return false
        }
        return true
    }

    private fun bytesEqual(data: ByteArray, offset: Int, vararg expected: Int): Boolean {
        if (offset < 0 || offset + expected.size > data.size) return false
        for (i in expected.indices) {
            if ((data[offset + i].toInt() and 0xFF) != expected[i]) return false
        }
        return true
    }

    private fun hasAvifBrand(data: ByteArray): Boolean {
        if (data.size < 12 || !asciiAt(data, 4, "ftyp")) return false
        val rawSize = ((data[0].toInt() and 0xFF) shl 24) or
            ((data[1].toInt() and 0xFF) shl 16) or
            ((data[2].toInt() and 0xFF) shl 8) or
            (data[3].toInt() and 0xFF)
        val boxSize = if (rawSize <= 0) data.size else minOf(data.size, rawSize)
        if (boxSize < 12) return false
        if (asciiAt(data, 8, "avif") || asciiAt(data, 8, "avis")) return true
        var i = 16
        while (i + 4 <= boxSize) {
            if (asciiAt(data, i, "avif") || asciiAt(data, i, "avis")) return true
            i += 4
        }
        return false
    }

    private fun validRasterMagic(ext: String, data: ByteArray): Boolean = when (ext) {
        ".png" -> data.size >= 24 && bytesEqual(data, 0, 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        ".jpg", ".jpeg" -> data.size >= 4 && bytesEqual(data, 0, 0xFF, 0xD8, 0xFF)
        ".webp" -> data.size >= 12 && asciiAt(data, 0, "RIFF") && asciiAt(data, 8, "WEBP")
        ".gif" -> data.size >= 6 && (asciiAt(data, 0, "GIF87a") || asciiAt(data, 0, "GIF89a"))
        ".avif" -> hasAvifBrand(data)
        else -> false
    }

    private fun validVideoMagic(ext: String, data: ByteArray): Boolean = when (ext) {
        ".mp4" -> data.size >= 12 && asciiAt(data, 4, "ftyp")
        ".webm" -> data.size >= 4 && bytesEqual(data, 0, 0x1A, 0x45, 0xDF, 0xA3)
        else -> false
    }

    private fun validFontMagic(ext: String, data: ByteArray): Boolean = when (ext) {
        ".woff2" -> data.size >= 4 && asciiAt(data, 0, "wOF2")
        ".ttf" -> data.size >= 4 && (
            bytesEqual(data, 0, 0x00, 0x01, 0x00, 0x00) ||
                asciiAt(data, 0, "true") ||
                asciiAt(data, 0, "typ1")
            )
        ".otf" -> data.size >= 4 && asciiAt(data, 0, "OTTO")
        else -> false
    }

    private fun validAudioMagic(ext: String, data: ByteArray): Boolean = when (ext) {
        ".wav" -> data.size >= 12 && asciiAt(data, 0, "RIFF") && asciiAt(data, 8, "WAVE")
        ".mp3" -> data.size >= 3 && (
            asciiAt(data, 0, "ID3") ||
                ((data[0].toInt() and 0xFF) == 0xFF && (data[1].toInt() and 0xE0) == 0xE0)
            )
        ".ogg" -> data.size >= 4 && asciiAt(data, 0, "OggS")
        ".m4a" -> data.size >= 12 && asciiAt(data, 4, "ftyp")
        ".flac" -> data.size >= 4 && asciiAt(data, 0, "fLaC")
        else -> false
    }

    private fun localXmlName(raw: String): String {
        val colon = raw.indexOf(':')
        return (if (colon >= 0) raw.substring(colon + 1) else raw).lowercase(Locale.ROOT)
    }

    private fun decodeXmlEntities(input: String): String =
        XML_ENTITY_REGEX.replace(input) { m ->
            val dec = m.groupValues[1]
            val hex = m.groupValues[2]
            val named = m.groupValues[3]
            when {
                dec.isNotEmpty() -> {
                    val code = dec.toIntOrNull(10)
                    if (code != null && code in 1..0x10FFFF) String(Character.toChars(code)) else ""
                }
                hex.isNotEmpty() -> {
                    val code = hex.toIntOrNull(16)
                    if (code != null && code in 1..0x10FFFF) String(Character.toChars(code)) else ""
                }
                else -> when (named) {
                    "amp" -> "&"
                    "lt" -> "<"
                    "gt" -> ">"
                    "quot" -> "\""
                    "apos" -> "'"
                    else -> m.value
                }
            }
        }

    private fun hasUnsafeSvgUrls(decodedValue: String): Boolean {
        for (match in SVG_URL_CALL.findAll(decodedValue)) {
            val inner = match.groupValues[1].trim().trim('"', '\'').trim()
            if (!SVG_SAFE_FRAGMENT.matches(inner)) return true
        }
        return false
    }

    /**
     * Strict XML/lexical validator ensuring an SVG asset stays a static image with no scripts,
     * HTML, XXE/DOCTYPE/ENTITY, event handlers, unsafe namespaces, or external URLs/CSS imports.
     */
    fun isSafeSvg(data: ByteArray): Boolean {
        val text = decodeUtf8Strict(data) ?: return false
        if (text.indexOf('\u0000') >= 0) return false

        var pos = if (text.isNotEmpty() && text[0] == '\uFEFF') 1 else 0
        var sawRoot = false

        while (pos < text.length) {
            val lt = text.indexOf('<', pos)
            if (lt < 0) break
            if (!sawRoot && text.substring(pos, lt).trim().isNotEmpty()) return false
            pos = lt

            // XML comments
            if (text.startsWith("<!--", pos)) {
                val end = text.indexOf("-->", pos + 4)
                if (end < 0) return false
                pos = end + 3
                continue
            }
            // Processing instructions (allow only <?xml ...?> before root)
            if (text.startsWith("<?", pos)) {
                val end = text.indexOf("?>", pos + 2)
                if (end < 0) return false
                val header = text.substring(pos + 2, end).trim()
                if (sawRoot || !SVG_XML_PI_HEADER.containsMatchIn(header)) return false
                pos = end + 2
                continue
            }
            // CDATA sections
            if (text.startsWith("<![CDATA[", pos)) {
                val end = text.indexOf("]]>", pos + 9)
                if (end < 0) return false
                pos = end + 3
                continue
            }
            // Reject DOCTYPE, ENTITY, ELEMENT, ATTLIST, etc.
            if (text.startsWith("<!", pos)) return false
            // Closing tag
            if (text.startsWith("</", pos)) {
                val gt = text.indexOf('>', pos + 2)
                if (gt < 0) return false
                pos = gt + 1
                continue
            }

            // Opening or self-closing tag: scan until unquoted `>`.
            var cursor = pos + 1
            var quote: Char? = null
            while (cursor < text.length) {
                val ch = text[cursor]
                if (quote != null) {
                    if (ch == quote) quote = null
                } else if (ch == '"' || ch == '\'') {
                    quote = ch
                } else if (ch == '>') {
                    break
                }
                cursor++
            }
            if (cursor >= text.length || quote != null) return false

            val tagInner = text.substring(pos + 1, cursor)
            val selfClosing = tagInner.trimEnd().endsWith('/')
            val nameMatch = SVG_TAG_NAME_PREFIX.find(tagInner) ?: return false
            val localTag = localXmlName(nameMatch.groupValues[1])

            if (!sawRoot) {
                if (localTag != "svg") return false
                sawRoot = true
            }
            if (localTag in FORBIDDEN_SVG_TAGS) return false

            // Parse attributes strictly inside this tag.
            var attrPos = nameMatch.value.length
            val attrEnd = if (selfClosing) tagInner.lastIndexOf('/') else tagInner.length
            while (attrPos < attrEnd) {
                while (attrPos < attrEnd && tagInner[attrPos].isWhitespace()) attrPos++
                if (attrPos >= attrEnd) break
                val attrMatch = SVG_ATTR_PREFIX.find(tagInner.substring(attrPos, attrEnd)) ?: return false
                attrPos += attrMatch.value.length

                val attrName = attrMatch.groupValues[1].lowercase(Locale.ROOT)
                val localAttr = localXmlName(attrName)
                val rawVal = if (attrMatch.groups[2] != null) attrMatch.groupValues[2] else attrMatch.groupValues[3]
                val decodedVal = decodeXmlEntities(rawVal).trim()

                if (localAttr.startsWith("on")) return false

                if (attrName == "xmlns" || attrName.startsWith("xmlns:")) {
                    if (decodedVal !in ALLOWED_SVG_XMLNS) return false
                    continue
                }
                if (localAttr == "attributename" && SVG_ANIM_UNSAFE_ATTR.matches(localXmlName(decodedVal))) {
                    return false
                }
                val compact = decodedVal.replace(WHITESPACE_RUN, "")
                if (attrName in SVG_URL_ATTRS || localAttr in SVG_URL_ATTRS) {
                    if (DANGEROUS_URI.containsMatchIn(compact)) return false
                    if ((localAttr == "href" || localAttr == "src") && !SVG_SAFE_FRAGMENT.matches(decodedVal)) {
                        return false
                    }
                }
                if (DANGEROUS_URI.containsMatchIn(compact) || hasUnsafeSvgUrls(decodedVal)) {
                    return false
                }
                if (localAttr == "style" && !isSafeSvgCss("svg { $decodedVal }")) {
                    return false
                }
            }

            pos = cursor + 1

            // Validate inline <style> blocks with the strict CSS checker.
            if (localTag == "style" && !selfClosing) {
                val rest = text.substring(pos)
                val closeMatch = SVG_STYLE_CLOSE.find(rest) ?: return false
                val rawStyle = rest.substring(0, closeMatch.range.first)
                val cssBody = buildString(rawStyle.length) {
                    var last = 0
                    for (cdata in SVG_CDATA_SPLIT.findAll(rawStyle)) {
                        if (cdata.range.first > last) {
                            append(decodeXmlEntities(rawStyle.substring(last, cdata.range.first)))
                        }
                        append(cdata.value.substring(9, cdata.value.length - 3))
                        last = cdata.range.last + 1
                    }
                    if (last < rawStyle.length) {
                        append(decodeXmlEntities(rawStyle.substring(last)))
                    }
                }
                if (!isSafeSvgCss(cssBody)) return false
                pos += closeMatch.range.last + 1
            }
        }

        return sawRoot
    }

    /**
     * Validates CSS embedded inside an SVG `<style>` block or `style=""` attribute, rejecting
     * `@import`, disallowed at-rules, external/non-fragment `url()`, forbidden functions/properties,
     * CSS escape bypasses, unclosed comments/strings, HTML breakout sequences, and text injection.
     */
    private fun isSafeSvgCss(css: String): Boolean {
        if (css.toByteArray(StandardCharsets.UTF_8).size > YuyuThemeConstants.MAX_CSS_BYTES) return false
        if (css.indexOf('\u0000') >= 0) return false
        if (CSS_HTML_BREAKOUT.containsMatchIn(css)) return false

        val len = css.length
        var i = 0
        var braceDepth = 0

        fun isHex(c: Char): Boolean = c in '0'..'9' || c in 'a'..'f' || c in 'A'..'F'

        fun readCssEscape(start: Int): Pair<Char, Int>? {
            // start points to character immediately after '\'
            if (start >= len) return null
            val first = css[start]
            if (first == '\n' || first == '\r' || first == '\u000C') return null
            if (!isHex(first)) return first to (start + 1)
            var j = start
            var code = 0
            var count = 0
            while (j < len && count < 6 && isHex(css[j])) {
                code = (code shl 4) or Character.digit(css[j], 16)
                j++
                count++
            }
            // Optional single trailing whitespace after hex escape per CSS Syntax Level 3.
            if (j < len) {
                when (css[j]) {
                    '\r' -> {
                        j++
                        if (j < len && css[j] == '\n') j++
                    }
                    ' ', '\t', '\n', '\u000C' -> j++
                }
            }
            val ch = if (code in 1..0xFFFF) code.toChar() else '\uFFFD'
            return ch to j
        }

        fun isIdentChar(c: Char): Boolean =
            c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c == '-' || c == '_' || c.code >= 0x80

        fun readIdent(start: Int): Pair<String, Int>? {
            var j = start
            val sb = StringBuilder()
            while (j < len) {
                val c = css[j]
                if (c == '\\') {
                    val esc = readCssEscape(j + 1) ?: return null
                    sb.append(esc.first)
                    j = esc.second
                } else if (isIdentChar(c)) {
                    sb.append(c)
                    j++
                } else {
                    break
                }
            }
            return sb.toString() to j
        }

        fun skipWsAndComments(start: Int): Int? {
            var j = start
            while (j < len) {
                if (css[j].isWhitespace()) {
                    j++
                } else if (j + 1 < len && css[j] == '/' && css[j + 1] == '*') {
                    val end = css.indexOf("*/", j + 2)
                    if (end < 0) return null
                    j = end + 2
                } else {
                    break
                }
            }
            return j
        }

        fun readCssString(start: Int): Pair<String, Int>? {
            val quote = css[start]
            var j = start + 1
            val sb = StringBuilder()
            while (j < len) {
                val c = css[j]
                if (c == quote) return sb.toString() to (j + 1)
                if (c == '\n' || c == '\r' || c == '\u000C') return null
                if (c == '\\') {
                    if (j + 1 >= len) return null
                    val next = css[j + 1]
                    if (next == '\n' || next == '\u000C') {
                        j += 2
                        continue
                    }
                    if (next == '\r') {
                        j += if (j + 2 < len && css[j + 2] == '\n') 3 else 2
                        continue
                    }
                    val esc = readCssEscape(j + 1) ?: return null
                    sb.append(esc.first)
                    j = esc.second
                } else {
                    sb.append(c)
                    j++
                }
            }
            return null
        }

        while (i < len) {
            val ch = css[i]
            // CDO / CDC
            if (css.startsWith("<!--", i) || css.startsWith("-->", i)) return false
            // Comments
            if (ch == '/' && i + 1 < len && css[i + 1] == '*') {
                val end = css.indexOf("*/", i + 2)
                if (end < 0) return false
                i = end + 2
                continue
            }
            // Strings
            if (ch == '"' || ch == '\'') {
                val str = readCssString(i) ?: return false
                i = str.second
                continue
            }
            if (ch == '{') {
                braceDepth++
                i++
                continue
            }
            if (ch == '}') {
                if (braceDepth == 0) return false
                braceDepth--
                i++
                continue
            }
            // At-rules (reject @import and any non-allowlisted at-rule, including escaped forms)
            if (ch == '@') {
                val identRes = readIdent(i + 1) ?: return false
                val ruleName = identRes.first.lowercase(Locale.ROOT)
                if (ruleName.isEmpty() || ruleName !in ALLOWED_SVG_CSS_AT_RULES) return false
                i = identRes.second
                continue
            }
            // Identifiers, functions, and declaration property names
            if (isIdentChar(ch) || ch == '\\') {
                val identRes = readIdent(i) ?: return false
                val decoded = identRes.first.lowercase(Locale.ROOT)
                val next = identRes.second

                // Function call: <ident>(
                if (next < len && css[next] == '(') {
                    if (decoded == "url") {
                        val argStart = skipWsAndComments(next + 1) ?: return false
                        if (argStart >= len) return false
                        val inner: String
                        val afterArg: Int
                        if (css[argStart] == '"' || css[argStart] == '\'') {
                            val str = readCssString(argStart) ?: return false
                            inner = str.first.trim()
                            afterArg = str.second
                        } else {
                            var j = argStart
                            val sb = StringBuilder()
                            while (j < len && css[j] != ')' && !css[j].isWhitespace()) {
                                val c = css[j]
                                if (c == '"' || c == '\'' || c == '(') return false
                                if (c == '\\') {
                                    val esc = readCssEscape(j + 1) ?: return false
                                    sb.append(esc.first)
                                    j = esc.second
                                } else {
                                    sb.append(c)
                                    j++
                                }
                            }
                            inner = sb.toString().trim()
                            afterArg = j
                        }
                        val closeIdx = skipWsAndComments(afterArg) ?: return false
                        if (closeIdx >= len || css[closeIdx] != ')') return false
                        if (!SVG_SAFE_FRAGMENT.matches(inner)) return false
                        i = closeIdx + 1
                        continue
                    }
                    if (decoded in FORBIDDEN_SVG_CSS_FUNCTIONS) return false
                    i = next + 1
                    continue
                }

                // Declaration property check (always reject forbidden properties; check `content` inside blocks)
                if (decoded.isNotEmpty()) {
                    val afterWs = skipWsAndComments(next) ?: return false
                    if (afterWs < len && css[afterWs] == ':') {
                        if (decoded in FORBIDDEN_SVG_CSS_PROPERTIES) return false
                        if (braceDepth > 0 && decoded == "content") {
                            val valStart = skipWsAndComments(afterWs + 1) ?: return false
                            // Scan declaration value until `;` or `}`
                            var j = valStart
                            val tokens = mutableListOf<String>()
                            while (j < len && css[j] != ';' && css[j] != '}') {
                                val c = css[j]
                                when {
                                    c.isWhitespace() -> j++
                                    c == '/' && j + 1 < len && css[j + 1] == '*' -> {
                                        val end = css.indexOf("*/", j + 2)
                                        if (end < 0) return false
                                        j = end + 2
                                    }
                                    c == '"' || c == '\'' -> {
                                        val str = readCssString(j) ?: return false
                                        if (str.first.isNotEmpty()) return false
                                        tokens.add("\"\"")
                                        j = str.second
                                    }
                                    isIdentChar(c) || c == '\\' -> {
                                        val id = readIdent(j) ?: return false
                                        val low = id.first.lowercase(Locale.ROOT)
                                        if (id.second < len && css[id.second] == '(') return false
                                        if (low != "none" && low != "normal" && low != "important") return false
                                        tokens.add(low)
                                        j = id.second
                                    }
                                    c == '!' -> j++
                                    else -> return false
                                }
                            }
                            if (tokens.isEmpty()) return false
                            i = j
                            continue
                        }
                    }
                }
                i = next
                continue
            }
            i++
        }

        return true
    }

    private fun isValidUtf8JsonObject(data: ByteArray): Boolean {
        val text = decodeUtf8Strict(data) ?: return false
        val stripped = stripJsoncCommentsAndTrailingCommas(text)
        return runCatching {
            PackageJson.parseToJsonElement(stripped) is JsonObject
        }.getOrDefault(false)
    }

    fun decodeUtf8Strict(data: ByteArray): String? = try {
        val decoder = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        decoder.decode(ByteBuffer.wrap(data)).toString()
    } catch (_: CharacterCodingException) {
        null
    }
}

/** Bounds specification for non-color value tokens matching `src/shared/theme-tokens.ts`. */
sealed class YuyuThemeValueTokenSpec {
    data class Length(val min: Double, val max: Double, val default: Double) : YuyuThemeValueTokenSpec()
    data class Number(val min: Double, val max: Double, val default: Double) : YuyuThemeValueTokenSpec()
    data class EnumValues(val values: Set<String>, val default: String) : YuyuThemeValueTokenSpec()
    data class Shadow(val default: String) : YuyuThemeValueTokenSpec()

    companion object {
        val all: Map<String, YuyuThemeValueTokenSpec> = mapOf(
            // Shape: base radius and steps.
            "radius" to Length(0.0, 24.0, 6.0),
            "radius-xs" to Length(0.0, 12.0, 2.0),
            "radius-sm" to Length(0.0, 16.0, 4.2),
            "radius-md" to Length(0.0, 18.0, 4.8),
            "radius-lg" to Length(0.0, 24.0, 6.0),
            "radius-tile" to Length(0.0, 24.0, 7.2),
            "radius-xl" to Length(0.0, 28.0, 9.6),
            "radius-2xl" to Length(0.0, 32.0, 12.0),
            "radius-card" to Length(0.0, 32.0, 12.0),
            "radius-modal" to Length(0.0, 32.0, 12.0),
            "radius-dialog" to Length(0.0, 32.0, 12.0),
            "radius-segments" to Length(0.0, 24.0, 8.0),
            "radius-segment" to Length(0.0, 20.0, 6.0),
            "radius-pill" to Length(0.0, 9999.0, 9999.0),
            // Shape: border widths.
            "hairline" to Length(0.0, 3.0, 1.0),
            "border-width" to Length(0.0, 4.0, 1.0),
            "border-width-strong" to Length(0.0, 4.0, 1.5),
            "border-width-focus" to Length(0.0, 4.0, 1.5),
            // Elevation / shadows.
            "elevation-card" to Shadow("0 1px 1px -1px rgb(0 0 0 / 10%), 0 1px 2px rgb(0 0 0 / 5%)"),
            "elevation-control" to Shadow("0 1px 1px -1px rgb(0 0 0 / 10%), 0 1px 2px rgb(0 0 0 / 5%)"),
            "elevation-control-hover" to Shadow("0 1px 1px -1px rgb(0 0 0 / 12%), 0 1px 2px rgb(0 0 0 / 6%)"),
            "elevation-raised" to Shadow("0 1px 1px -1px rgb(0 0 0 / 10%), 0 1px 2px rgb(0 0 0 / 5%)"),
            "elevation-float" to Shadow("0 1px 2px rgb(0 0 0 / 5%), 0 10px 24px -10px rgb(0 0 0 / 14%)"),
            "elevation-popover" to Shadow("0 12px 28px -10px rgb(0 0 0 / 16%), 0 1px 2px rgb(0 0 0 / 5%)"),
            "elevation-dialog" to Shadow("0 24px 56px -16px rgb(0 0 0 / 22%), 0 1px 2px rgb(0 0 0 / 5%)"),
            "elevation-toast" to Shadow("0 0 0 1px rgb(255 255 255 / 6%), 0 12px 30px -10px rgb(10 16 24 / 50%)"),
            "elevation-primary" to Shadow("0 2px 4px rgb(0 0 0 / 10%)"),
            "elevation-thumb" to Shadow("0 1px 3px rgb(0 0 0 / 22%)"),
            "elevation-sunk" to Shadow("0 0 #0000"),
            "elevation-sheet" to Shadow("0 0 #0000"),
            "elevation-tray-pop" to Shadow("0 -14px 32px -16px rgb(0 0 0 / 22%)"),
            "elevation-attention" to Shadow("0 16px 36px -22px rgb(30 45 70 / 25%)"),
            // Backdrop blur.
            "blur-surface" to Length(0.0, 40.0, 0.0),
            "blur-sidebar" to Length(0.0, 40.0, 0.0),
            "blur-overlay" to Length(0.0, 40.0, 0.0),
            "blur-subtle" to Length(0.0, 40.0, 6.0),
            "blur-medium" to Length(0.0, 40.0, 12.0),
            "blur-strong" to Length(0.0, 40.0, 18.0),
            // Typography: step ratios, line heights, letter spacing (em), and weights.
            // Base text size and code font size remain user settings and are never tokens here.
            "type-scale-display" to Number(0.75, 1.5, 1.0),
            "type-scale-heading" to Number(0.8, 1.4, 1.0),
            "type-scale-small" to Number(0.8, 1.2, 1.0),
            "type-scale-caption" to Number(0.8, 1.25, 1.0),
            "type-ratio-h1" to Number(1.05, 2.2, 1.3333),
            "type-ratio-h2" to Number(1.0, 1.8, 1.1),
            "type-ratio-h3" to Number(0.95, 1.5, 1.0),
            "type-ratio-prose-muted" to Number(0.75, 1.0, 0.88),
            "line-height-ui" to Number(1.15, 1.8, 1.4),
            "line-height-prose" to Number(1.25, 2.1, 1.65),
            "line-height-prose-user" to Number(1.2, 2.0, 1.55),
            "line-height-code" to Number(1.2, 2.2, 1.7),
            "line-height-heading" to Number(1.05, 1.7, 1.4),
            "line-height-title" to Number(1.05, 1.6, 1.2),
            "line-height-tight" to Number(1.0, 1.6, 1.35),
            "letter-spacing-ui" to Number(-0.04, 0.08, -0.003),
            "letter-spacing-prose" to Number(-0.04, 0.08, 0.0),
            "letter-spacing-heading" to Number(-0.05, 0.08, -0.008),
            "letter-spacing-title" to Number(-0.06, 0.08, -0.015),
            "letter-spacing-code" to Number(-0.04, 0.1, 0.0),
            "weight-normal" to Number(300.0, 500.0, 400.0),
            "weight-medium" to Number(400.0, 650.0, 500.0),
            "weight-semibold" to Number(500.0, 750.0, 600.0),
            "weight-bold" to Number(600.0, 900.0, 700.0),
            // Density: row and control heights, and spacing multiplier.
            "spacing-scale" to Number(0.75, 1.5, 1.0),
            "row-height" to Length(24.0, 48.0, 32.0),
            "sidebar-row-height" to Length(24.0, 44.0, 30.0),
            "control-height" to Length(22.0, 40.0, 28.0),
            "control-height-sm" to Length(20.0, 36.0, 24.0),
            "control-height-lg" to Length(28.0, 48.0, 36.0),
            "button-height" to Length(24.0, 44.0, 32.0),
            "card-header" to Length(28.0, 56.0, 40.0),
            "top-bar" to Length(40.0, 68.0, 52.0),
            "sheet-gap" to Length(0.0, 20.0, 8.0),
            "composer-min" to Length(40.0, 120.0, 56.0),
            // Motion.
            "motion-scale" to Number(0.0, 3.0, 1.0),
            "motion-easing" to EnumValues(
                setOf(
                    "cubic-bezier(0.2, 0.8, 0.2, 1)",
                    "cubic-bezier(0.22, 1, 0.36, 1)",
                    "cubic-bezier(0.16, 1, 0.3, 1)",
                    "cubic-bezier(0.165, 0.84, 0.44, 1)",
                    "cubic-bezier(0.4, 0, 0.2, 1)",
                    "ease",
                    "ease-out",
                    "ease-in-out",
                    "linear",
                ),
                "cubic-bezier(0.2, 0.8, 0.2, 1)",
            ),
            "motion-none" to EnumValues(setOf("off", "on"), "off"),
            // Component slots: message.
            "message-user-radius" to Length(0.0, 32.0, 12.0),
            "message-user-padding-x" to Length(0.0, 32.0, 14.0),
            "message-user-padding-y" to Length(0.0, 24.0, 8.0),
            "message-user-border-width" to Length(0.0, 4.0, 0.0),
            "message-user-shadow" to Shadow("none"),
            "message-agent-radius" to Length(0.0, 32.0, 0.0),
            "message-agent-padding-x" to Length(0.0, 32.0, 0.0),
            "message-agent-padding-y" to Length(0.0, 24.0, 0.0),
            "message-agent-border-width" to Length(0.0, 4.0, 0.0),
            "message-agent-shadow" to Shadow("none"),
            // Component slots: link.
            "link-weight" to Number(300.0, 700.0, 400.0),
            "link-underline" to EnumValues(setOf("always", "hover", "none"), "always"),
            "link-underline-width" to Length(0.0, 4.0, 1.0),
            "link-underline-offset" to Length(0.0, 8.0, 3.0),
            "link-icon-radius" to Length(0.0, 12.0, 3.0),
            // Component slots: code block.
            "code-block-radius" to Length(0.0, 24.0, 9.6),
            "code-block-border-width" to Length(0.0, 4.0, 0.5),
            "code-block-header-height" to Length(24.0, 48.0, 32.0),
            "code-block-shadow" to Shadow("none"),
            // Component slots: composer.
            "composer-radius" to Length(0.0, 32.0, 16.0),
            "composer-border-width" to Length(0.0, 4.0, 0.5),
            "composer-shadow" to Shadow(
                "0 0 0 0.5px rgb(0 0 0 / 6%), 0 1px 1px -1px rgb(0 0 0 / 10%), 0 1px 2px 0 rgb(0 0 0 / 5%)",
            ),
            // Component slots: sidebar.
            "sidebar-item-radius" to Length(0.0, 20.0, 8.0),
            // Component slots: tabs.
            "tab-height" to Length(22.0, 44.0, 28.0),
            "tab-radius" to Length(0.0, 20.0, 8.0),
            "tab-active-shadow" to Shadow(
                "0 0 0 1px rgb(0 0 0 / 10%), 0 1px 2px rgb(0 0 0 / 4%), 0 2px 4px -2px rgb(0 0 0 / 6%)",
            ),
            // Component slots: buttons.
            "button-radius" to Length(0.0, 24.0, 9.6),
            "button-radius-sm" to Length(0.0, 20.0, 7.0),
            "button-font-weight" to Number(300.0, 700.0, 500.0),
            "button-shadow" to Shadow("none"),
            // Component slots: switches.
            "switch-width" to Length(24.0, 48.0, 32.0),
            "switch-height" to Length(14.0, 28.0, 20.0),
            "switch-radius" to Length(0.0, 9999.0, 6.0),
            "switch-thumb-radius" to Length(0.0, 9999.0, 4.5),
            "switch-thumb-shadow" to Shadow("0 1px 3px rgb(0 0 0 / 22%)"),
            // Component slots: scrollbars.
            "scrollbar-size" to Length(4.0, 18.0, 10.0),
            "scrollbar-inset" to Length(0.0, 6.0, 3.0),
            "scrollbar-radius" to Length(0.0, 9999.0, 9999.0),
            "scrollbar-width" to EnumValues(setOf("thin", "auto", "none"), "thin"),
            // Component slots: subagent results.
            "subagent-radius" to Length(0.0, 24.0, 10.0),
            "subagent-shadow" to Shadow(
                "0 0 0 0.5px rgb(0 0 0 / 6%), 0 1px 1px -1px rgb(0 0 0 / 10%), 0 1px 2px 0 rgb(0 0 0 / 5%)",
            ),
            // Component slots: status dots.
            "status-dot-size" to Length(4.0, 14.0, 6.0),
            "status-dot-radius" to Length(0.0, 9999.0, 9999.0),
            "status-dot-halo" to Length(0.0, 8.0, 3.0),
            // Terminal cursor style.
            "terminal-cursor-style" to EnumValues(setOf("bar", "block", "underline"), "bar"),
        )
    }
}

data class YuyuThemeAssetRef(
    val asset: String,
    val kinds: Set<YuyuThemeAssetKind>,
    val path: String,
)

data class YuyuParsedThemeManifest(
    val theme: YuyuThemeDefinition,
    val format: Int,
    val ignored: List<String>,
    val assetRefs: List<YuyuThemeAssetRef>,
)

data class YuyuThemePackageFile(
    val path: String,
    val data: ByteArray,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is YuyuThemePackageFile) return false
        return path == other.path && data.contentEquals(other.data)
    }

    override fun hashCode(): Int = 31 * path.hashCode() + data.contentHashCode()
}

data class YuyuValidatedThemePackage(
    val theme: YuyuThemeDefinition,
    val format: Int,
    val ignored: List<String>,
    val hasCss: Boolean,
    val assets: Map<String, YuyuThemeAssetKind>,
    val files: List<YuyuThemePackageFile>,
)

sealed class YuyuThemeParseResult {
    data class Ok(val manifest: YuyuParsedThemeManifest) : YuyuThemeParseResult()
    data class Error(val error: ThemeFileError) : YuyuThemeParseResult()
}

sealed class YuyuThemePackageResult {
    data class Ok(val pkg: YuyuValidatedThemePackage) : YuyuThemePackageResult()
    data class Error(val error: ThemeFileError) : YuyuThemePackageResult()
}

private val PackageJson = Json {
    ignoreUnknownKeys = true
    isLenient = false
}

/** Strips JSONC `//`, `/* */` comments and trailing commas cleanly while preserving string literals. */
internal fun stripJsoncCommentsAndTrailingCommas(input: String): String {
    val noComments = StringBuilder(input.length)
    var i = 0
    var inString = false
    while (i < input.length) {
        val ch = input[i]
        if (inString) {
            noComments.append(ch)
            if (ch == '\\' && i + 1 < input.length) {
                noComments.append(input[i + 1])
                i += 2
                continue
            }
            if (ch == '"') inString = false
            i++
            continue
        }
        if (ch == '"') {
            inString = true
            noComments.append(ch)
            i++
            continue
        }
        if (ch == '/' && i + 1 < input.length) {
            val next = input[i + 1]
            if (next == '/') {
                i += 2
                while (i < input.length && input[i] != '\n' && input[i] != '\r') i++
                continue
            }
            if (next == '*') {
                i += 2
                while (i + 1 < input.length && !(input[i] == '*' && input[i + 1] == '/')) i++
                i = if (i + 1 < input.length) i + 2 else input.length
                continue
            }
        }
        noComments.append(ch)
        i++
    }

    val cleaned = StringBuilder(noComments.length)
    inString = false
    i = 0
    val src = noComments.toString()
    while (i < src.length) {
        val ch = src[i]
        if (inString) {
            cleaned.append(ch)
            if (ch == '\\' && i + 1 < src.length) {
                cleaned.append(src[i + 1])
                i += 2
                continue
            }
            if (ch == '"') inString = false
            i++
            continue
        }
        if (ch == '"') {
            inString = true
            cleaned.append(ch)
            i++
            continue
        }
        if (ch == ',') {
            var j = i + 1
            while (j < src.length && src[j].isWhitespace()) j++
            if (j < src.length && (src[j] == '}' || src[j] == ']')) {
                i++
                continue
            }
        }
        cleaned.append(ch)
        i++
    }
    return cleaned.toString()
}

/** Format 1 and format 2 manifest and package validator matching desktop `themes.ts` + `theme-package.ts`. */
object YuyuThemeManifestParser {
    private const val MAX_NAME = 64
    private const val MAX_AUTHOR = 100
    private const val MAX_VERSION = 32
    private const val MAX_LICENSE = 64
    private const val MAX_DESCRIPTION = 280
    private const val MAX_COLOR = 100
    private const val MAX_GRADIENT = 512
    private const val MAX_SHADOW = 512
    private const val MAX_IGNORED = 50
    private const val MAX_FONT_FACES = 16
    private const val MAX_ICON_MAP = 256
    private const val MAX_OPTION_LABEL = 64
    private const val MAX_OPTION_DESCRIPTION = 160
    private const val MAX_OPTION_UNIT = 16
    private const val MAX_OPTION_LOCALES = 16

    private val VERSION_REGEX = Regex("""^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$""")
    private val CODE_THEME_REGEX = Regex("""^[a-z0-9-]{1,64}$""")
    private val FONT_FAMILY_REGEX = Regex("""^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$""")
    private val ICON_KEY_REGEX = Regex("""^[A-Za-z0-9._-]{1,64}$""")
    private val OPTION_ID_REGEX = Regex("""^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$""")
    private val LOCALE_KEY_REGEX = Regex("""^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$""")
    private val FONT_STYLES = setOf("normal", "italic", "oblique")
    private val OPTION_BASE_KEYS = setOf(
        "id", "type", "label", "description", "default",
        "choices", "whenTrue", "whenFalse", "min", "max", "step", "unit", "target",
    )
    private val OPTION_CHOICE_KEYS = setOf("value", "label", "swatch", "patch")
    private val OPTION_PATCH_KEYS = setOf("fonts", "tokens", "backgrounds", "window", "light", "dark")
    private val OPTION_VARIANT_PATCH_KEYS = setOf("colors", "tokens", "code", "backgrounds", "window")
    private val BG_KEYS = setOf("src", "fit", "position", "overlay", "overlayOpacity", "blur", "opacity")
    private val WINDOW_KEYS = setOf("material", "opacity")
    private val POSITION_KEYWORDS = setOf(
        "center", "top", "bottom", "left", "right",
        "top left", "top right", "bottom left", "bottom right",
        "left top", "right top", "left bottom", "right bottom",
    )
    private val POSITION_PERCENT = Regex("""^([+-]?(?:\d+(?:\.\d*)?|\.\d+))%\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+))%$""")
    private val WINDOW_MATERIALS = setOf("none", "acrylic", "mica", "vibrancy", "sidebar", "under-window", "hud")

    private val TOP_KEYS_V1 = setOf("kettuTheme", "name", "author", "version", "fonts", "light", "dark")
    private val TOP_KEYS_V2 = setOf(
        "kettuTheme", "name", "author", "version", "license", "description", "preview",
        "fonts", "tokens", "backgrounds", "window", "icons", "sounds", "options", "light", "dark",
    )

    private fun fail(
        code: String,
        file: String,
        path: String? = null,
        variant: String? = null,
        asset: String? = null,
    ): YuyuThemeParseResult.Error = YuyuThemeParseResult.Error(
        ThemeFileError(code = code, path = path, variant = variant, asset = asset, file = file, line = 1),
    )

    private fun hasControlChar(s: String): Boolean = s.any { it.code in 0x00..0x1F || it.code == 0x7F }

    private fun parseOptionalString(
        obj: JsonObject,
        key: String,
        maxLen: Int,
        file: String,
        allowEmpty: Boolean = false,
    ): Pair<String?, ThemeFileError?> {
        val el = obj[key] ?: return null to null
        if (el is JsonNull) return null to null
        val prim = el as? JsonPrimitive
        if (prim == null || !prim.isString) {
            return null to ThemeFileError(code = "invalid-field", path = key, file = file, line = 1)
        }
        val trimmed = prim.content.trim()
        if ((!allowEmpty && trimmed.isEmpty()) || trimmed.length > maxLen || hasControlChar(trimmed)) {
            return null to ThemeFileError(code = "invalid-field", path = key, file = file, line = 1)
        }
        return trimmed to null
    }

    /** Parses and validates a Format 1 or Format 2 `theme.json` manifest string (JSON or JSONC). */
    fun parseManifest(text: String, fileName: String = "theme.json"): YuyuThemeParseResult {
        if (text.toByteArray(StandardCharsets.UTF_8).size > YuyuThemeConstants.MAX_BYTES) {
            return fail("too-large", fileName)
        }
        val cleaned = stripJsoncCommentsAndTrailingCommas(text)
        val root = try {
            PackageJson.parseToJsonElement(cleaned)
        } catch (_: Throwable) {
            return fail("not-json", fileName)
        }
        val obj = root as? JsonObject ?: return fail("not-theme", fileName)

        val formatEl = obj["kettuTheme"] as? JsonPrimitive ?: return fail("not-theme", fileName)
        if (formatEl.isString) return fail("not-theme", fileName)
        val formatNum = formatEl.intOrNull ?: return fail("not-theme", fileName)
        if (formatNum < YuyuThemeConstants.FORMAT_V1) return fail("not-theme", fileName)
        if (formatNum > YuyuThemeConstants.FORMAT_V2) return fail("newer-format", fileName)
        val isV2 = formatNum == YuyuThemeConstants.FORMAT_V2

        val (name, nameErr) = parseOptionalString(obj, "name", MAX_NAME, fileName)
        if (nameErr != null || name == null) return fail("invalid-field", fileName, path = "name")
        if (name.lowercase(Locale.ROOT) == YuyuThemeConstants.BUILTIN_ID) {
            return fail("reserved-name", fileName)
        }

        val (author, authorErr) = parseOptionalString(obj, "author", MAX_AUTHOR, fileName)
        if (authorErr != null) return YuyuThemeParseResult.Error(authorErr)

        val (version, versionErr) = parseOptionalString(obj, "version", MAX_VERSION, fileName)
        if (versionErr != null) return YuyuThemeParseResult.Error(versionErr)
        if (version != null && !VERSION_REGEX.matches(version)) {
            return fail("invalid-field", fileName, path = "version")
        }

        var license: String? = null
        var description: String? = null
        var preview: String? = null
        val ignored = mutableListOf<String>()
        val assetRefs = mutableListOf<YuyuThemeAssetRef>()

        fun addIgnored(entry: String) {
            if (ignored.size < MAX_IGNORED) ignored.add(entry)
        }

        val allowedTop = if (isV2) TOP_KEYS_V2 else TOP_KEYS_V1
        for (key in obj.keys) {
            if (key !in allowedTop) addIgnored(key)
        }

        if (isV2) {
            val (lic, licErr) = parseOptionalString(obj, "license", MAX_LICENSE, fileName)
            if (licErr != null) return YuyuThemeParseResult.Error(licErr)
            license = lic

            val (desc, descErr) = parseOptionalString(obj, "description", MAX_DESCRIPTION, fileName)
            if (descErr != null) return YuyuThemeParseResult.Error(descErr)
            description = desc

            obj["preview"]?.takeIf { it !is JsonNull }?.let { el ->
                val prim = el as? JsonPrimitive
                val raw = prim?.takeIf { it.isString }?.content
                    ?: return fail("invalid-field", fileName, path = "preview")
                val norm = YuyuThemePath.normalizeAssetPath(raw)
                    ?: return fail("unsafe-path", fileName, path = "preview")
                preview = norm
                assetRefs.add(YuyuThemeAssetRef(norm, setOf(YuyuThemeAssetKind.IMAGE), "preview"))
            }
        }

        // Fonts
        val fonts: YuyuThemeFonts? = obj["fonts"]?.takeIf { it !is JsonNull }?.let { el ->
            parseFonts(el, isV2, fileName, assetRefs, ::addIgnored)
                ?: return fail("invalid-field", fileName, path = "fonts")
        }

        // Top-level value tokens (v2)
        val topTokens: Map<String, YuyuThemeTokenValue>? = if (isV2) {
            obj["tokens"]?.takeIf { it !is JsonNull }?.let { el ->
                val parsed = parseValueTokens(el, "tokens", fileName, ::addIgnored)
                if (parsed.second != null) return YuyuThemeParseResult.Error(parsed.second!!)
                parsed.first
            }
        } else {
            null
        }

        // Top-level backgrounds (v2)
        val topBackgrounds: Map<String, YuyuThemeBackground>? = if (isV2) {
            obj["backgrounds"]?.takeIf { it !is JsonNull }?.let { el ->
                val parsed = parseBackgrounds(el, "backgrounds", fileName, assetRefs, ::addIgnored)
                if (parsed.second != null) return YuyuThemeParseResult.Error(parsed.second!!)
                parsed.first
            }
        } else {
            null
        }

        // Top-level window (v2)
        val topWindow: YuyuThemeWindowStyle? = if (isV2) {
            obj["window"]?.takeIf { it !is JsonNull }?.let { el ->
                val parsed = parseWindowStyle(el, "window", fileName)
                if (parsed.second != null) return YuyuThemeParseResult.Error(parsed.second!!)
                parsed.first
            }
        } else {
            null
        }

        // Top-level icons (v2)
        val topIcons: YuyuThemeIcons? = if (isV2) {
            obj["icons"]?.takeIf { it !is JsonNull }?.let { el ->
                val parsed = parseIcons(el, "icons", fileName, assetRefs)
                if (parsed.second != null) return YuyuThemeParseResult.Error(parsed.second!!)
                parsed.first
            }
        } else {
            null
        }

        // Top-level sounds (v2)
        val topSounds: Map<String, String>? = if (isV2) {
            obj["sounds"]?.takeIf { it !is JsonNull }?.let { el ->
                val parsed = parseSounds(el, fileName, assetRefs, ::addIgnored)
                if (parsed.second != null) return YuyuThemeParseResult.Error(parsed.second!!)
                parsed.first
            }
        } else {
            null
        }

        // Variants: Format 1 requires both light & dark; Format 2 requires at least one.
        val lightEl = obj["light"]?.takeIf { it !is JsonNull }
        val darkEl = obj["dark"]?.takeIf { it !is JsonNull }
        if (!isV2) {
            if (lightEl == null) return fail("missing-variant", fileName, variant = "light")
            if (darkEl == null) return fail("missing-variant", fileName, variant = "dark")
        } else {
            if (lightEl == null && darkEl == null) {
                return fail("missing-variant", fileName, variant = "dark")
            }
        }

        val lightVariant = lightEl?.let {
            val parsed = parseVariant(it, "light", isV2, fileName, assetRefs, ::addIgnored)
            if (parsed.second != null) return YuyuThemeParseResult.Error(parsed.second!!)
            parsed.first
        }
        val darkVariant = darkEl?.let {
            val parsed = parseVariant(it, "dark", isV2, fileName, assetRefs, ::addIgnored)
            if (parsed.second != null) return YuyuThemeParseResult.Error(parsed.second!!)
            parsed.first
        }

        val customFontFamilies = fonts?.faces.orEmpty().map { it.family }.toSet()
        val parsedOptions: List<YuyuThemeOption>? = if (isV2) {
            obj["options"]?.takeIf { it !is JsonNull }?.let { el ->
                val parsed = parseOptions(el, customFontFamilies, fileName, assetRefs, ::addIgnored)
                if (parsed.second != null) return YuyuThemeParseResult.Error(parsed.second!!)
                parsed.first.takeIf { it.isNotEmpty() }
            }
        } else {
            null
        }

        val definition = YuyuThemeDefinition(
            format = formatNum,
            name = name,
            author = author,
            version = version,
            license = license,
            description = description,
            preview = preview,
            fonts = fonts,
            tokens = topTokens,
            backgrounds = topBackgrounds,
            window = topWindow,
            icons = topIcons,
            sounds = topSounds,
            options = parsedOptions,
            light = lightVariant,
            dark = darkVariant,
        )
        return YuyuThemeParseResult.Ok(
            YuyuParsedThemeManifest(
                theme = definition,
                format = formatNum,
                ignored = ignored,
                assetRefs = assetRefs,
            ),
        )
    }

    private fun parseFonts(
        el: JsonElement,
        isV2: Boolean,
        file: String,
        assetRefs: MutableList<YuyuThemeAssetRef>,
        addIgnored: (String) -> Unit,
    ): YuyuThemeFonts? {
        val obj = el as? JsonObject ?: return null
        val allowed = if (isV2) setOf("ui", "prose", "code", "heading", "faces") else setOf("ui", "prose", "code")
        for (k in obj.keys) {
            if (k !in allowed) addIgnored("fonts.$k")
        }

        val faces = mutableListOf<YuyuThemeFontFace>()
        val declaredFamilies = mutableSetOf<String>()
        if (isV2 && obj["faces"] != null && obj["faces"] !is JsonNull) {
            val arr = obj["faces"] as? JsonArray ?: return null
            if (arr.size > MAX_FONT_FACES) return null
            for ((idx, item) in arr.withIndex()) {
                val fObj = item as? JsonObject ?: return null
                val family = (fObj["family"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                    ?: return null
                if (!FONT_FAMILY_REGEX.matches(family)) return null
                val rawSrc = (fObj["src"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: return null
                val normSrc = YuyuThemePath.normalizeAssetPath(rawSrc) ?: return null
                if (YuyuThemePath.isDisallowedFont(normSrc)) return null
                val weight = fObj["weight"]?.takeIf { it !is JsonNull }?.let { wEl ->
                    parseFontWeight(wEl) ?: return null
                }
                val style = fObj["style"]?.takeIf { it !is JsonNull }?.let { sEl ->
                    val s = (sEl as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.lowercase(Locale.ROOT)
                    if (s != null && s in FONT_STYLES) s else return null
                }
                faces.add(YuyuThemeFontFace(family = family, src = normSrc, weight = weight, style = style))
                declaredFamilies.add(family)
                assetRefs.add(YuyuThemeAssetRef(normSrc, setOf(YuyuThemeAssetKind.FONT), "fonts.faces[$idx].src"))
            }
        }

        fun roleValue(role: String, bundled: Set<String>): String? {
            val raw = obj[role]?.takeIf { it !is JsonNull } ?: return null
            val prim = raw as? JsonPrimitive ?: return ""
            if (!prim.isString) return ""
            val v = prim.content.trim()
            if (v in bundled) return v
            if (isV2 && (v in declaredFamilies || FONT_FAMILY_REGEX.matches(v))) return v
            return ""
        }

        val ui = roleValue("ui", YuyuThemeConstants.bundledUiFonts)
        if (ui == "") return null
        val prose = roleValue("prose", YuyuThemeConstants.bundledProseFonts)
        if (prose == "") return null
        val code = roleValue("code", YuyuThemeConstants.bundledCodeFonts)
        if (code == "") return null
        val heading = if (isV2) {
            val h = roleValue("heading", YuyuThemeConstants.bundledUiFonts)
            if (h == "") return null
            h
        } else {
            null
        }
        return YuyuThemeFonts(
            ui = ui,
            prose = prose,
            code = code,
            heading = heading,
            faces = faces.takeIf { it.isNotEmpty() },
        )
    }

    private fun parseFontWeight(el: JsonElement): String? {
        val prim = el as? JsonPrimitive ?: return null
        if (!prim.isString) {
            val n = prim.doubleOrNull ?: return null
            if (!n.isFinite()) return null
            return n.coerceIn(1.0, 1000.0).toInt().toString()
        }
        val parts = prim.content.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (parts.isEmpty() || parts.size > 2) return null
        val nums = parts.map { part ->
            val v = part.toIntOrNull() ?: return null
            v.coerceIn(1, 1000)
        }
        return if (nums.size == 2 && nums[0] > nums[1]) "${nums[1]} ${nums[0]}" else nums.joinToString(" ")
    }

    private fun parseValueTokens(
        el: JsonElement,
        basePath: String,
        file: String,
        addIgnored: (String) -> Unit,
    ): Pair<Map<String, YuyuThemeTokenValue>, ThemeFileError?> {
        val obj = el as? JsonObject
            ?: return emptyMap<String, YuyuThemeTokenValue>() to
                ThemeFileError("invalid-field", path = basePath, file = file, line = 1)
        val out = LinkedHashMap<String, YuyuThemeTokenValue>()
        for ((key, raw) in obj) {
            if (raw is JsonNull) continue
            val spec = YuyuThemeValueTokenSpec.all[key]
            if (spec == null) {
                addIgnored("$basePath.$key")
                continue
            }
            val parsed = validateTokenValue(raw, spec)
                ?: return emptyMap<String, YuyuThemeTokenValue>() to
                    ThemeFileError("invalid-field", path = "$basePath.$key", file = file, line = 1)
            out[key] = parsed
        }
        return out to null
    }

    private fun validateTokenValue(el: JsonElement, spec: YuyuThemeValueTokenSpec): YuyuThemeTokenValue? {
        val prim = el as? JsonPrimitive ?: return null
        return when (spec) {
            is YuyuThemeValueTokenSpec.Length -> {
                val px = if (prim.isString) {
                    YuyuThemeTokenValue.Text(prim.content).lengthPx
                } else {
                    prim.doubleOrNull?.takeIf { it.isFinite() }
                } ?: return null
                YuyuThemeTokenValue.Number(px.coerceIn(spec.min, spec.max))
            }
            is YuyuThemeValueTokenSpec.Number -> {
                if (prim.isString) return null
                val num = prim.doubleOrNull?.takeIf { it.isFinite() } ?: return null
                YuyuThemeTokenValue.Number(num.coerceIn(spec.min, spec.max))
            }
            is YuyuThemeValueTokenSpec.EnumValues -> {
                if (!prim.isString) return null
                val v = prim.content.trim()
                if (v in spec.values) YuyuThemeTokenValue.Text(v) else null
            }
            is YuyuThemeValueTokenSpec.Shadow -> {
                if (!prim.isString) return null
                val v = prim.content.trim()
                if (v.isEmpty() || v.length > MAX_SHADOW || hasControlChar(v)) return null
                YuyuThemeTokenValue.Text(v)
            }
        }
    }

    private fun parseBackgrounds(
        el: JsonElement,
        basePath: String,
        file: String,
        assetRefs: MutableList<YuyuThemeAssetRef>,
        addIgnored: (String) -> Unit,
    ): Pair<Map<String, YuyuThemeBackground>, ThemeFileError?> {
        val obj = el as? JsonObject
            ?: return emptyMap<String, YuyuThemeBackground>() to
                ThemeFileError("invalid-field", path = basePath, file = file, line = 1)
        val out = LinkedHashMap<String, YuyuThemeBackground>()
        for ((regionKey, raw) in obj) {
            if (raw is JsonNull) continue
            val region = YuyuThemeBackgroundRegion.fromWire(regionKey)
            if (region == null) {
                addIgnored("$basePath.$regionKey")
                continue
            }
            val bgObj = raw as? JsonObject
                ?: return emptyMap<String, YuyuThemeBackground>() to
                    ThemeFileError("invalid-field", path = "$basePath.$regionKey", file = file, line = 1)
            val rawSrc = (bgObj["src"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: return emptyMap<String, YuyuThemeBackground>() to
                    ThemeFileError("invalid-field", path = "$basePath.$regionKey.src", file = file, line = 1)
            val normSrc = YuyuThemePath.normalizeAssetPath(rawSrc)
                ?: return emptyMap<String, YuyuThemeBackground>() to
                    ThemeFileError("unsafe-path", path = "$basePath.$regionKey.src", file = file, line = 1)
            val fit = bgObj["fit"]?.takeIf { it !is JsonNull }?.let { fEl ->
                val fStr = (fEl as? JsonPrimitive)?.takeIf { it.isString }?.content
                YuyuThemeBackgroundFit.fromWire(fStr)
                    ?: return emptyMap<String, YuyuThemeBackground>() to
                        ThemeFileError("invalid-field", path = "$basePath.$regionKey.fit", file = file, line = 1)
            }
            val position = bgObj["position"]?.takeIf { it !is JsonNull }?.let { pEl ->
                val pStr = (pEl as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?.trim()?.lowercase(Locale.ROOT)?.replace(Regex("\\s+"), " ")
                val valid = when {
                    pStr == null -> null
                    pStr in POSITION_KEYWORDS -> pStr
                    else -> POSITION_PERCENT.matchEntire(pStr)?.let { m ->
                        val x = m.groupValues[1].toDoubleOrNull()?.coerceIn(0.0, 100.0) ?: return@let null
                        val y = m.groupValues[2].toDoubleOrNull()?.coerceIn(0.0, 100.0) ?: return@let null
                        "$x% $y%"
                    }
                }
                valid ?: return emptyMap<String, YuyuThemeBackground>() to
                    ThemeFileError("invalid-field", path = "$basePath.$regionKey.position", file = file, line = 1)
            }
            val overlay = bgObj["overlay"]?.takeIf { it !is JsonNull }?.let { oEl ->
                val oStr = (oEl as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                if (oStr == null || oStr.length > MAX_COLOR || ThemeColorRGBA.parse(oStr) == null) {
                    return emptyMap<String, YuyuThemeBackground>() to
                        ThemeFileError("invalid-color", path = "$basePath.$regionKey.overlay", file = file, line = 1)
                }
                oStr
            }
            val overlayOpacity = bgObj["overlayOpacity"]?.takeIf { it !is JsonNull }?.let { opEl ->
                val n = (opEl as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
                    ?: return emptyMap<String, YuyuThemeBackground>() to
                        ThemeFileError("invalid-field", path = "$basePath.$regionKey.overlayOpacity", file = file, line = 1)
                n.coerceIn(0.0, 1.0)
            }
            val blur = bgObj["blur"]?.takeIf { it !is JsonNull }?.let { bEl ->
                val prim = bEl as? JsonPrimitive
                val px = when {
                    prim == null -> null
                    prim.isString -> YuyuThemeTokenValue.Text(prim.content).lengthPx
                    else -> prim.doubleOrNull?.takeIf { it.isFinite() }
                } ?: return emptyMap<String, YuyuThemeBackground>() to
                    ThemeFileError("invalid-field", path = "$basePath.$regionKey.blur", file = file, line = 1)
                px.coerceIn(0.0, 64.0)
            }
            val opacity = bgObj["opacity"]?.takeIf { it !is JsonNull }?.let { opEl ->
                val n = (opEl as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
                    ?: return emptyMap<String, YuyuThemeBackground>() to
                        ThemeFileError("invalid-field", path = "$basePath.$regionKey.opacity", file = file, line = 1)
                n.coerceIn(0.0, 1.0)
            }
            out[region.wireValue] = YuyuThemeBackground(
                src = normSrc,
                fit = fit,
                position = position,
                overlay = overlay,
                overlayOpacity = overlayOpacity,
                blur = blur,
                opacity = opacity,
            )
            assetRefs.add(
                YuyuThemeAssetRef(
                    asset = normSrc,
                    kinds = setOf(YuyuThemeAssetKind.IMAGE, YuyuThemeAssetKind.SVG, YuyuThemeAssetKind.VIDEO),
                    path = "$basePath.$regionKey.src",
                ),
            )
        }
        return out to null
    }

    private fun parseWindowStyle(
        el: JsonElement,
        basePath: String,
        file: String,
    ): Pair<YuyuThemeWindowStyle?, ThemeFileError?> {
        val obj = el as? JsonObject
            ?: return null to ThemeFileError("invalid-field", path = basePath, file = file, line = 1)
        val material = obj["material"]?.takeIf { it !is JsonNull }?.let { mEl ->
            val m = (mEl as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
            if (m != null && m in WINDOW_MATERIALS) m
            else return null to ThemeFileError("invalid-field", path = "$basePath.material", file = file, line = 1)
        }
        val opacity = obj["opacity"]?.takeIf { it !is JsonNull }?.let { oEl ->
            val n = (oEl as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
                ?: return null to ThemeFileError("invalid-field", path = "$basePath.opacity", file = file, line = 1)
            n.coerceIn(0.2, 1.0)
        }
        return YuyuThemeWindowStyle(material = material, opacity = opacity) to null
    }

    private fun parseIcons(
        el: JsonElement,
        basePath: String,
        file: String,
        assetRefs: MutableList<YuyuThemeAssetRef>,
    ): Pair<YuyuThemeIcons?, ThemeFileError?> {
        val obj = el as? JsonObject
            ?: return null to ThemeFileError("invalid-field", path = basePath, file = file, line = 1)

        fun assetPath(key: String, kinds: Set<YuyuThemeAssetKind>): Pair<String?, ThemeFileError?> {
            val rawEl = obj[key]?.takeIf { it !is JsonNull } ?: return null to null
            val raw = (rawEl as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: return null to ThemeFileError("invalid-field", path = "$basePath.$key", file = file, line = 1)
            val norm = YuyuThemePath.normalizeAssetPath(raw)
                ?: return null to ThemeFileError("unsafe-path", path = "$basePath.$key", file = file, line = 1)
            assetRefs.add(YuyuThemeAssetRef(norm, kinds, "$basePath.$key"))
            return norm to null
        }

        fun iconMap(key: String): Pair<Map<String, String>?, ThemeFileError?> {
            val rawEl = obj[key]?.takeIf { it !is JsonNull } ?: return null to null
            val mObj = rawEl as? JsonObject
                ?: return null to ThemeFileError("invalid-field", path = "$basePath.$key", file = file, line = 1)
            if (mObj.size > MAX_ICON_MAP) {
                return null to ThemeFileError("invalid-field", path = "$basePath.$key", file = file, line = 1)
            }
            val map = LinkedHashMap<String, String>()
            for ((k, v) in mObj) {
                if (!ICON_KEY_REGEX.matches(k)) {
                    return null to ThemeFileError("invalid-field", path = "$basePath.$key.$k", file = file, line = 1)
                }
                val raw = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: return null to ThemeFileError("invalid-field", path = "$basePath.$key.$k", file = file, line = 1)
                val norm = YuyuThemePath.normalizeAssetPath(raw)
                    ?: return null to ThemeFileError("unsafe-path", path = "$basePath.$key.$k", file = file, line = 1)
                map[k] = norm
                assetRefs.add(
                    YuyuThemeAssetRef(norm, setOf(YuyuThemeAssetKind.SVG, YuyuThemeAssetKind.IMAGE), "$basePath.$key.$k"),
                )
            }
            return map to null
        }

        val (app, appErr) = assetPath("app", setOf(YuyuThemeAssetKind.IMAGE, YuyuThemeAssetKind.SVG))
        if (appErr != null) return null to appErr
        val (tray, trayErr) = assetPath("tray", setOf(YuyuThemeAssetKind.IMAGE, YuyuThemeAssetKind.SVG))
        if (trayErr != null) return null to trayErr
        val (ui, uiErr) = iconMap("ui")
        if (uiErr != null) return null to uiErr
        val (files, filesErr) = iconMap("files")
        if (filesErr != null) return null to filesErr
        val (folders, foldersErr) = iconMap("folders")
        if (foldersErr != null) return null to foldersErr

        return YuyuThemeIcons(app = app, tray = tray, ui = ui, files = files, folders = folders) to null
    }

    private fun parseSounds(
        el: JsonElement,
        file: String,
        assetRefs: MutableList<YuyuThemeAssetRef>,
        addIgnored: (String) -> Unit,
    ): Pair<Map<String, String>, ThemeFileError?> {
        val obj = el as? JsonObject
            ?: return emptyMap<String, String>() to ThemeFileError("invalid-field", path = "sounds", file = file, line = 1)
        val out = LinkedHashMap<String, String>()
        for ((key, raw) in obj) {
            if (raw is JsonNull) continue
            val scenario = YuyuNotificationSoundScenario.fromWire(key)
            if (scenario == null) {
                addIgnored("sounds.$key")
                continue
            }
            val rawPath = (raw as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: return emptyMap<String, String>() to
                    ThemeFileError("invalid-field", path = "sounds.$key", file = file, line = 1)
            val norm = YuyuThemePath.normalizeAssetPath(rawPath)
                ?: return emptyMap<String, String>() to
                    ThemeFileError("unsafe-path", path = "sounds.$key", file = file, line = 1)
            out[scenario.wireValue] = norm
            assetRefs.add(YuyuThemeAssetRef(norm, setOf(YuyuThemeAssetKind.AUDIO), "sounds.$key"))
        }
        return out to null
    }

    private fun parseVariant(
        el: JsonElement,
        modeName: String,
        isV2: Boolean,
        file: String,
        assetRefs: MutableList<YuyuThemeAssetRef>,
        addIgnored: (String) -> Unit,
    ): Pair<YuyuThemeVariant, ThemeFileError?> {
        val obj = el as? JsonObject
            ?: return YuyuThemeVariant() to ThemeFileError("invalid-field", path = modeName, file = file, line = 1)
        val allowed = if (isV2) {
            setOf("colors", "tokens", "code", "backgrounds", "window", "icons")
        } else {
            setOf("colors", "code")
        }
        for (k in obj.keys) {
            if (k !in allowed) addIgnored("$modeName.$k")
        }

        val colorsEl = obj["colors"]
        val colorsObj = colorsEl as? JsonObject
            ?: return YuyuThemeVariant() to
                ThemeFileError("invalid-field", path = "$modeName.colors", file = file, line = 1)
        val colors = LinkedHashMap<String, String>()
        for ((token, raw) in colorsObj) {
            if (raw is JsonNull) continue
            if (token !in YuyuThemeConstants.knownColorTokens) {
                addIgnored("$modeName.colors.$token")
                continue
            }
            val str = (raw as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                ?: return YuyuThemeVariant() to
                    ThemeFileError("invalid-color", path = "$modeName.colors.$token", file = file, line = 1)
            val allowsGradient = isV2 && token in YuyuThemeConstants.backgroundColorTokens
            val validColor = str.length <= MAX_COLOR && ThemeColorRGBA.parse(str) != null
            val validGradient = allowsGradient && str.length <= MAX_GRADIENT && ThemeColorRGBA.isSafeGradient(str)
            if (!validColor && !validGradient) {
                return YuyuThemeVariant() to
                    ThemeFileError("invalid-color", path = "$modeName.colors.$token", file = file, line = 1)
            }
            colors[token] = str
        }

        val code = obj["code"]?.takeIf { it !is JsonNull }?.let { cEl ->
            val raw = (cEl as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                ?: return YuyuThemeVariant() to
                    ThemeFileError("invalid-field", path = "$modeName.code", file = file, line = 1)
            if (CODE_THEME_REGEX.matches(raw)) {
                raw
            } else if (isV2) {
                val norm = YuyuThemePath.normalizeAssetPath(raw)
                    ?: return YuyuThemeVariant() to
                        ThemeFileError("invalid-field", path = "$modeName.code", file = file, line = 1)
                assetRefs.add(YuyuThemeAssetRef(norm, setOf(YuyuThemeAssetKind.CODE), "$modeName.code"))
                norm
            } else {
                return YuyuThemeVariant() to
                    ThemeFileError("invalid-field", path = "$modeName.code", file = file, line = 1)
            }
        }

        val variantTokens = if (isV2) {
            obj["tokens"]?.takeIf { it !is JsonNull }?.let { tEl ->
                val parsed = parseValueTokens(tEl, "$modeName.tokens", file, addIgnored)
                if (parsed.second != null) return YuyuThemeVariant() to parsed.second
                parsed.first
            }
        } else {
            null
        }

        val variantBackgrounds = if (isV2) {
            obj["backgrounds"]?.takeIf { it !is JsonNull }?.let { bEl ->
                val parsed = parseBackgrounds(bEl, "$modeName.backgrounds", file, assetRefs, addIgnored)
                if (parsed.second != null) return YuyuThemeVariant() to parsed.second
                parsed.first
            }
        } else {
            null
        }

        val variantWindow = if (isV2) {
            obj["window"]?.takeIf { it !is JsonNull }?.let { wEl ->
                val parsed = parseWindowStyle(wEl, "$modeName.window", file)
                if (parsed.second != null) return YuyuThemeVariant() to parsed.second
                parsed.first
            }
        } else {
            null
        }

        val variantIcons = if (isV2) {
            obj["icons"]?.takeIf { it !is JsonNull }?.let { iEl ->
                val parsed = parseIcons(iEl, "$modeName.icons", file, assetRefs)
                if (parsed.second != null) return YuyuThemeVariant() to parsed.second
                parsed.first
            }
        } else {
            null
        }

        return YuyuThemeVariant(
            colors = colors,
            tokens = variantTokens,
            code = code,
            backgrounds = variantBackgrounds,
            window = variantWindow,
            icons = variantIcons,
        ) to null
    }

    private fun plainOptionText(el: JsonElement?, maxLen: Int): String? {
        val prim = el as? JsonPrimitive ?: return null
        if (!prim.isString) return null
        val trimmed = prim.content.trim()
        if (trimmed.isEmpty() || trimmed.length > maxLen || hasControlChar(trimmed)) return null
        return trimmed
    }

    private fun parseLocalizedOptionText(
        el: JsonElement?,
        maxLen: Int,
        fieldPath: String,
        file: String,
    ): Pair<YuyuThemeLocalizedText?, ThemeFileError?> {
        if (el == null || el is JsonNull) {
            return null to ThemeFileError("invalid-field", path = fieldPath, file = file, line = 1)
        }
        if (el is JsonPrimitive) {
            val text = plainOptionText(el, maxLen)
                ?: return null to ThemeFileError("invalid-field", path = fieldPath, file = file, line = 1)
            return YuyuThemeLocalizedText.Plain(text) to null
        }
        val obj = el as? JsonObject
            ?: return null to ThemeFileError("invalid-field", path = fieldPath, file = file, line = 1)
        if (obj.isEmpty() || obj.size > MAX_OPTION_LOCALES) {
            return null to ThemeFileError("invalid-field", path = fieldPath, file = file, line = 1)
        }
        val out = LinkedHashMap<String, String>(obj.size)
        for ((locale, value) in obj) {
            if (!LOCALE_KEY_REGEX.matches(locale)) {
                return null to ThemeFileError("invalid-field", path = "$fieldPath.$locale", file = file, line = 1)
            }
            val text = plainOptionText(value, maxLen)
                ?: return null to ThemeFileError("invalid-field", path = "$fieldPath.$locale", file = file, line = 1)
            out[locale] = text
        }
        return YuyuThemeLocalizedText.Localized(out) to null
    }

    private fun parseOptionSwatch(
        el: JsonElement,
        fieldPath: String,
        file: String,
    ): Pair<YuyuThemeOptionSwatch?, ThemeFileError?> {
        if (el is JsonPrimitive && el.isString) {
            val trimmed = el.content.trim()
            if (trimmed.length > MAX_COLOR || ThemeColorRGBA.parse(trimmed) == null) {
                return null to ThemeFileError("invalid-color", path = fieldPath, file = file, line = 1)
            }
            return YuyuThemeOptionSwatch.Single(trimmed) to null
        }
        val obj = el as? JsonObject
            ?: return null to ThemeFileError("invalid-color", path = fieldPath, file = file, line = 1)
        val light = (obj["light"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
        if (light == null || light.length > MAX_COLOR || ThemeColorRGBA.parse(light) == null) {
            return null to ThemeFileError("invalid-color", path = "$fieldPath.light", file = file, line = 1)
        }
        val dark = (obj["dark"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
        if (dark == null || dark.length > MAX_COLOR || ThemeColorRGBA.parse(dark) == null) {
            return null to ThemeFileError("invalid-color", path = "$fieldPath.dark", file = file, line = 1)
        }
        return YuyuThemeOptionSwatch.Dual(light = light, dark = dark) to null
    }

    private fun parseOptionBackgrounds(
        el: JsonElement,
        basePath: String,
        file: String,
        assetRefs: MutableList<YuyuThemeAssetRef>,
        addIgnored: (String) -> Unit,
    ): Pair<Map<String, YuyuThemeOptionBackgroundPatch?>, ThemeFileError?> {
        val obj = el as? JsonObject
            ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                ThemeFileError("invalid-field", path = basePath, file = file, line = 1)
        val out = LinkedHashMap<String, YuyuThemeOptionBackgroundPatch?>()
        for ((regionKey, raw) in obj) {
            val region = YuyuThemeBackgroundRegion.fromWire(regionKey)
            if (region == null) {
                addIgnored("$basePath.$regionKey")
                continue
            }
            if (raw is JsonNull) {
                out[region.wireValue] = null
                continue
            }
            val bgObj = raw as? JsonObject
                ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                    ThemeFileError("invalid-field", path = "$basePath.$regionKey", file = file, line = 1)
            for (k in bgObj.keys) {
                if (k !in BG_KEYS) addIgnored("$basePath.$regionKey.$k")
            }
            val src = bgObj["src"]?.let { sEl ->
                val rawSrc = (sEl as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                        ThemeFileError("invalid-field", path = "$basePath.$regionKey.src", file = file, line = 1)
                val norm = YuyuThemePath.normalizeAssetPath(rawSrc)
                    ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                        ThemeFileError("unsafe-path", path = "$basePath.$regionKey.src", file = file, line = 1)
                assetRefs.add(
                    YuyuThemeAssetRef(
                        asset = norm,
                        kinds = setOf(YuyuThemeAssetKind.IMAGE, YuyuThemeAssetKind.SVG, YuyuThemeAssetKind.VIDEO),
                        path = "$basePath.$regionKey.src",
                    ),
                )
                norm
            }
            val fit = bgObj["fit"]?.let { fEl ->
                val fStr = (fEl as? JsonPrimitive)?.takeIf { it.isString }?.content
                YuyuThemeBackgroundFit.fromWire(fStr)
                    ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                        ThemeFileError("invalid-field", path = "$basePath.$regionKey.fit", file = file, line = 1)
            }
            val position = bgObj["position"]?.let { pEl ->
                val pStr = (pEl as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?.trim()?.lowercase(Locale.ROOT)?.replace(Regex("\\s+"), " ")
                val valid = when {
                    pStr == null -> null
                    pStr in POSITION_KEYWORDS -> pStr
                    else -> POSITION_PERCENT.matchEntire(pStr)?.let { m ->
                        val x = m.groupValues[1].toDoubleOrNull()?.coerceIn(0.0, 100.0) ?: return@let null
                        val y = m.groupValues[2].toDoubleOrNull()?.coerceIn(0.0, 100.0) ?: return@let null
                        "$x% $y%"
                    }
                }
                valid ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                    ThemeFileError("invalid-field", path = "$basePath.$regionKey.position", file = file, line = 1)
            }
            var overlay: String? = null
            var clearOverlay = false
            bgObj["overlay"]?.let { oEl ->
                if (oEl is JsonNull) {
                    clearOverlay = true
                } else {
                    val oStr = (oEl as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                    if (oStr == null || oStr.length > MAX_COLOR || ThemeColorRGBA.parse(oStr) == null) {
                        return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                            ThemeFileError("invalid-color", path = "$basePath.$regionKey.overlay", file = file, line = 1)
                    }
                    overlay = oStr
                }
            }
            val overlayOpacity = bgObj["overlayOpacity"]?.let { opEl ->
                val n = (opEl as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
                    ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                        ThemeFileError("invalid-field", path = "$basePath.$regionKey.overlayOpacity", file = file, line = 1)
                n.coerceIn(0.0, 1.0)
            }
            val blur = bgObj["blur"]?.let { bEl ->
                val prim = bEl as? JsonPrimitive
                val px = when {
                    prim == null -> null
                    prim.isString -> YuyuThemeTokenValue.Text(prim.content).lengthPx
                    else -> prim.doubleOrNull?.takeIf { it.isFinite() }
                } ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                    ThemeFileError("invalid-field", path = "$basePath.$regionKey.blur", file = file, line = 1)
                px.coerceIn(0.0, 64.0)
            }
            val opacity = bgObj["opacity"]?.let { opEl ->
                val n = (opEl as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
                    ?: return emptyMap<String, YuyuThemeOptionBackgroundPatch?>() to
                        ThemeFileError("invalid-field", path = "$basePath.$regionKey.opacity", file = file, line = 1)
                n.coerceIn(0.0, 1.0)
            }
            val patch = YuyuThemeOptionBackgroundPatch(
                src = src,
                fit = fit,
                position = position,
                overlay = overlay,
                clearOverlay = clearOverlay,
                overlayOpacity = overlayOpacity,
                blur = blur,
                opacity = opacity,
            )
            if (!patch.isEmpty) {
                out[region.wireValue] = patch
            }
        }
        return out to null
    }

    private fun parseOptionPatch(
        el: JsonElement,
        basePath: String,
        customFontFamilies: Set<String>,
        file: String,
        assetRefs: MutableList<YuyuThemeAssetRef>,
        addIgnored: (String) -> Unit,
    ): Pair<YuyuThemeOptionPatch?, ThemeFileError?> {
        val obj = el as? JsonObject
            ?: return null to ThemeFileError("invalid-field", path = basePath, file = file, line = 1)
        for (k in obj.keys) {
            if (k !in OPTION_PATCH_KEYS) addIgnored("$basePath.$k")
        }

        val fonts: YuyuThemeFonts? = obj["fonts"]?.let { fEl ->
            val fObj = fEl as? JsonObject
                ?: return null to ThemeFileError("invalid-field", path = "$basePath.fonts", file = file, line = 1)
            var ui: String? = null
            var prose: String? = null
            var code: String? = null
            var heading: String? = null
            for ((role, rawFace) in fObj) {
                val allowed = when (role) {
                    "ui" -> YuyuThemeConstants.bundledUiFonts
                    "prose" -> YuyuThemeConstants.bundledProseFonts
                    "code" -> YuyuThemeConstants.bundledCodeFonts
                    "heading" -> YuyuThemeConstants.bundledUiFonts
                    else -> {
                        addIgnored("$basePath.fonts.$role")
                        continue
                    }
                }
                val face = (rawFace as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                if (face == null || (face !in allowed && face !in customFontFamilies)) {
                    return null to ThemeFileError("invalid-field", path = "$basePath.fonts.$role", file = file, line = 1)
                }
                when (role) {
                    "ui" -> ui = face
                    "prose" -> prose = face
                    "code" -> code = face
                    "heading" -> heading = face
                }
            }
            if (ui != null || prose != null || code != null || heading != null) {
                YuyuThemeFonts(ui = ui, prose = prose, code = code, heading = heading)
            } else {
                null
            }
        }

        val tokens = obj["tokens"]?.let { tEl ->
            val parsed = parseValueTokens(tEl, "$basePath.tokens", file, addIgnored)
            if (parsed.second != null) return null to parsed.second
            parsed.first.takeIf { it.isNotEmpty() }
        }

        val backgrounds = obj["backgrounds"]?.let { bEl ->
            val parsed = parseOptionBackgrounds(bEl, "$basePath.backgrounds", file, assetRefs, addIgnored)
            if (parsed.second != null) return null to parsed.second
            parsed.first.takeIf { it.isNotEmpty() }
        }

        var window: YuyuThemeWindowStyle? = null
        var clearWindow = false
        obj["window"]?.let { wEl ->
            if (wEl is JsonNull) {
                clearWindow = true
            } else {
                val wObj = wEl as? JsonObject
                    ?: return null to ThemeFileError("invalid-field", path = "$basePath.window", file = file, line = 1)
                for (k in wObj.keys) {
                    if (k !in WINDOW_KEYS) addIgnored("$basePath.window.$k")
                }
                val parsed = parseWindowStyle(wEl, "$basePath.window", file)
                if (parsed.second != null) return null to parsed.second
                window = parsed.first?.takeIf { it.material != null || it.opacity != null }
            }
        }

        fun parseVariantPatch(modeName: String): Pair<YuyuThemeOptionVariantPatch?, ThemeFileError?> {
            val rawVariant = obj[modeName] ?: return null to null
            val vPath = "$basePath.$modeName"
            val vObj = rawVariant as? JsonObject
                ?: return null to ThemeFileError("invalid-field", path = vPath, file = file, line = 1)
            for (k in vObj.keys) {
                if (k !in OPTION_VARIANT_PATCH_KEYS) addIgnored("$vPath.$k")
            }
            val colors = vObj["colors"]?.let { cEl ->
                val cObj = cEl as? JsonObject
                    ?: return null to ThemeFileError("invalid-field", path = "$vPath.colors", file = file, line = 1)
                val map = LinkedHashMap<String, String>()
                for ((token, rawColor) in cObj) {
                    if (token !in YuyuThemeConstants.knownColorTokens) {
                        addIgnored("$vPath.colors.$token")
                        continue
                    }
                    val str = (rawColor as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                        ?: return null to ThemeFileError("invalid-color", path = "$vPath.colors.$token", file = file, line = 1)
                    val allowsGradient = token in YuyuThemeConstants.backgroundColorTokens
                    val validColor = str.length <= MAX_COLOR && ThemeColorRGBA.parse(str) != null
                    val validGradient = allowsGradient && str.length <= MAX_GRADIENT && ThemeColorRGBA.isSafeGradient(str)
                    if (!validColor && !validGradient) {
                        return null to ThemeFileError("invalid-color", path = "$vPath.colors.$token", file = file, line = 1)
                    }
                    map[token] = str
                }
                map.takeIf { it.isNotEmpty() }
            }

            var code: String? = null
            var clearCode = false
            vObj["code"]?.let { cEl ->
                if (cEl is JsonNull) {
                    clearCode = true
                } else {
                    val raw = (cEl as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                        ?: return null to ThemeFileError("invalid-field", path = "$vPath.code", file = file, line = 1)
                    if (CODE_THEME_REGEX.matches(raw)) {
                        code = raw
                    } else if (raw.startsWith("assets/") || raw.startsWith("./assets/")) {
                        val norm = YuyuThemePath.normalizeAssetPath(raw)
                        if (norm == null || !norm.lowercase(Locale.ROOT).endsWith(".json")) {
                            return null to ThemeFileError("invalid-field", path = "$vPath.code", file = file, line = 1)
                        }
                        assetRefs.add(YuyuThemeAssetRef(norm, setOf(YuyuThemeAssetKind.CODE), "$vPath.code"))
                        code = norm
                    } else {
                        return null to ThemeFileError("invalid-field", path = "$vPath.code", file = file, line = 1)
                    }
                }
            }

            val vTokens = vObj["tokens"]?.let { tEl ->
                val parsed = parseValueTokens(tEl, "$vPath.tokens", file, addIgnored)
                if (parsed.second != null) return null to parsed.second
                parsed.first.takeIf { it.isNotEmpty() }
            }

            val vBackgrounds = vObj["backgrounds"]?.let { bEl ->
                val parsed = parseOptionBackgrounds(bEl, "$vPath.backgrounds", file, assetRefs, addIgnored)
                if (parsed.second != null) return null to parsed.second
                parsed.first.takeIf { it.isNotEmpty() }
            }

            var vWindow: YuyuThemeWindowStyle? = null
            var vClearWindow = false
            vObj["window"]?.let { wEl ->
                if (wEl is JsonNull) {
                    vClearWindow = true
                } else {
                    val wObj = wEl as? JsonObject
                        ?: return null to ThemeFileError("invalid-field", path = "$vPath.window", file = file, line = 1)
                    for (k in wObj.keys) {
                        if (k !in WINDOW_KEYS) addIgnored("$vPath.window.$k")
                    }
                    val parsed = parseWindowStyle(wEl, "$vPath.window", file)
                    if (parsed.second != null) return null to parsed.second
                    vWindow = parsed.first?.takeIf { it.material != null || it.opacity != null }
                }
            }

            val vp = YuyuThemeOptionVariantPatch(
                colors = colors,
                tokens = vTokens,
                code = code,
                clearCode = clearCode,
                backgrounds = vBackgrounds,
                window = vWindow,
                clearWindow = vClearWindow,
            )
            return vp.takeIf { !it.isEmpty } to null
        }

        val (lightPatch, lightErr) = parseVariantPatch("light")
        if (lightErr != null) return null to lightErr
        val (darkPatch, darkErr) = parseVariantPatch("dark")
        if (darkErr != null) return null to darkErr

        val patch = YuyuThemeOptionPatch(
            fonts = fonts,
            tokens = tokens,
            backgrounds = backgrounds,
            window = window,
            clearWindow = clearWindow,
            light = lightPatch,
            dark = darkPatch,
        )
        return patch.takeIf { !it.isEmpty } to null
    }

    private fun parseOptions(
        el: JsonElement,
        customFontFamilies: Set<String>,
        file: String,
        assetRefs: MutableList<YuyuThemeAssetRef>,
        addIgnored: (String) -> Unit,
    ): Pair<List<YuyuThemeOption>, ThemeFileError?> {
        val arr = el as? JsonArray
            ?: return emptyList<YuyuThemeOption>() to
                ThemeFileError("invalid-field", path = "options", file = file, line = 1)
        if (arr.size > YuyuThemeConstants.MAX_OPTIONS) {
            return emptyList<YuyuThemeOption>() to
                ThemeFileError("invalid-field", path = "options", file = file, line = 1)
        }
        val out = mutableListOf<YuyuThemeOption>()
        val seenOptionIds = HashSet<String>(arr.size)

        for ((i, item) in arr.withIndex()) {
            val optPath = "options[$i]"
            val entry = item as? JsonObject
                ?: return emptyList<YuyuThemeOption>() to
                    ThemeFileError("invalid-field", path = optPath, file = file, line = 1)
            for (k in entry.keys) {
                if (k !in OPTION_BASE_KEYS) addIgnored("$optPath.$k")
            }
            val id = (entry["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            if (id == null || !OPTION_ID_REGEX.matches(id) || !seenOptionIds.add(id)) {
                return emptyList<YuyuThemeOption>() to
                    ThemeFileError("invalid-field", path = "$optPath.id", file = file, line = 1)
            }

            val (label, labelErr) = parseLocalizedOptionText(entry["label"], MAX_OPTION_LABEL, "$optPath.label", file)
            if (labelErr != null || label == null) {
                return emptyList<YuyuThemeOption>() to
                    (labelErr ?: ThemeFileError("invalid-field", path = "$optPath.label", file = file, line = 1))
            }

            val description = entry["description"]?.let { descEl ->
                val (desc, descErr) = parseLocalizedOptionText(descEl, MAX_OPTION_DESCRIPTION, "$optPath.description", file)
                if (descErr != null) return emptyList<YuyuThemeOption>() to descErr
                desc
            }

            val type = (entry["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            when (type) {
                "choice" -> {
                    val rawChoices = entry["choices"] as? JsonArray
                    if (rawChoices == null || rawChoices.isEmpty() || rawChoices.size > YuyuThemeConstants.MAX_OPTION_CHOICES) {
                        return emptyList<YuyuThemeOption>() to
                            ThemeFileError("invalid-field", path = "$optPath.choices", file = file, line = 1)
                    }
                    val choices = mutableListOf<YuyuThemeOptionChoice>()
                    val seenValues = HashSet<String>(rawChoices.size)
                    for ((j, cItem) in rawChoices.withIndex()) {
                        val cPath = "$optPath.choices[$j]"
                        val cObj = cItem as? JsonObject
                            ?: return emptyList<YuyuThemeOption>() to
                                ThemeFileError("invalid-field", path = cPath, file = file, line = 1)
                        for (k in cObj.keys) {
                            if (k !in OPTION_CHOICE_KEYS) addIgnored("$cPath.$k")
                        }
                        val value = (cObj["value"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                        if (value == null || !OPTION_ID_REGEX.matches(value) || !seenValues.add(value)) {
                            return emptyList<YuyuThemeOption>() to
                                ThemeFileError("invalid-field", path = "$cPath.value", file = file, line = 1)
                        }
                        val (cLabel, cLabelErr) = parseLocalizedOptionText(cObj["label"], MAX_OPTION_LABEL, "$cPath.label", file)
                        if (cLabelErr != null || cLabel == null) {
                            return emptyList<YuyuThemeOption>() to
                                (cLabelErr ?: ThemeFileError("invalid-field", path = "$cPath.label", file = file, line = 1))
                        }
                        val swatch = cObj["swatch"]?.let { sEl ->
                            val (sw, swErr) = parseOptionSwatch(sEl, "$cPath.swatch", file)
                            if (swErr != null) return emptyList<YuyuThemeOption>() to swErr
                            sw
                        }
                        val patch = cObj["patch"]?.let { pEl ->
                            val (pt, ptErr) = parseOptionPatch(pEl, "$cPath.patch", customFontFamilies, file, assetRefs, addIgnored)
                            if (ptErr != null) return emptyList<YuyuThemeOption>() to ptErr
                            pt
                        }
                        choices.add(YuyuThemeOptionChoice(value = value, label = cLabel, swatch = swatch, patch = patch))
                    }
                    val defaultVal = (entry["default"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    if (defaultVal == null || defaultVal !in seenValues) {
                        return emptyList<YuyuThemeOption>() to
                            ThemeFileError("invalid-field", path = "$optPath.default", file = file, line = 1)
                    }
                    out.add(
                        YuyuThemeOption.Choice(
                            id = id,
                            label = label,
                            description = description,
                            default = defaultVal,
                            choices = choices,
                        ),
                    )
                }
                "toggle" -> {
                    val defaultVal = (entry["default"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
                        ?: return emptyList<YuyuThemeOption>() to
                            ThemeFileError("invalid-field", path = "$optPath.default", file = file, line = 1)
                    val whenTrue = entry["whenTrue"]?.let { pEl ->
                        val (pt, ptErr) = parseOptionPatch(pEl, "$optPath.whenTrue", customFontFamilies, file, assetRefs, addIgnored)
                        if (ptErr != null) return emptyList<YuyuThemeOption>() to ptErr
                        pt
                    }
                    val whenFalse = entry["whenFalse"]?.let { pEl ->
                        val (pt, ptErr) = parseOptionPatch(pEl, "$optPath.whenFalse", customFontFamilies, file, assetRefs, addIgnored)
                        if (ptErr != null) return emptyList<YuyuThemeOption>() to ptErr
                        pt
                    }
                    out.add(
                        YuyuThemeOption.Toggle(
                            id = id,
                            label = label,
                            description = description,
                            default = defaultVal,
                            whenTrue = whenTrue,
                            whenFalse = whenFalse,
                        ),
                    )
                }
                "range" -> {
                    val target = (entry["target"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    val bounds = target?.let { YuyuThemeOptions.rangeBounds(it) }
                    if (target == null || bounds == null) {
                        return emptyList<YuyuThemeOption>() to
                            ThemeFileError("invalid-field", path = "$optPath.target", file = file, line = 1)
                    }
                    val rawMin = (entry["min"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
                        ?: return emptyList<YuyuThemeOption>() to
                            ThemeFileError("invalid-field", path = "$optPath.min", file = file, line = 1)
                    val rawMax = (entry["max"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
                        ?: return emptyList<YuyuThemeOption>() to
                            ThemeFileError("invalid-field", path = "$optPath.max", file = file, line = 1)
                    val rawDefault = (entry["default"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
                        ?: return emptyList<YuyuThemeOption>() to
                            ThemeFileError("invalid-field", path = "$optPath.default", file = file, line = 1)
                    val minVal = rawMin.coerceIn(bounds.start, bounds.endInclusive)
                    val maxVal = rawMax.coerceIn(bounds.start, bounds.endInclusive)
                    if (minVal >= maxVal) {
                        return emptyList<YuyuThemeOption>() to
                            ThemeFileError("invalid-field", path = "$optPath.max", file = file, line = 1)
                    }
                    val step = entry["step"]?.let { sEl ->
                        val s = (sEl as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() && it > 0.0 }
                            ?: return emptyList<YuyuThemeOption>() to
                                ThemeFileError("invalid-field", path = "$optPath.step", file = file, line = 1)
                        s
                    }
                    val unit = entry["unit"]?.let { uEl ->
                        plainOptionText(uEl, MAX_OPTION_UNIT)
                            ?: return emptyList<YuyuThemeOption>() to
                                ThemeFileError("invalid-field", path = "$optPath.unit", file = file, line = 1)
                    }
                    out.add(
                        YuyuThemeOption.Range(
                            id = id,
                            label = label,
                            description = description,
                            default = rawDefault.coerceIn(minVal, maxVal),
                            min = minVal,
                            max = maxVal,
                            step = step,
                            unit = unit,
                            target = target,
                        ),
                    )
                }
                else -> {
                    return emptyList<YuyuThemeOption>() to
                        ThemeFileError("invalid-field", path = "$optPath.type", file = file, line = 1)
                }
            }
        }
        return out to null
    }

    /**
     * Validates a complete Format 1 or Format 2 theme package (`theme.json`, optional `theme.css`,
     * optional `assets/...`) before installation.
     */
    fun validatePackage(files: List<YuyuThemePackageFile>): YuyuThemePackageResult {
        if (files.isEmpty()) {
            return YuyuThemePackageResult.Error(ThemeFileError("not-package", file = "theme.json", line = 1))
        }
        if (files.size > YuyuThemeConstants.MAX_PACKAGE_FILES) {
            return YuyuThemePackageResult.Error(ThemeFileError("too-large", file = "theme.json", line = 1))
        }

        val ordered = files.sortedBy { it.path }
        val seen = HashSet<String>(ordered.size)
        var totalBytes = 0L
        var manifestFile: YuyuThemePackageFile? = null
        var cssFile: YuyuThemePackageFile? = null
        val assetEntries = mutableListOf<Triple<YuyuThemePackageFile, YuyuThemeAssetKind, String>>()

        for (entry in ordered) {
            if (!YuyuThemePath.safePackagePath(entry.path)) {
                return YuyuThemePackageResult.Error(
                    ThemeFileError("unsafe-path", file = entry.path.take(200), line = 1),
                )
            }
            val key = Normalizer.normalize(entry.path, Normalizer.Form.NFC).lowercase(Locale.ROOT)
            if (!seen.add(key)) {
                return YuyuThemePackageResult.Error(ThemeFileError("unsafe-path", file = entry.path, line = 1))
            }
            totalBytes += entry.data.size
            if (totalBytes > YuyuThemeConstants.MAX_PACKAGE_BYTES) {
                return YuyuThemePackageResult.Error(ThemeFileError("too-large", file = entry.path, line = 1))
            }
            when {
                entry.path == "theme.json" -> {
                    if (entry.data.size > YuyuThemeConstants.MAX_BYTES) {
                        return YuyuThemePackageResult.Error(
                            ThemeFileError("file-too-large", file = "theme.json", line = 1),
                        )
                    }
                    manifestFile = entry
                }
                entry.path == "theme.css" -> {
                    if (entry.data.size > YuyuThemeConstants.MAX_CSS_BYTES) {
                        return YuyuThemePackageResult.Error(
                            ThemeFileError("file-too-large", file = "theme.css", line = 1),
                        )
                    }
                    cssFile = entry
                }
                entry.path.startsWith("assets/") -> {
                    if (YuyuThemePath.isDisallowedFont(entry.path)) {
                        return YuyuThemePackageResult.Error(
                            ThemeFileError("invalid-font", file = entry.path, line = 1),
                        )
                    }
                    val classified = YuyuThemePath.classifyAsset(entry.path)
                        ?: return YuyuThemePackageResult.Error(
                            ThemeFileError("disallowed-file", file = entry.path, line = 1),
                        )
                    assetEntries.add(Triple(entry, classified.first, classified.second))
                }
                else -> {
                    return YuyuThemePackageResult.Error(
                        ThemeFileError("disallowed-file", file = entry.path, line = 1),
                    )
                }
            }
        }

        val manifest = manifestFile
            ?: return YuyuThemePackageResult.Error(ThemeFileError("not-package", file = "theme.json", line = 1))
        val manifestText = YuyuThemePath.decodeUtf8Strict(manifest.data)
            ?: return YuyuThemePackageResult.Error(ThemeFileError("not-json", file = "theme.json", line = 1))

        val parsed = when (val res = parseManifest(manifestText, fileName = "theme.json")) {
            is YuyuThemeParseResult.Error -> return YuyuThemePackageResult.Error(res.error)
            is YuyuThemeParseResult.Ok -> res.manifest
        }

        if (parsed.format == YuyuThemeConstants.FORMAT_V1) {
            val extra = cssFile?.path ?: assetEntries.firstOrNull()?.first?.path
            if (extra != null) {
                return YuyuThemePackageResult.Error(ThemeFileError("disallowed-file", file = extra, line = 1))
            }
        }

        if (cssFile != null && YuyuThemePath.decodeUtf8Strict(cssFile.data) == null) {
            return YuyuThemePackageResult.Error(ThemeFileError("css-syntax", file = "theme.css", line = 1))
        }

        val assets = LinkedHashMap<String, YuyuThemeAssetKind>()
        for ((file, kind, ext) in assetEntries) {
            if (file.data.size > YuyuThemePath.maxBytes(kind)) {
                return YuyuThemePackageResult.Error(
                    ThemeFileError("file-too-large", file = file.path, line = 1),
                )
            }
            if (!YuyuThemePath.validAssetMagic(kind, ext, file.data)) {
                val errCode = when (kind) {
                    YuyuThemeAssetKind.FONT -> "invalid-font"
                    YuyuThemeAssetKind.SVG -> "unsafe-svg"
                    else -> "invalid-asset"
                }
                return YuyuThemePackageResult.Error(ThemeFileError(errCode, file = file.path, line = 1))
            }
            assets[file.path] = kind
        }

        for (ref in parsed.assetRefs) {
            val foundKind = assets[ref.asset]
                ?: return YuyuThemePackageResult.Error(
                    ThemeFileError("missing-asset", asset = ref.asset, path = ref.path, file = "theme.json", line = 1),
                )
            if (foundKind !in ref.kinds) {
                val code = if (ref.kinds.size == 1 && YuyuThemeAssetKind.FONT in ref.kinds) {
                    "invalid-font"
                } else {
                    "invalid-asset"
                }
                return YuyuThemePackageResult.Error(
                    ThemeFileError(code, path = ref.path, file = "theme.json", line = 1),
                )
            }
        }

        return YuyuThemePackageResult.Ok(
            YuyuValidatedThemePackage(
                theme = parsed.theme,
                format = parsed.format,
                ignored = parsed.ignored,
                hasCss = cssFile != null,
                assets = assets,
                files = ordered,
            ),
        )
    }

    /**
     * Safely extracts files from a `.zip` theme package with zip-bomb caps and single top-level
     * directory normalization, returning `null` error or list of [YuyuThemePackageFile].
     */
    fun extractZipPackage(zipBytes: ByteArray): Pair<List<YuyuThemePackageFile>?, ThemeFileError?> {
        if (zipBytes.isEmpty()) {
            return null to ThemeFileError("not-package", file = "theme.json", line = 1)
        }
        if (zipBytes.size > YuyuThemeConstants.MAX_PACKAGE_BYTES) {
            return null to ThemeFileError("too-large", file = "theme.json", line = 1)
        }
        val rawEntries = mutableListOf<Pair<String, ByteArray>>()
        var totalBytes = 0L
        try {
            ZipInputStream(ByteArrayInputStream(zipBytes)).use { zis ->
                while (true) {
                    val entry = zis.nextEntry ?: break
                    val rawName = entry.name.replace('\\', '/').trimStart('/')
                    if (rawName.split('/').any { it == ".." }) {
                        return null to ThemeFileError("disallowed-file", file = rawName.take(200), line = 1)
                    }
                    if (entry.isDirectory || rawName.isEmpty() ||
                        rawName.startsWith("__MACOSX/") ||
                        rawName.endsWith("/.DS_Store") ||
                        rawName == ".DS_Store"
                    ) {
                        zis.closeEntry()
                        continue
                    }
                    if (rawEntries.size >= YuyuThemeConstants.MAX_PACKAGE_FILES) {
                        return null to ThemeFileError("too-large", file = rawName.take(200), line = 1)
                    }
                    val out = ByteArrayOutputStream()
                    val buf = ByteArray(8192)
                    while (true) {
                        val read = zis.read(buf)
                        if (read <= 0) break
                        totalBytes += read
                        if (totalBytes > YuyuThemeConstants.MAX_PACKAGE_BYTES) {
                            return null to ThemeFileError("too-large", file = rawName.take(200), line = 1)
                        }
                        out.write(buf, 0, read)
                    }
                    zis.closeEntry()
                    rawEntries.add(rawName to out.toByteArray())
                }
            }
        } catch (_: Throwable) {
            return null to ThemeFileError("not-package", file = "theme.json", line = 1)
        }

        if (rawEntries.isEmpty()) {
            return null to ThemeFileError("not-package", file = "theme.json", line = 1)
        }

        // Strip a single enclosing wrapper folder if every file sits inside it and no root theme.json exists.
        val hasRootManifest = rawEntries.any { it.first == "theme.json" }
        val normalized = if (!hasRootManifest) {
            val firstSegment = rawEntries.first().first.substringBefore('/', "")
            if (firstSegment.isNotEmpty() && rawEntries.all { it.first.startsWith("$firstSegment/") }) {
                rawEntries.map { (path, bytes) ->
                    YuyuThemePackageFile(path.removePrefix("$firstSegment/"), bytes)
                }
            } else {
                rawEntries.map { (path, bytes) -> YuyuThemePackageFile(path, bytes) }
            }
        } else {
            rawEntries.map { (path, bytes) -> YuyuThemePackageFile(path, bytes) }
        }
        return normalized to null
    }
}

// ============================================================================
// Resolved Mobile Radii, Fonts, Backgrounds, and Color Mode Policy
// ============================================================================

/** Clamped corner radii mapped from theme `tokens` onto Android Compose surfaces. */
data class YuyuResolvedRadii(
    val hasCustomRadius: Boolean,
    val card: Double,
    val banner: Double,
    val control: Double,
    val pill: Double,
    val codeBlock: Double,
    val composerCard: Double,
    val composerTray: Double,
    val messageUser: Double,
    val tile: Double,
    val modal: Double,
) {
    companion object {
        val BUILT_IN = YuyuResolvedRadii(
            hasCustomRadius = false,
            card = 15.0,
            banner = 12.0,
            control = 10.0,
            pill = 999.0,
            codeBlock = 10.0,
            composerCard = 20.0,
            composerTray = 18.0,
            messageUser = 16.0,
            tile = 10.0,
            modal = 20.0,
        )

        /** Resolves radii from a merged theme token map, falling back to [BUILT_IN] when omitted. */
        fun resolve(tokens: Map<String, YuyuThemeTokenValue>): YuyuResolvedRadii {
            if (tokens.isEmpty()) return BUILT_IN

            fun read(key: String, min: Double, max: Double): Double? =
                tokens[key]?.lengthPx?.coerceIn(min, max)

            val base = read("radius", 0.0, 24.0)
            val cardTok = read("radius-card", 0.0, 32.0) ?: read("radius-2xl", 0.0, 32.0)
            val xlTok = read("radius-xl", 0.0, 28.0)
            val lgTok = read("radius-lg", 0.0, 24.0)
            val mdTok = read("radius-md", 0.0, 18.0)
            val tileTok = read("radius-tile", 0.0, 24.0)
            val modalTok = read("radius-modal", 0.0, 32.0) ?: read("radius-dialog", 0.0, 32.0)
            val pillTok = read("radius-pill", 0.0, 9999.0)
            val buttonTok = read("button-radius", 0.0, 24.0)
            val codeTok = read("code-block-radius", 0.0, 24.0)
            val composerTok = read("composer-radius", 0.0, 32.0)
            val userMsgTok = read("message-user-radius", 0.0, 32.0)

            val hasAny = listOf(
                base, cardTok, xlTok, lgTok, mdTok, tileTok, modalTok, pillTok, buttonTok, codeTok,
                composerTok, userMsgTok,
            ).any { it != null }
            if (!hasAny) return BUILT_IN

            val scale = if (base != null) (base / 6.0).coerceIn(0.0, 2.5) else null

            fun scaled(builtIn: Double, max: Double): Double =
                if (scale != null) (builtIn * scale).coerceIn(0.0, max) else builtIn

            return YuyuResolvedRadii(
                hasCustomRadius = true,
                card = cardTok ?: scaled(BUILT_IN.card, 28.0),
                banner = lgTok ?: scaled(BUILT_IN.banner, 24.0),
                control = buttonTok ?: mdTok ?: scaled(BUILT_IN.control, 22.0),
                pill = pillTok?.coerceIn(0.0, 999.0) ?: BUILT_IN.pill,
                codeBlock = codeTok ?: xlTok ?: scaled(BUILT_IN.codeBlock, 24.0),
                composerCard = composerTok ?: scaled(BUILT_IN.composerCard, 30.0),
                composerTray = composerTok ?: scaled(BUILT_IN.composerTray, 28.0),
                messageUser = userMsgTok ?: scaled(BUILT_IN.messageUser, 28.0),
                tile = tileTok ?: scaled(BUILT_IN.tile, 22.0),
                modal = modalTok ?: scaled(BUILT_IN.modal, 32.0),
            )
        }
    }
}

/** Resolved font choice for one typography role on Android. */
sealed class YuyuResolvedFontChoice {
    data object Default : YuyuResolvedFontChoice()
    data object System : YuyuResolvedFontChoice()
    data class BuiltIn(val name: String) : YuyuResolvedFontChoice()
    data class PackageFont(val family: String, val assetPath: String) : YuyuResolvedFontChoice()
}

data class YuyuResolvedFonts(
    val ui: YuyuResolvedFontChoice = YuyuResolvedFontChoice.Default,
    val prose: YuyuResolvedFontChoice = YuyuResolvedFontChoice.Default,
    val code: YuyuResolvedFontChoice = YuyuResolvedFontChoice.Default,
    val heading: YuyuResolvedFontChoice = YuyuResolvedFontChoice.Default,
) {
    companion object {
        val BUILT_IN = YuyuResolvedFonts()

        fun resolve(fonts: YuyuThemeFonts?): YuyuResolvedFonts {
            if (fonts == null) return BUILT_IN
            val faceMap = LinkedHashMap<String, YuyuThemeFontFace>()
            fonts.faces.orEmpty().forEach { face ->
                val norm = YuyuThemePath.normalizeAssetPath(face.src) ?: return@forEach
                // Only .ttf and .otf load on Android; .woff2 falls back silently to built-in.
                if (YuyuThemePath.isAndroidLoadableFont(norm) && face.family !in faceMap) {
                    faceMap[face.family] = face.copy(src = norm)
                }
            }

            fun resolveRole(raw: String?, bundled: Set<String>): YuyuResolvedFontChoice {
                val trimmed = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return YuyuResolvedFontChoice.Default
                if (trimmed == "system") return YuyuResolvedFontChoice.System
                if (trimmed in bundled) return YuyuResolvedFontChoice.BuiltIn(trimmed)
                val pkgFace = faceMap[trimmed]
                if (pkgFace != null) return YuyuResolvedFontChoice.PackageFont(pkgFace.family, pkgFace.src)
                return YuyuResolvedFontChoice.Default
            }

            return YuyuResolvedFonts(
                ui = resolveRole(fonts.ui, YuyuThemeConstants.bundledUiFonts),
                prose = resolveRole(fonts.prose, YuyuThemeConstants.bundledProseFonts),
                code = resolveRole(fonts.code, YuyuThemeConstants.bundledCodeFonts),
                heading = resolveRole(fonts.heading, YuyuThemeConstants.bundledUiFonts),
            )
        }
    }
}

/** Resolved background surface entry ready for Compose rendering. */
data class YuyuResolvedBackground(
    val assetPath: String,
    val fit: YuyuThemeBackgroundFit,
    val position: String,
    val opacity: Double,
    val blur: Double,
    val overlay: ThemeColorRGBA?,
    val overlayOpacity: Double,
    val staticOnly: Boolean,
)

/** Complete resolved theme properties for one active theme in a given color mode. */
data class YuyuResolvedTheme(
    val themeId: String,
    val pinnedMode: YuyuThemeMode?,
    val colors: Map<String, ThemeColorRGBA>,
    val radii: YuyuResolvedRadii,
    val fonts: YuyuResolvedFonts,
    val backgrounds: Map<YuyuThemeBackgroundRegion, YuyuResolvedBackground>,
    val sounds: Map<YuyuNotificationSoundScenario, String>,
) {
    companion object {
        val BUILT_IN = YuyuResolvedTheme(
            themeId = YuyuThemeConstants.BUILTIN_ID,
            pinnedMode = null,
            colors = emptyMap(),
            radii = YuyuResolvedRadii.BUILT_IN,
            fonts = YuyuResolvedFonts.BUILT_IN,
            backgrounds = emptyMap(),
            sounds = emptyMap(),
        )
    }
}

// ============================================================================
// Declarative Theme Options Merging (`applyOptions`)
// ============================================================================

/** Pure JVM declarative option resolution and patch merging matching desktop `theme-tweaks.ts`. */
object YuyuThemeOptions {
    private val ALL_MODES = listOf(YuyuThemeMode.LIGHT, YuyuThemeMode.DARK)

    /** Safety bounds for a declarative `range` option target, or `null` when unsupported. */
    fun rangeBounds(
        target: String,
        valueTokens: Map<String, YuyuThemeValueTokenSpec> = YuyuThemeValueTokenSpec.all,
    ): ClosedFloatingPointRange<Double>? {
        if (target == "window.opacity") return 0.2..1.0
        if (target.startsWith("tokens.")) {
            val token = target.removePrefix("tokens.")
            return when (val spec = valueTokens[token]) {
                is YuyuThemeValueTokenSpec.Length -> spec.min..spec.max
                is YuyuThemeValueTokenSpec.Number -> spec.min..spec.max
                else -> null
            }
        }
        if (target.startsWith("backgrounds.")) {
            val parts = target.split('.')
            if (parts.size != 3) return null
            if (YuyuThemeBackgroundRegion.fromWire(parts[1]) == null) return null
            return when (parts[2]) {
                "overlayOpacity", "opacity" -> 0.0..1.0
                "blur" -> 0.0..64.0
                else -> null
            }
        }
        return null
    }

    /** Returns options applicable on mobile (excluding desktop-only options like window opacity / blur). */
    fun mobileVisibleOptions(theme: YuyuThemeDefinition?): List<YuyuThemeOption> =
        theme?.options.orEmpty().filterNot { it.isDesktopOnly }

    /** True when the theme declares at least one desktop-only option that mobile hides. */
    fun hasDesktopOnlyOptions(theme: YuyuThemeDefinition?): Boolean =
        theme?.options.orEmpty().any { it.isDesktopOnly }

    /**
     * Resolves effective values for every option declared on [theme], falling back silently to
     * each option's `default` when a stored value is missing, mismatched, or removed in a newer version.
     */
    fun resolveValues(
        theme: YuyuThemeDefinition?,
        stored: Map<String, YuyuThemeOptionValue>? = null,
    ): Map<String, YuyuThemeOptionValue> {
        val options = theme?.options.orEmpty()
        if (options.isEmpty()) return emptyMap()
        val out = LinkedHashMap<String, YuyuThemeOptionValue>(options.size)
        for (option in options) {
            val candidate = stored?.get(option.id)
            out[option.id] = when (option) {
                is YuyuThemeOption.Choice -> {
                    val str = (candidate as? YuyuThemeOptionValue.Text)?.value
                    if (str != null && option.choices.any { it.value == str }) {
                        YuyuThemeOptionValue.Text(str)
                    } else {
                        YuyuThemeOptionValue.Text(option.default)
                    }
                }
                is YuyuThemeOption.Toggle -> {
                    val bool = (candidate as? YuyuThemeOptionValue.Bool)?.value
                    YuyuThemeOptionValue.Bool(bool ?: option.default)
                }
                is YuyuThemeOption.Range -> {
                    val num = (candidate as? YuyuThemeOptionValue.Num)?.value?.takeIf { it.isFinite() }
                    YuyuThemeOptionValue.Num(num?.coerceIn(option.min, option.max) ?: option.default)
                }
            }
        }
        return out
    }

    /** True when any mobile-visible option on [theme] currently differs from its default value. */
    fun isCustomized(
        theme: YuyuThemeDefinition?,
        stored: Map<String, YuyuThemeOptionValue>? = null,
    ): Boolean {
        val visible = mobileVisibleOptions(theme)
        if (visible.isEmpty()) return false
        val resolved = resolveValues(theme, stored)
        return visible.any { option ->
            val current = resolved[option.id]
            when (option) {
                is YuyuThemeOption.Choice -> (current as? YuyuThemeOptionValue.Text)?.value != option.default
                is YuyuThemeOption.Toggle -> (current as? YuyuThemeOptionValue.Bool)?.value != option.default
                is YuyuThemeOption.Range -> {
                    val v = (current as? YuyuThemeOptionValue.Num)?.value ?: option.default
                    kotlin.math.abs(v - option.default) > 1e-6
                }
            }
        }
    }

    /**
     * Applies [base]'s declarative `options` in declaration order using [stored] values (falling
     * back to each option's `default`). Returns [base] unchanged when no options are declared.
     */
    fun applyOptions(
        base: YuyuThemeDefinition,
        stored: Map<String, YuyuThemeOptionValue>? = null,
    ): YuyuThemeDefinition {
        val options = base.options.orEmpty()
        if (options.isEmpty()) return base
        val resolved = resolveValues(base, stored)
        var current = base
        for (option in options) {
            val value = resolved[option.id] ?: continue
            when (option) {
                is YuyuThemeOption.Choice -> {
                    val chosen = (value as? YuyuThemeOptionValue.Text)?.value ?: continue
                    val match = option.choices.firstOrNull { it.value == chosen }
                    if (match?.patch != null && !match.patch.isEmpty) {
                        current = applyPatchLayer(current, match.patch)
                    }
                }
                is YuyuThemeOption.Toggle -> {
                    val on = (value as? YuyuThemeOptionValue.Bool)?.value ?: continue
                    val patch = if (on) option.whenTrue else option.whenFalse
                    if (patch != null && !patch.isEmpty) {
                        current = applyPatchLayer(current, patch)
                    }
                }
                is YuyuThemeOption.Range -> {
                    val num = (value as? YuyuThemeOptionValue.Num)?.value ?: continue
                    current = applyRangeOptionValue(current, option.target, num)
                }
            }
        }
        return current
    }

    private fun mergeBackgroundEntry(
        base: YuyuThemeBackground?,
        patch: YuyuThemeOptionBackgroundPatch?,
        hasPatch: Boolean,
    ): YuyuThemeBackground? {
        if (!hasPatch) return base
        if (patch == null) return null
        val src = patch.src ?: base?.src ?: return null
        val overlay = when {
            patch.clearOverlay -> null
            patch.overlay != null -> patch.overlay
            else -> base?.overlay
        }
        return YuyuThemeBackground(
            src = src,
            fit = patch.fit ?: base?.fit,
            position = patch.position ?: base?.position,
            overlay = overlay,
            overlayOpacity = patch.overlayOpacity ?: base?.overlayOpacity,
            blur = patch.blur ?: base?.blur,
            opacity = patch.opacity ?: base?.opacity,
        )
    }

    private fun mergeBackgrounds(
        base: Map<String, YuyuThemeBackground>?,
        patch: Map<String, YuyuThemeOptionBackgroundPatch?>?,
    ): Map<String, YuyuThemeBackground>? {
        if (base == null && patch == null) return null
        val out = LinkedHashMap<String, YuyuThemeBackground>()
        for (region in YuyuThemeBackgroundRegion.entries) {
            val key = region.wireValue
            val hasPatch = patch != null && patch.containsKey(key)
            val merged = mergeBackgroundEntry(base?.get(key), patch?.get(key), hasPatch)
            if (merged != null) out[key] = merged
        }
        return out.takeIf { it.isNotEmpty() }
    }

    private fun mergeWindow(
        base: YuyuThemeWindowStyle?,
        patch: YuyuThemeWindowStyle?,
        clear: Boolean,
    ): YuyuThemeWindowStyle? {
        if (clear) return null
        if (patch == null) return base
        val merged = YuyuThemeWindowStyle(
            material = patch.material ?: base?.material,
            opacity = patch.opacity ?: base?.opacity,
        )
        return merged.takeIf { it.material != null || it.opacity != null }
    }

    private fun mergeFonts(base: YuyuThemeFonts?, patch: YuyuThemeFonts?): YuyuThemeFonts? {
        if (base == null && patch == null) return null
        val ui = patch?.ui ?: base?.ui
        val prose = patch?.prose ?: base?.prose
        val code = patch?.code ?: base?.code
        val heading = patch?.heading ?: base?.heading
        val faces = LinkedHashSet<YuyuThemeFontFace>().apply {
            base?.faces?.let { addAll(it) }
            patch?.faces?.let { addAll(it) }
        }.take(16).takeIf { it.isNotEmpty() }
        if (ui == null && prose == null && code == null && heading == null && faces == null) return null
        return YuyuThemeFonts(ui = ui, prose = prose, code = code, heading = heading, faces = faces)
    }

    private fun mergeVariant(
        base: YuyuThemeVariant?,
        patch: YuyuThemeOptionVariantPatch?,
        baseSharedBackgrounds: Map<String, YuyuThemeBackground>?,
        baseSharedWindow: YuyuThemeWindowStyle?,
    ): YuyuThemeVariant {
        val colors = LinkedHashMap<String, String>()
        base?.colors?.let { colors.putAll(it) }
        patch?.colors?.let { colors.putAll(it) }

        val tokens = if (base?.tokens != null || patch?.tokens != null) {
            LinkedHashMap<String, YuyuThemeTokenValue>().apply {
                base?.tokens?.let { putAll(it) }
                patch?.tokens?.let { putAll(it) }
            }.takeIf { it.isNotEmpty() }
        } else {
            null
        }

        val code = when {
            patch?.clearCode == true -> null
            patch?.code != null -> patch.code
            else -> base?.code
        }

        val backgrounds: Map<String, YuyuThemeBackground>? = if (base?.backgrounds != null || patch?.backgrounds != null) {
            val combinedBase = LinkedHashMap<String, YuyuThemeBackground>().apply {
                baseSharedBackgrounds?.let { putAll(it) }
                base?.backgrounds?.let { putAll(it) }
            }
            val next = LinkedHashMap<String, YuyuThemeBackground>()
            for (region in YuyuThemeBackgroundRegion.entries) {
                val key = region.wireValue
                val hasRegionPatch = patch?.backgrounds != null && patch.backgrounds.containsKey(key)
                if (!hasRegionPatch) {
                    base?.backgrounds?.get(key)?.let { next[key] = it }
                } else {
                    mergeBackgroundEntry(combinedBase[key], patch?.backgrounds?.get(key), hasPatch = true)?.let {
                        next[key] = it
                    }
                }
            }
            next.takeIf { it.isNotEmpty() }
        } else {
            null
        }

        val window = if (patch != null && (patch.window != null || patch.clearWindow)) {
            mergeWindow(base?.window ?: baseSharedWindow, patch.window, patch.clearWindow)
        } else {
            base?.window
        }

        return YuyuThemeVariant(
            colors = colors,
            tokens = tokens,
            code = code,
            backgrounds = backgrounds,
            window = window,
            icons = base?.icons,
        )
    }

    private fun applyPatchLayer(base: YuyuThemeDefinition, patch: YuyuThemeOptionPatch): YuyuThemeDefinition {
        val pinned = base.pinnedMode
        val fonts = mergeFonts(base.fonts, patch.fonts)
        val tokens = if (base.tokens != null || patch.tokens != null) {
            LinkedHashMap<String, YuyuThemeTokenValue>().apply {
                base.tokens?.let { putAll(it) }
                patch.tokens?.let { putAll(it) }
            }.takeIf { it.isNotEmpty() }
        } else {
            null
        }

        val baseSharedBgs = base.backgrounds
        fun hasModeBgClear(regionKey: String): Boolean {
            val lightClear = patch.light?.backgrounds?.containsKey(regionKey) == true &&
                patch.light.backgrounds[regionKey] == null
            val darkClear = patch.dark?.backgrounds?.containsKey(regionKey) == true &&
                patch.dark.backgrounds[regionKey] == null
            return lightClear || darkClear
        }

        val sharedBgs = mergeBackgrounds(baseSharedBgs, patch.backgrounds)?.let { merged ->
            val kept = LinkedHashMap<String, YuyuThemeBackground>()
            for ((k, v) in merged) {
                if (!hasModeBgClear(k)) kept[k] = v
            }
            kept.takeIf { it.isNotEmpty() }
        }

        val hasModeWinClear = patch.light?.clearWindow == true || patch.dark?.clearWindow == true
        val sharedWin = if (hasModeWinClear) null else mergeWindow(base.window, patch.window, patch.clearWindow)

        val modesToEmit = if (pinned != null) listOf(pinned) else ALL_MODES
        var nextLight: YuyuThemeVariant? = null
        var nextDark: YuyuThemeVariant? = null

        for (mode in modesToEmit) {
            val modeBaseBgs = baseSharedBgs?.let { bgs ->
                val map = LinkedHashMap<String, YuyuThemeBackground>()
                for ((k, v) in bgs) {
                    if (hasModeBgClear(k)) map[k] = v
                }
                map.takeIf { it.isNotEmpty() }
            }
            val modeBaseWin = if (hasModeWinClear) mergeWindow(base.window, patch.window, patch.clearWindow) else null
            val existingVariant = if (mode == YuyuThemeMode.LIGHT) base.light else base.dark
            val variantBase = when {
                existingVariant != null -> {
                    if (modeBaseBgs != null) {
                        val mergedBg = LinkedHashMap<String, YuyuThemeBackground>().apply {
                            putAll(modeBaseBgs)
                            existingVariant.backgrounds?.let { putAll(it) }
                        }
                        existingVariant.copy(backgrounds = mergedBg)
                    } else {
                        existingVariant
                    }
                }
                modeBaseBgs != null -> YuyuThemeVariant(colors = emptyMap(), backgrounds = modeBaseBgs)
                else -> null
            }
            val modePatch = if (mode == YuyuThemeMode.LIGHT) patch.light else patch.dark
            val resolvedVariant = mergeVariant(
                base = variantBase,
                patch = modePatch,
                baseSharedBackgrounds = baseSharedBgs,
                baseSharedWindow = modeBaseWin ?: base.window,
            )
            if (mode == YuyuThemeMode.LIGHT) nextLight = resolvedVariant else nextDark = resolvedVariant
        }

        return base.copy(
            format = YuyuThemeConstants.FORMAT_V2,
            fonts = fonts,
            tokens = tokens,
            backgrounds = sharedBgs,
            window = sharedWin,
            light = nextLight,
            dark = nextDark,
        )
    }

    private fun applyRangeOptionValue(
        theme: YuyuThemeDefinition,
        target: String,
        value: Double,
    ): YuyuThemeDefinition {
        val bounds = rangeBounds(target) ?: return theme
        val clamped = value.coerceIn(bounds.start, bounds.endInclusive)

        if (target.startsWith("tokens.")) {
            val token = target.removePrefix("tokens.")
            val nextVal = YuyuThemeTokenValue.Number(clamped)
            val topTokens = LinkedHashMap<String, YuyuThemeTokenValue>().apply {
                theme.tokens?.let { putAll(it) }
                put(token, nextVal)
            }
            fun updateVariant(v: YuyuThemeVariant?): YuyuThemeVariant? {
                if (v?.tokens == null || !v.tokens.containsKey(token)) return v
                return v.copy(tokens = LinkedHashMap(v.tokens).apply { put(token, nextVal) })
            }
            return theme.copy(
                tokens = topTokens,
                light = updateVariant(theme.light),
                dark = updateVariant(theme.dark),
            )
        }

        if (target == "window.opacity") {
            var updatedAny = false
            val nextWin = theme.window?.let {
                updatedAny = true
                it.copy(opacity = clamped)
            }
            val nextLight = theme.light?.let { v ->
                if (v.window != null) {
                    updatedAny = true
                    v.copy(window = v.window.copy(opacity = clamped))
                } else {
                    v
                }
            }
            val nextDark = theme.dark?.let { v ->
                if (v.window != null) {
                    updatedAny = true
                    v.copy(window = v.window.copy(opacity = clamped))
                } else {
                    v
                }
            }
            return theme.copy(
                window = if (updatedAny) nextWin else YuyuThemeWindowStyle(opacity = clamped),
                light = nextLight,
                dark = nextDark,
            )
        }

        if (target.startsWith("backgrounds.")) {
            val parts = target.split('.')
            if (parts.size != 3) return theme
            val regionKey = parts[1]
            val prop = parts[2]
            fun updateBgMap(map: Map<String, YuyuThemeBackground>?): Map<String, YuyuThemeBackground>? {
                val existing = map?.get(regionKey) ?: return map
                val updated = when (prop) {
                    "overlayOpacity" -> existing.copy(overlayOpacity = clamped)
                    "opacity" -> existing.copy(opacity = clamped)
                    "blur" -> existing.copy(blur = clamped)
                    else -> existing
                }
                return LinkedHashMap(map).apply { put(regionKey, updated) }
            }
            return theme.copy(
                backgrounds = updateBgMap(theme.backgrounds),
                light = theme.light?.let { v -> v.copy(backgrounds = updateBgMap(v.backgrounds)) },
                dark = theme.dark?.let { v -> v.copy(backgrounds = updateBgMap(v.backgrounds)) },
            )
        }
        return theme
    }
}

/** Pure JVM theme resolver mapping a format 1 or 2 [InstalledTheme] to Android tokens and assets. */
object YuyuThemeResolver {
    fun resolve(
        installed: InstalledTheme?,
        mode: YuyuThemeMode,
        reduceTransparency: Boolean = false,
        reduceMotion: Boolean = false,
        optionValues: Map<String, YuyuThemeOptionValue> = emptyMap(),
    ): YuyuResolvedTheme {
        if (installed == null || installed.id == YuyuThemeConstants.BUILTIN_ID) {
            return YuyuResolvedTheme.BUILT_IN
        }
        val def = YuyuThemeOptions.applyOptions(installed.theme, optionValues)
        val effectiveMode = def.pinnedMode ?: mode

        // Colors: parse CSS colors and gradient fallbacks; unmapped tokens fall back to built-in palette.
        val resolvedRawColors = def.resolvedColors(effectiveMode)
        val parsedColors = LinkedHashMap<String, ThemeColorRGBA>(resolvedRawColors.size)
        for ((token, css) in resolvedRawColors) {
            if (token !in YuyuThemeConstants.knownColorTokens) continue
            val rgba = if (token in YuyuThemeConstants.backgroundColorTokens) {
                ThemeColorRGBA.parseOrGradientFallback(css)
            } else {
                ThemeColorRGBA.parse(css)
            }
            if (rgba != null) parsedColors[token] = rgba
        }

        // Radii: clamped to desktop token bounds; omitted tokens keep built-in radii.
        val radii = YuyuResolvedRadii.resolve(def.resolvedTokens(effectiveMode))

        // Fonts: bundled, system, or package .ttf/.otf (unsupported formats like .woff2 fall back silently).
        val fonts = YuyuResolvedFonts.resolve(def.fonts)

        // Backgrounds: raster images only; video/SVG ignored; respects reduced transparency & reduced motion.
        val backgrounds = LinkedHashMap<YuyuThemeBackgroundRegion, YuyuResolvedBackground>()
        if (!reduceTransparency) {
            for ((region, bg) in def.resolvedBackgrounds(effectiveMode)) {
                val norm = YuyuThemePath.normalizeAssetPath(bg.src) ?: continue
                if (!YuyuThemePath.isSupportedBackgroundImage(norm)) continue
                val overlayColor = bg.overlay?.let { ThemeColorRGBA.parse(it) }
                backgrounds[region] = YuyuResolvedBackground(
                    assetPath = norm,
                    fit = bg.fit ?: YuyuThemeBackgroundFit.COVER,
                    position = bg.position ?: "center",
                    opacity = (bg.opacity ?: 1.0).coerceIn(0.0, 1.0),
                    blur = (bg.blur ?: 0.0).coerceIn(0.0, 64.0),
                    overlay = overlayColor,
                    overlayOpacity = (bg.overlayOpacity ?: 1.0).coerceIn(0.0, 1.0),
                    staticOnly = reduceMotion,
                )
            }
        }

        // Sounds: playable Android audio formats only; unsupported/invalid paths omitted cleanly.
        val sounds = LinkedHashMap<YuyuNotificationSoundScenario, String>()
        def.sounds.orEmpty().forEach { (scenarioKey, rawPath) ->
            val scenario = YuyuNotificationSoundScenario.fromWire(scenarioKey) ?: return@forEach
            val norm = YuyuThemePath.normalizeAssetPath(rawPath) ?: return@forEach
            if (YuyuThemePath.isPlayableAudioOnAndroid(norm)) {
                sounds[scenario] = norm
            }
        }

        return YuyuResolvedTheme(
            themeId = installed.id,
            pinnedMode = def.pinnedMode,
            colors = parsedColors,
            radii = radii,
            fonts = fonts,
            backgrounds = backgrounds,
            sounds = sounds,
        )
    }
}

/** User's own color mode preference stored in Settings > Appearance. */
enum class YuyuColorModePreference {
    SYSTEM,
    LIGHT,
    DARK,
}

/**
 * Resolves effective color mode while preserving the user's underlying preference whenever a
 * single-mode theme pins the active mode.
 */
data class YuyuColorModePolicy(
    val userPreference: YuyuColorModePreference,
    val pinnedMode: YuyuThemeMode?,
) {
    val isPinned: Boolean get() = pinnedMode != null

    /** Explicit light/dark override, or `null` when following system appearance. */
    val effectiveOverride: YuyuThemeMode?
        get() = pinnedMode ?: when (userPreference) {
            YuyuColorModePreference.SYSTEM -> null
            YuyuColorModePreference.LIGHT -> YuyuThemeMode.LIGHT
            YuyuColorModePreference.DARK -> YuyuThemeMode.DARK
        }

    fun isDark(systemIsDark: Boolean): Boolean = when (effectiveOverride) {
        YuyuThemeMode.LIGHT -> false
        YuyuThemeMode.DARK -> true
        null -> systemIsDark
    }
}
