package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.kit.client.builtinSkills
import com.anzhiyu.yuyucode.kit.client.marketSkills
import com.anzhiyu.yuyucode.kit.client.marketplace
import com.anzhiyu.yuyucode.kit.client.mcpRetry
import com.anzhiyu.yuyucode.kit.client.mcpStatus
import com.anzhiyu.yuyucode.kit.client.setBuiltInSkillsOff
import com.anzhiyu.yuyucode.kit.model.BuiltInSkill
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.McpStatus
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/** Display-only heading for the built-in MCP server card in the current UI language. */
internal fun builtinServerDisplayTitle(rawTitle: String?): String {
    val trimmed = rawTitle?.trim().orEmpty()
    if (trimmed.isEmpty() || trimmed.equals(YuyuBrand.MCP_SERVER, ignoreCase = true) || trimmed == YuyuBrand.NAME) {
        return YuyuBrand.shownName(YuyuStrings.isChinese())
    }
    return trimmed
}

// ============================================================================
// MarketBuiltinScreen: "Built into Kettu" management page (built-in MCP status
// & retry + built-in kettu-* skills toggles)
// ============================================================================

@Composable
fun MarketBuiltinScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var settings by remember(host.id) { mutableStateOf<MarketSettings?>(null) }
    var mcpStatus by remember(host.id) { mutableStateOf<McpStatus?>(null) }
    var skills by remember(host.id) { mutableStateOf<List<BuiltInSkill>>(emptyList()) }
    var loading by remember(host.id) { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    suspend fun reload() {
        loading = true
        error = null
        runCatching {
            settings = runCatching { host.client.marketplace() }
                .onFailure { error = it.message ?: YuyuStrings.t("Could not load built-in capabilities") }
                .getOrNull()
            mcpStatus = runCatching { host.client.mcpStatus() }.getOrNull()
            val direct = runCatching { host.client.builtinSkills().skills }.getOrNull()
            skills = if (!direct.isNullOrEmpty()) {
                direct.map { info ->
                    BuiltInSkill(
                        name = info.name,
                        description = info.description,
                        enabled = info.enabled,
                        group = info.group,
                        disabledByGroup = info.disabledByGroup,
                    )
                }
            } else {
                runCatching { host.client.marketSkills().builtIn.orEmpty() }.getOrDefault(emptyList())
            }
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load built-in capabilities") }
        loading = false
    }

    LaunchedEffect(host.id) { reload() }

    val builtinServer = mcpStatus?.servers?.firstOrNull { it.builtIn }
    val offSet = settings?.builtInSkillsOff.orEmpty().toSet()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        MarketTopBar(
            title = YuyuStrings.t("Built into Kettu"),
            subtitle = hostUi.name,
            onBack = onBack,
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item(key = "builtin_error") { MarketBanner(text = error!!, tone = "danger") }
            }

            if (loading && builtinServer == null && skills.isEmpty()) {
                item(key = "builtin_loading") { MarketLoadingCard(YuyuStrings.t("Loading…")) }
                return@LazyColumn
            }

            // Built-in Kettu MCP summary card
            item(key = "builtin_hero") {
                MarketGroupedCard {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        MarketYuyuTile(size = 48.dp)
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(
                                text = builtinServerDisplayTitle(builtinServer?.title),
                                style = YuyuType.rowTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                                color = colors.ink,
                            )
                            val sub = when {
                                builtinServer?.error != null -> builtinServer.error!!
                                builtinServer != null -> YuyuStrings.tf(
                                    "%lld tools · always on for every agent",
                                    builtinServer.tools.size,
                                )
                                else -> YuyuStrings.t("Always on for every agent")
                            }
                            if (builtinServer?.error != null) {
                                MarketWarningInline(text = sub)
                            } else {
                                Text(
                                    text = sub,
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                        if (builtinServer != null && (builtinServer.error != null || !builtinServer.running)) {
                            MarketTonalSmallButton(
                                text = YuyuStrings.t("Retry"),
                                loading = busy,
                                enabled = !busy,
                                onClick = {
                                    scope.launch {
                                        busy = true
                                        runCatching {
                                            host.client.mcpRetry()
                                            reload()
                                            app.showToast(YuyuStrings.t("Retried built-in server"))
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                        }
                    }
                }
            }

            // Built-in kettu-* skills toggles
            if (skills.isNotEmpty()) {
                item(key = "builtin_skills_list") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        MarketSectionHeader(
                            title = YuyuStrings.t("Built-in skills"),
                            count = skills.size,
                        )
                        MarketGroupedCard {
                            skills.forEachIndexed { idx, sk ->
                                if (idx > 0) MarketCardDivider()
                                val isOn = sk.disabledByGroup != true &&
                                    (if (settings == null) sk.isEnabled else sk.name !in offSet)
                                val canToggle = settings != null && !loading && !busy && sk.disabledByGroup != true
                                val onToggleSkill: (Boolean) -> Unit = { on ->
                                    scope.launch {
                                        if (busy) return@launch
                                        busy = true
                                        error = null
                                        runCatching {
                                            // The host replaces this entire list. Only apply the tapped switch to its latest value.
                                            val latest = host.client.marketplace()
                                            val off = latest.builtInSkillsOff.orEmpty().toSet()
                                            val nextOff = if (on) off - sk.name else off + sk.name
                                            settings = if (off == nextOff) latest else host.client.setBuiltInSkillsOff(nextOff.sorted())
                                            host.marketplaceState.markInstalledDirty()
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .kettuSwitchRow(
                                            checked = isOn,
                                            enabled = canToggle,
                                            onCheckedChange = onToggleSkill,
                                        )
                                        .padding(horizontal = 14.dp, vertical = 13.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            text = YuyuBrand.builtinSkillName(sk.name),
                                            style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (sk.description.isNotBlank()) {
                                            Text(
                                                text = sk.description,
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        if (sk.disabledByGroup == true) {
                                            Text(
                                                text = YuyuStrings.t("Disabled by built-in MCP tool group"),
                                                style = YuyuType.tag,
                                                color = colors.warning,
                                            )
                                        }
                                    }
                                    YuyuSwitch(
                                        checked = isOn,
                                        enabled = canToggle,
                                        onCheckedChange = onToggleSkill,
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
}
