package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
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
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** Hosts that send a window of chats include a separate cursor for each list. */
@Serializable
data class BotChatPage(
    val open: Mark,
    val archived: Mark,
    val removed: List<String> = emptyList(),
) {
    @Serializable
    data class Cursor(
        val at: Double,
        val id: String,
    ) {
        fun isOlderThan(other: Cursor): Boolean =
            at < other.at || (at == other.at && id < other.id)
    }

    @Serializable
    data class Mark(
        val total: Int,
        val before: Cursor? = null,
    )

    fun mark(archived: Boolean): Mark = if (archived) this.archived else this.open

    fun withMark(archived: Boolean, mark: Mark): BotChatPage =
        if (archived) copy(archived = mark) else copy(open = mark)
}

/**
 * Lenient nullable serializer for [BotView.chatPage]. Missing, null, or malformed values decode as
 * `null` so older hosts or unexpected payloads never prevent the Bot itself from decoding, while
 * valid pages serialize back completely for offline cache persistence.
 */
object LenientBotChatPageSerializer : KSerializer<BotChatPage?> {
    override val descriptor: SerialDescriptor =
        buildClassSerialDescriptor("com.anzhiyu.yuyucode.kit.model.BotChatPage")

    override fun serialize(encoder: Encoder, value: BotChatPage?) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("LenientBotChatPageSerializer only supports JSON")
        if (value == null) {
            jsonEncoder.encodeJsonElement(JsonNull)
            return
        }
        jsonEncoder.encodeJsonElement(
            buildJsonObject {
                put("open", encodeMark(value.open))
                put("archived", encodeMark(value.archived))
                put("removed", buildJsonArray { value.removed.forEach { add(JsonPrimitive(it)) } })
            },
        )
    }

    override fun deserialize(decoder: Decoder): BotChatPage? {
        val jsonDecoder = decoder as? JsonDecoder ?: return null
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject ?: return null
        val open = parseMark(obj["open"]) ?: return null
        val archived = parseMark(obj["archived"]) ?: return null
        val removedEl = obj["removed"] as? JsonArray ?: return null
        val removed = ArrayList<String>(removedEl.size)
        for (item in removedEl) {
            val prim = item as? JsonPrimitive ?: return null
            if (!prim.isString) return null
            removed.add(prim.content)
        }
        return BotChatPage(open = open, archived = archived, removed = removed)
    }

    private fun encodeMark(mark: BotChatPage.Mark): JsonObject = buildJsonObject {
        put("total", mark.total)
        val before = mark.before
        if (before == null) {
            put("before", JsonNull)
        } else {
            put(
                "before",
                buildJsonObject {
                    put("at", before.at)
                    put("id", before.id)
                },
            )
        }
    }

    private fun parseMark(element: JsonElement?): BotChatPage.Mark? {
        val obj = element as? JsonObject ?: return null
        val total = parseNonNegativeInt(obj["total"]) ?: return null
        val beforeEl = obj["before"]
        val before = when (beforeEl) {
            null, JsonNull -> null
            is JsonObject -> parseCursor(beforeEl) ?: return null
            else -> return null
        }
        return BotChatPage.Mark(total = total, before = before)
    }

    private fun parseCursor(element: JsonElement?): BotChatPage.Cursor? {
        val obj = element as? JsonObject ?: return null
        val atPrim = obj["at"] as? JsonPrimitive ?: return null
        if (atPrim is JsonNull || atPrim.isString) return null
        val at = atPrim.doubleOrNull?.takeIf { it.isFinite() } ?: return null
        val idPrim = obj["id"] as? JsonPrimitive ?: return null
        if (!idPrim.isString) return null
        return BotChatPage.Cursor(at = at, id = idPrim.content)
    }

    private fun parseNonNegativeInt(element: JsonElement?): Int? {
        val prim = element as? JsonPrimitive ?: return null
        if (prim is JsonNull || prim.isString) return null
        prim.longOrNull?.let { n ->
            return if (n in 0L..Int.MAX_VALUE.toLong()) n.toInt() else null
        }
        val dbl = prim.doubleOrNull ?: return null
        if (!dbl.isFinite() || dbl < 0.0 || dbl > Int.MAX_VALUE.toDouble()) return null
        val whole = dbl.toLong()
        return if (whole.toDouble() == dbl) whole.toInt() else null
    }
}

