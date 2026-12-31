package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.ConcentricLimitRings
import com.anzhiyu.yuyucode.android.ui.common.ConnectionStatusDot
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.composer.localizedPlanLimitLabel
import com.anzhiyu.yuyucode.kit.client.refreshLimits
import com.anzhiyu.yuyucode.kit.client.spendReset
import com.anzhiyu.yuyucode.kit.model.*
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Computes hero concentric ring ratios for [PlanLimitsDetailScreen]: multi-group model pools show
 * all windows in display order (matching the composer tray and desktop rings), while single
 * base-pool accounts show the primary pool windows.
 */
internal fun planDetailHeroRatios(
    limits: List<PlanLimit>,
    groups: List<CardGroup>,
    nowMs: Double,
): List<Float> = if (groups.usesModelGroupPresentation()) {
    limits.cardWindows(nowMs).map { it.percent / 100f }
} else {
    groups.firstOrNull()?.windows?.map { it.percent / 100f }.orEmpty()
}

/** Computes the section header title for a group in [PlanLimitsDetailScreen]. */
internal fun planDetailGroupHeaderTitle(
    group: CardGroup,
    hasTimedBasePool: Boolean,
    isZh: Boolean,
): String = group.scope?.let {
    trU(isZh, "$it limits", "$it 专属窗口") // not a count: a name
} ?: if (hasTimedBasePool) {
    trU(isZh, "Usage windows", "限额窗口")
} else {
    trU(isZh, "Other limits", "其他限额")
}

