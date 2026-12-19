package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Maximum UTF-16 code-unit length for a single emoji grapheme cluster (ZWJ/skin-tone sequences). */
const val PROJECT_ICON_EMOJI_MAX: Int = 32

/**
 * Curated built-in project icon names persisted on host ProjectRecord and shared across clients.
 * Kept in the exact canonical order defined in desktop `src/shared/project-icon.ts`.
 */
enum class ProjectIconName(val wireName: String) {
    Folder("folder"),
    Code("code"),
    Terminal("terminal"),
    GitBranch("git-branch"),
    Bug("bug"),
    Wrench("wrench"),
    Settings("settings"),
    Globe("globe"),
    Server("server"),
    Database("database"),
    Cloud("cloud"),
    Cpu("cpu"),
    Smartphone("smartphone"),
    Laptop("laptop"),
    Sparkles("sparkles"),
    Brain("brain"),
    Robot("robot"),
    Flask("flask"),
    Rocket("rocket"),
    Bolt("bolt"),
    Palette("palette"),
    Layers("layers"),
    Cube("cube"),
    Package("package"),
    File("file"),
    Book("book"),
    Notebook("notebook"),
    Briefcase("briefcase"),
    Chart("chart"),
    Shield("shield"),
    Lock("lock"),
    Compass("compass"),
    Home("home"),
    Star("star"),
    Heart("heart"),
    Flame("flame"),
    Bulb("bulb"),
    Coffee("coffee"),
    Gamepad("gamepad"),
    Music("music"),
    Camera("camera"),
    Bookmark("bookmark");

    companion object {
        private val byWireName: Map<String, ProjectIconName> = entries.associateBy { it.wireName }

        /** Returns the matching built-in icon name, or null when unsupported. */
        fun fromWire(value: String?): ProjectIconName? = value?.let { byWireName[it] }

        /** Returns true when [value] is a supported built-in icon wire name. */
        fun isSupported(value: String?): Boolean = fromWire(value) != null
    }
}

/**
 * Theme-adapted preset color tokens for built-in project icons.
 * Kept in the exact canonical order defined in desktop `src/shared/project-icon.ts`.
 */
enum class ProjectIconColor(val wireName: String) {
    Red("red"),
    Orange("orange"),
    Yellow("yellow"),
    Green("green"),
    Blue("blue"),
    Purple("purple"),
    Pink("pink"),
    Slate("slate");

    companion object {
        private val byWireName: Map<String, ProjectIconColor> = entries.associateBy { it.wireName }

        /** Returns the matching preset color token, or null when unsupported. */
        fun fromWire(value: String?): ProjectIconColor? = value?.let { byWireName[it] }

        /** Returns true when [value] is a supported preset color wire name. */
        fun isSupported(value: String?): Boolean = fromWire(value) != null
    }
}

/** Distinguishes omitting a nullable field from explicitly setting it (including null) in RPC updates. */
sealed interface FieldPatch<out T> {
    data object Unchanged : FieldPatch<Nothing>
    data class Set<T>(val value: T) : FieldPatch<T>
}

/** Strict validation result for untrusted project icon payloads. */
sealed interface ProjectIconValidation {
    data class Valid(val icon: ProjectIcon) : ProjectIconValidation
    data class Invalid(val reason: String) : ProjectIconValidation
}

/**
 * Custom icon persisted on a project and shared across desktop, web, iOS, and Android clients.
 * When absent (`null`), clients render the default folder icon.
 */
@Serializable(with = ProjectIconSerializer::class)
sealed class ProjectIcon {
    /** Built-in linear icon with an optional theme-adapted preset color token. */
    data class Icon(
        val value: ProjectIconName,
        val color: ProjectIconColor? = null,
    ) : ProjectIcon()

    /** Single emoji grapheme cluster. */
    data class Emoji(
        val value: String,
    ) : ProjectIcon()

    /** Retain only the host cache reference when an edit sends the icon back. */
    data class Image(val value: String) : ProjectIcon()