/** Response payload for `bots.chats`. */
@Serializable
data class BotChatsResult(
    val chats: List<BotChat>,
    val before: BotChatPage.Cursor? = null,
) {
    companion object {
        const val LIMIT: Int = 50
    }
}

internal val BotChat.pageCursor: BotChatPage.Cursor
    get() = BotChatPage.Cursor(at = updatedAt, id = id)

/** Total open chats reported by the host when paginated, or the currently loaded open chat count. */
val BotView.openChatCount: Int
    get() {
        val mark = chatPage?.open
        if (mark != null && mark.before != null) return mark.total
        return allChats.count { !it.archived }
    }

/** Total archived chats reported by the host when paginated, or the currently loaded archived chat count. */
val BotView.archivedChatCount: Int
    get() {
        val mark = chatPage?.archived
        if (mark != null && mark.before != null) return mark.total
        return chats?.count { it.archived } ?: 0
    }

/** Next cursor to ask `bots.chats` for, or `null` when all chats of that list are already loaded. */
fun BotView.chatCursor(archived: Boolean): BotChatPage.Cursor? {
    val mark = chatPage?.mark(archived) ?: return null
    val before = mark.before ?: return null
    if (before.id.isEmpty()) return null
    val currentChats = chats ?: return null
    if (currentChats.count { it.archived == archived } >= mark.total) return null
    return before
}

/**
 * A fresh window may omit older chats by age. Keep only those outside it, never a removal
 * or an older copy of a chat that moved between lists. See `src/shared/bot-paging.ts`.
 */
internal fun BotView.keepingPages(from: BotView?): BotView {
    val previous = from ?: return this
    if (previous.createdAt != createdAt) return this
    val known = previous.chats ?: return this
    val loaded = previous.chatPage ?: return this
    var page = chatPage ?: return this
    val currentChats = chats ?: return this
    val mergedChats = currentChats.toMutableList()
    val excluded = HashSet<String>(currentChats.size + page.removed.size).apply {
        currentChats.forEach { add(it.id) }
        addAll(page.removed)
    }
    for (archived in listOf(false, true)) {
        val mark = page.mark(archived)
        val start = mark.before ?: continue
        val prior = known.filter { it.archived == archived }
        val older = prior.filter { it.id !in excluded && it.pageCursor.isOlderThan(start) }
        val count = currentChats.count { it.archived == archived } + older.size
        if (count > mark.total) continue
        mergedChats.addAll(older)
        // A disjoint new window leaves a gap. Start at its edge instead of skipping that gap.
        val nextBefore = when {
            count == mark.total -> null
            else -> {
                val end = loaded.mark(archived).before
                if (end != null && end.isOlderThan(start) && prior.any { !it.pageCursor.isOlderThan(start) }) {
                    end
                } else {
                    start
                }
            }
        }
        page = page.withMark(archived, mark.copy(before = nextBefore))
    }
    return copy(chats = mergedChats, chatPage = page)
}

/**
 * Validates and appends one page from `bots.chats`, returning the updated [BotView] or `null` if
 * the page does not advance the current cursor or breaks any paging invariant.
 */
internal fun BotView.appendChats(
    result: BotChatsResult,
    archived: Boolean,
    before: BotChatPage.Cursor,
): BotView? {
    if (chatCursor(archived) != before) return null
    val page = chatPage ?: return null
    val currentChats = chats ?: return null
    if (result.chats.isEmpty() || result.chats.size > BotChatsResult.LIMIT) return null
    if (!result.chats.all { it.id.isNotEmpty() && it.archived == archived && it.pageCursor.isOlderThan(before) }) {
        return null
    }
    val nextBefore = result.before
    if (nextBefore != null && nextBefore != result.chats.lastOrNull()?.pageCursor) return null
    val seen = HashSet<String>(currentChats.size + page.removed.size + result.chats.size).apply {
        currentChats.forEach { add(it.id) }
        addAll(page.removed)
    }
    val mergedChats = ArrayList<BotChat>(currentChats.size + result.chats.size).apply {
        addAll(currentChats)
        for (chat in result.chats) {
            if (seen.add(chat.id)) add(chat)
        }
    }
    val count = mergedChats.count { it.archived == archived }
    val mark = page.mark(archived)
    val total = mark.total
    if (count > total || (nextBefore == null && count != total)) return null
    val updatedMark = mark.copy(before = if (count == total) null else nextBefore)
    return copy(chats = mergedChats, chatPage = page.withMark(archived, updatedMark))
}
