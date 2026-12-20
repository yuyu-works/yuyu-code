package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put

// ============================================================================
// 乐观发送气泡纯匹配逻辑与状态追踪器（1:1 对齐桌面端 stores/threads.ts）
// ============================================================================

/** 本地乐观用户消息条目的 ID 前缀，便于与主机真实条目区分且避免写入离线磁盘缓存。 */
const val OPTIMISTIC_ENTRY_PREFIX: String = "optimistic:"

/** 快照回声兜底校验允许的主机时钟回偏容忍窗口（10 秒，对齐桌面端 ECHO_SKEW_MS）。 */
const val OPTIMISTIC_ECHO_SKEW_MS: Long = 10_000L

/**
 * Where a session's thread was when a message of this device's went, to find the message in it
 * later. With it, one whose answer was lost with the connection is neither sent twice nor said not
 * to have gone.
 */
@Serializable
data class SentMark(
    /** The last entry the thread held, besides messages still on their way. */
    val after: String? = null,
    /** The thread had been read, and held none. */
    val wasEmpty: Boolean = false,
    /** When it went, in Unix milliseconds. */
    val at: Long,
) {
    enum class Delivery {
        /** The thread or its queue has it. */
        ARRIVED,
        MISSING,

        /** The thread has gone on since, past what this device holds of it. */
        UNKNOWN,
    }

    /**
     * Whether [content], sent at this mark, is in [thread] as the host has it now. What it finds
     * goes into [taken], so that each of several messages with the same words has to find its own.
     */
    fun delivery(
        content: List<UserContent>,
        thread: ThreadState,
        ownDeviceId: String?,
        taken: MutableSet<String>,
    ): Delivery {
        val found = echo(content, thread, ownDeviceId, taken)
            ?: thread.session.queue.lastOrNull { item ->
                item.id !in taken && item.at >= earliest &&
                    (ownDeviceId == null || item.device?.id == ownDeviceId) &&
                    matchesOptimisticContent(content, item.content)
            }?.id
        if (found != null) {
            taken.add(found)
            return Delivery.ARRIVED
        }
        if (thread.older == null || (after != null && thread.entryById(after) != null)) return Delivery.MISSING
        // Its first entry with a time tells how far back the page goes.
        val start = thread.orderView.firstNotNullOfOrNull { id ->
            (thread.rawEntry(id)?.get("at") as? JsonPrimitive)?.doubleOrNull
        }
        return if (start != null && start < earliest) Delivery.MISSING else Delivery.UNKNOWN
    }

    /** The entry a message sent at this mark became, the latest with its content. */
    internal fun echo(
        content: List<UserContent>,
        thread: ThreadState,
        ownDeviceId: String?,
        besides: Set<String>,
    ): String? {
        val order = thread.orderView
        val start = after?.let { order.indexOf(it) } ?: -1
        for (i in order.lastIndex downTo start + 1) {
            val id = order[i]
            if (id in besides) continue
            val entry = thread.entryById(id) ?: continue
            if (!isOwnOptimisticEcho(entry, ownDeviceId)) continue
            val user = (entry as ThreadEntry.User).entry
            if (!matchesOptimisticContent(content, user.content)) continue
            // Without the entry it went after, only its time tells it from the same words sent before.
            if (start < 0 && !wasEmpty && (user.at ?: 0.0) < earliest) continue
            return id
        }
        return null
    }

    private val earliest: Double get() = (at - OPTIMISTIC_ECHO_SKEW_MS).toDouble()

    companion object {
        /** Where [thread] is now; null for one this device has not read. */
        fun of(thread: ThreadState?, at: Long): SentMark {
            val after = thread?.orderView?.lastOrNull { !it.startsWith(OPTIMISTIC_ENTRY_PREFIX) }
            return SentMark(after = after, wasEmpty = thread != null && after == null, at = at)
        }
    }
}

/** 一条尚在等待主机真实回声的本地乐观发送记录。 */
data class OptimisticMessage(
    val id: String,
    val content: List<UserContent>,
    /** Where the thread was when it went, which its echo in a snapshot comes after. */
    val mark: SentMark,
) {
    /** 构造用于展示或写入 ThreadState 的临时用户条目 JSON。 */
    fun toEntryJson(): JsonObject = buildJsonObject {
        put("kind", "user")
        put("id", id)
        put("content", ModelJson.encodeToJsonElement(content))
        put("at", mark.at.toDouble())
    }
}