    /** Serializes this icon into the canonical JSON object expected by `projects.update`. */
    fun toWireJson(): JsonObject = when (this) {
        is Icon -> buildJsonObject {
            put("kind", "icon")
            put("value", value.wireName)
            if (color != null) put("color", color.wireName)
        }
        is Emoji -> buildJsonObject {
            put("kind", "emoji")
            put("value", value)
        }
        is Image -> buildJsonObject {
            put("kind", "image")
            put("value", value)
        }
    }

    companion object {
        private val imageFile = Regex("""[0-9a-f]{16,64}\.(?:png|webp|svg)""")

        /**
         * Returns the trimmed single emoji grapheme when [raw] is a valid custom project emoji, or null
         * when it is empty, too long, contains control characters, has multiple graphemes, or is not emoji.
         */
        fun extractSingleEmoji(raw: String): String? = ProjectEmojiValidator.extractSingleEmoji(raw)

        /** Returns true when [value] is a single valid project emoji grapheme. */
        fun isValidEmoji(value: String?): Boolean = value != null && extractSingleEmoji(value) != null

        /** Strictly validates an untrusted JSON project icon payload. */
        fun validate(element: JsonElement?): ProjectIconValidation {
            val obj = element as? JsonObject
                ?: return ProjectIconValidation.Invalid("icon must be an object or null")
            val kind = obj["kind"].stringOrNull()
            return when (kind) {
                "icon" -> {
                    val iconName = ProjectIconName.fromWire(obj["value"].stringOrNull())
                        ?: return ProjectIconValidation.Invalid("icon.value must be a supported built-in icon")
                    val colorEl = obj["color"]
                    if (colorEl != null && colorEl !is JsonNull) {
                        val color = ProjectIconColor.fromWire(colorEl.stringOrNull())
                            ?: return ProjectIconValidation.Invalid("icon.color must be a supported color token")
                        ProjectIconValidation.Valid(Icon(iconName, color))
                    } else {
                        ProjectIconValidation.Valid(Icon(iconName, null))
                    }
                }
                "emoji" -> {
                    val colorEl = obj["color"]
                    if (colorEl != null && colorEl !is JsonNull) {
                        return ProjectIconValidation.Invalid("emoji icons do not accept a color")
                    }
                    val rawEmoji = obj["value"].stringOrNull()
                        ?: return ProjectIconValidation.Invalid("icon.value must be an emoji string")
                    val emoji = extractSingleEmoji(rawEmoji)
                        ?: return ProjectIconValidation.Invalid("icon.value must be a single valid emoji")
                    ProjectIconValidation.Valid(Emoji(emoji))
                }
                "image" -> {
                    val file = obj["value"].stringOrNull()
                    if (file == null || !imageFile.matches(file) || obj["color"]?.let { it !is JsonNull } == true) {
                        return ProjectIconValidation.Invalid("Expected a cached project image filename without a color")
                    }
                    ProjectIconValidation.Valid(Image(file))
                }
                else -> ProjectIconValidation.Invalid("Expected an icon, emoji or image")
            }
        }

        /**
         * Lenient parser for persisted or remote project icons. Drops malformed or unknown icon entries
         * gracefully to null, and drops only unrecognized color tokens on valid built-in icons.
         */
        fun parse(element: JsonElement?): ProjectIcon? {
            val obj = element as? JsonObject ?: return null
            return when (obj["kind"].stringOrNull()) {
                "icon" -> {
                    val iconName = ProjectIconName.fromWire(obj["value"].stringOrNull()) ?: return null
                    val color = ProjectIconColor.fromWire(obj["color"].stringOrNull())
                    Icon(iconName, color)
                }
                "emoji" -> {
                    val raw = obj["value"].stringOrNull() ?: return null
                    val emoji = extractSingleEmoji(raw) ?: return null
                    Emoji(emoji)
                }
                "image" -> (validate(obj) as? ProjectIconValidation.Valid)?.icon
                else -> null
            }
        }

        /** Structural equality helper for comparing draft and persisted project icons. */
        fun equalsNormalized(a: ProjectIcon?, b: ProjectIcon?): Boolean {
            if (a == null && b == null) return true
            if (a == null || b == null) return false
            return when {
                a is Icon && b is Icon -> a.value == b.value && a.color == b.color
                a is Emoji && b is Emoji -> a.value == b.value
                a is Image && b is Image -> a.value == b.value
                else -> false
            }
        }
    }
}

