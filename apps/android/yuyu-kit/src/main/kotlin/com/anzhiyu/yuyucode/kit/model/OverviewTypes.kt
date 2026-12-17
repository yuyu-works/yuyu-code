package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import com.anzhiyu.yuyucode.kit.core.str

// ============================================================================
// Overview 汇总卡片与 GitHub Star 提示状态（1:1 对照 HostClient+Overview.swift）
// ============================================================================

/** 会话最近产出摘要（供总览页与会话卡片预览使用）。 */
@Serializable
data class SessionOutputs(
    /** 该会话创建且未删除的 Artifact 列表（最新在前）。 */
    val artifacts: List<Artifact> = emptyList(),
    /** 回复中提及的 GitHub PR 与 Issue 链接（最新在前）。 */
    val references: List<String> = emptyList(),
    /** 最后一条回复开头的 Markdown 摘要。 */
    val reply: String? = null,
    /** 上一轮结束的耗时（毫秒）。 */
    val turnMs: Double? = null,
    /** 最新 Plan 的条目列表。 */
    val plan: List<PlanItem>? = null,
    /** 当前运行中轮次的开始时间戳（毫秒）。 */
    val turnStartedAt: Double? = null,
) {
    @Serializable
    data class Artifact(
        val id: String,
        val title: String,
    )
}

/** 主机上 gh CLI 检测到的 Kettu 仓库加星状态。 */
@Serializable
data class GitHubStarState(
    /** gh 是否具备加星能力；主机未检测前为 null。 */
    val gh: Boolean? = null,
    val starred: Boolean = false,
) {
    companion object {
        /** 从 `star.changed` 事件中解析最新状态。 */
        fun fromEvent(json: JsonObject): GitHubStarState? {
            if (json.str("type") != "star.changed") return null
            val stateEl = json["state"] ?: return null
            return runCatching { ModelJson.decodeFromJsonElement<GitHubStarState>(stateEl) }.getOrNull()
        }
    }
}
