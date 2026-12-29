package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestText

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostManagePage
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.hosts.formatMemoryLayersList
import com.anzhiyu.yuyucode.kit.client.applyPluginUpdate
import com.anzhiyu.yuyucode.kit.client.checkPluginUpdates
import com.anzhiyu.yuyucode.kit.client.commandsAndRoles
import com.anzhiyu.yuyucode.kit.client.communityInstalled
import com.anzhiyu.yuyucode.kit.client.declinePluginUpdate
import com.anzhiyu.yuyucode.kit.client.pluginActionRun
import com.anzhiyu.yuyucode.kit.client.pluginViewAction
import com.anzhiyu.yuyucode.kit.client.pluginViewData
import com.anzhiyu.yuyucode.kit.client.plugins
import com.anzhiyu.yuyucode.kit.client.reloadPlugin
import com.anzhiyu.yuyucode.kit.client.rollBackPlugin
import com.anzhiyu.yuyucode.kit.client.setPluginChannelKinds
import com.anzhiyu.yuyucode.kit.client.setPluginEnabled
import com.anzhiyu.yuyucode.kit.client.setPluginSecret
import com.anzhiyu.yuyucode.kit.client.setPluginSetting
import com.anzhiyu.yuyucode.kit.client.setPluginToolAgents
import com.anzhiyu.yuyucode.kit.client.uninstallPlugin
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.CommandsAndRolesResult
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.PluginNoticeKind
import com.anzhiyu.yuyucode.kit.model.PluginAllowance
import com.anzhiyu.yuyucode.kit.model.PluginPermission
import com.anzhiyu.yuyucode.kit.model.PluginRisk
import com.anzhiyu.yuyucode.kit.model.PluginSettingValue
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.PluginViewActionResult
import com.anzhiyu.yuyucode.kit.model.PluginViewContent
import com.anzhiyu.yuyucode.kit.model.PluginViewDecl
import com.anzhiyu.yuyucode.kit.model.PluginViewResult

// ============================================================================
// PluginHomeScreen：插件单一家园（一页到底，无页内标签，覆盖设置/通知/Bot 渠道/工具分配/子项/权限/卸载）
// ============================================================================

