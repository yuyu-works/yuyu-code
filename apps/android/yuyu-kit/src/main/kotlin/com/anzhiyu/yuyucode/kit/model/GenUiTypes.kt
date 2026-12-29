package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import kotlin.math.floor

// ============================================================================
// In-session Generative Interactive UI (GenUI, format 1) wire models & parsers
// ============================================================================

const val GENUI_FORMAT: Int = 1
const val GENUI_MIN_HEIGHT_PX: Int = 160
const val GENUI_MAX_HEIGHT_PX: Int = 680
const val GENUI_DEFAULT_HEIGHT_PX: Int = 360

internal val GENUI_FORBIDDEN_KEYS: Set<String> = setOf("__proto__", "constructor", "prototype")

/** Rendering tier of an inline GenUI card. */
@Serializable(with = GenUiModeSerializer::class)
enum class GenUiMode(val rawValue: String) {
    SPEC("spec"),
    HTML("html");

    companion object {
        fun fromRaw(raw: String?): GenUiMode =
            entries.firstOrNull { it.rawValue == raw } ?: SPEC
    }
}

private object GenUiModeSerializer : KSerializer<GenUiMode> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("GenUiMode", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: GenUiMode) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): GenUiMode = GenUiMode.fromRaw(decoder.decodeString())
}

/** Whether the agent is paused waiting for the card or only presenting an interactive tool. */
@Serializable(with = GenUiInteractionSerializer::class)
enum class GenUiInteraction(val rawValue: String) {
    PASSIVE("passive"),
    BLOCKING("blocking");

    companion object {
        fun fromRaw(raw: String?): GenUiInteraction =
            entries.firstOrNull { it.rawValue == raw } ?: PASSIVE
    }
}

private object GenUiInteractionSerializer : KSerializer<GenUiInteraction> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("GenUiInteraction", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: GenUiInteraction) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): GenUiInteraction = GenUiInteraction.fromRaw(decoder.decodeString())
}

/** Lifecycle status of an inline GenUI card. */
@Serializable(with = GenUiStatusSerializer::class)
enum class GenUiStatus(val rawValue: String) {
    ACTIVE("active"),
    WAITING("waiting"),
    SUBMITTED("submitted"),
    DISMISSED("dismissed"),
    ERROR("error");

    val isSettled: Boolean get() = this == SUBMITTED || this == DISMISSED

    companion object {
        fun fromRaw(raw: String?): GenUiStatus =
            entries.firstOrNull { it.rawValue == raw } ?: ACTIVE
    }
}

private object GenUiStatusSerializer : KSerializer<GenUiStatus> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("GenUiStatus", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: GenUiStatus) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): GenUiStatus = GenUiStatus.fromRaw(decoder.decodeString())
}

/** Semantic tone supported by display and chart nodes. */
@Serializable(with = GenUiToneSerializer::class)
enum class GenUiTone(val rawValue: String) {
    NEUTRAL("neutral"),
    ACCENT("accent"),
    OK("ok"),
    WARN("warn"),
    DANGER("danger"),
    FOX("fox");

    companion object {
        fun fromRaw(raw: String?): GenUiTone? = entries.firstOrNull { it.rawValue == raw }
    }
}

private object GenUiToneSerializer : KSerializer<GenUiTone> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("GenUiTone", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: GenUiTone) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): GenUiTone = GenUiTone.fromRaw(decoder.decodeString()) ?: GenUiTone.NEUTRAL
}

/**
 * Strongly typed value stored in a GenUI card's reactive state map.
 * Supports string, finite number, boolean, null, and list of strings.
 */
@Serializable(with = GenUiValueSerializer::class)
sealed class GenUiValue {
    data class Str(val value: String) : GenUiValue()
    data class Num(val value: Double) : GenUiValue() {
        override fun equals(other: Any?): Boolean =
            other is Num && (value == other.value || (value.isNaN() && other.value.isNaN()))

        override fun hashCode(): Int {
            val normalized = if (value == 0.0) 0.0 else value
            return normalized.hashCode()
        }
    }

    data class Bool(val value: Boolean) : GenUiValue()
    data object Null : GenUiValue()
    data class StrList(val values: List<String>) : GenUiValue()

    fun isTruthy(): Boolean = when (this) {
        is Str -> value.isNotEmpty()
        is Num -> value.isFinite() && value != 0.0
        is Bool -> value
        Null -> false
        is StrList -> values.isNotEmpty()
    }

    fun asDoubleOrNull(): Double? = when (this) {
        is Num -> value.takeIf { it.isFinite() }
        is Bool -> if (value) 1.0 else 0.0
        is Str -> value.trim().takeIf { it.isNotEmpty() }?.toDoubleOrNull()?.takeIf { it.isFinite() }
        else -> null
    }

