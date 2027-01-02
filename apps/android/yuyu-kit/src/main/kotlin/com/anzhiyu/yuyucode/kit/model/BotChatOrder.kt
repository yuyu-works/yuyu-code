package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

/**
 * The order the user dragged a Bot's chats into, kept per device (1:1 with `src/shared/bot-chat-order.ts`).
 */
@Serializable
data class BotChatOrder(
    val ids: List<String>,
    /** When the newest chat known then was created: a chat created after it is new. */
    val newest: Double,
)

/** Per-device Bot chat list state keyed by Bot key (e.g. `<hostId>/<botId>`). */
data class BotChatLists(
    val all: Map<String, Boolean> = emptyMap(),
    val order: Map<String, BotChatOrder> = emptyMap(),
)

/**
 * The main chat, then the others by activity. In a user [order], chats stay where they were put:
 * chats created since follow the main chat (newest first), and older chats loaded later go last.
 */
fun <T> orderBotChats(
    chats: List<T>,
    mainId: String?,
    order: BotChatOrder?,
    idOf: (T) -> String,
    createdAtOf: (T) -> Double,
    activityAtOf: (T) -> Double,
): List<T> {
    val lead = chats.filter { idOf(it) == mainId }
    val others = chats.filter { idOf(it) != mainId }
    val byActivity = Comparator<T> { a, b -> activityAtOf(b).compareTo(activityAtOf(a)) }
    if (order == null) return lead + others.sortedWith(byActivity)
    val places = HashMap<String, Int>(order.ids.size * 2)
    order.ids.forEachIndexed { index, id -> places[id] = index }
    val placed = others.filter { idOf(it) in places }
    val unplaced = others.filter { idOf(it) !in places }
    return buildList(chats.size) {
        addAll(lead)
        addAll(
            unplaced
                .filter { createdAtOf(it) > order.newest }
                .sortedWith(
                    Comparator<T> { a, b ->
                        val cmp = createdAtOf(b).compareTo(createdAtOf(a))
                        if (cmp != 0) cmp else idOf(a).compareTo(idOf(b))
                    },
                ),
        )
        addAll(placed.sortedBy { places.getValue(idOf(it)) })
        addAll(unplaced.filter { createdAtOf(it) <= order.newest }.sortedWith(byActivity))
    }
}

/**
 * The order after [id] was dropped on [target]'s place in [listed].
 * Archived chats absent from [listed] keep their slot behind the chat they previously followed.
 */
fun <T> moveBotChat(
    listed: List<T>,
    id: String,
    target: String,
    before: BotChatOrder?,
    idOf: (T) -> String,
    createdAtOf: (T) -> Double,
): BotChatOrder? {
    val ids = listed.mapTo(ArrayList(listed.size), idOf)
    val from = ids.indexOf(id)
    val to = ids.indexOf(target)
    if (from < 0 || to < 0 || from == to) return before
    val moved = ids.removeAt(from)
    ids.add(to, moved)
    val here = ids.toHashSet()
    before?.ids?.forEachIndexed { index, gone ->
        if (gone in here) return@forEachIndexed
        val after = before.ids.getOrNull(index - 1)
        val insertAt = if (after == null) 0 else ids.indexOf(after) + 1
        ids.add(insertAt, gone)
        here.add(gone)
    }
    var newest = before?.newest ?: 0.0
    for (chat in listed) {
        val created = createdAtOf(chat)
        if (created > newest) newest = created
    }
    return BotChatOrder(ids = ids, newest = newest)
}

/** Leniently decodes a persisted [BotChatLists] JSON object. */
fun parseBotChatLists(value: JsonElement?): BotChatLists {
    val obj = value as? JsonObject ?: return BotChatLists()
    val allMap = linkedMapOf<String, Boolean>()
    val rawAll = obj["all"] as? JsonObject
    if (rawAll != null) {
        for ((botKey, elem) in rawAll) {
            if ((elem as? JsonPrimitive)?.booleanOrNull == true) allMap[botKey] = true
        }
    }
    val orderMap = linkedMapOf<String, BotChatOrder>()
    val rawOrder = obj["order"] as? JsonObject
    if (rawOrder != null) {
        for ((botKey, elem) in rawOrder) {
            val entry = elem as? JsonObject ?: continue
            val rawIds = entry["ids"] as? JsonArray ?: continue
            val ids = rawIds.mapNotNull { item ->
                val prim = item as? JsonPrimitive
                if (prim != null && prim.isString) prim.contentOrNull else null
            }
            val rawNewest = (entry["newest"] as? JsonPrimitive)?.doubleOrNull
            val newest = if (rawNewest != null && rawNewest.isFinite()) rawNewest else 0.0
            orderMap[botKey] = BotChatOrder(ids = ids, newest = newest)
        }
    }
    return BotChatLists(all = allMap, order = orderMap)
}

/** Returns [lists] without entries matching [gone], or [lists] itself when nothing matches. */
fun pruneBotChatLists(lists: BotChatLists, gone: (String) -> Boolean): BotChatLists {
    if (lists.all.keys.none(gone) && lists.order.keys.none(gone)) return lists
    return BotChatLists(
        all = lists.all.filterKeys { !gone(it) },
        order = lists.order.filterKeys { !gone(it) },
    )
}