@Composable
fun PlanLimitsDetailScreen(
    app: AppModel,
    host: HostModel,
    cardKey: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit = {},
) {
    val langVersion = LocalLanguageVersion.current
    val isZh = remember(langVersion) { YuyuStrings.isChinese() }
    val colors = Palette.colors
    val appState by app.state.collectAsState()
    val scope = rememberCoroutineScope()

    val allHosts = appState.hosts.ifEmpty { listOf(host) }
    val hostSnapshots = usageHostStates(allHosts)
    val prefs = remember(app) { app.context.getSharedPreferences("usage", 0) }
    val hidden by usageNamesHidden(prefs)
    val aliases = usageAliases(prefs, allHosts, emptyList(), hostSnapshots)
    val cards = remember(allHosts, hostSnapshots, hidden, aliases) {
        buildPlanCards(allHosts, hostSnapshots, aliases::routeKey).let { if (hidden) it.map(aliases::mask) else it }
    }
    val card = remember(cards, cardKey, host.id) {
        if (subscriptionPlansEnabled) return@remember cards.singleOrNull {
            it.cardKey == cardKey && it.hosts.any { ref -> ref.hostId == host.id }
        }
        cards.firstOrNull { it.cardKey == cardKey }
            ?: cards.firstOrNull { it.agentId == cardKey && it.hosts.any { h -> h.hostId == host.id } }
            ?: cards.firstOrNull { it.agentId == cardKey }
            ?: cards.firstOrNull { it.primaryHostId == host.id }
    }

    val actions = if (subscriptionPlansEnabled && card != null) rememberSubscriptionActions(app) else null
    var refreshing by remember { mutableStateOf(false) }
    var showResetSheet by remember(
        card?.cardKey, card?.resets?.hostId, card?.resets?.agentId, card?.resets?.each?.firstOrNull()?.id,
    ) { mutableStateOf(false) }
    var nowMs by remember { mutableStateOf(System.currentTimeMillis().toDouble()) }
    val readClock = rememberUsageReadClock(nowMs)

    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000L)
            nowMs = System.currentTimeMillis().toDouble()
        }
    }

    fun refreshLimitsNow() {
        if (subscriptionPlansEnabled) {
            if (card != null) actions?.run(card)
            return
        }
        if (refreshing) return
        val targetAgentId = card?.agentId ?: cardKey
        val targetHosts = card?.hosts?.mapNotNull { app.hostById(it.hostId) }?.filter { it.isOnline }
            ?.ifEmpty { listOfNotNull(host.takeIf { it.isOnline }) }
            ?: listOfNotNull(host.takeIf { it.isOnline })
        if (targetHosts.isEmpty()) {
            app.showToast(trU(isZh, "Computer is offline", "电脑当前离线"))
            return
        }
        refreshing = true
        scope.launch {
            coroutineScope {
                targetHosts.map { h ->
                    async {
                        runCatching { h.client.refreshLimits(targetAgentId) }
                        runCatching { h.refreshAll() }
                    }
                }.awaitAll()
            }
            refreshing = false
            app.showToast(trU(isZh, "Plan limits refreshed", "已刷新最新套餐限额"))
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .topSafeInsetPadding(),
    ) {
        // Top bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.app)
                .padding(start = 8.dp, end = 14.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuGlassIconButton(
                icon = YuyuIcon.Back,
                contentDescription = YuyuStrings.t("Back"),
                onClick = onBack,
                hazeState = null,
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = card?.title ?: trU(isZh, "Plan limits", "套餐限额"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else usageLineLimit,
                    overflow = TextOverflow.Ellipsis,
                )
                card?.subtitle?.let { sub ->
                    Text(
                        text = sub,
                        style = YuyuType.facts,
                        color = colors.ink3,
                        maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else usageLineLimit,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            YuyuButton(
                text = if (refreshing) trU(isZh, "Refreshing…", "刷新中…") else trU(isZh, "Refresh", "刷新"),
                icon = YuyuIcon.Refresh,
                style = YuyuButtonStyle.Primary,
                compact = true,
                maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else 1,
                loading = refreshing || actions?.press?.shows == true,
                enabled = if (subscriptionPlansEnabled) {
                    card?.hosts?.any { it.isOnline } == true && actions?.press?.waits != true
                } else !refreshing && host.isOnline,
                onClick = { refreshLimitsNow() },
            )
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)

        if (card == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(24.dp),
                contentAlignment = Alignment.Center,
            ) {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(YuyuIcon.Info, size = 28.dp, tint = colors.ink3)
                        Text(
                            text = trU(isZh, "No limit readings available for this account.", "暂未读取到该账号的限额数据。"),
                            style = YuyuType.body,
                            color = colors.ink2,
                            textAlign = TextAlign.Center,
                        )
                        YuyuButton(text = trU(isZh, "Go back", "返回"), onClick = onBack)
                    }
                }
            }
        } else {
            val groups = remember(card.limits, nowMs) { card.limits.cardGroups(nowMs) }
            val hasTimedBasePool = remember(groups) { groups.hasTimedBasePool() }
            val heroRatios = remember(card.limits, groups, nowMs) {
                planDetailHeroRatios(card.limits, groups, nowMs)
            }

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(vertical = 14.dp)
                    .navigationBarsPadding(),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        if (subscriptionPlansEnabled && card.status.unavailable) {
                            ConcentricLimitRings(ratios = listOf(0f, 0f), size = 62.dp, strokeWidth = 5.5.dp)
                        } else if (heroRatios.isNotEmpty()) {
                            ConcentricLimitRings(
                                ratios = heroRatios,
                                size = 62.dp,
                                strokeWidth = 5.5.dp,
                                showRemaining = appState.planLimitDisplayMode.showsRemaining,
                            )
                        } else {
                            AgentMark(card.agentId, size = 44.dp)
                        }
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            UsageRow(
                                largeItemsPerRow = 2,
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                AgentMark(card.agentId, size = 18.dp, color = card.color)
                                Text(
                                    text = card.title,
                                    style = YuyuType.navTitle,
                                    color = colors.ink,
                                    maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else usageLineLimit,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                card.planTier?.let { tier ->
                                    if (subscriptionPlansEnabled) PlanTier(tier) else YuyuTag(
                                        text = tier,
                                        color = colors.ink2,
                                        background = colors.subtle,
                                        borderColor = colors.line,
                                    )
                                }
                            }
                            card.subtitle?.let { sub ->
                                Text(text = sub, style = YuyuType.facts, color = colors.ink2)
                            }
                            card.lastRead(readClock)?.let { label ->
                                Text(
                                    text = label,
                                    style = YuyuType.tag.tabular,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }

                if (actions != null) {
                    Column(Modifier.padding(horizontal = 16.dp)) {
                        if (card.status == PlanStatus()) {
                            PlanActionError(card, actions)
                        } else {
                            YuyuCard(Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                SubscriptionPanel(app, card, onNavigate, sharedActions = actions)
                            }
                        }
                    }
                }

                if (subscriptionPlansEnabled && card.status.subscription?.stopped != null) {
                    YuyuSectionHeader(title = YuyuStrings.t("Usage windows"))
                    YuyuCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                        Text(YuyuStrings.t("Limits are unavailable after the plan ends"),
                            style = YuyuType.facts, fontSize = 14.sp, color = colors.ink2)
                        card.status.lastReadingText(LocalDate.now())?.let {
                            Text(it, style = YuyuType.facts.tabular, color = colors.ink3)
                        }
                    }
                } else if (groups.isNotEmpty()) {
                    groups.forEachIndexed { groupIdx, group ->
                        val headerTitle = planDetailGroupHeaderTitle(
                            group = group,
                            hasTimedBasePool = hasTimedBasePool,
                            isZh = isZh,
                        )
                        val displaySwitch: (@Composable () -> Unit)? = if (groupIdx == 0) {
                            {
                                PlanLimitDisplaySwitch(
                                    mode = appState.planLimitDisplayMode,
                                    onSelect = { app.setPlanLimitDisplayMode(it) },
                                )
                            }
                        } else null
                        val stackSwitch = largeUsageText
                        YuyuSectionHeader(
                            title = headerTitle,
                            count = group.windows.size,
                            trailing = if (stackSwitch) null else displaySwitch,
                        )
                        if (stackSwitch && displaySwitch != null) {
                            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) { displaySwitch() }
                        }

                        YuyuCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp),
                        ) {
                            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                group.windows.forEachIndexed { idx, w ->
                                    if (idx > 0) {
                                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                    }
                                    PlanWindowDetailRow(
                                        window = w,
                                        nowMs = nowMs,
                                        displayMode = appState.planLimitDisplayMode,
                                        isZh = isZh,
                                    )
                                }
                            }
                        }
                    }
                    PlanWindowNote(appState.planLimitDisplayMode == PlanLimitDisplayMode.LEFT)
                }

                PlanBalancesAndCredits(card, nowMs) { showResetSheet = true }

                if (!card.isProvider && card.hosts.isNotEmpty()) {
                    val owner = card.hosts.firstOrNull { it.hostId == host.id } ?: card.hosts.first()
                    YuyuCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                        Column {
                            PlanLinkRow(words("View this account’s usage", "看这个账号的用量")) {
                                onNavigate(AppRoute.Usage(owner.hostId, owner.agentId, card.cardKey, quota = false))
                            }
                            PlanDivider()
                            PlanLinkRow(words("Account settings", "账号设置")) {
                                onNavigate(AppRoute.AgentDetail(owner.hostId, owner.agentId))
                            }
                        }
                    }
                }

                PlanComputers(app, card, onNavigate)
            }
        }
    }

    val resetHost = card?.resetSource?.let { app.hostById(it.hostId) }
    if (showResetSheet && card != null && resetHost != null) {
        ResetCreditsSheet(
            card = card,
            host = resetHost,
            isZh = isZh,
            onSpent = {
                scope.launch { resetHost.refreshAll() }
                app.showToast(trU(isZh, "Rate limit reset applied", "已成功消耗 1 次重置额度"))
                showResetSheet = false
            },
            onDismiss = { showResetSheet = false },
        )
    }
}

