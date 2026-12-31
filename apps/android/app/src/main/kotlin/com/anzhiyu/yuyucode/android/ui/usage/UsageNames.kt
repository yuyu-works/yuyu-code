package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.runtime.*
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.app.HostUiState
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChangedBy
import com.anzhiyu.yuyucode.kit.model.listedAgents
import android.content.SharedPreferences
import com.anzhiyu.yuyucode.android.app.HostModel
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Composable
internal fun usageNamesHidden(prefs: SharedPreferences): State<Boolean> =
    produceState(prefs.getBoolean("usageHideAccountNames", false), prefs) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { settings, key ->
            if (key == "usageHideAccountNames") value = settings.getBoolean(key, false)
        }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        awaitDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }

internal fun usageHarness(id: String) = when (id.substringBefore('~')) {
    "codex" -> "Codex"
    "claude-code", "claude" -> "Claude Code"
    "gemini" -> "Gemini CLI"
    "antigravity" -> "Antigravity"
    "opencode" -> "OpenCode"
    "kimi" -> "Kimi"
    "pi" -> "Pi"
    else -> words("Agent", "智能体")
}

internal class UsageAliases(
    private val keys: Map<String, String>,
    val byKey: Map<String, String>,
    val byId: Map<String, String>,
) {
    fun routeKey(raw: String) = keys[raw] ?: planRouteKey(raw)

    fun mask(card: PlanCardItem): PlanCardItem {
        val alias = byKey[card.cardKey] ?: byId[card.agentId] ?: usageHarness(card.harness)
        return card.copy(
            title = if (card.isProvider && '@' !in card.title) card.title else alias,
            subtitle = null, listAccountLabel = if (card.isProvider) alias else null,
            hosts = card.hosts.map { it.copy(agentName = alias, harnessName = null) },
        )
    }
}

private data class UsageIdentity(val key: String, val id: String, val name: String)

// Slots are never recycled. Persist only opaque identity and family digests, even for retired accounts.
@Composable
internal fun usageAliases(
    prefs: SharedPreferences, hosts: List<HostModel>, history: List<String>,
    states: Map<String, HostUiState>,
): UsageAliases {
    val language = LocalLanguageVersion.current
    val known = remember(hosts, states, language) { hosts.flatMap { host ->
        val agents = states[host.id]?.agents.orEmpty()
        agents.listedAgents().map { agent ->
            val family = agent.harnessName?.trim()?.takeIf { it.isNotEmpty() && '@' !in it }
                ?: usageHarness(agent.harnessId ?: agent.id)
            UsageIdentity(agent.rawPlanKey(host.id), agent.id, family)
        }
    } }
    val result = remember(known, history, language) {
        val saved = prefs.getString("usageAccountNumbers", null)
        val slots = saved?.let { runCatching { Json.decodeFromString<Map<String, Map<String, Int>>>(it) }.getOrNull() }
            .orEmpty().mapValues { it.value.toMutableMap() }.toMutableMap()
        val ids = known.mapTo(hashSetOf()) { it.id }
        val all = known + history.filterNot { it in ids }.map {
            UsageIdentity("history/$it", it, usageHarness(it))
        }
        val unique = all.distinctBy { it.key }
        val keys = unique.associate { it.key to planRouteKey(it.key) }
        val totals = unique.groupingBy { it.name }.eachCount()
        val families = unique.map { it.name }.distinct().associateWith { planRouteKey(it) }
        val last = slots.mapValues { it.value.values.maxOrNull() ?: 0 }.toMutableMap()
        var changed = false
        val names = unique.associate { identity ->
            val group = families.getValue(identity.name)
            val digest = keys.getValue(identity.key)
            val number = slots.getOrPut(group) { mutableMapOf() }.getOrPut(digest) {
                changed = true
                ((last[group] ?: 0) + 1).also { last[group] = it }
            }
            digest to if (totals[identity.name] == 1) identity.name else words("${identity.name} account $number", "${identity.name} 账号 $number")
        }
        val aliases = UsageAliases(keys, names, all.associate { it.id to names.getValue(keys.getValue(it.key)) })
        aliases to if (changed) Json.encodeToString(slots) else null
    }
    LaunchedEffect(result.second) {
        result.second?.let { prefs.edit().putString("usageAccountNumbers", it).apply() }
    }
    return result.first
}

internal fun Flow<HostUiState>.usageUpdates(): Flow<HostUiState> = distinctUntilChangedBy { h ->
    listOf(h.agents, h.agentsEpoch, h.agentsReadFailed, h.connectionEpoch, h.linkVisual,
        h.providers, h.agentProviders, h.name, h.platform)
}

@Composable
internal fun usageHostStates(hosts: List<HostModel>): Map<String, HostUiState> = key(hosts) {
    val batch by produceState(hosts.associate { it.id to it.state.value }, hosts) {
        if (hosts.isEmpty()) return@produceState
        combine(hosts.map { it.state.usageUpdates() }) { states -> hosts.indices.associate { hosts[it].id to states[it] } }
            .conflate().collect { latest ->
                value = latest
                delay(240)
            }
    }
    batch
}