    fun asStringOrNull(): String? = (this as? Str)?.value

    fun asStringList(): List<String> = when (this) {
        is StrList -> values
        is Str -> if (value.isNotEmpty()) listOf(value) else emptyList()
        else -> emptyList()
    }

    fun displayString(): String = when (this) {
        is Str -> value
        is Num -> formatGenUiNumber(value)
        is Bool -> value.toString()
        Null -> ""
        is StrList -> values.joinToString(", ")
    }

    fun toJsonElement(): JsonElement = when (this) {
        is Str -> JsonPrimitive(value)
        is Num -> {
            if (!value.isFinite()) {
                JsonPrimitive(0)
            } else if (floor(value) == value && value >= Long.MIN_VALUE.toDouble() && value <= Long.MAX_VALUE.toDouble()) {
                JsonPrimitive(value.toLong())
            } else {
                JsonPrimitive(value)
            }
        }
        is Bool -> JsonPrimitive(value)
        Null -> JsonNull
        is StrList -> JsonArray(values.map { JsonPrimitive(it) })
    }

    companion object {
        fun of(value: String): GenUiValue = Str(value)
        fun of(value: Int): GenUiValue = Num(value.toDouble())
        fun of(value: Long): GenUiValue = Num(value.toDouble())
        fun of(value: Double): GenUiValue = Num(if (value.isFinite()) value else 0.0)
        fun of(value: Boolean): GenUiValue = Bool(value)
        fun of(values: List<String>): GenUiValue = StrList(values)

        fun fromJsonElement(element: JsonElement?): GenUiValue? {
            return when (element) {
                null, is JsonNull -> Null
                is JsonPrimitive -> when {
                    element.isString -> Str(element.content)
                    element.booleanOrNull != null -> Bool(element.booleanOrNull!!)
                    element.doubleOrNull != null -> {
                        val d = element.doubleOrNull!!
                        if (d.isFinite()) Num(d) else null
                    }
                    else -> null
                }
                is JsonArray -> {
                    val strings = ArrayList<String>(element.size)
                    for (item in element) {
                        val prim = item as? JsonPrimitive ?: return null
                        if (!prim.isString) return null
                        strings.add(prim.content)
                    }
                    StrList(strings)
                }
                else -> null
            }
        }

        fun fromScalarJson(element: JsonElement?): GenUiValue? = when (element) {
            null, is JsonNull -> Null
            is JsonPrimitive -> fromJsonElement(element)
            else -> null
        }
    }
}

private object GenUiValueSerializer : KSerializer<GenUiValue> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("GenUiValue")

    override fun serialize(encoder: Encoder, value: GenUiValue) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("GenUiValue supports JSON encoding only")
        jsonEncoder.encodeJsonElement(value.toJsonElement())
    }

    override fun deserialize(decoder: Decoder): GenUiValue {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("GenUiValue supports JSON decoding only")
        return GenUiValue.fromJsonElement(jsonDecoder.decodeJsonElement()) ?: GenUiValue.Null
    }
}

/** Reactive key-value state map for a GenUI card. */
typealias GenUiState = Map<String, GenUiValue>

/** Encodes a [GenUiState] map into a wire [JsonObject], omitting forbidden keys. */
fun encodeGenUiState(state: GenUiState): JsonObject = buildJsonObject {
    for ((key, value) in state) {
        if (key in GENUI_FORBIDDEN_KEYS) continue
        put(key, value.toJsonElement())
    }
}

/** Decodes a wire [JsonObject] into a [GenUiState], skipping forbidden or malformed values. */
fun decodeGenUiState(obj: JsonObject?): GenUiState {
    if (obj == null) return emptyMap()
    val out = LinkedHashMap<String, GenUiValue>(obj.size)
    for ((key, element) in obj) {
        if (key in GENUI_FORBIDDEN_KEYS) continue
        val parsed = GenUiValue.fromJsonElement(element)
        if (parsed != null) out[key] = parsed
    }
    return out
}

/** Declarative visibility or disabled condition evaluated against card state. */
data class GenUiVisibleWhen(
    val key: String,
    val eq: GenUiValue? = null,
    val neq: GenUiValue? = null,
    val truthy: Boolean? = null,
    val inValues: List<GenUiValue>? = null,
) {
    companion object {
        fun fromJson(obj: JsonObject?): GenUiVisibleWhen? {
            if (obj == null) return null
            val key = obj.str("key")?.takeIf { it.isNotEmpty() } ?: return null
            val eq = if ("eq" in obj) GenUiValue.fromScalarJson(obj["eq"]) else null
            val neq = if ("neq" in obj) GenUiValue.fromScalarJson(obj["neq"]) else null
            val truthy = obj.bool("truthy")
            val inArr = obj.arr("in")?.mapNotNull { GenUiValue.fromScalarJson(it) }
            return GenUiVisibleWhen(
                key = key,
                eq = eq,
                neq = neq,
                truthy = truthy,
                inValues = inArr,
            )
        }
    }
}

