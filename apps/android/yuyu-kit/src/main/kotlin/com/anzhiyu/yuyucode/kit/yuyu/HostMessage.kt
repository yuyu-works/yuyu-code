package com.anzhiyu.yuyucode.kit.yuyu

import java.text.NumberFormat
import java.util.Locale
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.objOrNull
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strVal
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionResult

/**
 * A message that a computer sends beside its own words for it: the key of a text that both know,
 * and what fills it in. It is worded when it is shown, so it is in the app's language and follows
 * a switch of it.
 */
@Serializable(with = HostMessageSerializer::class)
data class HostMessage(val key: String, val params: JsonObject = JsonObject(emptyMap())) {

    /**
     * The message in the app's language. Null for one this version does not know, or that lacks
     * something to fill it in with: the computer's own words are shown then.
     */
    val text: String? get() = text(depth = 0, forLayout = false)

    /** The original wording of every tool slot for sizing approval actions. */
    val textForApprovalLayout: String? get() = text(depth = 0, forLayout = true)

    private fun text(depth: Int, forLayout: Boolean): String? {
        // Computers nest messages far less deep, so one that goes on has no text.
        if (depth > MAX_DEPTH) return null
        // A pause names its plan window by id, and a limit notice says when that resets in
        // milliseconds. Android shows neither, so it has no words for them.
        if (key.startsWith("routines.paused") && "limit" in params) return null
        if (key == "planLimitNotice.resetTime") return null
        val words = words() ?: return null
        val values = SLOT.findAll(words).map { it.groupValues[1] }.toSet()
            .associateWith { value(it, depth, forLayout) ?: return null }
        return SLOT.replace(words) { values.getValue(it.groupValues[1]) }
    }

    /** A counted message has a form for one in English, and only the other form in Chinese. */
    private fun words(): String? {
        val language = if (showsChinese()) "zh" else "en"
        val one = if (params["count"].primOrNull()?.longOrNull == 1L) table["${key}_one"]?.get(language) else null
        return table[key]?.get(language) ?: one ?: table["${key}_other"]?.get(language)
    }

    private fun value(name: String, depth: Int, forLayout: Boolean): String? {
        // A message may fill in another.
        if (params[name] is JsonObject) return fromJson(params[name])?.text(depth + 1, forLayout)
        val param = params[name].primOrNull()?.takeIf { it !is JsonNull } ?: return null
        // The status of a busy session is an id too, and so is the mode an option switches to.
        if (key == "session.busy" && name == "status") return HostMessage("session.status.${param.content}").text
        if (key == "permission.setMode" && name == "mode") return HostMessage("claude.mode.${param.content}.name").text
        if (param.isString) {
            // Rename built-in MCP server/tool slots only for known MCP message keys; keep params untouched.
            val isMcpMessage = key in MCP_SERVER_MESSAGE_KEYS || key.startsWith("notice.mcp.")
            val isBuiltinServer = isMcpMessage &&
                params["server"].primOrNull()?.takeIf { it.isString }?.content == YuyuBrand.MCP_SERVER
            if (name == "server" && isBuiltinServer) return YuyuBrand.shownName(showsChinese())
            if (name == "tool" && isBuiltinServer) return YuyuBrand.builtinToolName(param.content)
            if (key == "attention.wantsToUse" && name == "tool") {
                if (forLayout) return YuyuBrand.toolTitleForLayout(param.content, showsChinese())
                return YuyuBrand.displayToolTitle(param.content, showsChinese())
            }
        }
        // Only a count is grouped, "1,234 files"; an exit code or a status is not.
        val count = param.longOrNull.takeIf { name == "count" && !param.isString } ?: return param.content
        val locale = if (showsChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US
        return NumberFormat.getIntegerInstance(locale).format(count)
    }

    companion object {
        /** Whether the app shows Chinese now; the app sets it before it shows anything. */
        @Volatile
        var showsChinese: () -> Boolean = { false }

        private const val MAX_DEPTH = 12

        private val SLOT = Regex("""\{\{(\w+)\}\}""")

        private val MCP_SERVER_MESSAGE_KEYS: Set<String> = setOf(
            "codex.approval.mcpToolTitle",
            "codex.approval.mcp",
            "codex.approval.elicitationTitle",
            "permission.allowBotMcpDescription",
            "elicitation.formTitle",
            "elicitation.urlTitle",
        )

        /** Written by tools/yuyu/host-messages.mjs from the desktop's text: the words by language, by key. */
        private val table: Map<String, Map<String, String>> by lazy {
            HostMessage::class.java.getResourceAsStream("/HostMessages.json")?.bufferedReader()?.use {
                ModelJson.decodeFromString<Map<String, Map<String, String>>>(it.readText())
            }.orEmpty()
        }

        fun fromJson(json: JsonElement?): HostMessage? =
            json.str("key")?.let { HostMessage(it, json.obj("params") ?: JsonObject(emptyMap())) }

        /**
         * The text a computer sends with the code of a message beside it, in the app's language
         * where this version knows the code.
         */
        fun worded(text: String?, code: String?, params: JsonObject? = null): String? =
            code?.let { HostMessage(it, params ?: JsonObject(emptyMap())).text } ?: text
    }
}

/** Never fails: a message this version can't read has no text, and costs nothing else around it. */
internal object HostMessageSerializer : KSerializer<HostMessage> {
    override val descriptor = buildClassSerialDescriptor("HostMessage")

