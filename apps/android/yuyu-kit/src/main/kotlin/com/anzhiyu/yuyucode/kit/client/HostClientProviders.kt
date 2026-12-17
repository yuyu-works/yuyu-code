package com.anzhiyu.yuyucode.kit.client

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.AgentDefaultProviderChoice
import com.anzhiyu.yuyucode.kit.model.AgentProvidersConfig
import com.anzhiyu.yuyucode.kit.model.DiscoveredConfigProvider
import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.HostProviderBalance
import com.anzhiyu.yuyucode.kit.model.ProviderCreateInput
import com.anzhiyu.yuyucode.kit.model.ProviderImportInput
import com.anzhiyu.yuyucode.kit.model.ProviderImportResult
import com.anzhiyu.yuyucode.kit.model.ProviderPresetsState
import com.anzhiyu.yuyucode.kit.model.ProviderSyncApplyInput
import com.anzhiyu.yuyucode.kit.model.ProviderSyncModelsResult
import com.anzhiyu.yuyucode.kit.model.ProviderTestInput
import com.anzhiyu.yuyucode.kit.model.ProviderTestResult
import com.anzhiyu.yuyucode.kit.model.ProviderUpdatePatch
import com.anzhiyu.yuyucode.kit.model.SessionProviderSwitchResult
import com.anzhiyu.yuyucode.kit.model.SessionProviderView

// Model provider management RPCs (`providers.*` & `agentProviders.*`).

suspend fun HostClient.listProviders(): List<HostModelProvider> =
    call("providers.list")

suspend fun HostClient.getProvider(providerId: String): HostModelProvider? =
    callNullable("providers.get", buildJsonObject { put("providerId", providerId) })

suspend fun HostClient.providerPresets(refresh: Boolean = false): ProviderPresetsState =
    call("providers.presets", buildJsonObject { put("refresh", refresh) })

suspend fun HostClient.createProvider(input: ProviderCreateInput): HostModelProvider =
    call("providers.create", input.toJson())

suspend fun HostClient.updateProvider(providerId: String, patch: ProviderUpdatePatch): HostModelProvider =
    call(
        "providers.update",
        buildJsonObject {
            put("providerId", providerId)
            put("patch", patch.toJson())
        },
    )

suspend fun HostClient.setProviderApiKey(providerId: String, apiKey: String): HostModelProvider =
    call(
        "providers.setKey",
        buildJsonObject {
            put("providerId", providerId)
            put("apiKey", apiKey)
        },
    )

suspend fun HostClient.clearProviderApiKey(providerId: String): HostModelProvider =
    call("providers.clearKey", buildJsonObject { put("providerId", providerId) })

suspend fun HostClient.removeProvider(providerId: String) {
    send("providers.remove", buildJsonObject { put("providerId", providerId) })
}

suspend fun HostClient.testProvider(input: ProviderTestInput): ProviderTestResult =
    call("providers.test", input.toJson())

suspend fun HostClient.refreshProviderBalance(providerId: String): HostProviderBalance? =
    callNullable("providers.refreshBalance", buildJsonObject { put("providerId", providerId) })

suspend fun HostClient.syncProviderModels(providerId: String): ProviderSyncModelsResult =
    call("providers.syncModels", buildJsonObject { put("providerId", providerId) })

suspend fun HostClient.applyProviderModelSync(input: ProviderSyncApplyInput): HostModelProvider =
    call("providers.applyModelSync", input.toJson())

suspend fun HostClient.discoverConfigProviders(agentId: String? = null): List<DiscoveredConfigProvider> =
    call(
        "providers.discover",
        buildJsonObject {
            if (agentId != null) put("agentId", agentId)
        },
    )

suspend fun HostClient.importConfigProvider(input: ProviderImportInput): ProviderImportResult =
    call("providers.import", input.toJson())

suspend fun HostClient.listAllAgentProviders(): Map<String, AgentProvidersConfig> = try {
    call("agentProviders.listAll")
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) emptyMap() else throw e
}

suspend fun HostClient.setAgentDefaultProvider(
    agentId: String,
    choice: AgentDefaultProviderChoice?,
): AgentProvidersConfig? = try {
    call(
        "agentProviders.setDefault",
        buildJsonObject {
            put("agentId", agentId)
            put("choice", choice?.toJson() ?: JsonNull)
        },
    )
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) null else throw e
}

suspend fun HostClient.setAgentOfficialDisabled(
    agentId: String,
    disabled: Boolean,
): AgentProvidersConfig? = try {
    call(
        "agentProviders.setOfficialDisabled",
        buildJsonObject {
            put("agentId", agentId)
            put("disabled", disabled)
        },
    )
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) null else throw e
}

suspend fun HostClient.setSessionProvider(
    sessionId: String,
    provider: SessionProviderView?,
    sameProtocol: Boolean = false,
): SessionProviderSwitchResult = call(
    "sessions.setProvider",
    buildJsonObject {
        put("sessionId", sessionId)
        put("provider", provider?.toJson() ?: JsonNull)
        if (sameProtocol) put("sameProtocol", true)
    },
)