/** Choice option used by segmented, select, radio_group, and checkbox_group inputs. */
data class GenUiOption(
    val value: String,
    val label: String,
    val description: String? = null,
) {
    companion object {
        fun fromJson(obj: JsonObject): GenUiOption? {
            val value = obj.str("value") ?: return null
            val label = obj.str("label") ?: return null
            return GenUiOption(value = value, label = label, description = obj.str("description"))
        }

        fun listFromJson(arr: JsonArray?): List<GenUiOption> =
            arr?.mapNotNull { (it as? JsonObject)?.let(::fromJson) } ?: emptyList()
    }
}

/** Tab definition inside a [GenUiNode.Tabs] container. */
data class GenUiTabItem(
    val id: String,
    val label: String,
    val children: List<GenUiNode>,
)

/** Key-value row inside a [GenUiNode.Kv] display block. */
data class GenUiKvItem(
    val label: String,
    val value: GenUiValue? = null,
    val expr: String? = null,
    val mono: Boolean = false,
)

/** Column definition inside a [GenUiNode.Table] node. */
data class GenUiTableColumn(
    val key: String,
    val label: String,
    val numeric: Boolean = false,
    val sortable: Boolean = false,
    val mono: Boolean = false,
)

/** Quick filter chip inside a [GenUiNode.Table] node. */
data class GenUiTableFilter(
    val label: String,
    val key: String,
    val value: GenUiValue,
)

/** Row data inside a [GenUiNode.Table] node. */
data class GenUiTableRow(
    val id: String,
    val cells: Map<String, GenUiValue>,
)

/** Default sort descriptor for a [GenUiNode.Table] node. */
data class GenUiTableSort(
    val key: String,
    val desc: Boolean = false,
)

/** Single point inside a [GenUiNode.Chart] node. */
data class GenUiChartPoint(
    val label: String,
    val value: Double,
    val tone: GenUiTone? = null,
    val note: String? = null,
)

/** Tick mark annotation below a [GenUiNode.Slider] input. */
data class GenUiSliderMark(
    val value: Double,
    val label: String,
)

/**
 * Sealed hierarchy covering all 23 Tier-1 GenUI node types plus [Unknown] for forward
 * compatibility with future schema additions.
 */
sealed class GenUiNode {
    abstract val id: String?
    abstract val visibleWhen: GenUiVisibleWhen?

    enum class StackDirection(val rawValue: String) {
        VERTICAL("vertical"),
        HORIZONTAL("horizontal");

        companion object {
            fun fromRaw(raw: String?): StackDirection =
                entries.firstOrNull { it.rawValue == raw } ?: VERTICAL
        }
    }

    enum class StackGap(val rawValue: String) {
        SM("sm"),
        MD("md"),
        LG("lg");

        companion object {
            fun fromRaw(raw: String?): StackGap =
                entries.firstOrNull { it.rawValue == raw } ?: MD
        }
    }

    enum class TextSize(val rawValue: String) {
        SM("sm"),
        MD("md"),
        LG("lg");

        companion object {
            fun fromRaw(raw: String?): TextSize =
                entries.firstOrNull { it.rawValue == raw } ?: MD
        }
    }

    enum class TableSelectable(val rawValue: String) {
        NONE("none"),
        SINGLE("single"),
        MULTI("multi");

        companion object {
            fun fromRaw(raw: String?): TableSelectable =
                entries.firstOrNull { it.rawValue == raw } ?: NONE
        }
    }

    enum class ChartType(val rawValue: String) {
        BAR("bar"),
        LINE("line"),
        DONUT("donut");

        companion object {
            fun fromRaw(raw: String?): ChartType =
                entries.firstOrNull { it.rawValue == raw } ?: BAR
        }
    }

    enum class ButtonVariant(val rawValue: String) {
        PRIMARY("primary"),
        SUBTLE("subtle"),
        GHOST("ghost"),
        DANGER("danger");

        companion object {
            fun fromRaw(raw: String?): ButtonVariant? = entries.firstOrNull { it.rawValue == raw }
        }
    }

    enum class ButtonBehavior(val rawValue: String) {
        SUBMIT("submit"),
        RESET("reset"),
        COPY("copy");

        companion object {
            fun fromRaw(raw: String?): ButtonBehavior =
                entries.firstOrNull { it.rawValue == raw } ?: SUBMIT
        }
    }

    // --- Layout nodes (5) ---

    data class Stack(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val direction: StackDirection = StackDirection.VERTICAL,
        val gap: StackGap = StackGap.MD,
        val children: List<GenUiNode> = emptyList(),
    ) : GenUiNode()