@Composable
internal fun PlanWindowNote(left: Boolean) {
    val colors = Palette.colors
    Text(
        text = if (left) {
            YuyuStrings.t("At 0% left, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.")
        } else {
            YuyuStrings.t("At 100%, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.")
        },
        style = YuyuType.facts,
        color = colors.ink3,
        modifier = Modifier.padding(horizontal = 20.dp),
    )
}

@Composable
internal fun PlanBalancesAndCredits(
    card: PlanCardItem, nowMs: Double,
    heading: @Composable (String) -> Unit = { YuyuSectionHeader(title = it) },
    onReset: () -> Unit,
) {
    val colors = Palette.colors
    val isZh = YuyuStrings.isChinese()
    if (card.balances.isNotEmpty()) {
        heading(trU(isZh, "Balances", "可用余额"))
        YuyuCard(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                val detailBalanceLocale = YuyuStrings.activeLocale()
                card.balanceTotal?.let { total ->
                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = trU(isZh, "Total", "合计"),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                        )
                        Text(
                            text = formatPlanBalance(total.amount, total.currency, detailBalanceLocale),
                            style = YuyuType.navTitle.merge(usageNumberStyle),
                            color = colors.ink,
                        )
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                }
                card.balances.forEach { bal ->
                    val expiry = bal.expiryNote(nowMs = nowMs, locale = detailBalanceLocale)
                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = bal.localizedLabel(detailBalanceLocale).ifBlank {
                                    localizedBalanceLabel("Balance", detailBalanceLocale)
                                },
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                            if (expiry != null) {
                                Text(text = expiry, style = YuyuType.tag, color = colors.ink3)
                            }
                        }
                        Text(
                            text = bal.formattedAmount(detailBalanceLocale),
                            style = YuyuType.buttonSmall.merge(usageNumberStyle),
                            color = colors.ink,
                        )
                    }
                }
            }
        }
    }

    val resets = card.resets
    if (resets != null) {
        heading(trU(isZh, "Reset credits", "速率重置额度"))
        YuyuCard(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                UsageRow(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = usageFigures(trU(
                            isZh,
                            CountForms.english("%lld {credit|credits} available", resets.count),
                            "当前持有 ${resets.count} 次重置额度",
                        )),
                        style = YuyuType.rowTitle.tabular,
                        color = colors.ink,
                    )
                    YuyuButton(
                        text = trU(isZh, "Use one…", "使用 1 次…"),
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = card.canSpendReset,
                        onClick = onReset,
                    )
                }

                if (!resets.error.isNullOrBlank()) {
                    SelectionContainer {
                        Text(
                            text = resets.error!!,
                            style = YuyuType.facts,
                            color = colors.danger,
                        )
                    }
                }

                val each = resets.each.orEmpty()
                if (each.isNotEmpty()) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    each.forEachIndexed { idx, credit ->
                        UsageRow(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = trU(isZh, "Credit #${idx + 1}", "额度 #${idx + 1}"),
                                style = YuyuType.facts.tabular,
                                color = colors.ink2,
                            )
                            Text(
                                text = credit.until?.let {
                                    trU(isZh, "Expires ${formatExactDateTime(it, isZh)}", "过期于 ${formatExactDateTime(it, isZh)}")
                                } ?: trU(isZh, "No expiration", "永不过期"),
                                style = YuyuType.facts.tabular,
                                color = colors.ink3,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun PlanComputers(
    app: AppModel, card: PlanCardItem, onNavigate: (AppRoute) -> Unit,
    heading: @Composable (String) -> Unit = { YuyuSectionHeader(title = it) },
) {
    val colors = Palette.colors
    val isZh = YuyuStrings.isChinese()
    if (card.hosts.isNotEmpty()) {
        heading(trU(isZh, "Used on", "用在"))
        YuyuCard(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                card.hosts.forEachIndexed { idx, ref ->
                    if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    val canOpenAgent = !card.isProvider && app.hostById(ref.hostId) != null
                    val agentNaming = if (!ref.harnessName.isNullOrBlank() && ref.harnessName != ref.agentName) {
                        "${ref.harnessName} · ${ref.agentName}"
                    } else {
                        ref.harnessName?.takeIf { it.isNotBlank() } ?: ref.agentName
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .then(
                                if (canOpenAgent) {
                                    Modifier.clickable {
                                        onNavigate(AppRoute.AgentDetail(ref.hostId, ref.agentId))
                                    }
                                } else {
                                    Modifier
                                },
                            )
                            .padding(vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        HostSystemIcon(system = ref.platform, size = 18.dp, tint = colors.ink2)
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(1.dp),
                        ) {
                            Text(
                                text = ref.hostName,
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else usageLineLimit,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = trU(isZh, "as $agentNaming", "作为 $agentNaming"),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else usageLineLimit,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        val dotState = if (ref.isOnline) {
                            com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual.Online
                        } else {
                            com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual.Offline
                        }
                        if (subscriptionPlansEnabled) {
                            Text(YuyuStrings.t(if (ref.isOnline) "Online" else "Offline"),
                                style = YuyuType.tag, color = colors.ink2)
                        } else ConnectionStatusDot(dotState, size = 7.dp)
                        if (canOpenAgent) {
                            YuyuIconView(
                                icon = YuyuIcon.ChevronRight,
                                size = 16.dp,
                                tint = colors.faint,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PlanWindowDetailRow(
    window: CardWindow,
    nowMs: Double,
    displayMode: PlanLimitDisplayMode,
    isZh: Boolean,
) {
    val colors = Palette.colors
    val barColor = when (window.level) {
        PlanLimitLevel.BAD -> colors.limitBad
        PlanLimitLevel.WARN -> colors.limitWarn
        PlanLimitLevel.OK -> colors.limitOk
    }
    val pctTextColor = when (window.level) {
        PlanLimitLevel.BAD -> colors.planBadText
        PlanLimitLevel.WARN -> colors.planWarnText
        PlanLimitLevel.OK -> colors.ink
    }
    val ratio = window.shownShare(displayMode).toFloat().coerceIn(0f, 1f)
    val stale = window.limit.isStale(nowMs)

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        UsageRow(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            UsageRow(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.weight(1f),
            ) {
                Text(
                    text = if (subscriptionPlansEnabled && !window.limit.scope.isNullOrBlank()) {
                        localizedPlanLimitLabel(window.limit.label.substringBefore(" · "), window.limit.window)
                    } else localizedPlanLimitLabel(window.limit).ifBlank { shortWindowLabel(window.limit, isZh) },
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else usageLineLimit,
                    overflow = TextOverflow.Ellipsis,
                )
                if (window.reached) {
                    YuyuTag(text = trU(isZh, "Reached", "已触达上限"), color = colors.danger, background = colors.dangerTint)
                } else if (stale) {
                    YuyuTag(text = trU(isZh, "Reset", "已重置"), color = colors.success, background = colors.successTint)
                }
            }
            Text(
                text = window.formattedPercent(displayMode),
                style = YuyuType.mono.merge(usageNumberStyle),
                color = pctTextColor,
            )
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(8.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(colors.ringTrack),
        ) {
            if (ratio > 0f) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(ratio.coerceAtLeast(0.02f))
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(999.dp))
                        .background(barColor),
                )
            }
        }

        val resetAt = window.limit.resetsAt
        if (resetAt != null) {
            val countdown = formatResetShort(resetAt, nowMs, isZh)
            val exact = formatExactDateTime(resetAt, isZh)
            val resetLine = if (resetAt <= nowMs) {
                trU(isZh, "Window reset at $exact", "已于 $exact 重置")
            } else {
                trU(isZh, "Resets $countdown · $exact", "$countdown 后重置 · $exact")
            }
            Text(
                text = resetLine,
                style = YuyuType.facts.tabular,
                color = colors.ink3,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ResetCreditsSheet(
    card: PlanCardItem,
    host: HostModel,
    isZh: Boolean,
    onSpent: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val scope = rememberCoroutineScope()
    val resets = card.resets ?: return
    val credits = resets.each.orEmpty()

    var requestId by remember { mutableStateOf(UUID.randomUUID()) }
    var spending by remember { mutableStateOf(false) }
    var feedback by remember { mutableStateOf<String?>(null) }
    val nextCredit = credits.firstOrNull()

    fun canSpend(): Boolean {
        if (spending || !resets.spendable || nextCredit == null || !host.isOnline ||
            host.app?.hostById(resets.hostId) !== host) return false
        val agent = host.state.value.agents.singleOrNull { it.id == resets.agentId } ?: return false
        return (!subscriptionPlansEnabled || agent.planKey(host.id) == card.cardKey) &&
            AccountResets.from(agent, host.id)?.each?.firstOrNull()?.id == nextCredit.id
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                AgentMark(card.agentId, size = 24.dp)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = trU(isZh, "Reset credits · ${card.title}", "重置额度 · ${card.title}"),
                        style = YuyuType.navTitle,
                        color = colors.ink,
                    )
                    Text(
                        text = trU(
                            isZh,
                            CountForms.english(
                                "%lld {credit|credits} remaining. " +
                                    "Spending one resets your active rate limit window immediately.",
                                resets.count,
                            ),
                            "剩余 ${resets.count} 次额度。消耗 1 次将立即重置当前已用速率限额窗口。",
                        ),
                        style = YuyuType.facts.tabular,
                        color = colors.ink3,
                    )
                }
            }

            if (credits.isNotEmpty()) {
                YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        credits.forEachIndexed { idx, c ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = if (idx == 0) {
                                        trU(isZh, "Next to use (#1)", "优先使用 (#1)")
                                    } else {
                                        trU(isZh, "Credit #${idx + 1}", "额度 #${idx + 1}")
                                    },
                                    style = YuyuType.facts.copy(fontWeight = if (idx == 0) FontWeight.SemiBold else FontWeight.Normal).tabular,
                                    color = colors.ink,
                                )
                                Text(
                                    text = c.until?.let {
                                        trU(isZh, "Expires ${formatExactDateTime(it, isZh)}", "过期于 ${formatExactDateTime(it, isZh)}")
                                    } ?: trU(isZh, "No expiration", "永不过期"),
                                    style = YuyuType.facts.tabular,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }
            }

            if (!feedback.isNullOrBlank()) {
                Text(
                    text = feedback.orEmpty(),
                    style = YuyuType.facts,
                    color = colors.danger,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.dangerTint)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuButton(
                    text = trU(isZh, "Cancel", "取消"),
                    style = YuyuButtonStyle.Subtle,
                    onClick = onDismiss,
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = if (spending) trU(isZh, "Resetting…", "重置中…") else trU(isZh, "Use 1 credit", "消耗 1 次重置"),
                    style = YuyuButtonStyle.InkFill,
                    enabled = canSpend(),
                    onClick = {
                        if (!canSpend()) return@YuyuButton
                        val credit = nextCredit ?: return@YuyuButton
                        spending = true
                        feedback = null
                        scope.launch {
                            try {
                                runSuspendCatching {
                                    host.client.spendReset(
                                        agentId = resets.agentId,
                                        creditId = credit.id,
                                        requestId = requestId,
                                    )
                                }.onSuccess { code ->
                                    when (code) {
                                        ResetSpendCode.RESET, ResetSpendCode.ALREADY_REDEEMED -> {
                                            requestId = UUID.randomUUID()
                                            haptics.confirm()
                                            onSpent()
                                        }
                                        ResetSpendCode.NOTHING_TO_RESET -> {
                                            haptics.reject()
                                            feedback = trU(
                                                isZh,
                                                "No active limit window needs resetting right now.",
                                                "当前窗口无需重置。",
                                            )
                                        }
                                        ResetSpendCode.NO_CREDIT -> {
                                            haptics.reject()
                                            feedback = trU(
                                                isZh,
                                                "This reset credit is no longer available.",
                                                "该重置额度已不可用。",
                                            )
                                        }
                                        ResetSpendCode.OTHER -> {
                                            haptics.reject()
                                            feedback = trU(
                                                isZh,
                                                "Reset could not be completed. Please try again.",
                                                "未能完成重置，请稍后重试。",
                                            )
                                        }
                                    }
                                }.onFailure { err ->
                                    haptics.reject()
                                    feedback = err.message?.takeUnless { host.app?.context?.getSharedPreferences("usage", 0)?.getBoolean("usageHideAccountNames", false) == true } ?: trU(isZh, "Request failed", "请求失败")
                                }
                            } finally {
                                spending = false
                            }
                        }
                    },
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(6.dp))
        }
    }
}
