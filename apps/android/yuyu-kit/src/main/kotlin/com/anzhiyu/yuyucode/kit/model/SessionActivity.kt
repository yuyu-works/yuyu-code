package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable

/** The current tool call as published in a host's lightweight session summary. */
@Serializable
data class SessionActivity(
    val entryId: String,
    val toolKind: ToolEntry.Kind,
    val title: String,
    val detail: String? = null,
    val startedAt: Double,
)