    data class Grid(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val columns: Int = 2,
        val children: List<GenUiNode> = emptyList(),
    ) : GenUiNode()

    data class Tabs(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val defaultTab: String? = null,
        val tabs: List<GenUiTabItem> = emptyList(),
    ) : GenUiNode()

    data class Section(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val title: String,
        val subtitle: String? = null,
        val collapsible: Boolean = false,
        val defaultOpen: Boolean = true,
        val children: List<GenUiNode> = emptyList(),
    ) : GenUiNode()

    data class Divider(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
    ) : GenUiNode()

    // --- Display nodes (6) ---

    data class Text(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val content: String,
        val size: TextSize = TextSize.MD,
        val tone: GenUiTone? = null,
        val mono: Boolean = false,
    ) : GenUiNode()

    data class Metric(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val label: String,
        val value: GenUiValue? = null,
        val expr: String? = null,
        val prefix: String? = null,
        val suffix: String? = null,
        val precision: Int? = null,
        val delta: String? = null,
        val deltaExpr: String? = null,
        val deltaTone: GenUiTone? = null,
    ) : GenUiNode()

    data class Badge(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val text: String,
        val tone: GenUiTone? = null,
    ) : GenUiNode()

    data class Progress(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val label: String? = null,
        val value: Double? = null,
        val expr: String? = null,
        val max: Double = 100.0,
        val tone: GenUiTone? = null,
    ) : GenUiNode()

    data class Kv(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val items: List<GenUiKvItem> = emptyList(),
    ) : GenUiNode()

    data class Callout(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val title: String? = null,
        val content: String,
        val tone: GenUiTone? = null,
    ) : GenUiNode()

    // --- Interactive data nodes (2) ---

    data class Table(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val columns: List<GenUiTableColumn> = emptyList(),
        val rows: List<GenUiTableRow> = emptyList(),
        val searchable: Boolean = false,
        val searchPlaceholder: String? = null,
        val filters: List<GenUiTableFilter> = emptyList(),
        val selectable: TableSelectable = TableSelectable.NONE,
        val bindSelection: String? = null,
        val defaultSort: GenUiTableSort? = null,
    ) : GenUiNode()

    data class Chart(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val chartType: ChartType = ChartType.BAR,
        val data: List<GenUiChartPoint> = emptyList(),
        val unit: String? = null,
        val bindSelected: String? = null,
        val height: Int? = null,
    ) : GenUiNode()

    // --- Input nodes (9) ---

    data class Slider(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String,
        val min: Double,
        val max: Double,
        val step: Double? = null,
        val unit: String? = null,
        val marks: List<GenUiSliderMark> = emptyList(),
    ) : GenUiNode()

    data class NumberInput(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String,
        val min: Double? = null,
        val max: Double? = null,
        val step: Double? = null,
        val unit: String? = null,
        val placeholder: String? = null,
    ) : GenUiNode()

    data class TextInput(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String,
        val placeholder: String? = null,
        val multiline: Boolean = false,
        val maxLength: Int? = null,
    ) : GenUiNode()

    data class Switch(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String,
        val description: String? = null,
    ) : GenUiNode()

    data class Segmented(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String? = null,
        val options: List<GenUiOption> = emptyList(),
    ) : GenUiNode()

    data class Select(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String,
        val options: List<GenUiOption> = emptyList(),
    ) : GenUiNode()

    data class RadioGroup(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String? = null,
        val options: List<GenUiOption> = emptyList(),
        val columns: Int? = null,
    ) : GenUiNode()

    data class CheckboxGroup(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String? = null,
        val options: List<GenUiOption> = emptyList(),
    ) : GenUiNode()

    data class DatePicker(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val bind: String,
        val label: String,
        val min: String? = null,
        val max: String? = null,
    ) : GenUiNode()

    // --- Action node (1) ---

    data class Button(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val actionId: String,
        val label: String,
        val variant: ButtonVariant? = null,
        val behavior: ButtonBehavior = ButtonBehavior.SUBMIT,
        val copyText: String? = null,
        val copyExpr: String? = null,
        val summaryTemplate: String? = null,
        val disabledWhen: GenUiVisibleWhen? = null,
    ) : GenUiNode()

    /** Graceful fallback for unknown future node types so cards never drop or crash. */
    data class Unknown(
        override val id: String? = null,
        override val visibleWhen: GenUiVisibleWhen? = null,
        val rawType: String,
    ) : GenUiNode()

