package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.account.DelegatedDaemon
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.arr
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.bytes
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.core.strVal
import com.anzhiyu.yuyucode.kit.remote.RelayRoutingMode
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.AutoCompactSettings
import com.anzhiyu.yuyucode.kit.model.ClaudeSettingChange
import com.anzhiyu.yuyucode.kit.model.ClaudeSettings
import com.anzhiyu.yuyucode.kit.model.ClockRequest
import com.anzhiyu.yuyucode.kit.model.ComputerUseStatus
import com.anzhiyu.yuyucode.kit.model.ContextBreakdown
import com.anzhiyu.yuyucode.kit.model.DeviceActivity
import com.anzhiyu.yuyucode.kit.model.DeviceReport
import com.anzhiyu.yuyucode.kit.model.DiagnosticsStopRecordingResult
import com.anzhiyu.yuyucode.kit.model.DiscoveryRequestEvent
import com.anzhiyu.yuyucode.kit.model.EnvironmentInfo
import com.anzhiyu.yuyucode.kit.model.HarnessUninstall
import com.anzhiyu.yuyucode.kit.model.HostDetails
import com.anzhiyu.yuyucode.kit.model.HostDiagnosticsStatus
import com.anzhiyu.yuyucode.kit.model.HostDrive
import com.anzhiyu.yuyucode.kit.model.HostLoadWatch
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.decodeHostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.HostUpdateStatus
import com.anzhiyu.yuyucode.kit.model.LightAgent
import com.anzhiyu.yuyucode.kit.model.MemoryBackendStatusResponse
import com.anzhiyu.yuyucode.kit.model.MemoryDraft
import com.anzhiyu.yuyucode.kit.model.MemoryEntry
import com.anzhiyu.yuyucode.kit.model.MemoryImportResult
import com.anzhiyu.yuyucode.kit.model.MemoryImportScan
import com.anzhiyu.yuyucode.kit.model.MemoryImportSource
import com.anzhiyu.yuyucode.kit.model.MemoryListResult
import com.anzhiyu.yuyucode.kit.model.MemoryOverview
import com.anzhiyu.yuyucode.kit.model.MemoryProvidersConfig
import com.anzhiyu.yuyucode.kit.model.MemoryScope
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.OwnRelayCheck
import com.anzhiyu.yuyucode.kit.model.OwnRelayProblem
import com.anzhiyu.yuyucode.kit.model.PathCompletion
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus
import com.anzhiyu.yuyucode.kit.model.ReportContext
import com.anzhiyu.yuyucode.kit.model.ReportDraft
import com.anzhiyu.yuyucode.kit.model.ReportExtra
import com.anzhiyu.yuyucode.kit.model.ReportNotBuiltException
import com.anzhiyu.yuyucode.kit.model.ReportNotSubmittedException
import com.anzhiyu.yuyucode.kit.model.ReportOrigin
import com.anzhiyu.yuyucode.kit.model.ReportRange
import com.anzhiyu.yuyucode.kit.model.ResetSpendCode
import com.anzhiyu.yuyucode.kit.model.SshVaultSnapshot
import com.anzhiyu.yuyucode.kit.model.SubmittedReport
import com.anzhiyu.yuyucode.kit.model.UpdateConfirmationAction
import com.anzhiyu.yuyucode.kit.model.UsageScope
import com.anzhiyu.yuyucode.kit.model.UsageStatus
import com.anzhiyu.yuyucode.kit.model.UsageSummary
import com.anzhiyu.yuyucode.kit.model.UsageTotal
import java.util.Base64
import java.util.UUID

// ============================================================================
// 主机设置、远程访问、配对、更新、Harnesses、Memory、Usage 与 HostLoad RPC
// （1:1 对照 HostClient+Admin / Harnesses / Memory / Usage / HostLoad.swift）
// ============================================================================

// ----------------------------------------------------------------------------
// 主机设置
// ----------------------------------------------------------------------------

suspend fun HostClient.hostSettings(): HostSettings = decodeHostSettings(call<JsonObject>("settings.get"))

// Keep in sync with HOST_SETTING_KEYS.remote. An owner phone is not a local or web admin.
fun canUpdateRemoteSetting(key: String): Boolean = when (key) {
    "name", "relayRegions", "allowUserForwards", "allowLanForwards", "inbox" -> true
    else -> false
}

suspend fun HostClient.updateHostSettings(patch: HostSettingsPatch, disabledAgentIds: List<String>? = null): HostSettings {
    val remote = patch.json["remote"]
    if (remote != null && (remote !is JsonObject || !remote.keys.all(::canUpdateRemoteSetting))) {
        throw HostRpcException(
            "forbidden",
            "Change remote access, permissions, direct connections and relays on the host computer.",
            reason = HostRpcException.REASON_HOST_ONLY_SETTING,
        )
    }
    return decodeHostSettings(call<JsonObject>("settings.update", buildJsonObject {
        put("patch", patch.json)
        if (disabledAgentIds != null) put("disabledAgentIds", JsonArray(disabledAgentIds.map { JsonPrimitive(it) }))
    }))
}