/** 提取用户消息中的所有文本片段（兼容主机将斜杠命令展开为 `UserContent.Command`）。 */
fun optimisticTextOf(content: List<UserContent>): String = buildString {
    for (part in content) {
        when (part) {
            is UserContent.Text -> append(part.text)
            is UserContent.Command -> append(part.text)
            is UserContent.Ref -> Unit
        }
    }
}

/** 提取用户消息中的所有非文本引用列表（保持原始顺序）。 */
fun optimisticRefsOf(content: List<UserContent>): List<ContentRef> =
    content.mapNotNull { (it as? UserContent.Ref)?.ref }

/**
 * 判断两条非文本引用是否表示同一份附件/引用指纹：
 * - 附件优先按非空 `id` 匹配，兼容主机回声补齐 `sent`/`blob`/`size`/`thumb`/`uri` 等字段；
 * - 图片在 `mimeType` 一致时，兼容本地 `data` 与主机落盘 `blob` 之间的形态转换。
 */
fun sameContentRef(a: ContentRef, b: ContentRef): Boolean = when (a) {
    is ContentRef.AttachmentRef -> {
        if (b !is ContentRef.AttachmentRef) {
            false
        } else if (a.attachment.id.isNotEmpty() && b.attachment.id.isNotEmpty()) {
            a.attachment.id == b.attachment.id
        } else {
            a.attachment.type == b.attachment.type && a.attachment.name == b.attachment.name
        }
    }
    is ContentRef.Image -> {
        if (b !is ContentRef.Image || a.mimeType != b.mimeType) {
            false
        } else if (a.blob != null && b.blob != null) {
            a.blob == b.blob
        } else if (a.data != null && b.data != null) {
            a.data == b.data
        } else {
            true
        }
    }
    is ContentRef.Audio -> b is ContentRef.Audio &&
        a.mimeType == b.mimeType && a.size == b.size && a.name == b.name
    is ContentRef.Video -> b is ContentRef.Video &&
        a.mimeType == b.mimeType && a.size == b.size && a.name == b.name
    is ContentRef.Link -> b is ContentRef.Link && a.uri == b.uri && a.name == b.name
    is ContentRef.Terminal -> b is ContentRef.Terminal && a.id == b.id
    is ContentRef.Page -> b is ContentRef.Page && a.tabId == b.tabId
    is ContentRef.Device -> b is ContentRef.Device && a.id == b.id
    is ContentRef.Plugin -> b is ContentRef.Plugin &&
        a.mention.pluginId == b.mention.pluginId &&
        a.mention.source == b.mention.source &&
        a.mention.item == b.mention.item
    is ContentRef.Unsupported -> b is ContentRef.Unsupported && a.label == b.label
}

/**
 * 判断主机回推的用户消息内容是否与本地乐观发送的内容指纹一致：
 * 要求文本完全一致，且附件/引用数量与逐项指纹全部一致。
 */
fun matchesOptimisticContent(
    optimistic: List<UserContent>,
    incoming: List<UserContent>,
): Boolean {
    if (optimisticTextOf(optimistic) != optimisticTextOf(incoming)) return false
    val refsA = optimisticRefsOf(optimistic)
    val refsB = optimisticRefsOf(incoming)
    if (refsA.size != refsB.size) return false
    for (i in refsA.indices) {
        if (!sameContentRef(refsA[i], refsB[i])) return false
    }
    return true
}

/**
 * 判断一条对话条目是否可能属于本设备发出的真实用户消息回声：
 * - 必须是真实（非 `optimistic:`）的 [ThreadEntry.User]；
 * - 排除跨会话消息（`from`）、审批回执（`approval`）和 Kettu 系统消息（`kettu`）；
 * - 允许 `steered == true`，避免主机将追问按 steered 落库时残留乐观气泡；
 * - 当已知本设备 ID [ownDeviceId] 时，排除无 `device`（主机桌面端本地发送）或 `device.id != ownDeviceId`（其他设备发送）的消息。
 */
fun isOwnOptimisticEcho(
    entry: ThreadEntry,
    ownDeviceId: String? = null,
): Boolean {
    if (entry !is ThreadEntry.User) return false
    val user = entry.entry
    if (user.id.startsWith(OPTIMISTIC_ENTRY_PREFIX)) return false
    if (user.from != null || user.approval == true || user.kettu == true) return false
    if (ownDeviceId != null) {
        val device = user.device ?: return false
        if (device.id != ownDeviceId) return false
    }
    return true
}