/** Strict serializer for non-null [ProjectIcon] values. */
object ProjectIconSerializer : KSerializer<ProjectIcon> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("sh.kettu.kit.model.ProjectIcon")

    override fun serialize(encoder: Encoder, value: ProjectIcon) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("ProjectIconSerializer only supports JSON encoding")
        jsonEncoder.encodeJsonElement(value.toWireJson())
    }

    override fun deserialize(decoder: Decoder): ProjectIcon {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("ProjectIconSerializer only supports JSON decoding")
        val element = jsonDecoder.decodeJsonElement()
        return ProjectIcon.parse(element)
            ?: throw SerializationException("Invalid ProjectIcon payload: $element")
    }
}

/**
 * Lenient nullable serializer for [Project.icon]. Falls back to `null` when decoding absent, null,
 * malformed, or unrecognized future icon payloads so project list sync and disk cache never fail.
 */
object LenientProjectIconSerializer : KSerializer<ProjectIcon?> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("sh.kettu.kit.model.LenientProjectIcon")

    override fun serialize(encoder: Encoder, value: ProjectIcon?) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("LenientProjectIconSerializer only supports JSON encoding")
        jsonEncoder.encodeJsonElement(value?.toWireJson() ?: JsonNull)
    }

    override fun deserialize(decoder: Decoder): ProjectIcon? {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("LenientProjectIconSerializer only supports JSON decoding")
        val element = jsonDecoder.decodeJsonElement()
        if (element is JsonNull) return null
        return ProjectIcon.parse(element)
    }
}

private fun JsonElement?.stringOrNull(): String? {
    val prim = this as? JsonPrimitive ?: return null
    return if (prim.isString) prim.content else null
}

/**
 * Platform-independent single emoji grapheme validator matching desktop `extractSingleProjectEmoji`
 * across JVM 17+ and Android API 26+. Uses Unicode Extended_Pictographic ranges and UAX #29 rules
 * for ZWJ sequences, skin-tone modifiers, regional indicator flags, keycap sequences, and tags.
 */
private object ProjectEmojiValidator {
    private const val ZWJ = 0x200D
    private const val KEYCAP = 0x20E3
    private const val VS_TEXT = 0xFE0E
    private const val VS_EMOJI = 0xFE0F
    private const val RI_START = 0x1F1E6
    private const val RI_END = 0x1F1FF
    private const val SKIN_START = 0x1F3FB
    private const val SKIN_END = 0x1F3FF
    private const val TAG_START = 0xE0020
    private const val TAG_END = 0xE007F