    companion object {
        private const val MAX_PARSE_DEPTH = 16

        fun listFromJson(arr: JsonArray?, depth: Int = 0): List<GenUiNode> {
            if (arr == null || depth > MAX_PARSE_DEPTH) return emptyList()
            return arr.mapNotNull { (it as? JsonObject)?.let { obj -> fromJson(obj, depth) } }
        }

        fun buttonFromJson(obj: JsonObject): Button? {
            val id = obj.str("id")
            val vis = GenUiVisibleWhen.fromJson(obj.obj("visibleWhen"))
            val actionId = obj.str("actionId")?.takeIf { it.isNotEmpty() } ?: return null
            val label = obj.str("label")?.takeIf { it.isNotBlank() } ?: return null
            return Button(
                id = id,
                visibleWhen = vis,
                actionId = actionId,
                label = label,
                variant = ButtonVariant.fromRaw(obj.str("variant")),
                behavior = ButtonBehavior.fromRaw(obj.str("behavior")),
                copyText = obj.str("copyText"),
                copyExpr = obj.str("copyExpr"),
                summaryTemplate = obj.str("summaryTemplate"),
                disabledWhen = GenUiVisibleWhen.fromJson(obj.obj("disabledWhen")),
            )
        }

        fun fromJson(obj: JsonObject, depth: Int = 0): GenUiNode {
            val id = obj.str("id")
            val vis = GenUiVisibleWhen.fromJson(obj.obj("visibleWhen"))
            val type = obj.str("type") ?: return Unknown(id = id, visibleWhen = vis, rawType = "")
            if (depth > MAX_PARSE_DEPTH) return Unknown(id = id, visibleWhen = vis, rawType = type)

            return when (type) {
                "stack" -> Stack(
                    id = id,
                    visibleWhen = vis,
                    direction = StackDirection.fromRaw(obj.str("direction")),
                    gap = StackGap.fromRaw(obj.str("gap")),
                    children = listFromJson(obj.arr("children"), depth + 1),
                )
                "grid" -> Grid(
                    id = id,
                    visibleWhen = vis,
                    columns = (obj.int("columns") ?: 2).coerceIn(2, 4),
                    children = listFromJson(obj.arr("children"), depth + 1),
                )
                "tabs" -> {
                    val tabs = obj.arr("tabs")?.mapNotNull { el ->
                        val tabObj = el as? JsonObject ?: return@mapNotNull null
                        val tabId = tabObj.str("id") ?: return@mapNotNull null
                        val label = tabObj.str("label") ?: return@mapNotNull null
                        GenUiTabItem(
                            id = tabId,
                            label = label,
                            children = listFromJson(tabObj.arr("children"), depth + 1),
                        )
                    } ?: emptyList()
                    Tabs(
                        id = id,
                        visibleWhen = vis,
                        defaultTab = obj.str("defaultTab"),
                        tabs = tabs,
                    )
                }
                "section" -> Section(
                    id = id,
                    visibleWhen = vis,
                    title = obj.str("title") ?: "",
                    subtitle = obj.str("subtitle"),
                    collapsible = obj.bool("collapsible") ?: false,
                    defaultOpen = obj.bool("defaultOpen") ?: true,
                    children = listFromJson(obj.arr("children"), depth + 1),
                )
                "divider" -> Divider(id = id, visibleWhen = vis)
                "text" -> Text(
                    id = id,
                    visibleWhen = vis,
                    content = obj.str("content") ?: "",
                    size = TextSize.fromRaw(obj.str("size")),
                    tone = GenUiTone.fromRaw(obj.str("tone")),
                    mono = obj.bool("mono") ?: false,
                )
                "metric" -> Metric(
                    id = id,
                    visibleWhen = vis,
                    label = obj.str("label") ?: "",
                    value = if ("value" in obj) GenUiValue.fromScalarJson(obj["value"]) else null,
                    expr = obj.str("expr"),
                    prefix = obj.str("prefix"),
                    suffix = obj.str("suffix"),
                    precision = obj.int("precision")?.coerceIn(0, 6),
                    delta = obj.str("delta"),
                    deltaExpr = obj.str("deltaExpr"),
                    deltaTone = GenUiTone.fromRaw(obj.str("deltaTone")),
                )
                "badge" -> Badge(
                    id = id,
                    visibleWhen = vis,
                    text = obj.str("text") ?: "",
                    tone = GenUiTone.fromRaw(obj.str("tone")),
                )
                "progress" -> Progress(
                    id = id,
                    visibleWhen = vis,
                    label = obj.str("label"),
                    value = obj.double("value")?.takeIf { it.isFinite() },
                    expr = obj.str("expr"),
                    max = obj.double("max")?.takeIf { it.isFinite() && it > 0.0 } ?: 100.0,
                    tone = GenUiTone.fromRaw(obj.str("tone")),
                )
                "kv" -> {
                    val items = obj.arr("items")?.mapNotNull { el ->
                        val itemObj = el as? JsonObject ?: return@mapNotNull null
                        val label = itemObj.str("label") ?: return@mapNotNull null
                        GenUiKvItem(
                            label = label,
                            value = if ("value" in itemObj) GenUiValue.fromScalarJson(itemObj["value"]) else null,
                            expr = itemObj.str("expr"),
                            mono = itemObj.bool("mono") ?: false,
                        )
                    } ?: emptyList()
                    Kv(id = id, visibleWhen = vis, items = items)
                }
                "callout" -> Callout(
                    id = id,
                    visibleWhen = vis,
                    title = obj.str("title"),
                    content = obj.str("content") ?: "",
                    tone = GenUiTone.fromRaw(obj.str("tone")),
                )
                "table" -> parseTable(id, vis, obj)
                "chart" -> parseChart(id, vis, obj)
                "slider" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    val min = obj.double("min")?.takeIf { it.isFinite() } ?: 0.0
                    val max = obj.double("max")?.takeIf { it.isFinite() && it > min } ?: (min + 100.0)
                    // Compose computes the span in Float, including the subtraction.
                    val span = max.toFloat() - min.toFloat()
                    if (!span.isFinite() || span <= 0f) return Unknown(id, vis, type)
                    val marks = obj.arr("marks")?.mapNotNull { el ->
                        val mObj = el as? JsonObject ?: return@mapNotNull null
                        val v = mObj.double("value")?.takeIf { it.isFinite() } ?: return@mapNotNull null
                        val lbl = mObj.str("label") ?: return@mapNotNull null
                        GenUiSliderMark(value = v, label = lbl)
                    } ?: emptyList()
                    Slider(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label") ?: bind,
                        min = min,
                        max = max,
                        step = obj.double("step")?.takeIf { it.isFinite() && it > 0.0 },
                        unit = obj.str("unit"),
                        marks = marks,
                    )
                }
                "number_input" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    NumberInput(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label") ?: bind,
                        min = obj.double("min")?.takeIf { it.isFinite() },
                        max = obj.double("max")?.takeIf { it.isFinite() },
                        step = obj.double("step")?.takeIf { it.isFinite() && it > 0.0 },
                        unit = obj.str("unit"),
                        placeholder = obj.str("placeholder"),
                    )
                }
                "text_input" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    TextInput(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label") ?: bind,
                        placeholder = obj.str("placeholder"),
                        multiline = obj.bool("multiline") ?: false,
                        maxLength = obj.int("maxLength")?.takeIf { it > 0 },
                    )
                }
                "switch" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    Switch(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label") ?: bind,
                        description = obj.str("description"),
                    )
                }
                "segmented" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    Segmented(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label"),
                        options = GenUiOption.listFromJson(obj.arr("options")),
                    )
                }
                "select" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    Select(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label") ?: bind,
                        options = GenUiOption.listFromJson(obj.arr("options")),
                    )
                }
                "radio_group" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    RadioGroup(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label"),
                        options = GenUiOption.listFromJson(obj.arr("options")),
                        columns = obj.int("columns")?.coerceIn(1, 3),
                    )
                }
                "checkbox_group" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    CheckboxGroup(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label"),
                        options = GenUiOption.listFromJson(obj.arr("options")),
                    )
                }
                "date_picker" -> {
                    val bind = obj.str("bind") ?: return Unknown(id, vis, type)
                    DatePicker(
                        id = id,
                        visibleWhen = vis,
                        bind = bind,
                        label = obj.str("label") ?: bind,
                        min = obj.str("min"),
                        max = obj.str("max"),
                    )
                }
                "button" -> buttonFromJson(obj) ?: Unknown(id = id, visibleWhen = vis, rawType = type)
                else -> Unknown(id = id, visibleWhen = vis, rawType = type)
            }
        }

        private fun parseTable(id: String?, vis: GenUiVisibleWhen?, obj: JsonObject): Table {
            val columns = obj.arr("columns")?.mapNotNull { el ->
                val colObj = el as? JsonObject ?: return@mapNotNull null
                val key = colObj.str("key") ?: return@mapNotNull null
                val label = colObj.str("label") ?: return@mapNotNull null
                GenUiTableColumn(
                    key = key,
                    label = label,
                    numeric = colObj.bool("numeric") ?: false,
                    sortable = colObj.bool("sortable") ?: false,
                    mono = colObj.bool("mono") ?: false,
                )
            } ?: emptyList()

            val rows = obj.arr("rows")?.mapIndexedNotNull { idx, el ->
                val rowObj = el as? JsonObject ?: return@mapIndexedNotNull null
                val rowId = rowObj.str("id")?.takeIf { it.isNotEmpty() } ?: "row_$idx"
                val cells = LinkedHashMap<String, GenUiValue>()
                for ((k, v) in rowObj) {
                    if (k == "id" || k in GENUI_FORBIDDEN_KEYS) continue
                    val scalar = GenUiValue.fromScalarJson(v)
                    if (scalar != null) cells[k] = scalar
                }
                GenUiTableRow(id = rowId, cells = cells)
            } ?: emptyList()

            val filters = obj.arr("filters")?.mapNotNull { el ->
                val fObj = el as? JsonObject ?: return@mapNotNull null
                val label = fObj.str("label") ?: return@mapNotNull null
                val key = fObj.str("key") ?: return@mapNotNull null
                val value = GenUiValue.fromScalarJson(fObj["value"]) ?: return@mapNotNull null
                GenUiTableFilter(label = label, key = key, value = value)
            } ?: emptyList()

            val defaultSort = obj.obj("defaultSort")?.let { sortObj ->
                val sortKey = sortObj.str("key") ?: return@let null
                GenUiTableSort(key = sortKey, desc = sortObj.bool("desc") ?: false)
            }

            return Table(
                id = id,
                visibleWhen = vis,
                columns = columns,
                rows = rows,
                searchable = obj.bool("searchable") ?: false,
                searchPlaceholder = obj.str("searchPlaceholder"),
                filters = filters,
                selectable = TableSelectable.fromRaw(obj.str("selectable")),
                bindSelection = obj.str("bindSelection"),
                defaultSort = defaultSort,
            )
        }

        private fun parseChart(id: String?, vis: GenUiVisibleWhen?, obj: JsonObject): Chart {
            val data = obj.arr("data")?.mapNotNull { el ->
                val ptObj = el as? JsonObject ?: return@mapNotNull null
                val label = ptObj.str("label") ?: return@mapNotNull null
                val value = ptObj.double("value")?.takeIf { it.isFinite() } ?: return@mapNotNull null
                GenUiChartPoint(
                    label = label,
                    value = value,
                    tone = GenUiTone.fromRaw(ptObj.str("tone")),
                    note = ptObj.str("note"),
                )
            } ?: emptyList()

            return Chart(
                id = id,
                visibleWhen = vis,
                chartType = ChartType.fromRaw(obj.str("chartType")),
                data = data,
                unit = obj.str("unit"),
                bindSelected = obj.str("bindSelected"),
                height = obj.int("height")?.coerceIn(140, 360),
            )
        }
    }
}