/**
 * 单个会话的乐观发送气泡追踪器（纯内存状态，无 Android 依赖，便于 JVM 单测）。
 *
 * 维护尚未收到主机真实条目回声的本地乐观发送记录：
 * - [beginSend]：立即在当前线程末尾追加 `optimistic:` 气泡；
 * - [cancel]：发送 RPC 失败时立即撤回对应乐观气泡；
 * - [onPatchesApplied]：实时补丁批次应用后，将匹配指纹的 `entry.add` 回声原位替换并移除对应乐观记录；
 * - [onSnapshotLoaded]：`sessions.open` / `sessions.snapshot` 抵达时结算已落库回声并保留未落库乐观气泡在末尾。
 */
class OptimisticSendTracker {
    private val pending = ArrayList<OptimisticMessage>()
    private var nextSeq: Long = 0L

    /** 当前是否还有待确认的乐观发送条目。 */
    val hasPending: Boolean get() = pending.isNotEmpty()

    /** 当前待确认的乐观发送条目只读快照（按发送先后排序）。 */
    val items: List<OptimisticMessage> get() = pending.toList()

    /**
     * 记录一次新的乐观发送；若当前已有已加载的 [thread]，立即在其末尾追加对应的乐观用户气泡。
     */
    fun beginSend(
        content: List<UserContent>,
        thread: ThreadState?,
        sentAtMs: Long = System.currentTimeMillis(),
    ): OptimisticMessage {
        val item = OptimisticMessage(
            id = "$OPTIMISTIC_ENTRY_PREFIX${++nextSeq}",
            content = content,
            mark = SentMark.of(thread, sentAtMs),
        )
        pending.add(item)
        thread?.appendOptimistic(item.toEntryJson())
        return item
    }

    /** 撤回指定乐观发送记录（例如 RPC 失败），并从 [thread] 中删除其临时气泡。 */
    fun cancel(optimisticId: String, thread: ThreadState?): Boolean {
        val removed = pending.removeAll { it.id == optimisticId }
        val removedFromThread = thread?.removeOptimistic(optimisticId) ?: false
        return removed || removedFromThread
    }

    /** 清空全部待确认乐观记录。 */
    fun clear() {
        pending.clear()
    }

    /**
     * 在 [batches] 已通过 `thread.apply(...)` 应用之后结算乐观条目：
     * - 若批次包含 `thread.reset`，按完整快照语义重新结算；
     * - 否则按补丁顺序逐条匹配 `entry.add` 中的本设备真实用户消息，先进先出消除对应乐观记录，
     *   并将剩余未确认的乐观条目继续保持在线程末尾。
     *
     * Returns the bubbles whose messages arrived.
     */
    fun onPatchesApplied(
        thread: ThreadState,
        batches: List<PatchBatch>,
        ownDeviceId: String? = null,
    ): List<String> {
        if (pending.isEmpty()) return emptyList()
        val allPatches = batches.flatMap { it.patches }
        if (allPatches.any { it is Patch.ThreadReset }) return onSnapshotLoaded(thread, ownDeviceId)

        val settledIds = ArrayList<String>()
        for (patch in allPatches) {
            if (patch !is Patch.EntryAdd) continue
            val decoded = ThreadEntry.fromJson(patch.entry)
            if (!isOwnOptimisticEcho(decoded, ownDeviceId)) continue
            val user = (decoded as ThreadEntry.User).entry
            val matchIndex = pending.indexOfFirst { matchesOptimisticContent(it.content, user.content) }
            if (matchIndex >= 0) {
                val matched = pending.removeAt(matchIndex)
                settledIds.add(matched.id)
            }
            if (pending.isEmpty()) break
        }
        thread.syncOptimisticTail(settledIds = settledIds, remaining = pending)
        return settledIds
    }

    /**
     * 在 `sessions.open` / `sessions.snapshot` 构建新 [thread] 后结算乐观条目：
     * 从最新条目倒序查找位于发送位置之后的真实本设备用户回声（同一真实条目至多抵消一条乐观记录），
     * 尚未落库的乐观记录自动重新附着在新快照末尾。
     *
     * Returns the bubbles whose messages arrived.
     */
    fun onSnapshotLoaded(
        thread: ThreadState,
        ownDeviceId: String? = null,
    ): List<String> {
        if (pending.isEmpty()) return emptyList()
        val taken = HashSet<String>()
        val (settled, kept) = pending.partition { item ->
            item.mark.echo(item.content, thread, ownDeviceId, besides = taken)?.let { taken.add(it) } == true
        }
        pending.clear()
        pending.addAll(kept)
        if (pending.isNotEmpty()) {
            thread.syncOptimisticTail(settledIds = emptyList(), remaining = pending)
        }
        return settled.map { it.id }
    }
}
