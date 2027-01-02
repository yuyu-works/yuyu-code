package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.marketplace
import com.anzhiyu.yuyucode.kit.client.setMarketKeys
import com.anzhiyu.yuyucode.kit.client.setPluginSecret
import com.anzhiyu.yuyucode.kit.client.setPluginSetting
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.PluginSetting
import com.anzhiyu.yuyucode.kit.model.PluginSettingValue
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.net.URI

/** Kept only by the open sheet, scoped to the computer and server that supplied the inputs. */
internal class ServerKeyForm(
    val server: MarketServer,
    private var version: String?,
    private val profile: Any? = null,
) {
    class Review(val origin: String?, val nextVersion: String?, val checkOnComputer: Boolean) {
        fun message(): String {
            if (nextVersion == null) {
                return YuyuStrings.t("The server settings changed. Reopen the form and check the fields.")
            }
            val notice = YuyuStrings.t("The key destination changed. Check it before saving again.")
            val instructions = if (checkOnComputer) YuyuStrings.t("Check the destination on your computer.") else null
            return listOfNotNull(notice, origin, instructions).joinToString("\n")
        }
    }

    private var origin = server.origin()
    val drafts = mutableStateMapOf<String, String>()
    var review by mutableStateOf<Review?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    val canSave get() = !busy && review == null && drafts.values.any { it.isNotBlank() }

    fun confirm() {
        val checked = review ?: return
        version = checked.nextVersion ?: return
        origin = checked.origin
        review = null
    }

    suspend fun saveOnHost(
        host: HostModel,
        routes: MarketRouteCache,
        currentProfile: () -> Any,
        currentForm: () -> ServerKeyForm?,
        canReceive: () -> Boolean,
        onTargetChanged: (MarketSettings) -> Unit,
        onSaved: (Map<String, List<String>>) -> Unit,
    ) {
        save(
            send = { values, version -> host.client.setMarketKeys(server.id, values, version) },
            refresh = { host.client.marketplace() },
            isCurrent = { currentForm() === this && currentProfile() === profile },
            sameConnection = { host.isOnline && host.state.value.marketRoutes === routes },
            canReceive = canReceive,
            onTargetChanged = onTargetChanged,
        )?.let(onSaved)
    }

    suspend fun save(
        send: suspend (Map<String, String?>, String?) -> Map<String, List<String>>,
        refresh: suspend () -> MarketSettings,
        isCurrent: () -> Boolean = { true },
        sameConnection: () -> Boolean = { true },
        canReceive: () -> Boolean = { true },
        onTargetChanged: (MarketSettings) -> Unit = {},
    ): Map<String, List<String>>? {
        if (!canSave || !isCurrent()) return null
        busy = true
        error = null

        // A field can change without changing the computer's destination version.
        suspend fun checkTarget(): Boolean {
            val latest = if (sameConnection()) runCatchingActive { refresh() }.getOrNull() else null
            currentCoroutineContext().ensureActive()
            if (!isCurrent()) return false
            if (latest == null || !sameConnection()) {
                error = YuyuStrings.tf("Couldn't read %@. Try again.", YuyuStrings.t("Server settings"))
                return false
            }
            val target = latest.mcp.singleOrNull { it.id == server.id }
            val next = latest.mcpKeyTargetVersions[server.id]
            val matches = target?.bindings() == server.bindings()
            val address = target?.origin()
            val sameDestination = if (version == null) target?.spec?.runs == server.spec.runs else address == origin
            if (matches && next == version && sameDestination) return true
            if (!canReceive()) return false

            review = Review(
                origin = address,
                nextVersion = next?.takeIf { matches && it.isNotBlank() },
                checkOnComputer = address == null || address == origin,
            )
            error = null
            onTargetChanged(latest)
            return false
        }

        try {
            val values = drafts.filterValues { it.isNotBlank() }.mapValues { it.value.trim() }
            if (!checkTarget()) return null
            // A resumed request can still return its answer after the route cache was replaced.
            val result = runCatchingActive { send(values, version) }
            currentCoroutineContext().ensureActive()
            if (!isCurrent() || !canReceive()) return null
            val failure = result.exceptionOrNull() ?: return result.getOrThrow()
            if (failure is HostRpcException && failure.code == "invalid_params") {
                error = YuyuStrings.t("Could not save settings")
                // A refusal can warrant a fresh read, never a second write.
                if (sameConnection()) checkTarget()
            } else if (failure !is HostRpcException || !sameConnection() ||
                failure.code in setOf("offline", "host_offline", "host_restarted", "timeout") ||
                failure.reason == HostRpcException.REASON_CONNECTION_DROPPED ||
                failure.reason == HostRpcException.REASON_MALFORMED_RESPONSE
            ) {
                error = YuyuStrings.t("Save keys") + " · " + YuyuStrings.t("not confirmed") +
                    "\n" + YuyuStrings.t("Check the key")
            } else {
                error = YuyuStrings.t("Could not save settings")
            }
            return null
        } finally {
            busy = false
        }
    }

    private fun MarketServer.bindings() = spec.isRemote to spec.inputs.map { it.copy(description = null) }

    // Never show URL credentials, paths, query strings or command arguments.
    private fun MarketServer.origin(): String? {
        val url = spec.url ?: return null
        val uri = runCatching { URI(url) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "https" && scheme != "http") return null
        val host = uri.host ?: return null
        return "$scheme://$host" + if (uri.port >= 0) ":${uri.port}" else ""
    }
}

@Composable
internal fun rememberPluginSettingDrafts(hostId: String, plugin: InstalledYuyuPlugin?): PluginSettingDrafts =
    remember(hostId, plugin?.id) { PluginSettingDrafts() }

/** Keep only local edits. Untouched fields follow the latest plugin returned by the computer. */
internal class PluginSettingDrafts {
    val edits = mutableStateMapOf<String, String>()

    fun value(plugin: InstalledYuyuPlugin, setting: PluginSetting): String {
        edits[setting.key]?.let { return it }
        if (setting.isSecret) return ""
        val current = plugin.setting(setting.key) ?: setting.defaultValue
        return (current as? PluginSettingValue.TextVal)?.value.orEmpty()
    }

    fun canSave(setting: PluginSetting): Boolean = !setting.isSecret || !edits[setting.key].isNullOrBlank()

    fun discardIfUnchanged(key: String, draft: String) {
        if (edits[key] == draft) edits.remove(key)
    }

    suspend fun save(
        client: HostClient,
        plugin: InstalledYuyuPlugin,
        setting: PluginSetting,
        onFailure: (String?) -> Unit,
    ): InstalledYuyuPlugin? {
        if (!canSave(setting)) return null
        val draft = value(plugin, setting)
        val secret = if (setting.isSecret) draft.trim() else null
        val updated = runCatchingActive {
            if (secret != null) client.setPluginSecret(plugin.id, setting.key, secret)
            else client.setPluginSetting(plugin.id, setting.key, PluginSettingValue.TextVal(draft))
        }.getOrElse {
            onFailure(if (secret != null) it.message?.replace(secret, "••••") else it.message)
            return null
        }
        discardIfUnchanged(setting.key, draft)
        return updated
    }
}