/** Optional footer summary template and action buttons of a Tier-1 spec. */
data class GenUiFooter(
    val summaryTemplate: String? = null,
    val actions: List<GenUiNode.Button> = emptyList(),
) {
    companion object {
        fun fromJson(obj: JsonObject?): GenUiFooter? {
            if (obj == null) return null
            val actions = obj.arr("actions")?.mapNotNull { el ->
                (el as? JsonObject)?.let(GenUiNode::buttonFromJson)
            } ?: emptyList()
            val summary = obj.str("summaryTemplate")
            return if (summary != null || actions.isNotEmpty()) {
                GenUiFooter(summaryTemplate = summary, actions = actions)
            } else {
                null
            }
        }
    }
}

/** Declarative Tier-1 GenUI specification (`mode == "spec"`). */
data class GenUiSpec(
    val format: Int = GENUI_FORMAT,
    val subtitle: String? = null,
    val body: List<GenUiNode> = emptyList(),
    val footer: GenUiFooter? = null,
) {
    companion object {
        fun fromJson(obj: JsonObject?): GenUiSpec? {
            if (obj == null) return null
            return GenUiSpec(
                format = obj.int("format") ?: GENUI_FORMAT,
                subtitle = obj.str("subtitle"),
                body = GenUiNode.listFromJson(obj.arr("body")),
                footer = GenUiFooter.fromJson(obj.obj("footer")),
            )
        }
    }
}

