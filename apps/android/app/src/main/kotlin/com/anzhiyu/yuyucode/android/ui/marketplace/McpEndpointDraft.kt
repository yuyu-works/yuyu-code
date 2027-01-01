package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.model.McpSpec
import com.anzhiyu.yuyucode.kit.model.commandLine
import com.anzhiyu.yuyucode.kit.model.running
import com.anzhiyu.yuyucode.kit.model.withUrl

internal data class McpEndpointDraft(val base: McpSpec, val text: String) {
    fun receiving(spec: McpSpec): McpEndpointDraft? =
        if (text.trim() == spec.commandLine || base.running(text) == spec) null else this

    fun needsReview(spec: McpSpec) = base != spec
    fun checked(spec: McpSpec) = copy(base = spec)
    fun specToSave(spec: McpSpec): McpSpec? = when {
        needsReview(spec) -> null
        spec.isRemote -> spec.withUrl(text)
        else -> spec.running(text)
    }
}