suspend fun HostClient.setAgentBinary(harnessId: String, path: String): HostSettings =
    call("settings.setAgentBinary", buildJsonObject {
        put("harnessId", harnessId)
        put("path", path)
    })

suspend fun HostClient.setShellPath(path: String): HostSettings =
    call("settings.setShellPath", buildJsonObject { put("path", path) })

suspend fun HostClient.addAgent(harnessId: String, name: String, folder: String?): String =
    call("settings.addAgent", buildJsonObject {
        put("harnessId", harnessId)
        put("name", name)
        put("folder", folder?.let { JsonPrimitive(it) } ?: JsonNull)
    })

suspend fun HostClient.renameAgent(agentId: String, name: String) {
    send("settings.renameAgent", buildJsonObject {
        put("agentId", agentId)
        put("name", name)
    })
}

suspend fun HostClient.removeAgent(agentId: String, trash: Boolean, expectedLoginId: String? = null) {
    send("settings.removeAgent", buildJsonObject {
        put("agentId", agentId)
        put("trash", trash)
        if (expectedLoginId != null) put("expectedLoginId", expectedLoginId)
    })
}

suspend fun HostClient.setAgentColor(agentId: String, color: String) {
    send("settings.setAgentColor", buildJsonObject {
        put("agentId", agentId)
        put("color", color)
    })
}

// ----------------------------------------------------------------------------
// 远程访问、配对设备与自建中继
// ----------------------------------------------------------------------------

suspend fun HostClient.remoteStatus(): RemoteAccessStatus = call("remote.status")

/** Host-only (or desktop/web-admin daemon) RPC: Android paired devices receive `forbidden`. */
suspend fun HostClient.openPairing(): Int? = callNullable("remote.pair")

/** Host-only (or desktop/web-admin daemon) RPC: Android paired devices receive `forbidden`. */
suspend fun HostClient.closePairing(codeId: Int) {
    send("remote.closePairing", buildJsonObject { put("codeId", codeId) })
}

/** Host-only (or desktop/web-admin daemon) RPC: Android paired devices receive `forbidden`. */
suspend fun HostClient.answerPairing(codeId: Int, add: Boolean, name: String) {
    send("remote.answerPairing", buildJsonObject {
        put("codeId", codeId)
        put("add", add)
        put("name", name)
    })
}

/** Fetches the currently waiting same-account discovery request on the host, or null if none. */
suspend fun HostClient.pendingDiscovery(): DiscoveryRequestEvent? {
    val raw = channel.requestNull("remote.pendingDiscovery") ?: return null
    if (raw is JsonNull) return null
    return DiscoveryRequestEvent.fromJson(raw)
}

/**
 * Approves or declines a same-account discovery pairing request on the host.
 * Returns true when this answer counted, or false when the host replied `"gone"`.
 */
suspend fun HostClient.answerDiscovery(requestId: Int, add: Boolean, name: String): Boolean {
    val raw = channel.request(
        "remote.answerDiscovery",
        buildJsonObject {
            put("requestId", requestId)
            put("add", add)
            put("name", name)
        },
    )
    val text = (raw as? JsonPrimitive)?.takeIf { it.isString }?.content
    return text != "gone"
}

/** daemon 对 `account.attach` RPC 的处理结果。 */
data class AccountAttachResult(
    val status: Status,
    val accountId: String?,
    val clientId: String?,
) {
    enum class Status(val rawValue: String) {
        ATTACHED("attached"),
        ALREADY_SIGNED_IN("already_signed_in"),
        OTHER_ACCOUNT("other_account"),
        UNSUPPORTED("unsupported");

        companion object {
            fun fromRaw(raw: String?): Status? = entries.firstOrNull { it.rawValue == raw }
        }
    }
}