/** Final submission record captured when the user submits a GenUI card. */
data class GenUiSubmission(
    val action: String,
    val label: String? = null,
    val summary: String? = null,
    val state: GenUiState = emptyMap(),
    val payload: GenUiState? = null,
    val submittedAt: Long = 0L,
) {
    companion object {
        fun fromJson(obj: JsonObject?): GenUiSubmission? {
            if (obj == null) return null
            val action = obj.str("action") ?: return null
            val submittedAt = obj.long("submittedAt")
                ?: obj.double("submittedAt")?.toLong()
                ?: 0L
            return GenUiSubmission(
                action = action,
                label = obj.str("label"),
                summary = obj.str("summary"),
                state = decodeGenUiState(obj.obj("state")),
                payload = obj.obj("payload")?.let(::decodeGenUiState),
                submittedAt = submittedAt,
            )
        }
    }
}

/** Thread entry for an in-session GenUI card (`kind == "genui"`). */
data class GenUiEntry(
    val id: String,
    val format: Int = GENUI_FORMAT,
    val mode: GenUiMode = GenUiMode.SPEC,
    val title: String = "",
    val interaction: GenUiInteraction = GenUiInteraction.PASSIVE,
    val status: GenUiStatus = GenUiStatus.ACTIVE,
    val spec: GenUiSpec? = null,
    val html: String? = null,
    val height: Int? = null,
    val artifactId: String? = null,
    val state: GenUiState = emptyMap(),
    val initialState: GenUiState? = null,
    val submission: GenUiSubmission? = null,
    val fallbackMarkdown: String? = null,
    val device: FromDevice? = null,
    val after: String? = null,
    val at: Long? = null,
) {
    companion object {
        fun fromJson(obj: JsonObject): GenUiEntry {
            val id = obj.str("id") ?: throw SerializationException("GenUiEntry missing id")
            val device = obj.obj("device")?.let {
                runCatching { ModelJson.decodeFromJsonElement<FromDevice>(it) }.getOrNull()
            }
            val height = obj.int("height")?.coerceIn(GENUI_MIN_HEIGHT_PX, GENUI_MAX_HEIGHT_PX)
            val at = obj.long("at") ?: obj.double("at")?.toLong()
            return GenUiEntry(
                id = id,
                format = obj.int("format") ?: GENUI_FORMAT,
                mode = GenUiMode.fromRaw(obj.str("mode")),
                title = obj.str("title") ?: "",
                interaction = GenUiInteraction.fromRaw(obj.str("interaction")),
                status = GenUiStatus.fromRaw(obj.str("status")),
                spec = GenUiSpec.fromJson(obj.obj("spec")),
                html = obj.str("html"),
                height = height,
                artifactId = obj.str("artifactId"),
                state = decodeGenUiState(obj.obj("state")),
                initialState = obj.obj("initialState")?.let(::decodeGenUiState),
                submission = GenUiSubmission.fromJson(obj.obj("submission")),
                fallbackMarkdown = obj.str("fallbackMarkdown"),
                device = device,
                after = obj.str("after"),
                at = at,
            )
        }
    }
}

