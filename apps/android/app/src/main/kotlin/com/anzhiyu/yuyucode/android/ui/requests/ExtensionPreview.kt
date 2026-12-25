package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.ExtensionChangeEntry
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

internal fun ExtensionChangeEntry.heading(): String =
    YuyuStrings.t(if (install != null) "Install extension" else "Change extensions")

private fun label(value: String) = YuyuStrings.t(value.replaceFirstChar { it.uppercaseChar() })

private fun switchValue(value: JsonPrimitive): String {
    if (value.isString) return value.content
    return YuyuStrings.t(if (value.booleanOrNull == true) "On" else "Off")
}

internal fun ExtensionChangeEntry.previewRows(): List<Pair<String, String>> = buildList {
    val item = install
    if (item == null) {
        for (change in items) {
            val scope = if (change.field == "agents") YuyuStrings.t("Agents") + " · " else ""
            val difference = "${switchValue(change.from)} → ${switchValue(change.to)}"
            add(label(change.kind) to "${change.title} · $scope$difference")
        }
        return@buildList
    }

    add(label(item.kind) to item.title)
    add(YuyuStrings.t("Source") to "${item.sourceLabel} · ${label(item.trust)}")
    item.version?.let { add(YuyuStrings.t("Version") to it) }
    add(YuyuStrings.t("Risk") to label(item.risk))
    if (item.kind == "theme") {
        add(YuyuStrings.t("Activate") to YuyuStrings.t(if (item.activate == false) "Off" else "On"))
    }
    if (item.kind == "skill") {
        val agents = (item.agents as? MarketAgents.Some)?.ids?.joinToString() ?: YuyuStrings.t("All agents")
        add(YuyuStrings.t("Agents") to agents)
    }
    if (item.allowedTools.isNotEmpty()) {
        add(YuyuStrings.t("Allowed without asking") to item.allowedTools.joinToString())
    }
    item.runtimeTier?.let { tier ->
        val runtime = when (tier) {
            1 -> "Content only"
            2 -> "Sandboxed script"
            3 -> "Native code"
            else -> tier.toString()
        }
        add(YuyuStrings.t("Runtime") to YuyuStrings.t(runtime))
    }
    val includes = item.counts.toSortedMap().map { (key, count) -> "${label(key)} × $count" }.toMutableList()
    if (item.hasScript) includes.add(YuyuStrings.t("Script"))
    if (item.hasHooks) includes.add(YuyuStrings.t("Hooks"))
    if (includes.isNotEmpty()) add(YuyuStrings.t("Includes") to includes.joinToString())
    for (server in item.servers) add("MCP · ${server.name}" to server.runs)
    if (item.permissions.isNotEmpty()) {
        add(YuyuStrings.t("Permissions") to item.permissions.joinToString {
            if (it.risk == "normal") it.permission else "${it.permission} (${label(it.risk)})"
        })
    }
    if (item.runtimeTier == 3 || item.servers.isNotEmpty()) {
        add(YuyuStrings.t("Runtime") to YuyuStrings.t("Runs with your permissions"))
    }
}