    override fun deserialize(decoder: Decoder): HostMessage =
        HostMessage.fromJson((decoder as JsonDecoder).decodeJsonElement()) ?: HostMessage("")

    override fun serialize(encoder: Encoder, value: HostMessage) =
        (encoder as JsonEncoder).encodeJsonElement(
            JsonObject(mapOf("key" to JsonPrimitive(value.key), "params" to value.params)),
        )
}

val NoticeEntry.shownTitle: String get() = titleTemplate?.text ?: title

/**
 * What happened and what to do, with a provider's page and its own words below; as the computer
 * wrote it unless all of it can be worded here.
 */
val NoticeEntry.shownDescription: String?
    get() {
        val steps = descriptionTemplate?.text ?: return description
        val route = if (routeTemplate == null) "" else routeTemplate.text ?: return description
        return listOfNotNull(steps + route, link, detail).filter { it.isNotEmpty() }.joinToString("\n")
    }

/** The option's own name, as a heading over its choices. */
val ConfigOption.shownName: String get() = nameTemplate?.text ?: name

/** [ConfigOption.choiceName] in the app's language where Kettu named the choice, such as a permission mode. */
fun ConfigOption.shownChoiceName(choiceValue: String): String =
    choices?.firstOrNull { it.value == choiceValue }?.shownName ?: choiceValue

val ConfigOption.Choice.shownName: String get() = nameTemplate?.text ?: name
val ConfigOption.Choice.shownDescription: String? get() = descriptionTemplate?.text ?: description

/** Why the turn failed, in the app's language where Kettu wrote it. */
val LastTurn.shownError: String? get() = errorTemplate?.text ?: error

/** How the work stands. Kettu alone says that it waits for its computer, so that is worded here. */
val BotRequest.shownSummary: String?
    get() {
        if (status != BotRequestStatus.WaitingHost || targetHostName.isEmpty()) return summary
        return HostMessage("bot.work.waitsForHost", JsonObject(mapOf("host" to JsonPrimitive(targetHostName)))).text
            ?: summary
    }

/** The option that was picked, where the computer says its name. */
val PermissionResult.AnswerDetails.shownName: String? get() = nameTemplate?.text ?: name

val PendingPermission.Option.shownDescription: String? get() = descriptionTemplate?.text ?: description

/**
 * The name of an option in the app's language: one that is remembered with what it covers, "Always
 * allow `pnpm test` in this project", else what Kettu called it. Null where the computer does not
 * say, or says something this version does not know.
 */
val PendingPermission.Option.wordedName: String? get() = rememberedName ?: nameTemplate?.text

private val PendingPermission.Option.rememberedName: String?
    get() {
        val label = HostMessage.fromJson(ruleMeta.obj("label")) ?: return null
        val changes = ruleMeta.arr("changes") ?: return label.text
        val parts = changes.map { wordedChange(it.objOrNull()) ?: return null }
        val separator = HostMessage("permission.changeSeparator").text ?: return null
        return label.with("changes" to parts.joinToString(separator)).text
    }

/** One thing the option remembers: rules or folders and where they count, or the mode it switches to. */
private fun wordedChange(change: JsonObject?): String? {
    val label = HostMessage.fromJson(change.obj("label")) ?: return null
    val separator = HostMessage("permission.listSeparator").text ?: return null
    val items = change.arr("items")?.mapNotNull { it.strVal() }?.joinToString(separator)
    val place = HostMessage.fromJson(change.obj("place"))?.text
    return label.with("rules" to items, "directories" to items, "place" to place).text
}

private fun HostMessage.with(vararg values: Pair<String, String?>): HostMessage =
    copy(params = JsonObject(values.toMap().filterValues { it != null }.mapValues { JsonPrimitive(it.value) } + params))