/** Result returned by `genui.promote` after turning a GenUI card into a versioned Artifact. */
@Serializable
data class GenUiPromoteResult(
    val artifactId: String,
    val version: Int,
)

// ============================================================================
// Semantic passive-action notice parser & formatter
// ============================================================================

/** Structured data parsed from a passive GenUI submission notice in a user message. */
data class GenUiActionNotice(
    val entryId: String,
    val title: String,
    val action: String,
    val summary: String,
    val state: GenUiState,
    val payload: JsonObject? = null,
)

private const val ACTION_NOTICE_PREFIX = "I submitted an action in GenUI card `"

private val ACTION_NOTICE_REGEX = Regex(
    """^I submitted an action in GenUI card `([^`\n]+)` \(`([^`\n]+)`\): ([^\n]+)\n\n```json\n([\s\S]*?)\n```\s*$""",
)

/**
 * Recognizes a passive GenUI submission message so threads draw a quiet semantic action row
 * instead of a raw JSON user bubble.
 */
fun parseGenUiActionNotice(text: String): GenUiActionNotice? {
    if (!text.startsWith(ACTION_NOTICE_PREFIX)) return null
    val match = ACTION_NOTICE_REGEX.matchEntire(text) ?: return null
    val title = match.groupValues[1]
    val entryId = match.groupValues[2]
    val summary = match.groupValues[3]
    val rawJson = match.groupValues[4]
    val parsed = runCatching { YuyuJson.parseToJsonElement(rawJson) as? JsonObject }.getOrNull() ?: return null
    val action = parsed.str("action") ?: return null
    val state = decodeGenUiState(parsed.obj("state"))
    val payload = parsed.obj("payload")
    return GenUiActionNotice(
        entryId = entryId,
        title = title,
        action = action,
        summary = summary,
        state = state,
        payload = payload,
    )
}

@OptIn(ExperimentalSerializationApi::class)
private val PrettyNoticeJson = kotlinx.serialization.json.Json {
    prettyPrint = true
    prettyPrintIndent = "  "
}

/** Formats a passive GenUI action notice matching the exact wire protocol of Desktop/Agent Host. */
fun formatGenUiActionNotice(notice: GenUiActionNotice): String {
    val safeTitle = notice.title.replace(Regex("[`\\r\\n]+"), " ").trim().ifEmpty { "Interactive UI" }
    val safeSummary = notice.summary.replace(Regex("[\\r\\n]+"), " ").trim().ifEmpty { notice.action }
    val bodyObj = buildJsonObject {
        put("entryId", notice.entryId)
        put("action", notice.action)
        put("state", encodeGenUiState(notice.state))
        if (notice.payload != null) put("payload", notice.payload)
    }
    val prettyJson = PrettyNoticeJson.encodeToString(JsonObject.serializer(), bodyObj)
    return "I submitted an action in GenUI card `$safeTitle` (`${notice.entryId}`): $safeSummary\n\n```json\n$prettyJson\n```"
}