    // Sorted inclusive [start, end] pairs matching Unicode Extended_Pictographic.
    private val EXTENDED_PICTOGRAPHIC_RANGES: IntArray = intArrayOf(
        0xA9, 0xA9,
        0xAE, 0xAE,
        0x203C, 0x203C,
        0x2049, 0x2049,
        0x2122, 0x2122,
        0x2139, 0x2139,
        0x2194, 0x2199,
        0x21A9, 0x21AA,
        0x231A, 0x231B,
        0x2328, 0x2328,
        0x23CF, 0x23CF,
        0x23E9, 0x23F3,
        0x23F8, 0x23FA,
        0x24C2, 0x24C2,
        0x25AA, 0x25AB,
        0x25B6, 0x25B6,
        0x25C0, 0x25C0,
        0x25FB, 0x25FE,
        0x2600, 0x2604,
        0x260E, 0x260E,
        0x2611, 0x2611,
        0x2614, 0x2615,
        0x2618, 0x2618,
        0x261D, 0x261D,
        0x2620, 0x2620,
        0x2622, 0x2623,
        0x2626, 0x2626,
        0x262A, 0x262A,
        0x262E, 0x262F,
        0x2638, 0x263A,
        0x2640, 0x2640,
        0x2642, 0x2642,
        0x2648, 0x2653,
        0x265F, 0x2660,
        0x2663, 0x2663,
        0x2665, 0x2666,
        0x2668, 0x2668,
        0x267B, 0x267B,
        0x267E, 0x267F,
        0x2692, 0x2697,
        0x2699, 0x2699,
        0x269B, 0x269C,
        0x26A0, 0x26A1,
        0x26A7, 0x26A7,
        0x26AA, 0x26AB,
        0x26B0, 0x26B1,
        0x26BD, 0x26BE,
        0x26C4, 0x26C5,
        0x26C8, 0x26C8,
        0x26CE, 0x26CF,
        0x26D1, 0x26D1,
        0x26D3, 0x26D4,
        0x26E9, 0x26EA,
        0x26F0, 0x26F5,
        0x26F7, 0x26FA,
        0x26FD, 0x26FD,
        0x2702, 0x2702,
        0x2705, 0x2705,
        0x2708, 0x270D,
        0x270F, 0x270F,
        0x2712, 0x2712,
        0x2714, 0x2714,
        0x2716, 0x2716,
        0x271D, 0x271D,
        0x2721, 0x2721,
        0x2728, 0x2728,
        0x2733, 0x2734,
        0x2744, 0x2744,
        0x2747, 0x2747,
        0x274C, 0x274C,
        0x274E, 0x274E,
        0x2753, 0x2755,
        0x2757, 0x2757,
        0x2763, 0x2764,
        0x2795, 0x2797,
        0x27A1, 0x27A1,
        0x27B0, 0x27B0,
        0x27BF, 0x27BF,
        0x2934, 0x2935,
        0x2B05, 0x2B07,
        0x2B1B, 0x2B1C,
        0x2B50, 0x2B50,
        0x2B55, 0x2B55,
        0x3030, 0x3030,
        0x303D, 0x303D,
        0x3297, 0x3297,
        0x3299, 0x3299,
        0x1F004, 0x1F004,
        0x1F02C, 0x1F02F,
        0x1F094, 0x1F09F,
        0x1F0AF, 0x1F0B0,
        0x1F0C0, 0x1F0C0,
        0x1F0CF, 0x1F0D0,
        0x1F0F6, 0x1F0FF,
        0x1F170, 0x1F171,
        0x1F17E, 0x1F17F,
        0x1F18E, 0x1F18E,
        0x1F191, 0x1F19A,
        0x1F1AE, 0x1F1E5,
        0x1F201, 0x1F20F,
        0x1F21A, 0x1F21A,
        0x1F22F, 0x1F22F,
        0x1F232, 0x1F23A,
        0x1F23C, 0x1F23F,
        0x1F249, 0x1F25F,
        0x1F266, 0x1F321,
        0x1F324, 0x1F393,
        0x1F396, 0x1F397,
        0x1F399, 0x1F39B,
        0x1F39E, 0x1F3F0,
        0x1F3F3, 0x1F3F5,
        0x1F3F7, 0x1F3FA,
        0x1F400, 0x1F4FD,
        0x1F4FF, 0x1F53D,
        0x1F549, 0x1F54E,
        0x1F550, 0x1F567,
        0x1F56F, 0x1F570,
        0x1F573, 0x1F57A,
        0x1F587, 0x1F587,
        0x1F58A, 0x1F58D,
        0x1F590, 0x1F590,
        0x1F595, 0x1F596,
        0x1F5A4, 0x1F5A5,
        0x1F5A8, 0x1F5A8,
        0x1F5B1, 0x1F5B2,
        0x1F5BC, 0x1F5BC,
        0x1F5C2, 0x1F5C4,
        0x1F5D1, 0x1F5D3,
        0x1F5DC, 0x1F5DE,
        0x1F5E1, 0x1F5E1,
        0x1F5E3, 0x1F5E3,
        0x1F5E8, 0x1F5E8,
        0x1F5EF, 0x1F5EF,
        0x1F5F3, 0x1F5F3,
        0x1F5FA, 0x1F64F,
        0x1F680, 0x1F6C5,
        0x1F6CB, 0x1F6D2,
        0x1F6D5, 0x1F6E5,
        0x1F6E9, 0x1F6E9,
        0x1F6EB, 0x1F6F0,
        0x1F6F3, 0x1F6FF,
        0x1F7DA, 0x1F7FF,
        0x1F80C, 0x1F80F,
        0x1F848, 0x1F84F,
        0x1F85A, 0x1F85F,
        0x1F888, 0x1F88F,
        0x1F8AE, 0x1F8AF,
        0x1F8BC, 0x1F8BF,
        0x1F8C2, 0x1F8CF,
        0x1F8D9, 0x1F8FF,
        0x1F90C, 0x1F93A,
        0x1F93C, 0x1F945,
        0x1F947, 0x1F9FF,
        0x1FA58, 0x1FA5F,
        0x1FA6E, 0x1FAFF,
        0x1FC00, 0x1FFFD,
    )