/** An update requiring the full desktop review cannot be applied by id alone. */
internal fun InstalledYuyuPlugin.updateNeedsComputer(): Boolean {
    val update = held ?: return false
    if (source is PluginSource.GitHub || update.contents != null ||
        update.native == true || update.servers.isNotEmpty() || update.allows.isNotEmpty()
    ) return true
    return (contents.permissions + update.permissions + update.declared.orEmpty()).any {
        PluginPermission.parse(it).risk == PluginRisk.HIGH
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PluginHomeScreen(
    app: AppModel,
    host: HostModel,
    pluginId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"

    var plugin by remember(host.id, pluginId) { mutableStateOf<InstalledYuyuPlugin?>(null) }
    var commandsAndRoles by remember(host.id) { mutableStateOf<CommandsAndRolesResult?>(null) }
    var loading by remember(host.id, pluginId) { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmUninstall by remember { mutableStateOf(false) }
    var showOverflowMenu by remember { mutableStateOf(false) }
    var communityUpdateVersion by remember(host.id, pluginId) { mutableStateOf<String?>(null) }
    var showToolAgentsSheet by remember { mutableStateOf(false) }
    val textDrafts = remember(plugin?.id, plugin?.values) {
        mutableStateMapOf<String, String>().apply {
            plugin?.contents?.settings?.forEach { s ->
                val cur = plugin?.setting(s.key) ?: s.defaultValue
                if (cur is PluginSettingValue.TextVal) put(s.key, cur.value)
            }
        }
    }
    val viewResults = remember(host.id, pluginId) { mutableStateMapOf<String, PluginViewResult>() }

    suspend fun reload() {
        loading = true
        error = null
        runCatching {
            val list = host.client.plugins()
            plugin = list.firstOrNull { it.id == pluginId }
            commandsAndRoles = runCatching { host.client.commandsAndRoles() }.getOrNull()
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load plugin") }
        loading = false
    }

    LaunchedEffect(host.id, pluginId) { reload() }

    // 预加载声明在插件页展示的视图（如状态检查 / 测试卡片）
    val current = plugin
    val pageViews = remember(current?.contents?.views, current?.enabled) {
        current?.contents?.views?.filter { it.page == true || it.pane != true }.orEmpty()
    }
    LaunchedEffect(current?.id, current?.enabled, pageViews) {
        val p = current ?: return@LaunchedEffect
        if (!p.enabled || p.contents.script == null) return@LaunchedEffect
        pageViews.forEach { view ->
            runCatching { host.client.pluginViewData(p.id, view.id) }
                .onSuccess { viewResults[view.id] = it }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        MarketTopBar(
            title = current?.contents?.shownTitle(locale) ?: YuyuStrings.t("Plugin"),
            subtitle = hostUi.name,
            onBack = onBack,
            trailing = {
                if (current != null) {
                    val kettuListingId = (current.source as? PluginSource.Yuyu)?.id
                    Box {
                        MarketIconButton(
                            icon = YuyuIcon.More,
                            enabled = !busy,
                            onClick = { showOverflowMenu = true },
                        )
                        DropdownMenu(
                            expanded = showOverflowMenu,
                            onDismissRequest = { showOverflowMenu = false },
                            containerColor = colors.raised,
                        ) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Check for updates"), color = colors.ink) },
                                leadingIcon = { YuyuIconView(YuyuIcon.Refresh, size = 18.dp, tint = colors.ink2) },
                                onClick = {
                                    showOverflowMenu = false
                                    busy = true
                                    error = null
                                    scope.launch {
                                        runCatching {
                                            val prevVersion = current.contents.version
                                            val prevRevision = current.revision
                                            val updatedList = host.client.checkPluginUpdates(pluginId)
                                            val next = updatedList.firstOrNull { it.id == pluginId } ?: current
                                            plugin = next
                                            host.marketplaceState.markInstalledDirty()
                                            var standingUpdate: String? = null
                                            if (kettuListingId != null) {
                                                val ci = runCatching {
                                                    host.client.communityInstalled(refresh = true)
                                                }.getOrNull()
                                                if (ci != null) {
                                                    host.marketplaceState.update { it.copy(communityInstalledState = ci) }
                                                    standingUpdate = ci.standings[kettuListingId]
                                                        ?.updateFrom(next.contents.version)
                                                }
                                            }
                                            communityUpdateVersion = standingUpdate
                                            val changed = next.contents.version != prevVersion ||
                                                next.revision != prevRevision
                                            val toastText = when {
                                                next.held != null -> YuyuStrings.t("Update available")
                                                standingUpdate != null -> YuyuStrings.tf("Update v%@ available", standingUpdate)
                                                changed && !next.contents.version.isNullOrBlank() ->
                                                    YuyuStrings.tf("Updated \"%@\"", next.contents.shownTitle(locale))
                                                changed -> YuyuStrings.t("Updated")
                                                else -> YuyuStrings.t("Up to date")
                                            }
                                            app.showToast(toastText)
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                            if (current.development) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Reload"), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Refresh, size = 18.dp, tint = colors.ink2) },
                                    onClick = {
                                        showOverflowMenu = false
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                plugin = host.client.reloadPlugin(pluginId)
                                                app.showToast(YuyuStrings.t("Plugin reloaded"))
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                            if (kettuListingId != null) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("View in Discover"), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Marketplace, size = 18.dp, tint = colors.ink2) },
                                    onClick = {
                                        showOverflowMenu = false
                                        onNavigate(AppRoute.MarketItem(host.id, "community", kettuListingId))
                                    },
                                )
                            }
                            HorizontalDivider(color = colors.lineSubtle)
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Uninstall"), color = colors.dangerStrong) },
                                leadingIcon = { YuyuIconView(YuyuIcon.Trash, size = 18.dp, tint = colors.dangerStrong) },
                                onClick = {
                                    showOverflowMenu = false
                                    confirmUninstall = true
                                },
                            )
                        }
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item(key = "plugin_error") { MarketBanner(text = error!!, tone = "danger") }
            }

            if (loading && current == null) {
                item(key = "plugin_loading") { MarketLoadingCard(YuyuStrings.t("Loading plugin…")) }
                return@LazyColumn
            }

            if (current == null) {
                item(key = "plugin_missing") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.t("This plugin is no longer installed on this computer."),
                            style = YuyuType.body,
                            color = colors.ink3,
                        )
                    }
                }
                return@LazyColumn
            }

            val missingKeys = current.missingRequiredSettings.map { it.key }.toSet()

            // 1. 页头：图标、状态点、来源、档位与主启停开关
            item(key = "plugin_header") {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    val onTogglePluginEnabled: (Boolean) -> Unit = { on ->
                        scope.launch {
                            runCatching {
                                plugin = host.client.setPluginEnabled(current.id, on)
                                host.marketplaceState.markInstalledDirty()
                            }.onFailure { error = it.message }
                        }
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .kettuSwitchRow(
                                checked = current.enabled,
                                onCheckedChange = onTogglePluginEnabled,
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        MarketIconTile(
                            title = current.contents.shownTitle(locale),
                            iconUrl = current.contents.icon,
                            fallbackIcon = YuyuIcon.Puzzle,
                            useInitialFallback = true,
                            size = 48.dp,
                            cornerRadius = 12.dp,
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(
                                text = current.contents.shownTitle(locale),
                                style = YuyuType.navTitle,
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                MarketStatusDot(tone = pluginStateTone(current.state), size = 7.dp)
                                val sub = buildList {
                                    add(pluginStateLabel(current.state))
                                    current.contents.version?.let { add("v$it") }
                                    runtimeTierLabel(current.resolvedRuntimeTier)?.let { add(it) }
                                    if (current.development) add(YuyuStrings.t("Development"))
                                    else current.origin?.let { add(it) }
                                }.joinToString(" · ")
                                Text(text = sub, style = YuyuType.facts, color = colors.ink3)
                            }
                        }
                        YuyuSwitch(
                            checked = current.enabled,
                            onCheckedChange = onTogglePluginEnabled,
                            decorative = true,
                        )
                    }

                    val desc = current.contents.shownDescription(locale)
                    if (desc.isNotBlank()) {
                        Spacer(Modifier.height(10.dp))
                        Text(text = desc, style = YuyuType.body, color = colors.ink2)
                    }

                    if (!current.status.isNullOrBlank()) {
                        Spacer(Modifier.height(8.dp))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(9.dp))
                                .background(colors.subtle)
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Info, size = 14.dp, tint = colors.ink2)
                            Text(text = current.status!!, style = YuyuType.facts, color = colors.ink2)
                        }
                    }

                    if (!current.updateError.isNullOrBlank()) {
                        Spacer(Modifier.height(8.dp))
                        MarketBanner(text = current.updateError!!, tone = "warn")
                    } else if (communityUpdateVersion != null && current.held == null) {
                        Spacer(Modifier.height(8.dp))
                        MarketBanner(
                            text = YuyuStrings.tf("Update v%@ available", communityUpdateVersion!!),
                            tone = "info",
                        )
                    }

                    if (current.previous != null) {
                        Spacer(Modifier.height(10.dp))
                        YuyuButton(
                            text = YuyuStrings.tf("Roll back to %@", current.previous!!.version ?: YuyuStrings.t("previous version")),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = !busy,
                            onClick = {
                                busy = true
                                scope.launch {
                                    runCatching {
                                        plugin = host.client.rollBackPlugin(current.id)
                                        app.showToast(YuyuStrings.t("Rolled back"))
                                    }.onFailure { error = it.message }
                                    busy = false
                                }
                            },
                        )
                    }
                }
            }

            // 2. 挂起权限审查更新（若有）
            current.held?.let { held ->
                item(key = "plugin_held_update") {
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        borderColor = colors.warning.copy(alpha = 0.35f),
                    ) {
                        SelectionContainer {
                            Text(
                                text = YuyuStrings.tf(
                                    "Update %@ asks for more permissions. Review before applying.",
                                    held.version ?: held.revision.take(7),
                                ),
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                            )
                        }
                        if (held.script) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("Now runs a script"),
                                style = YuyuType.facts,
                                color = colors.warning,
                            )
                        }
                        if (held.permissions.isNotEmpty()) {
                            Spacer(Modifier.height(6.dp))
                            PluginPermission.listed(held.permissions).forEach { perm ->
                                val fg = when (perm.risk) {
                                    PluginRisk.HIGH -> colors.dangerStrong
                                    PluginRisk.CAUTION -> colors.warning
                                    PluginRisk.NORMAL -> colors.ink2
                                }
                                Text(text = "+ ${visibleRequestText(perm.raw)}", style = YuyuType.code, color = fg)
                            }
                        }
                        if (held.native == true) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("Adds or updates a bundled native program."),
                                style = YuyuType.facts,
                                color = colors.dangerStrong,
                            )
                        }
                        val heldAllowances = PluginAllowance.listed(held.allows)
                        if (heldAllowances.isNotEmpty()) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("Allowed without asking"),
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink2,
                            )
                            heldAllowances.forEach { row ->
                                val fg = if (row.high) colors.dangerStrong else colors.warning
                                val suffix = row.items.takeIf { it.isNotEmpty() }?.joinToString(", ")?.let { " ($it)" }.orEmpty()
                                Text(text = "+ ${visibleRequestText(row.displayText)}${visibleRequestText(suffix)}", style = YuyuType.code, color = fg)
                            }
                        }
                        if (held.servers.isNotEmpty()) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("Added or changed MCP servers"),
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink2,
                            )
                            held.servers.forEach { srv ->
                                Text(
                                    text = "+ ${visibleRequestText(srv.name)} (${visibleRequestText(srv.type)})",
                                    style = YuyuType.facts,
                                    color = colors.ink,
                                )
                                if (srv.runs.isNotBlank()) {
                                    Text(text = visibleRequestText(srv.runs), style = YuyuType.code, color = colors.ink3)
                                }
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (current.updateNeedsComputer()) {
                                Text(
                                    YuyuStrings.t("Update on your computer"),
                                    modifier = Modifier.weight(1f),
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                            } else {
                                YuyuButton(
                                    text = YuyuStrings.t("Apply update"),
                                    compact = true,
                                    enabled = !busy,
                                    onClick = {
                                        busy = true
                                        scope.launch {
                                            if (!host.answers.verifyAllow(allows = true, grantsFullAccess = false)) {
                                                busy = false
                                                return@launch
                                            }
                                            error = null
                                            runCatching {
                                                plugin = host.client.applyPluginUpdate(current.id, held.updateToken)
                                                host.marketplaceState.markInstalledDirty()
                                                app.showToast(YuyuStrings.t("Plugin updated"))
                                            }.onFailure { failure ->
                                                if (failure is HostRpcException && failure.code == "conflict") {
                                                    plugin = null
                                                    host.marketplaceState.markInstalledDirty()
                                                    reload()
                                                }
                                                if (error == null) error = failure.message
                                            }
                                            busy = false
                                        }
                                    },
                                )
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Decline"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = !busy,
                                onClick = {
                                    busy = true
                                    scope.launch {
                                        runCatching {
                                            plugin = host.client.declinePluginUpdate(current.id)
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                        }
                    }
                }
            }

            // 3. 设置区（缺失必填项时醒目描边并提示缺项）
            if (current.contents.settings.isNotEmpty()) {
                item(key = "plugin_settings") {
                    YuyuSectionHeader(title = YuyuStrings.t("Settings"))
                    Spacer(Modifier.height(4.dp))
                    if (missingKeys.isNotEmpty()) {
                        MarketBanner(
                            text = YuyuStrings.tf(
                                "Complete required settings: %@",
                                current.missingRequiredSettings.joinToString(", ") { it.shownTitle(locale) },
                            ),
                            tone = "warn",
                        )
                        Spacer(Modifier.height(8.dp))
                    }
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        borderColor = if (missingKeys.isNotEmpty()) colors.warning.copy(alpha = 0.45f) else colors.line,
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            current.contents.settings.forEachIndexed { idx, setting ->
                                if (idx > 0) MarketCardDivider(startIndent = 0.dp)
                                val isMissing = setting.key in missingKeys
                                Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(
                                            text = setting.shownTitle(locale),
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                        )
                                        if (setting.required == true) {
                                            YuyuTag(
                                                text = if (isMissing) YuyuStrings.t("Required") else YuyuStrings.t("Set"),
                                                color = if (isMissing) colors.warning else colors.success,
                                                background = if (isMissing) colors.warningTint else colors.successTint,
                                            )
                                        }
                                    }
                                    setting.shownDescription(locale)?.let { d ->
                                        Text(text = d, style = YuyuType.facts, color = colors.ink3)
                                    }
                                    when (setting.type) {
                                        "boolean" -> {
                                            val checked = ((current.setting(setting.key) ?: setting.defaultValue) as? PluginSettingValue.BoolVal)?.value ?: false
                                            YuyuSwitch(
                                                checked = checked,
                                                label = setting.shownTitle(locale),
                                                onCheckedChange = { on ->
                                                    scope.launch {
                                                        runCatching {
                                                            plugin = host.client.setPluginSetting(current.id, setting.key, PluginSettingValue.BoolVal(on))
                                                        }.onFailure { error = it.message }
                                                    }
                                                },
                                            )
                                        }
                                        "select" -> {
                                            val sel = ((current.setting(setting.key) ?: setting.defaultValue) as? PluginSettingValue.TextVal)?.value.orEmpty()
                                            Row(
                                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                setting.options.orEmpty().forEach { opt ->
                                                    MarketFilterChip(
                                                        label = opt.shownTitle(locale),
                                                        selected = sel == opt.value,
                                                        onClick = {
                                                            scope.launch {
                                                                runCatching {
                                                                    plugin = host.client.setPluginSetting(
                                                                        current.id,
                                                                        setting.key,
                                                                        PluginSettingValue.TextVal(opt.value),
                                                                    )
                                                                }.onFailure { error = it.message }
                                                            }
                                                        },
                                                    )
                                                }
                                            }
                                        }
                                        else -> {
                                            val draft = textDrafts[setting.key].orEmpty()
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                MarketTextField(
                                                    value = draft,
                                                    onValueChange = { textDrafts[setting.key] = it },
                                                    placeholder = if (setting.isSecret && current.secretIsSet(setting.key)) "••••••••" else setting.key,
                                                    secret = setting.isSecret,
                                                    mono = setting.isSecret || setting.type == "url",
                                                    modifier = Modifier.weight(1f),
                                                )
                                                YuyuButton(
                                                    text = YuyuStrings.t("Save"),
                                                    compact = true,
                                                    onClick = {
                                                        scope.launch {
                                                            runCatching {
                                                                plugin = if (setting.isSecret) {
                                                                    host.client.setPluginSecret(current.id, setting.key, draft.trim().ifBlank { null })
                                                                } else {
                                                                    host.client.setPluginSetting(current.id, setting.key, PluginSettingValue.TextVal(draft))
                                                                }
                                                                if (setting.isSecret) textDrafts[setting.key] = ""
                                                                app.showToast(YuyuStrings.t("Settings saved"))
                                                            }.onFailure { error = it.message }
                                                        }
                                                    },
                                                )
                                                if (setting.isSecret && current.secretIsSet(setting.key)) {
                                                    YuyuButton(
                                                        text = YuyuStrings.t("Clear"),
                                                        style = YuyuButtonStyle.Ghost,
                                                        compact = true,
                                                        onClick = {
                                                            scope.launch {
                                                                runCatching {
                                                                    plugin = host.client.setPluginSecret(current.id, setting.key, null)
                                                                    textDrafts[setting.key] = ""
                                                                    app.showToast(YuyuStrings.t("Cleared"))
                                                                }.onFailure { error = it.message }
                                                            }
                                                        },
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 4. 通知渠道区（有声明 channels 时渲染 5 类通知开关）
            if (current.contents.channels.isNotEmpty()) {
                item(key = "plugin_notifications") {
                    YuyuSectionHeader(title = YuyuStrings.t("Notifications"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            current.contents.channels.forEachIndexed { idx, channel ->
                                if (idx > 0) MarketCardDivider(startIndent = 0.dp)
                                val enabledKinds = current.channelKinds?.get(channel.id).orEmpty().toSet()
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Text(text = channel.shownTitle(locale), style = YuyuType.rowTitle, color = colors.ink)
                                    channel.shownDescription(locale)?.let { d ->
                                        Text(text = d, style = YuyuType.facts, color = colors.ink3)
                                    }
                                    PluginNoticeKind.entries.forEachIndexed { nkIdx, nk ->
                                        if (nkIdx > 0) MarketCardDivider(startIndent = 0.dp)
                                        val on = nk.rawValue in enabledKinds
                                        val onToggleNoticeKind: (Boolean) -> Unit = { nextOn ->
                                            val next = enabledKinds.toMutableSet()
                                            if (nextOn) next.add(nk.rawValue) else next.remove(nk.rawValue)
                                            scope.launch {
                                                runCatching {
                                                    plugin = host.client.setPluginChannelKinds(current.id, channel.id, next.toList())
                                                }.onFailure { error = it.message }
                                            }
                                        }
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .kettuSwitchRow(
                                                    checked = on,
                                                    onCheckedChange = onToggleNoticeKind,
                                                )
                                                .padding(vertical = 2.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text(
                                                text = noticeKindLabel(nk),
                                                style = YuyuType.body,
                                                color = colors.ink,
                                                modifier = Modifier.weight(1f),
                                            )
                                            YuyuSwitch(
                                                checked = on,
                                                onCheckedChange = onToggleNoticeKind,
                                                decorative = true,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 5. 插件页声明式视图与动作区（如状态检查、发送测试卡片）
            if (current.enabled && (pageViews.isNotEmpty() || current.contents.actions.isNotEmpty())) {
                item(key = "plugin_views_actions") {
                    YuyuSectionHeader(title = YuyuStrings.t("Status & actions"))
                    Spacer(Modifier.height(4.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        pageViews.forEach { viewDecl ->
                            PluginPageViewCard(
                                viewDecl = viewDecl,
                                result = viewResults[viewDecl.id],
                                locale = locale,
                                onRunAction = { actionId, rowId ->
                                    scope.launch {
                                        runCatching {
                                            val res = host.client.pluginViewAction(
                                                pluginId = current.id,
                                                viewId = viewDecl.id,
                                                action = actionId,
                                                row = rowId,
                                            )
                                            when (res) {
                                                is PluginViewActionResult.Ok -> {
                                                    res.notice?.takeIf { it.isNotBlank() }?.let { app.showToast(it) }
                                                    runCatching { host.client.pluginViewData(current.id, viewDecl.id) }
                                                        .onSuccess { viewResults[viewDecl.id] = it }
                                                }
                                                is PluginViewActionResult.Failed -> {
                                                    error = res.error.detail ?: res.error.code
                                                }
                                            }
                                        }.onFailure { error = it.message }
                                    }
                                },
                            )
                        }
                        if (current.contents.actions.isNotEmpty()) {
                            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                Row(
                                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    current.contents.actions.forEach { act ->
                                        YuyuButton(
                                            text = act.shownTitle(locale),
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                            onClick = {
                                                scope.launch {
                                                    runCatching {
                                                        when (val res = host.client.pluginActionRun(current.id, act.id)) {
                                                            is PluginViewActionResult.Ok -> {
                                                                app.showToast(res.notice ?: YuyuStrings.t("Done"))
                                                            }
                                                            is PluginViewActionResult.Failed -> {
                                                                error = res.error.detail ?: res.error.code
                                                            }
                                                        }
                                                    }.onFailure { error = it.message }
                                                }
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 6. Where it shows up: memory provider, Bot channels, agent tools, @ mentions, link cards, side panel views
            val botChannels = current.declaredBotChannels
            val memoryBackend = current.contents.memoryBackend
            val hasPresence = memoryBackend != null ||
                botChannels.isNotEmpty() ||
                current.contents.tools.isNotEmpty() ||
                current.contents.mentions.isNotEmpty() ||
                current.contents.links.isNotEmpty() ||
                current.contents.views.any { it.pane == true } ||
                current.contents.actions.isNotEmpty()

            if (hasPresence) {
                item(key = "plugin_where") {
                    YuyuSectionHeader(title = YuyuStrings.t("Where it shows up"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        var rowIdx = 0
                        // Memory provider row linking directly to Settings › Memory
                        if (memoryBackend != null) {
                            rowIdx++
                            val layersSummary = formatMemoryLayersList(memoryBackend.layers)
                            val subtitle = listOfNotNull(
                                memoryBackend.shownTitle(locale).takeIf { it.isNotBlank() },
                                layersSummary.takeIf { it.isNotBlank() }?.let {
                                    YuyuStrings.tf("Supports %@", it)
                                },
                            ).joinToString(" · ")
                            MarketRowItem(
                                title = YuyuStrings.t("Memory provider"),
                                subtitle = subtitle,
                                icon = YuyuIcon.Brain,
                                trailing = {
                                    YuyuTag(
                                        text = YuyuStrings.t("Open Memory"),
                                        color = colors.primaryInk,
                                        background = colors.primaryBg,
                                    )
                                },
                                onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Memory)) },
                            )
                        }
                        // Bot 渠道行 + 直达 Bots 入口
                        if (botChannels.isNotEmpty()) {
                            if (rowIdx++ > 0) MarketCardDivider()
                            val names = botChannels.joinToString(", ") { ch ->
                                val title = ch.shownTitle(locale)
                                ch.shortLabel?.let { "$title ($it)" } ?: title
                            }
                            MarketRowItem(
                                title = YuyuStrings.t("Bot channels"),
                                subtitle = names,
                                icon = YuyuIcon.Bot,
                                trailing = {
                                    YuyuTag(
                                        text = YuyuStrings.t("Open Bots"),
                                        color = colors.primaryInk,
                                        background = colors.primaryBg,
                                    )
                                },
                                onClick = { onNavigate(AppRoute.Bots) },
                            )
                        }
                        // 给 Agent 的工具 + 按 Agent 分配
                        if (current.contents.tools.isNotEmpty()) {
                            if (rowIdx++ > 0) MarketCardDivider()
                            val assignedLabel = when (val agents = current.toolAgents ?: MarketAgents.All) {
                                MarketAgents.All -> YuyuStrings.t("All agents")
                                is MarketAgents.Some -> if (agents.ids.isEmpty()) YuyuStrings.t("No agents")
                                else agents.ids.joinToString(", ") { id ->
                                    hostUi.agents.firstOrNull { it.id == id }?.name ?: id
                                }
                            }
                            MarketRowItem(
                                title = YuyuStrings.tf("Agent tools (%lld)", current.contents.tools.size),
                                subtitle = assignedLabel,
                                icon = YuyuIcon.Wrench,
                                onClick = { showToolAgentsSheet = true },
                            )
                        }
                        if (current.contents.mentions.isNotEmpty()) {
                            if (rowIdx++ > 0) MarketCardDivider()
                            MarketRowItem(
                                title = YuyuStrings.t("@ mentions in chat"),
                                subtitle = current.contents.mentions.joinToString(", ") {
                                    com.anzhiyu.yuyucode.kit.model.PluginText.pick(it.title, it.id, locale)
                                },
                                icon = YuyuIcon.At,
                                showChevron = false,
                                onClick = {},
                            )
                        }
                        if (current.contents.links.isNotEmpty()) {
                            if (rowIdx++ > 0) MarketCardDivider()
                            MarketRowItem(
                                title = YuyuStrings.t("Link cards in replies"),
                                subtitle = current.contents.links.flatMap { it.patterns }.take(3).joinToString(", "),
                                icon = YuyuIcon.Link,
                                showChevron = false,
                                onClick = {},
                            )
                        }
                        val panes = current.contents.views.filter { it.pane == true }
                        if (panes.isNotEmpty()) {
                            if (rowIdx++ > 0) MarketCardDivider()
                            MarketRowItem(
                                title = YuyuStrings.t("Side panel views"),
                                subtitle = panes.joinToString(", ") { it.shownTitle(locale) },
                                icon = YuyuIcon.Sidebar,
                                showChevron = false,
                                onClick = {},
                            )
                        }
                    }
                }
            }

            // 6b. Commands & Roles provided by this plugin (D4)
            val pluginCommands = (
                commandsAndRoles?.commands
                    ?.filter { it.pluginId == current.id }
                    ?.map { it.name to it.description }
                    .orEmpty() +
                    current.contents.commands.map { it.name to it.description }
                ).distinctBy { it.first }
            val pluginRoles = (
                commandsAndRoles?.roles
                    ?.filter { it.pluginId == current.id }
                    ?.map { (it.title?.ifBlank { it.name } ?: it.name) to it.description }
                    .orEmpty() +
                    current.contents.roles.map { (it.title ?: it.name) to it.description }
                ).distinctBy { it.first }
            if (pluginCommands.isNotEmpty() || pluginRoles.isNotEmpty()) {
                item(key = "plugin_commands_and_roles") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        MarketSectionHeader(
                            title = YuyuStrings.t("Commands & Roles"),
                            count = pluginCommands.size + pluginRoles.size,
                        )
                        MarketGroupedCard {
                            var crIdx = 0
                            pluginCommands.forEach { (name, desc) ->
                                if (crIdx++ > 0) MarketCardDivider()
                                MarketRowItem(
                                    title = "/$name",
                                    subtitle = desc.ifBlank { YuyuStrings.t("Slash command") },
                                    icon = YuyuIcon.Slash,
                                    showChevron = false,
                                    onClick = {},
                                )
                            }
                            pluginRoles.forEach { (title, desc) ->
                                if (crIdx++ > 0) MarketCardDivider()
                                MarketRowItem(
                                    title = title,
                                    subtitle = desc.ifBlank { YuyuStrings.t("Agent role") },
                                    icon = YuyuIcon.User,
                                    showChevron = false,
                                    onClick = {},
                                )
                            }
                        }
                    }
                }
            }

            // 7. Included items (excluding Commands & Roles already shown in their dedicated D4 section)
            val nonCommandItemCount = current.contents.servers.size +
                current.contents.skills.size +
                current.contents.workflows.size +
                current.contents.themes.size +
                current.contents.templates.size
            if (nonCommandItemCount > 0 || !current.skipped.isNullOrEmpty()) {
                item(key = "plugin_included_items") {
                    YuyuSectionHeader(title = YuyuStrings.t("Included items"), count = nonCommandItemCount)
                    Spacer(Modifier.height(4.dp))
                    if (!current.skipped.isNullOrEmpty()) {
                        MarketBanner(
                            text = YuyuStrings.tf(
                                "Skipped skills due to duplicate names: %@",
                                current.skipped!!.joinToString(", ") { "${it.name} (${it.from})" },
                            ),
                            tone = "warn",
                        )
                        Spacer(Modifier.height(6.dp))
                    }
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        var idx = 0
                        current.contents.servers.forEachIndexed { sIdx, srv ->
                            if (idx++ > 0) MarketCardDivider()
                            val keptServerId = current.kept.servers.getOrNull(sIdx)
                            MarketRowItem(
                                title = srv.name,
                                subtitle = "MCP · ${srv.place}",
                                icon = YuyuIcon.Mcp,
                                showChevron = keptServerId != null,
                                onClick = {
                                    keptServerId?.let { id -> onNavigate(AppRoute.McpServerDetail(host.id, id)) }
                                },
                            )
                        }
                        current.contents.skills.forEach { sk ->
                            if (idx++ > 0) MarketCardDivider()
                            MarketRowItem(
                                title = sk.name,
                                subtitle = listOfNotNull(YuyuStrings.t("Skill"), sk.description.takeIf { it.isNotBlank() }).joinToString(" · "),
                                icon = YuyuIcon.Sparkles,
                                showChevron = false,
                                onClick = {},
                            )
                        }
                        current.contents.workflows.forEachIndexed { wIdx, wf ->
                            if (idx++ > 0) MarketCardDivider()
                            val keptWfId = current.kept.workflows.getOrNull(wIdx)
                            MarketRowItem(
                                title = wf.title ?: wf.name,
                                subtitle = listOfNotNull(YuyuStrings.t("Workflow"), wf.description.takeIf { it.isNotBlank() }).joinToString(" · "),
                                icon = YuyuIcon.Workflow,
                                showChevron = keptWfId != null,
                                onClick = {
                                    keptWfId?.let { id -> onNavigate(AppRoute.WorkflowDetail(host.id, id)) }
                                },
                            )
                        }
                        current.contents.themes.forEach { theme ->
                            if (idx++ > 0) MarketCardDivider()
                            MarketRowItem(
                                title = theme.title ?: theme.name,
                                subtitle = YuyuStrings.t("Appearance theme"),
                                icon = YuyuIcon.Appearance,
                                showChevron = false,
                                onClick = {},
                            )
                        }
                        current.contents.templates.forEach { tpl ->
                            if (idx++ > 0) MarketCardDivider()
                            MarketRowItem(
                                title = tpl.title ?: tpl.name,
                                subtitle = YuyuStrings.t("Template"),
                                icon = YuyuIcon.Artifacts,
                                showChevron = false,
                                onClick = {},
                            )
                        }
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = YuyuStrings.t("Included items are removed together when you uninstall this plugin."),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
            }

            // 8. 权限与脚本安全边界说明
            val perms = PluginPermission.listed(current.contents.permissions)
            if (perms.isNotEmpty() || current.contents.script != null || current.contents.hooks) {
                item(key = "plugin_permissions") {
                    YuyuSectionHeader(title = YuyuStrings.t("Permissions"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        if (perms.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("No elevated permissions requested. Runs only with its own settings and storage."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        } else {
                            perms.forEach { perm ->
                                val color = when (perm.risk) {
                                    PluginRisk.HIGH -> colors.dangerStrong
                                    PluginRisk.CAUTION -> colors.warning
                                    PluginRisk.NORMAL -> colors.ink2
                                }
                                Text(
                                    text = "• ${perm.raw}",
                                    style = YuyuType.code,
                                    color = color,
                                    modifier = Modifier.padding(vertical = 2.dp),
                                )
                            }
                        }
                        if (current.contents.hooks) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("Portable hooks declared in this package do not run in Kettu."),
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                        }
                    }
                }
            }

            // 9. 卸载操作区
            item(key = "plugin_uninstall") {
                YuyuButton(
                    text = YuyuStrings.t("Uninstall plugin"),
                    icon = YuyuIcon.Trash,
                    style = YuyuButtonStyle.Danger,
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { confirmUninstall = true },
                )
            }
        }
    }

    // 工具按 Agent 分配弹窗
    if (showToolAgentsSheet && current != null) {
        val initialAgents = current.toolAgents ?: MarketAgents.All
        var allSelected by remember(initialAgents) { mutableStateOf(initialAgents is MarketAgents.All) }
        var pickedIds by remember(initialAgents) {
            mutableStateOf(
                when (initialAgents) {
                    MarketAgents.All -> hostUi.agents.map { it.id }.toSet()
                    is MarketAgents.Some -> initialAgents.ids.toSet()
                },
            )
        }
        ModalBottomSheet(
            onDismissRequest = { showToolAgentsSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.desk,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(text = YuyuStrings.t("Tools for agents"), style = YuyuType.navTitle, color = colors.ink)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .kettuSwitchRow(
                            checked = allSelected,
                            onCheckedChange = { allSelected = it },
                        ),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(text = YuyuStrings.t("Every agent (including future)"), style = YuyuType.rowTitle, color = colors.ink)
                    YuyuSwitch(
                        checked = allSelected,
                        onCheckedChange = { allSelected = it },
                        decorative = true,
                    )
                }
                if (!allSelected) {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        hostUi.agents.forEachIndexed { idx, ag ->
                            if (idx > 0) MarketCardDivider()
                            val checked = ag.id in pickedIds
                            val onTogglePicked: (Boolean) -> Unit = { on ->
                                pickedIds = if (on) pickedIds + ag.id else pickedIds - ag.id
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .kettuSwitchRow(
                                        checked = checked,
                                        onCheckedChange = onTogglePicked,
                                    )
                                    .padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                AgentMark(agentId = ag.id, size = 20.dp)
                                Text(text = ag.name, style = YuyuType.rowTitle, color = colors.ink, modifier = Modifier.weight(1f))
                                YuyuSwitch(
                                    checked = checked,
                                    onCheckedChange = onTogglePicked,
                                    decorative = true,
                                )
                            }
                        }
                    }
                }
                YuyuButton(
                    text = YuyuStrings.t("Save"),
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        val next = if (allSelected) MarketAgents.All else MarketAgents.Some(pickedIds.toList())
                        showToolAgentsSheet = false
                        scope.launch {
                            runCatching {
                                plugin = host.client.setPluginToolAgents(current.id, next)
                                app.showToast(YuyuStrings.t("Updated"))
                            }.onFailure { error = it.message }
                        }
                    },
                )
                Spacer(Modifier.height(10.dp))
            }
        }
    }

    if (confirmUninstall && current != null) {
        val activeLayers = current.activeMemoryLayers.orEmpty()
        AlertDialog(
            onDismissRequest = { confirmUninstall = false },
            containerColor = colors.card,
            title = {
                Text(
                    YuyuStrings.tf("Uninstall %@?", current.contents.shownTitle(locale)),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        YuyuStrings.t("This plugin and every MCP server, skill, command, role, and workflow it brought will be removed from this computer."),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    if (activeLayers.isNotEmpty()) {
                        Text(
                            YuyuStrings.tf(
                                "Active memory layers using this plugin: %@. After uninstalling, these layers will automatically fall back to Kettu built-in (Markdown). Your local Markdown files and external provider data will not be deleted.",
                                formatMemoryLayersList(activeLayers),
                            ),
                            style = YuyuType.facts,
                            color = colors.warning,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmUninstall = false
                        busy = true
                        scope.launch {
                            runCatching {
                                host.client.uninstallPlugin(current.id)
                                host.marketplaceState.markInstalledDirty()
                                app.showToast(YuyuStrings.t("Plugin uninstalled"))
                                onBack()
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) { Text(YuyuStrings.t("Uninstall"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmUninstall = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

@Composable
private fun PluginPageViewCard(
    viewDecl: PluginViewDecl,
    result: PluginViewResult?,
    locale: String,
    onRunAction: (actionId: String, rowId: String?) -> Unit,
) {
    val colors = Palette.colors
    YuyuCard(modifier = Modifier.fillMaxWidth()) {
        Text(text = viewDecl.shownTitle(locale), style = YuyuType.rowTitle, color = colors.ink)
        viewDecl.shownDescription(locale)?.let {
            Spacer(Modifier.height(2.dp))
            Text(text = it, style = YuyuType.facts, color = colors.ink3)
        }
        Spacer(Modifier.height(8.dp))
        when (result) {
            null -> MarketInlineLoading(YuyuStrings.t("Loading…"))
            is PluginViewResult.Failed -> {
                SelectionContainer {
                    Text(
                        text = result.error.detail ?: result.error.code,
                        style = YuyuType.facts,
                        color = colors.dangerStrong,
                    )
                }
            }
            is PluginViewResult.Ready -> {
                when (val content = result.view) {
                    is PluginViewContent.ActionsContent -> {
                        content.text?.takeIf { it.isNotBlank() }?.let {
                            Text(text = it, style = YuyuType.facts, color = colors.ink2)
                            Spacer(Modifier.height(8.dp))
                        }
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            content.actions.forEach { act ->
                                YuyuButton(
                                    text = act.label,
                                    style = if (act.destructive) YuyuButtonStyle.Danger else if (act.primary) YuyuButtonStyle.Primary else YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !act.disabled,
                                    onClick = { onRunAction(act.id, null) },
                                )
                            }
                        }
                    }
                    is PluginViewContent.DetailContent -> {
                        content.subtitle?.let { Text(text = it, style = YuyuType.facts, color = colors.ink3) }
                        content.fields.forEach { f ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 2.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(text = f.label, style = YuyuType.tag, color = colors.ink3)
                                Text(text = f.value, style = if (f.mono == true) YuyuType.code else YuyuType.facts, color = colors.ink)
                            }
                        }
                        content.body?.takeIf { it.isNotBlank() }?.let {
                            Spacer(Modifier.height(6.dp))
                            YuyuMarkdown(markdown = it, modifier = Modifier.fillMaxWidth())
                        }
                        if (content.actions.isNotEmpty()) {
                            Spacer(Modifier.height(8.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                content.actions.forEach { act ->
                                    YuyuButton(
                                        text = act.label,
                                        style = if (act.primary) YuyuButtonStyle.Primary else YuyuButtonStyle.Subtle,
                                        compact = true,
                                        enabled = !act.disabled,
                                        onClick = { onRunAction(act.id, null) },
                                    )
                                }
                            }
                        }
                    }
                    is PluginViewContent.ListContent -> {
                        if (content.rows.isEmpty()) {
                            Text(
                                text = content.empty?.title ?: YuyuStrings.t("Nothing here yet."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        } else {
                            content.rows.take(12).forEachIndexed { idx, row ->
                                if (idx > 0) MarketCardDivider(startIndent = 0.dp)
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = row.title, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium), color = colors.ink)
                                        row.subtitle?.let { Text(text = it, style = YuyuType.tag, color = colors.ink3) }
                                    }
                                    row.end?.let { Text(text = it, style = YuyuType.tag, color = colors.ink3) }
                                    row.actions.firstOrNull()?.let { act ->
                                        YuyuButton(
                                            text = act.label,
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                            onClick = { onRunAction(act.id, row.id) },
                                        )
                                    }
                                }
                            }
                        }
                    }
                    is PluginViewContent.FormContent -> {
                        content.submit?.let { act ->
                            YuyuButton(
                                text = act.label,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { onRunAction(act.id, null) },
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun noticeKindLabel(kind: PluginNoticeKind): String = when (kind) {
    PluginNoticeKind.PERMISSION -> YuyuStrings.t("Permissions")
    PluginNoticeKind.TURN_ENDED -> YuyuStrings.t("Turn ended")
    PluginNoticeKind.ERROR -> YuyuStrings.t("Errors")
    PluginNoticeKind.ROUTINES -> YuyuStrings.t("Routines")
    PluginNoticeKind.PLAN_LIMITS -> YuyuStrings.t("Plan limits")
}
