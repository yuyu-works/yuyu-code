package com.anzhiyu.yuyucode.kit.model

val HostSettings.Updates.automaticEnabled: Boolean
    get() = automatic == "download" || automatic == "restart"

/** A fleet switch must not replace a computer's own restart or notification choice. */
fun HostSettings.Updates.automaticPatch(enable: Boolean): HostSettingsPatch? = when {
    enable && automatic in setOf("notify", "off") -> HostSettingsPatch().automaticUpdates("download")
    !enable && automaticEnabled -> HostSettingsPatch().automaticUpdates("notify")
    else -> null
}

fun List<HostSettings.Updates>.channelSummary(): String? {
    val reported = mapNotNull { it.channel }.toSet()
    if (reported.isEmpty()) return null
    return reported.singleOrNull()?.takeIf { it == "stable" || it == "beta" } ?: "mixed"
}

fun HostSettings.Updates.channelPatch(next: String): HostSettingsPatch? {
    if (channel !in setOf("stable", "beta") || next !in setOf("stable", "beta") || channel == next) return null
    return HostSettingsPatch().updateChannel(next)
}
