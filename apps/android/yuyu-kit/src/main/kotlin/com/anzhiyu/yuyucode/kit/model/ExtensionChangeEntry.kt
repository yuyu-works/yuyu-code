package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

@Serializable
data class ExtensionChangeEntry(
    val id: String,
    val action: String,
    val install: Install?,
    val items: List<Switch>,
    val expiresAt: Double,
    val outcome: Outcome?,
    val device: FromDevice? = null,
) {
    init {
        require(
            (action == "install" && install != null && items.isEmpty()) ||
                (action == "switch" && install == null && items.isNotEmpty()),
        )
    }

    // The host can record the approving device before installation completes.
    val waits: Boolean get() = outcome == null && device == null

    enum class Decision(val rawValue: String) { CONFIRM("confirm"), DECLINE("decline") }

    @Serializable
    data class Install(
        val kind: String,
        val title: String,
        val version: String? = null,
        val sourceLabel: String,
        val trust: String,
        val risk: String,
        val activate: Boolean? = null,
        val agents: MarketAgents? = null,
        val allowedTools: List<String> = emptyList(),
        val runtimeTier: Int? = null,
        val servers: List<Server> = emptyList(),
        val permissions: List<Permission> = emptyList(),
        val hasHooks: Boolean = false,
        val hasScript: Boolean = false,
        val counts: Map<String, Int> = emptyMap(),
    ) {
        init { require(kind in setOf("plugin", "skill", "theme")) }
    }

    @Serializable data class Server(val name: String, val runs: String)
    @Serializable data class Permission(val permission: String, val risk: String)

    @Serializable
    data class Switch(
        val kind: String,
        val title: String,
        val field: String,
        val from: JsonPrimitive,
        val to: JsonPrimitive,
    ) {
        init {
            require(kind in setOf("plugin", "skill", "theme"))
            require(field in setOf("enabled", "agents", "theme"))
            require(from.isString || from.booleanOrNull != null)
            require(to.isString || to.booleanOrNull != null)
        }
    }

    @Serializable
    data class Outcome(
        val kind: String,
        val undone: Boolean = false,
        val stale: Boolean = false,
        val needsSetup: List<String> = emptyList(),
        val message: String? = null,
    )
}
