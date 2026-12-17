package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import com.anzhiyu.yuyucode.kit.core.str

// ============================================================================
// 主机终端状态、事件、标签管理与流控常量（1:1 对照 TerminalTypes.swift）
// ============================================================================

/** 主机上的单个终端会话信息。 */
@Serializable
data class TerminalInfo(
    val id: String,
    val projectPath: String,
    /** Shell 程序名，例如 `"zsh"` 或 `"pwsh"`。 */
    val shell: String,
    /** 当前或最近运行的前台命令；未运行过命令前为 Shell 名。 */
    val title: String = "",
    /** 是否有非 Shell 的前台进程正在运行。 */
    val busy: Boolean = false,
    /** Shell 退出后的退出码。 */
    val exitCode: Int? = null,
    val createdAt: Double = 0.0,
    /** 所属会话 ID；旧主机或新建会话页打开的终端为 null。 */
    val sessionId: String? = null,
    /** 打开该终端的 Agent；用户自行打开的终端为 null。 */
    val owner: TerminalOwner? = null,
    /** 当前运行轮次中谁正在操作该终端。 */
    val control: SurfaceControl? = null,
    /** 等待密码输入时为 `"password"`。 */
    val waiting: String? = null,
    /** 用户或 Agent 赋予的自定义标签名（JSON 字段名 `name`）。 */
    @SerialName("name")
    val givenName: String? = null,
    /** 自定义名称的设置者：`user` 或 `agent`。 */
    val namedBy: String? = null,
    /** 用户是否已授权会话 Agent 使用该用户打开的终端。 */
    val agentAllowed: Boolean? = null,
    /** 是否有卡片正在请求用户授权 Agent 访问此终端。 */
    val agentAsks: Boolean? = null,
) {
    /** 标签页显示名：优先自定义名，其次命令标题，最后 Shell 名。 */
    val name: String
        get() = when {
            !givenName.isNullOrEmpty() -> givenName
            title.isNotEmpty() -> title
            else -> shell
        }

    /** 是否为用户自行打开的终端（Agent 需经授权方可使用）。 */
    val openedByUser: Boolean get() = owner == null
}

/** 新建终端待 Shell 就绪后自动输入的初始命令。 */
@Serializable
data class TerminalCommand(
    val text: String,
    val run: Boolean = false,
)

/** 主机终端服务推送的事件。 */
sealed class TerminalEvent {
    data class Data(val id: String, val data: String) : TerminalEvent()
    /** 客户端落后后收到的最新输出回放（不参与流控确认）。 */
    data class Replay(val id: String, val replay: String) : TerminalEvent()
    data class Info(val info: TerminalInfo) : TerminalEvent()
    data class Removed(val id: String) : TerminalEvent()
    data class Other(val type: String) : TerminalEvent()

    companion object {
        fun fromJson(json: JsonObject): TerminalEvent = when (val type = json.str("type") ?: "") {
            "terminal.data" -> Data(id = json.str("id") ?: "", data = json.str("data") ?: "")
            "terminal.replay" -> Replay(id = json.str("id") ?: "", replay = json.str("replay") ?: "")
            "terminal.info" -> Info(
                ModelJson.decodeFromJsonElement(
                    json["info"] ?: throw IllegalArgumentException("terminal.info 缺少 info"),
                ),
            )
            "terminal.removed" -> Removed(id = json.str("id") ?: "")
            else -> Other(type)
        }
    }
}

/** 终端标签列表状态机（保留在后台意外中断但用户尚未关闭的过期终端）。 */
class TerminalTabs {
    private val _terminals = mutableListOf<TerminalInfo>()
    private val _stale = linkedSetOf<String>()

    /** 按创建时间升序排列的全部终端。 */
    val terminals: List<TerminalInfo> get() = _terminals.toList()

    /** 已在主机侧消失但仍留在标签栏中等待重启或关闭的终端 ID 集合。 */
    val stale: Set<String> get() = _stale.toSet()

    /** 应用主机最新终端列表，不在新列表中的旧终端标记为 stale。 */
    fun listed(list: List<TerminalInfo>) {
        val known = list.map { it.id }.toSet()
        for (info in _terminals) {
            if (info.id !in known) _stale.add(info.id)
        }
        val kept = _terminals.filter { it.id !in known }
        _terminals.clear()
        _terminals.addAll((kept + list).sortedBy { it.createdAt })
    }

    /** 新增或更新单个运行中的终端并清除其 stale 标记。 */
    fun upsert(info: TerminalInfo) {
        val idx = _terminals.indexOfFirst { it.id == info.id }
        if (idx >= 0) {
            _terminals[idx] = info
        } else {
            _terminals.add(info)
            _terminals.sortBy { it.createdAt }
        }
        _stale.remove(info.id)
    }

    /** 关闭并彻底移除终端。 */
    fun remove(id: String) {
        _terminals.removeAll { it.id == id }
        _stale.remove(id)
    }

    fun markStale(id: String) {
        _stale.add(id)
    }

    /** 终端子进程重启后，将指定的活跃标签标记为 stale。 */
    fun restarted(ids: List<String>) {
        val shown = _terminals.map { it.id }.toSet()
        for (id in ids) {
            if (id in shown) _stale.add(id)
        }
    }
}

/** 终端输出流控参数（与桌面端及主机端保持精确一致）。 */
object TerminalFlow {
    /** 渲染这么多 UTF-16 字符后发送一次确认。 */
    const val ACK_CHARS = 5_000
    /** 未确认字符数超过此高水位时主机暂停输出。 */
    const val HIGH_WATERMARK = 100_000
    /** 未确认字符数低于此低水位时主机恢复输出。 */
    const val LOW_WATERMARK = 5_000
    /** 主机为后接入客户端保留的最大回放字节数（1 MiB）。 */
    const val REPLAY_BYTES = 1024 * 1024
    const val SCROLLBACK = 10_000

    /** 按 UTF-16 码元计数（与 JS `string.length` 及 JVM `String.length` 一致）。 */
    fun count(data: String): Int = data.length
}