    fun extractSingleEmoji(raw: String): String? {
        if (hasControlChar(raw)) return null
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.length > PROJECT_ICON_EMOJI_MAX) return null
        val cps = toCodePoints(trimmed)
        if (cps.isEmpty()) return null
        return if (isSingleEmojiCluster(cps)) trimmed else null
    }

    private fun hasControlChar(value: String): Boolean {
        var i = 0
        while (i < value.length) {
            val cp = value.codePointAt(i)
            if (cp <= 0x1F || cp == 0x7F) return true
            i += Character.charCount(cp)
        }
        return false
    }

    private fun toCodePoints(value: String): IntArray {
        val count = value.codePointCount(0, value.length)
        val out = IntArray(count)
        var idx = 0
        var offset = 0
        while (offset < value.length) {
            val cp = value.codePointAt(offset)
            out[idx++] = cp
            offset += Character.charCount(cp)
        }
        return out
    }

    private fun isSingleEmojiCluster(cps: IntArray): Boolean {
        if (isKeycapSequence(cps)) return true
        if (isRegionalFlagPair(cps)) return true
        if (!isExtendedPictographic(cps[0])) return false

        var i = 1
        while (i < cps.size) {
            val cp = cps[i]
            when {
                isGraphemeExtend(cp) -> i++
                cp == ZWJ -> {
                    i++
                    if (i < cps.size && isExtendedPictographic(cps[i])) {
                        i++
                    }
                }
                else -> return false
            }
        }
        return true
    }

    private fun isKeycapSequence(cps: IntArray): Boolean = when (cps.size) {
        2 -> isKeycapBase(cps[0]) && cps[1] == KEYCAP
        3 -> isKeycapBase(cps[0]) && cps[1] == VS_EMOJI && cps[2] == KEYCAP
        else -> false
    }

    private fun isKeycapBase(cp: Int): Boolean =
        cp == '#'.code || cp == '*'.code || cp in '0'.code..'9'.code

    private fun isRegionalFlagPair(cps: IntArray): Boolean =
        cps.size == 2 && cps[0] in RI_START..RI_END && cps[1] in RI_START..RI_END

    private fun isGraphemeExtend(cp: Int): Boolean {
        if (cp == VS_EMOJI || cp == VS_TEXT || cp == KEYCAP) return true
        if (cp in SKIN_START..SKIN_END || cp in TAG_START..TAG_END) return true
        val type = Character.getType(cp)
        return type == Character.NON_SPACING_MARK.toInt() ||
            type == Character.ENCLOSING_MARK.toInt()
    }

    private fun isExtendedPictographic(cp: Int): Boolean {
        var low = 0
        var high = (EXTENDED_PICTOGRAPHIC_RANGES.size / 2) - 1
        while (low <= high) {
            val mid = (low + high) ushr 1
            val start = EXTENDED_PICTOGRAPHIC_RANGES[mid * 2]
            val end = EXTENDED_PICTOGRAPHIC_RANGES[mid * 2 + 1]
            when {
                cp < start -> high = mid - 1
                cp > end -> low = mid + 1
                else -> return true
            }
        }
        return false
    }
}