/** 经端到端加密通道为未登录的 daemon 挂载代签发账号凭证。 */
suspend fun HostClient.accountAttach(delegated: DelegatedDaemon): AccountAttachResult {
    val result = channel.request(
        "account.attach",
        buildJsonObject {
            put(
                "account",
                buildJsonObject {
                    put("id", delegated.account.id)
                    put("email", delegated.account.email)
                    put("name", delegated.account.name?.let { JsonPrimitive(it) } ?: JsonNull)
                    put("avatarUrl", delegated.account.avatarUrl?.let { JsonPrimitive(it) } ?: JsonNull)
                },
            )
            put("subscription", delegated.subscription)
            put("refreshToken", delegated.refreshToken)
        },
    ) as? JsonObject
    val status = AccountAttachResult.Status.fromRaw(result?.str("status"))
        ?: throw HostRpcException(
            "internal",
            "Invalid account.attach result",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    return AccountAttachResult(
        status = status,
        accountId = result?.str("accountId"),
        clientId = result?.str("clientId"),
    )
}

suspend fun HostClient.renameDevice(id: String, name: String) {
    val result = channel.request("remote.renameDevice", buildJsonObject {
        put("id", id)
        put("name", name)
    })
    val failure = (result as? JsonPrimitive)?.takeIf { it.isString }?.content
    if (failure != null) throw HostRpcException(failure, failure)
}

/** Removes a paired device; on current hosts a paired device may only remove itself. */
suspend fun HostClient.removeDevice(id: String) {
    val result = channel.request("remote.removeDevice", buildJsonObject { put("id", id) })
    val failure = (result as? JsonPrimitive)?.takeIf { it.isString }?.content
    if (failure != null) throw HostRpcException(failure, failure)
}

suspend fun HostClient.deviceActivity(id: String): List<DeviceActivity> =
    call("remote.activity", buildJsonObject { put("id", id) })

/** Host-only RPC: paired devices receive `forbidden` on current hosts. */
suspend fun HostClient.resetRemoteAccess() {
    send("remote.reset")
}

suspend fun HostClient.retryDirect() {
    send("remote.retryDirect")
}

suspend fun HostClient.retryRelay() {
    send("remote.retryRelay")
}

/** Triggers a fresh latency probe across official relay regions on the host. */
suspend fun HostClient.measureRelays() {
    send("remote.measureRelays")
}

private fun parseOwnRelayCheck(result: JsonObject?, fallbackUrl: String): OwnRelayCheck {
    if (result?.bool("ok") == true) {
        val features = result.arr("features")?.mapNotNull { it.strVal() }
        return OwnRelayCheck.Ok(
            url = result.str("url") ?: fallbackUrl,
            pin = result.str("pin"),
            version = result.str("version"),
            id = result.str("id"),
            features = features,
        )
    }
    return OwnRelayCheck.Failed(OwnRelayProblem.fromRaw(result?.str("problem")))
}

/** Host-only (or web-admin daemon) RPC: Android paired devices receive `forbidden`. */
suspend fun HostClient.useOwnRelay(url: String, key: String?, pin: String?): OwnRelayCheck {
    val result = channel.request("remote.useOwnRelay", buildJsonObject {
        put("url", url)
        put("key", key?.let { JsonPrimitive(it) } ?: JsonNull)
        put("pin", pin?.let { JsonPrimitive(it) } ?: JsonNull)
    }) as? JsonObject
    return parseOwnRelayCheck(result, url)
}

/** Host-only (or web-admin daemon) RPC: adds a self-hosted relay (`remote.addOwnRelay`; `forbidden` for Android). */
suspend fun HostClient.addOwnRelay(
    url: String,
    key: String?,
    pin: String?,
    name: String? = null,
): OwnRelayCheck {
    val result = channel.request("remote.addOwnRelay", buildJsonObject {
        put("url", url)
        put("key", key?.let { JsonPrimitive(it) } ?: JsonNull)
        put("pin", pin?.let { JsonPrimitive(it) } ?: JsonNull)
        if (name != null) put("name", JsonPrimitive(name))
    }) as? JsonObject
    return parseOwnRelayCheck(result, url)
}

/** Host-only (or web-admin daemon) RPC: updates a self-hosted relay (`remote.updateOwnRelay`; `forbidden` for Android). */
suspend fun HostClient.updateOwnRelay(
    id: String,
    name: String? = null,
    includeName: Boolean = name != null,
    url: String? = null,
    key: String? = null,
    includeKey: Boolean = key != null,
    pin: String? = null,
    includePin: Boolean = pin != null,
    enabled: Boolean? = null,
): OwnRelayCheck {
    val result = channel.request("remote.updateOwnRelay", buildJsonObject {
        put("id", id)
        if (includeName) put("name", name?.let { JsonPrimitive(it) } ?: JsonNull)
        if (url != null) put("url", url)
        if (includeKey) put("key", key?.let { JsonPrimitive(it) } ?: JsonNull)
        if (includePin) put("pin", pin?.let { JsonPrimitive(it) } ?: JsonNull)
        if (enabled != null) put("enabled", enabled)
    }) as? JsonObject
    return parseOwnRelayCheck(result, url ?: "")
}

/** Host-only (or web-admin daemon) RPC: removes a self-hosted relay (`remote.removeOwnRelay`; `forbidden` for Android). */
suspend fun HostClient.removeOwnRelay(id: String) {
    send("remote.removeOwnRelay", buildJsonObject { put("id", id) })
}

/** Host-only (or web-admin daemon) RPC: reorders relay slots (`remote.reorderRelays`; `forbidden` for Android). */
suspend fun HostClient.reorderRelays(order: List<String>) {
    send("remote.reorderRelays", buildJsonObject {
        put("order", JsonArray(order.map { JsonPrimitive(it) }))
    })
}

/** Host-only (or web-admin daemon) RPC: sets relay routing mode (`remote.setRelayMode`; `forbidden` for Android). */
suspend fun HostClient.setRelayMode(mode: RelayRoutingMode) {
    send("remote.setRelayMode", buildJsonObject { put("mode", mode.rawValue) })
}

// ----------------------------------------------------------------------------
// 主机详情、更新器、路径补全、清空会话与问题报告
// ----------------------------------------------------------------------------

suspend fun HostClient.hostDetails(): HostDetails = call("host.info")

/** Read-only computer use runtime status of the host (driver availability and system permissions). */
suspend fun HostClient.computerStatus(): ComputerUseStatus = call("computer.status")

suspend fun HostClient.updateStatus(): HostUpdateStatus = call("updates.status")

suspend fun HostClient.checkForUpdate(): HostUpdateStatus = call("updates.check")

/** 开始下载更新；新版主机同步返回最新更新状态，旧版主机返回 `null`。 */
suspend fun HostClient.downloadUpdate(): HostUpdateStatus? {
    val raw = channel.request("updates.download") ?: return null
    if (raw is JsonNull) return null
    return runCatching { ModelJson.decodeFromJsonElement<HostUpdateStatus>(raw) }.getOrNull()
}

/** 仅预下载更新包、下载完成后不自动重启安装（需要主机 `host.info.remoteDownloadOnly == true`）。 */
suspend fun HostClient.downloadUpdateOnly(): HostUpdateStatus? {
    val raw = channel.request("updates.downloadOnly") ?: return null
    if (raw is JsonNull) return null
    return runCatching { ModelJson.decodeFromJsonElement<HostUpdateStatus>(raw) }.getOrNull()
}

/** 请求主机重启以安装已就绪的更新；新版主机同步返回最新更新状态，旧版主机返回 `null`。 */
suspend fun HostClient.restartToUpdate(): HostUpdateStatus? {
    val raw = channel.request("updates.restart") ?: return null
    if (raw is JsonNull) return null
    return runCatching { ModelJson.decodeFromJsonElement<HostUpdateStatus>(raw) }.getOrNull()
}

/** 取消正在进行的下载、待确认请求或空闲等待；新版主机同步返回最新更新状态，旧版主机返回 `null`。 */
suspend fun HostClient.cancelUpdate(): HostUpdateStatus? {
    val raw = channel.request("updates.cancel") ?: return null
    if (raw is JsonNull) return null
    return runCatching { ModelJson.decodeFromJsonElement<HostUpdateStatus>(raw) }.getOrNull()
}

/** 响应主机待确认的更新时机请求（立即重启 / 空闲后重启 / 取消），并返回最新更新状态。 */
suspend fun HostClient.confirmUpdate(
    requestId: String,
    action: UpdateConfirmationAction,
): HostUpdateStatus = call(
    "updates.confirm",
    buildJsonObject {
        put("requestId", requestId)
        put("action", action.rawValue)
    },
)

suspend fun HostClient.dismissUpdate() {
    send("updates.dismiss")
}

suspend fun HostClient.completePath(typed: String): PathCompletion =
    call("paths.complete", buildJsonObject { put("path", typed) })

/**
 * The ready drive roots of a Windows host (`C:\`, `D:\`, ...) in letter order; other systems
 * return an empty list. Older hosts without `paths.drives` throw `unknown_method`.
 */
suspend fun HostClient.listDrives(): List<String> = call("paths.drives")

/** Convenience wrapper returning ready drive roots as [HostDrive] entries. */
suspend fun HostClient.drives(): List<HostDrive> = listDrives().map(::HostDrive)

suspend fun HostClient.removeAllSessions() {
    send("sessions.removeAll")
}

// ----------------------------------------------------------------------------
// Diagnostics & Debug Mode
// ----------------------------------------------------------------------------

/** Current diagnostics state: active recording, debug mode status, and supported host actions. */
suspend fun HostClient.diagnosticsStatus(): HostDiagnosticsStatus = call("diagnostics.status")

/** Starts recording steps to reproduce on the host; desktop hosts only. */
suspend fun HostClient.startDiagnosticsRecording(): HostDiagnosticsStatus = call("diagnostics.startRecording")

/** Stops recording steps to reproduce on the host and returns the recorded span; desktop hosts only. */
suspend fun HostClient.stopDiagnosticsRecording(): DiagnosticsStopRecordingResult = call("diagnostics.stopRecording")

/** Deletes detailed record log files on the host; refused while detailed records are on. */
suspend fun HostClient.clearVerboseRecords() {
    send("diagnostics.clearVerbose")
}

/** Restarts the desktop app normally (leaving debug mode); never enables debug mode. */
suspend fun HostClient.restartNormally() {
    channel.requestNull("diagnostics.restartNormally")
}

suspend fun HostClient.buildReport(
    description: String,
    range: ReportRange,
    extras: List<ReportExtra>,
    context: ReportContext? = null,
): DeviceReport {
    val request = buildJsonObject {
        put("description", description)
        put("range", range.toJson())
        put("extras", JsonArray(extras.map { JsonPrimitive(it.rawValue) }))
        put("context", context?.toJson() ?: JsonNull)
    }
    val answer = channel.request("host.report", buildJsonObject { put("request", request) }) as? JsonObject
    if (answer?.bool("ok") != true) {
        throw ReportNotBuiltException(answer?.str("reason") ?: "failed")
    }
    val ref = answer.str("ref")
    val zip = answer.bytes("zip")
    if (ref == null || zip == null) throw ReportNotBuiltException("failed")
    val files = answer["files"]
        ?.let { runCatching { ModelJson.decodeFromJsonElement<List<DeviceReport.File>>(it) }.getOrNull() }
        ?: emptyList()
    return DeviceReport(
        files = files,
        size = answer.int("size") ?: zip.size,
        ref = ref,
        zip = zip,
    )
}

suspend fun HostClient.submitReport(ref: String): SubmittedReport {
    val answer = channel.request("host.submitReport", buildJsonObject { put("ref", ref) }) as? JsonObject
    val id = answer?.str("id")
    if (answer?.bool("ok") != true || id == null) {
        throw ReportNotSubmittedException(answer?.str("reason") ?: "failed", answer?.str("message"))
    }
    return SubmittedReport(
        id = id,
        version = answer.str("version") ?: "",
        system = answer.str("system") ?: "",
    )
}

// ----------------------------------------------------------------------------
// Harnesses 生命周期、环境、认证、供应商凭据、自动压缩与重置额度
// ----------------------------------------------------------------------------

const val CODEX_DEVICE_URL = "https://auth.openai.com/codex/device"
private val codexDeviceCode = Regex("[A-Z0-9]{4}-[A-Z0-9]{4,5}")

/** Subscribe before sending the request. Only the final RPC response confirms sign-in. */
suspend fun HostClient.signInToCodex(agentId: String, onCode: (String) -> Unit) = coroutineScope {
    val id = UUID.randomUUID().toString()
    val target = buildJsonObject {
        put("agentId", agentId)
        put("signInId", id)
    }
    val reader = launch(start = CoroutineStart.UNDISPATCHED) {
        val code = channel.events.mapNotNull { event ->
            val payload = event.payload
            if (event.name != "agents.signInLink" || payload.str("agentId") != agentId ||
                payload.str("signInId") != id || payload.str("url") != CODEX_DEVICE_URL
            ) return@mapNotNull null
            payload.str("deviceCode")?.takeIf { codexDeviceCode.matches(it) }
        }.first()
        onCode(code)
    }
    try {
        send("agents.authenticate", buildJsonObject {
            put("agentId", agentId)
            put("signInId", id)
            put("methodId", "chat-gpt-device-code")
        })
    } catch (cancelled: CancellationException) {
        withContext(NonCancellable) {
            withTimeoutOrNull(3_000L) { runCatching { send("agents.cancelSignIn", target) } }
        }
        throw cancelled
    } finally {
        reader.cancel()
    }
}

suspend fun HostClient.logOut(agentId: String) {
    send("agents.logout", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.updateProgram(agentId: String) {
    send("agents.updateCli", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.updateAgent(agentId: String) {
    send("agents.update", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.installAgent(agentId: String, method: String? = null) {
    send("agents.install", buildJsonObject {
        put("agentId", agentId)
        if (method != null) put("method", method)
    })
}

suspend fun HostClient.refreshAccount(agentId: String) {
    send("agents.refreshAccount", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.claudeSettings(agentId: String): ClaudeSettings =
    call("agents.claudeSettings", buildJsonObject { put("agentId", agentId) })

suspend fun HostClient.setClaudeSetting(agentId: String, change: ClaudeSettingChange) {
    send("agents.setClaudeSetting", buildJsonObject {
        put("agentId", agentId)
        put("change", change.toJson())
    })
}

suspend fun HostClient.autoCompact(agentId: String): AutoCompactSettings =
    call("agents.autoCompact", buildJsonObject { put("agentId", agentId) })

suspend fun HostClient.setAutoCompact(agentId: String, model: String?, value: Int?) {
    send("agents.setAutoCompact", buildJsonObject {
        put("agentId", agentId)
        put("change", buildJsonObject {
            put("model", model?.let { JsonPrimitive(it) } ?: JsonNull)
            put("value", value?.let { JsonPrimitive(it) } ?: JsonNull)
        })
    })
}

suspend fun HostClient.spendReset(agentId: String, creditId: String, requestId: UUID): ResetSpendCode {
    val result = channel.request("agents.spendReset", buildJsonObject {
        put("agentId", agentId)
        put("creditId", creditId)
        put("requestId", requestId.toString().lowercase())
    }) as? JsonObject
    val codeEl = result?.get("code") ?: JsonPrimitive("other")
    return ModelJson.decodeFromJsonElement(codeEl)
}

suspend fun HostClient.lightAgents(): List<LightAgent> {
    val result = channel.request("agents.lightAgents") as? JsonObject
    val agentsEl = result?.get("agents") ?: JsonArray(emptyList())
    return ModelJson.decodeFromJsonElement(agentsEl)
}

suspend fun HostClient.draftReport(
    origin: ReportOrigin?,
    sessionId: String?,
    agentId: String?,
    error: String?,
    language: String,
): ReportDraft = call("agents.draftReport", buildJsonObject {
    put("origin", origin?.let { JsonPrimitive(it.rawValue) } ?: JsonNull)
    put("sessionId", sessionId?.let { JsonPrimitive(it) } ?: JsonNull)
    put("agentId", agentId?.let { JsonPrimitive(it) } ?: JsonNull)
    put("error", error?.let { JsonPrimitive(it) } ?: JsonNull)
    put("language", language)
})

suspend fun HostClient.checkAgentUpdates(): List<AgentStatus> = call("agents.checkUpdates")

suspend fun HostClient.agentEnvironment(): EnvironmentInfo = call("agents.environment")

suspend fun HostClient.reloadEnvironment(): List<AgentStatus> = call("agents.reloadEnvironment")

suspend fun HostClient.checkAgents(agentId: String? = null): List<AgentStatus> =
    call("agents.check", buildJsonObject {
        if (agentId != null) put("agentId", agentId)
    })

suspend fun HostClient.reinstallHarness(agentId: String) {
    send("agents.reinstall", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.uninstallHarness(agentId: String, removeProgram: Boolean): HarnessUninstall =
    call("agents.uninstall", buildJsonObject {
        put("agentId", agentId)
        put("removeProgram", removeProgram)
    })

const val REMOVE_CODEX_ACCOUNTS_FIRST = "Verify and remove each added Codex account before uninstalling Codex."

/**
 * Uninstalls a harness on the host in the same 3-step sequence as desktop and iOS:
 * 1. `agents.uninstall` to remove files managed by Yuyu Code (and optionally run the CLI uninstaller).
 * 2. `settings.removeAgent(..., trash = false)` for every registered agent on this harness.
 * 3. `settings.update` with `agents.<harnessId> = { uninstalled: true, enabled: false }`.
 */
suspend fun HostClient.uninstallHarnessAndUpdateSettings(
    harnessId: String,
    agents: List<AgentStatus>,
    removeProgram: Boolean,
): HarnessUninstall {
    // Older hosts cannot verify individual logins during a group uninstall.
    val current = if (harnessId == "codex") {
        fun List<AgentStatus>.hasAddedCodex() = any { it.id.startsWith("codex~") && it.registered != false }
        if (agents.hasAddedCodex()) return HarnessUninstall(error = REMOVE_CODEX_ACCOUNTS_FIRST)
        val fresh = this.agents()
        if (fresh.hasAddedCodex()) return HarnessUninstall(error = REMOVE_CODEX_ACCOUNTS_FIRST)
        fresh
    } else agents
    val result = uninstallHarness(harnessId, removeProgram = removeProgram)
    val registeredIds = current
        .filter { it.harnessKey == harnessId && it.registered != false }
        .map { it.id }
        .distinct()
    for (id in registeredIds) {
        removeAgent(id, trash = false)
    }
    updateHostSettings(HostSettingsPatch().uninstalled(harnessId))
    return result
}

suspend fun HostClient.retryAgent(agentId: String) {
    send("agents.retry", buildJsonObject { put("agentId", agentId) })
}

/** Whether a freshly checked status shows a newly installed, unregistered agent ready to add. */
internal fun AgentStatus.shouldRegisterInstalled(): Boolean {
    if (registered != false) return false
    if (uninstalled == true) return false
    if (disabled == true) return false
    if (task != null) return false
    if (state != "available" && state != "ready") return false
    val p = pkg
    if (p != null && !p.installed && p.isSdk != true) return false
    return true
}

private fun AgentStatus.needsInstallAfterTakeBack(): Boolean {
    if (state in setOf("not-installed", "node-missing", "node-outdated")) return true
    if (isBroken) return true
    val p = pkg
    if (p != null && !p.installed && state == "available") {
        return !(p.isSdk == true && cli?.installed != null)
    }
    return false
}

/**
 * Takes back an uninstalled harness, installs it when still needed, re-checks its status once
 * `agents.install` completes, and adds its default agent when newly installed and unregistered.
 */
suspend fun HostClient.installAndRegisterAgent(
    status: AgentStatus,
    method: String? = null,
) {
    var current = status
    var needsInstall = true
    if (status.uninstalled == true) {
        val harnessKey = status.harnessId ?: status.id.substringBefore('~')
        updateHostSettings(HostSettingsPatch().reinstall(harnessKey))
        current = checkAgents(status.id).firstOrNull { it.id == status.id } ?: return
        if (current.uninstalled == true || current.task?.state == "running" || current.state == "installing") {
            return
        }
        needsInstall = current.needsInstallAfterTakeBack()
    }
    if (needsInstall) {
        installAgent(current.id, if (current.canReinstall) null else method)
        current = checkAgents(current.id).firstOrNull { it.id == current.id } ?: return
    }
    if (current.shouldRegisterInstalled()) {
        val harnessKey = current.harnessId ?: current.id.substringBefore('~')
        updateHostSettings(HostSettingsPatch().addAgents(listOf(harnessKey)))
    }
}

/** Runs what failed again the way it ran. `agents.retry` only clears a failed start and installs nothing. */
suspend fun HostClient.retryFailed(status: AgentStatus) {
    val task = status.task
    // A failed install of Kettu's own package leaves no task, only the package missing.
    val packageMissing = status.state == "failed" && status.pkg?.installed == false
    when {
        // An update with a way is the program's own.
        task?.kind == "update" -> if (task.method != null) updateProgram(status.id) else updateAgent(status.id)
        task != null || packageMissing -> installAndRegisterAgent(status, if (status.canReinstall) null else task?.method)
        else -> retryAgent(status.id)
    }
}

suspend fun HostClient.cancelAgentTask(agentId: String) {
    send("agents.cancelTask", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.skipAgentUpdate(agentId: String) {
    send("agents.skipUpdate", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.unskipAgentUpdate(agentId: String) {
    send("agents.unskipUpdate", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.setApiKey(
    agentId: String,
    key: String,
    baseUrl: String? = null,
    model: String? = null,
) {
    send("agents.setApiKey", buildJsonObject {
        put("agentId", agentId)
        put("key", key)
        if (!baseUrl.isNullOrEmpty()) put("baseUrl", baseUrl)
        if (!model.isNullOrEmpty()) put("model", model)
    })
}

suspend fun HostClient.clearApiKey(agentId: String) {
    send("agents.clearApiKey", buildJsonObject { put("agentId", agentId) })
}

private suspend fun HostClient.providerAction(
    agentId: String,
    providerId: String,
    action: String,
    extra: Map<String, JsonPrimitive>,
) {
    send("agents.providerAction", buildJsonObject {
        put("agentId", agentId)
        put("providerId", providerId)
        put("action", action)
        for ((k, v) in extra) put(k, v)
    })
}

suspend fun HostClient.activateProvider(agentId: String, providerId: String, credentialId: String) {
    providerAction(agentId, providerId, "activate", mapOf("credentialId" to JsonPrimitive(credentialId)))
}

suspend fun HostClient.logOutProvider(agentId: String, providerId: String, credentialId: String) {
    providerAction(agentId, providerId, "logout", mapOf("credentialId" to JsonPrimitive(credentialId)))
}

suspend fun HostClient.setProviderKey(agentId: String, providerId: String, key: String) {
    providerAction(agentId, providerId, "set-key", mapOf("key" to JsonPrimitive(key)))
}

// ----------------------------------------------------------------------------
// Memory 记忆系统
// ----------------------------------------------------------------------------

suspend fun HostClient.memoryOverview(): MemoryOverview = call("memory.overview")

suspend fun HostClient.memoryEntries(scope: MemoryScope): List<MemoryEntry> =
    call("memory.list", buildJsonObject { put("scope", scope.toJson()) })

/**
 * Paged / semantic memory listing with `hasMore`, `total`, and `mode` metadata (`memory.query`).
 * Degrades cleanly to `memory.list` on older hosts that do not implement `memory.query`.
 */
suspend fun HostClient.queryMemory(
    scope: MemoryScope,
    query: String? = null,
    offset: Int? = null,
    limit: Int? = null,
): MemoryListResult = try {
    call(
        "memory.query",
        buildJsonObject {
            put("scope", scope.toJson())
            if (query != null) put("query", query)
            if (offset != null) put("offset", offset)
            if (limit != null) put("limit", limit)
        },
    )
} catch (e: HostRpcException) {
    if (!e.isMethodUnavailable) throw e
    val fallback = memoryEntries(scope)
    val q = query?.trim().orEmpty()
    val filtered = if (q.isEmpty()) {
        fallback
    } else {
        fallback.filter {
            it.title.contains(q, ignoreCase = true) ||
                it.description.contains(q, ignoreCase = true) ||
                it.body.contains(q, ignoreCase = true)
        }
    }
    val start = (offset ?: 0).coerceAtLeast(0).coerceAtMost(filtered.size)
    val slice = if (limit != null && limit > 0) {
        filtered.subList(start, (start + limit).coerceAtMost(filtered.size))
    } else {
        filtered.subList(start, filtered.size)
    }
    MemoryListResult(
        items = slice,
        hasMore = start + slice.size < filtered.size,
        total = filtered.size,
        mode = "keyword",
    )
}

/**
 * Reads a single memory entry by scope and ID (`memory.get`); returns null when absent
 * or when connected to an older host that does not implement `memory.get`.
 */
suspend fun HostClient.memoryEntry(scope: MemoryScope, id: String): MemoryEntry? = try {
    callNullable(
        "memory.get",
        buildJsonObject {
            put("scope", scope.toJson())
            put("id", id)
        },
    )
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) null else throw e
}

suspend fun HostClient.saveMemory(scope: MemoryScope, id: String?, draft: MemoryDraft): MemoryEntry =
    call("memory.save", buildJsonObject {
        put("scope", scope.toJson())
        put("id", id?.let { JsonPrimitive(it) } ?: JsonNull)
        put("draft", draft.toJson())
    })

suspend fun HostClient.removeMemory(scope: MemoryScope, id: String) {
    send("memory.remove", buildJsonObject {
        put("scope", scope.toJson())
        put("id", id)
    })
}

suspend fun HostClient.moveMemoryToGlobal(project: String, id: String): MemoryEntry =
    call("memory.moveToGlobal", buildJsonObject {
        put("project", project)
        put("id", id)
    })

suspend fun HostClient.setMemoryEnabled(enabled: Boolean) {
    send("memory.setEnabled", buildJsonObject { put("enabled", enabled) })
}

suspend fun HostClient.setBotMemoryEnabled(enabled: Boolean) {
    send("memory.setBotEnabled", buildJsonObject { put("enabled", enabled) })
}

/** Updates default and per-layer memory provider routing (`memory.setProviders`). */
suspend fun HostClient.setMemoryProviders(providers: MemoryProvidersConfig): MemoryProvidersConfig =
    call("memory.setProviders", providers.toJson())

/** Probes live health, summary, counts, and quota for a memory backend (`memory.backendStatus`). */
suspend fun HostClient.memoryBackendStatus(backendId: String): MemoryBackendStatusResponse =
    call("memory.backendStatus", buildJsonObject { put("backendId", backendId) })

suspend fun HostClient.memoryImportScan(): MemoryImportScan = call("memory.importScan")

suspend fun HostClient.importMemory(
    sources: List<MemoryImportSource>,
    global: List<String>,
): MemoryImportResult = call("memory.import", buildJsonObject {
    put(
        "sources",
        JsonArray(
            sources.map { src ->
                buildJsonObject {
                    put("agentId", src.agentId)
                    put("project", src.project)
                }
            },
        ),
    )
    put("global", JsonArray(global.map { JsonPrimitive(it) }))
})

// ----------------------------------------------------------------------------
// Usage 用量统计与上下文拆解、HostLoad 实时负载监听
// ----------------------------------------------------------------------------

suspend fun HostClient.usageSummary(
    dayStarts: List<Double>,
    from: Double,
    to: Double,
    scope: UsageScope,
    clock: ClockRequest? = null,
    model: String? = null,
    project: String? = null,
): UsageSummary = call("usage.summary", buildJsonObject {
    put("dayStarts", JsonArray(dayStarts.map { JsonPrimitive(it) }))
    put("from", from)
    put("to", to)
    put("scope", scope.rawValue)
    if (clock != null) put("clock", ModelJson.encodeToJsonElement(clock))
    model?.let { put("model", it) }
    project?.let { put("project", it) }
})

suspend fun HostClient.usageTotal(from: Double, to: Double): UsageTotal =
    call("usage.total", buildJsonObject {
        put("from", from)
        put("to", to)
    })

suspend fun HostClient.usageStatus(): UsageStatus = call("usage.status")

suspend fun HostClient.syncUsage() {
    send("usage.sync")
}

suspend fun HostClient.reimportUsage(agentId: String) {
    send("usage.reimport", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.clearUsageRecord() {
    send("usage.clearRecord")
}

suspend fun HostClient.context(sessionId: String): ContextBreakdown? =
    callNullable("sessions.context", buildJsonObject { put("sessionId", sessionId) })

suspend fun HostClient.refreshLimits(agentId: String) {
    send("agents.refreshLimits", buildJsonObject { put("agentId", agentId) })
}

suspend fun HostClient.watchLoad(): HostLoadWatch = call("host.load.watch")

suspend fun HostClient.unwatchLoad() {
    send("host.load.unwatch")
}

// ----------------------------------------------------------------------------
// Managed SSH Vault
// ----------------------------------------------------------------------------

/**
 * Fetches the safe read-only snapshot of Kettu-managed SSH servers (`sshVault.get`).
 * Degrades cleanly to [SshVaultSnapshot.EMPTY] on older hosts.
 */
suspend fun HostClient.sshVault(): SshVaultSnapshot = try {
    call("sshVault.get")
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) SshVaultSnapshot.EMPTY else throw e
}
