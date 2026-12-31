package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** The existing setting replaces the complete list, including agents absent on the phone. */
suspend fun HostClient.setAgentTools(id: String, on: Boolean, current: () -> Boolean): HostSettings {
    require(id.isNotBlank())
    check(current())
    val settings = hostSettings()
    currentCoroutineContext().ensureActive()
    check(current() && settings.reportsAgentTools)
    val off = settings.mcp.kettu.off
    if (on == (id !in off)) return settings
    val next = if (on) off.filterNot { it == id } else off + id
    return updateHostSettings(HostSettingsPatch().kettuServerOff(next))
}
