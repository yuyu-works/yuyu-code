package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.setPluginSecret
import com.anzhiyu.yuyucode.kit.client.setPluginSetting
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.PluginSetting
import com.anzhiyu.yuyucode.kit.model.PluginSettingValue
import kotlinx.coroutines.CancellationException
import java.net.URI

/** Kept only by the open sheet, scoped to the computer and server that supplied the inputs. */
internal class ServerKeyForm(private val server: MarketServer, private var version: String?) {
    class Review(val origin: String?, val nextVersion: String?, val checkOnComputer: Boolean)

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

    suspend fun save(
        send: suspend (Map<String, String?>, String?) -> Map<String, List<String>>,
        refresh: suspend () -> MarketSettings,
    ): Map<String, List<String>>? {
        if (!canSave) return null
        busy = true
        error = null
        try {
            return send(drafts.filterValues { it.isNotBlank() }.mapValues { it.value.trim() }, version)
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Exception) {
            error = failure.message
            if (version != null && failure is HostRpcException && failure.code == "invalid_params") {
                val latest = try {
                    refresh()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    return null
                }
                val next = latest.mcpKeyTargetVersions[server.id]
                if (next != version) {
                    val target = latest.mcp.singleOrNull { it.id == server.id }
                    val matches = target?.bindings() == server.bindings()
                    val address = target?.origin()
                    review = Review(
                        origin = address,
                        nextVersion = next?.takeIf { matches && it.isNotBlank() },
                        checkOnComputer = address == null || address == origin,
                    )
                    error = null
                }
            }
            return null
        } finally {
            busy = false
        }
    }

    private fun MarketServer.bindings() = spec.inputs.map { it.copy(description = null) }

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
