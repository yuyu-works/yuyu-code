package com.anzhiyu.yuyucode.android.ui.usage
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.ConcentricLimitRings
import com.anzhiyu.yuyucode.android.ui.common.ConnectionStatusDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.composer.localizedPlanLimitLabel
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarOverlayPadding
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarScrollReporter
import com.anzhiyu.yuyucode.android.ui.common.LocalUsageTopBarRefreshState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.rememberLazyListScrolledState
import com.anzhiyu.yuyucode.kit.client.refreshLimits
import com.anzhiyu.yuyucode.kit.client.spendReset
import com.anzhiyu.yuyucode.kit.client.syncUsage
import com.anzhiyu.yuyucode.kit.model.*
import com.anzhiyu.yuyucode.kit.model.AccountResets
import com.anzhiyu.yuyucode.kit.model.AgentProvider
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.PlanStatus
import com.anzhiyu.yuyucode.kit.model.canEditSubscription
import com.anzhiyu.yuyucode.kit.model.needsPlanLogin
import com.anzhiyu.yuyucode.kit.model.subscriptionPlansEnabled
import com.anzhiyu.yuyucode.kit.model.BalanceTotal
import com.anzhiyu.yuyucode.kit.model.BreakdownRow
import com.anzhiyu.yuyucode.kit.model.CardGroup
import com.anzhiyu.yuyucode.kit.model.CardWindow
import com.anzhiyu.yuyucode.kit.model.DayRange
import com.anzhiyu.yuyucode.kit.model.DayTotal
import com.anzhiyu.yuyucode.kit.model.DayUsage
import com.anzhiyu.yuyucode.kit.model.HostPlanSnapshot
import com.anzhiyu.yuyucode.kit.model.HourUsage
import com.anzhiyu.yuyucode.kit.model.ModelUsage
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.PlanLimitDisplayMode
import com.anzhiyu.yuyucode.kit.model.PlanLimitLevel
import com.anzhiyu.yuyucode.kit.model.ProjectUsage
import com.anzhiyu.yuyucode.kit.model.ProviderBalance
import com.anzhiyu.yuyucode.kit.model.ResetSpendCode
import com.anzhiyu.yuyucode.kit.model.TokenParts
import com.anzhiyu.yuyucode.kit.model.TrendBar
import com.anzhiyu.yuyucode.kit.model.TrendSeries
import com.anzhiyu.yuyucode.kit.model.TrendUnit
import com.anzhiyu.yuyucode.kit.model.UsageCalendar
import com.anzhiyu.yuyucode.kit.model.UsageMetric
import com.anzhiyu.yuyucode.kit.model.UsagePreset
import com.anzhiyu.yuyucode.kit.model.UsageRange
import com.anzhiyu.yuyucode.kit.model.UsageScope
import com.anzhiyu.yuyucode.kit.model.UsageSource
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.UsageStatus
import com.anzhiyu.yuyucode.kit.model.UsageSummary
import com.anzhiyu.yuyucode.kit.model.UsageTotal
import com.anzhiyu.yuyucode.kit.model.currencyTotals
import com.anzhiyu.yuyucode.kit.model.selectingCost
import com.anzhiyu.yuyucode.kit.model.cardGroups
import com.anzhiyu.yuyucode.kit.model.cardWindows
import com.anzhiyu.yuyucode.kit.model.hasMultiWindowModelGroups
import com.anzhiyu.yuyucode.kit.model.hasTimedBasePool
import com.anzhiyu.yuyucode.kit.model.isStale
import com.anzhiyu.yuyucode.kit.model.listedAgents
import com.anzhiyu.yuyucode.kit.model.planName
import com.anzhiyu.yuyucode.kit.model.planSummary
import com.anzhiyu.yuyucode.kit.model.resetsSoon
import com.anzhiyu.yuyucode.kit.model.summarizePlanLimitSources
import com.anzhiyu.yuyucode.kit.model.scope
import com.anzhiyu.yuyucode.kit.model.leadTightest
import com.anzhiyu.yuyucode.kit.model.expiryNote
import com.anzhiyu.yuyucode.kit.model.formatPlanBalance
import com.anzhiyu.yuyucode.kit.model.formattedAmount
import com.anzhiyu.yuyucode.kit.model.localizedBalanceLabel
import com.anzhiyu.yuyucode.kit.model.localizedLabel
import com.anzhiyu.yuyucode.kit.model.total
import com.anzhiyu.yuyucode.kit.model.usesModelGroupPresentation
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

// ============================================================================
// 跨主机套餐限额卡片聚合模型（1:1 对照 UsageLimits.swift）
// ============================================================================

internal data class PlanCardHostRef(
    val hostId: String,
    val hostName: String,
    val platform: String?,
    val agentId: String,
    val agentName: String,
    val harnessName: String?,
    val isOnline: Boolean,
    val editable: Boolean,
    val loginRequired: Boolean,
    val deviceCode: Boolean,
)

internal data class PlanCardItem(
    val cardKey: String,
    val agentId: String,
    val title: String,
    val subtitle: String?,
    val planTier: String?,
    val limits: List<PlanLimit>,
    val balances: List<ProviderBalance>,
    val resets: AccountResets?,
    val readAt: Double?,
    val primaryHostId: String,
    val hosts: List<PlanCardHostRef>,
    val isProvider: Boolean = false,
    val status: PlanStatus,
    val harness: String,
    val color: String? = null,
    val listAccountLabel: String? = null,
) {
    val balanceTotal: BalanceTotal? get() = balances.total

    // A merged account can get its latest limits and its reset credits from different computers.
    val resetSource: PlanCardHostRef? get() = resets?.let { credits ->
        hosts.singleOrNull { it.hostId == credits.hostId && it.agentId == credits.agentId }
    }
    val canSpendReset: Boolean get() = resets?.spendable == true && resetSource?.isOnline == true
}

/** 跨筛选主机收集并归并套餐限额卡片（复用共享 `summarizePlanLimitSources`，与设置页预览严格同源）。 */
internal fun buildPlanCards(hosts: List<HostModel>): List<PlanCardItem> {
    val hostsById = hosts.associateBy { it.id }
    val sources = summarizePlanLimitSources(
        hosts = hosts.map { HostPlanSnapshot(hostId = it.id, agents = it.state.value.agents) },
    )
    return sources.map { source ->
        val primary = hostsById[source.primaryHostId]?.state?.value?.agents?.firstOrNull { it.id == source.agentId }
        PlanCardItem(
            cardKey = if (subscriptionPlansEnabled) planRouteKey(source.cardKey) else source.cardKey,
            status = source.status,
            harness = primary?.harnessId ?: source.agentId.substringBefore('~'),
            color = if (subscriptionPlansEnabled) primary?.color else null,
            agentId = source.agentId,
            title = source.title,
            subtitle = source.subtitle,
            listAccountLabel = source.listAccountLabel,
            planTier = source.planTier,
            limits = source.limits,
            balances = source.balances,
            resets = source.resets,
            readAt = source.readAt,
            primaryHostId = source.primaryHostId,
            isProvider = source.cardKey.startsWith("provider:"),
            hosts = source.hostAgentRefs.mapNotNull { (hostId, agentId) ->
                val host = hostsById[hostId] ?: return@mapNotNull null
                val hState = host.state.value
                val agentStatus = hState.agents.firstOrNull { it.id == agentId }
                val harnessKey = agentStatus?.harnessId ?: agentId.substringBefore('~')
                // 优先取该智能体自身上报的 harnessName，避免默认智能体改名后丢失原 Harness 名称。
                val harnessName = agentStatus?.harnessName
                    ?: hState.agents.firstOrNull { (it.harnessId ?: it.id.substringBefore('~')) == harnessKey }?.harnessName
                    ?: hosts.firstNotNullOfOrNull { candidate ->
                        candidate.state.value.agents.firstOrNull {
                            (it.harnessId ?: it.id.substringBefore('~')) == harnessKey
                        }?.harnessName
                    }
                    ?: hState.agents.firstOrNull { it.id == harnessKey }?.name
                PlanCardHostRef(
                    hostId = host.id,
                    hostName = hState.name,
                    platform = hState.platform,
                    agentId = agentId,
                    agentName = agentStatus?.name ?: agentId,
                    harnessName = harnessName,
                    isOnline = host.isOnline,
                    editable = agentStatus?.canEditSubscription == true && !host.isOfficialDisabled(agentId),
                    loginRequired = agentStatus?.needsPlanLogin == true,
                    deviceCode = agentStatus?.supportsCodexDeviceSignIn == true && !host.isOfficialDisabled(agentId),
                )
            },
        )
    }
}

// ============================================================================
// 1. Usage Tab Screen (Hello + Plan Limits + 6-Segment Range Bar + Overview + Trend + Breakdown + Time of Day + Heatmap)
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class, androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
fun UsageTabScreen(
    app: AppModel,
    hostIdFilter: String? = null,
    accountAgentId: String? = null,
    accountPlanKey: String? = null,
    fromSubscription: Boolean = false,
    initialQuota: Boolean? = null,
    onBack: (() -> Unit)? = null,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val isZh = remember(langVersion) { YuyuStrings.isChinese() }
    val colors = Palette.colors
    val appState by app.state.collectAsState()
    val scope = rememberCoroutineScope()
    var zone by remember { mutableStateOf(ZoneId.systemDefault()) }
    val cal = remember(zone) { UsageCalendar(zoneId = zone) }

    // Filter state: computer, agent, scope, time range, metric (persisted across visits)
    val effectiveHostId = hostIdFilter ?: appState.hostFilter
    // An earlier login can have cached usage for the same host ID.
    val usageCache = if (fromSubscription) remember(app.usageCache) { UsageSessionCacheStore() } else app.usageCache
    val allHosts = if (fromSubscription) appState.hosts.filter { it.id == hostIdFilter } else appState.hosts
    val targetHosts = remember(allHosts, effectiveHostId) {
        if (effectiveHostId == null) allHosts else allHosts.filter { it.id == effectiveHostId }
    }

    val prefs = remember(app) { app.context.getSharedPreferences("usage", 0) }
    var hidden by remember { mutableStateOf(prefs.getBoolean("usageHideAccountNames", false)) }
    val toggle = {
        hidden = !hidden
        prefs.edit().putBoolean("usageHideAccountNames", hidden).apply()
    }
    val pinnedAgent = accountAgentId.takeIf { subscriptionPlansEnabled }
    var selectedAgentFilter by remember(usageCache, pinnedAgent) { mutableStateOf(pinnedAgent ?: usageCache.keptAgent) }
    var selectedScope by remember(usageCache) { mutableStateOf(usageCache.keptScope) }
    var usageRange by remember(usageCache) { mutableStateOf(usageCache.keptRange) }
    var metric by remember(usageCache) { mutableStateOf(usageCache.keptMetric) }

    // Sync filter state back into session cache so returning to Usage preserves selections
    SideEffect {
        usageCache.keptRange = usageRange
        if (pinnedAgent == null) usageCache.keptAgent = selectedAgentFilter
        usageCache.keptScope = selectedScope
        usageCache.keptMetric = metric
    }

    var model by remember(usageCache) { mutableStateOf<String?>(null) }
    var project by remember(usageCache) { mutableStateOf<String?>(null) }
    var window by remember(usageCache) { mutableStateOf<UsageWindowFilter?>(null) }
    var focus by remember(usageCache) { mutableStateOf<String?>(null) }
    var cacheMetric by rememberSaveable { mutableStateOf(false) }
    val measure = if (cacheMetric) UsageMeasure.CACHE else UsageMeasure.valueOf(metric.name)
    var filterMenu by remember { mutableStateOf(false) }
    var chooser by remember { mutableStateOf<String?>(null) }
    var recent by remember { mutableStateOf(emptyList<String>()) }
    val drillCache = remember(usageCache, model, project, window) {
        if (model == null && project == null && window == null) usageCache else UsageSessionCacheStore()
    }

    // Generation-tracked usage loader (atomic snapshot, cancellation-safe, timeout-bounded)
    val coordinator = remember(scope, cal, drillCache, pinnedAgent, accountPlanKey) {
        UsagePageCoordinator(
            scope = scope,
            calendar = cal,
            cache = drillCache,
        )
    }
    val pageState by key(coordinator) { coordinator.state.collectAsState() }
    SideEffect { coordinator.selectAgent(selectedAgentFilter) }
    val statuses = pageState.statuses
    val loading = pageState.loading
    val loadError = pageState.loadError
    var syncing by remember { mutableStateOf(false) }
    var reloadNonce by remember { mutableIntStateOf(0) }

    LaunchedEffect(pageState.effectiveRangeOverride) {
        val override = pageState.effectiveRangeOverride
        if (override != null && usageRange != override) {
            usageRange = override
        }
    }

    // Interactive chart state
    var selectedTrendIndex by remember { mutableStateOf<Int?>(null) }

    // Sheet state
    var showCustomRangeSheet by remember { mutableStateOf(false) }
    var showFilterSheet by remember { mutableStateOf(false) }
    var activeResetCard by remember { mutableStateOf<PlanCardItem?>(null) }

    // Refresh countdowns every minute, but expire yesterday's figures at local midnight.
    var nowMs by remember { mutableStateOf(System.currentTimeMillis().toDouble()) }
    LaunchedEffect(cal) {
        while (true) {
            val untilMidnight = cal.addDays(1, nowMs) - System.currentTimeMillis()
            delay(untilMidnight.toLong().coerceIn(1L, 60_000L))
            nowMs = System.currentTimeMillis().toDouble()
        }
    }

    val todayMs = remember(cal, nowMs) { cal.day(nowMs) }
    val readClock = rememberUsageReadClock(nowMs)
    // Observe each target host's state stream for live plan limits and connectivity changes
    val hostStatesKey = targetHosts.map { host ->
        key(host.id) { host.state.collectAsState().value }
    }
    val pinnedAccount = if (pinnedAgent != null) hostStatesKey.singleOrNull()?.agents?.singleOrNull {
        it.id == pinnedAgent && it.planKey(effectiveHostId.orEmpty()) == accountPlanKey
    } else null
    val aliases = usageAliases(prefs, appState.hosts, pageState.pageSnapshot?.summary?.agents.orEmpty())
    val planCards = remember(targetHosts, hostStatesKey, pinnedAgent, accountPlanKey, hidden, aliases) {
        buildPlanCards(targetHosts).filter { pinnedAgent == null || it.cardKey == accountPlanKey }
            .let { if (hidden) it.map(aliases::mask) else it }
    }
    val anyOnline = targetHosts.any { it.isOnline }

    // Subscribe to usage.changed / usage.status events without starving active range switches
    targetHosts.forEach { host ->
        key(host.id) {
            LaunchedEffect(host, coordinator) {
                host.channel.events.collect { ev ->
                    when (ev.name) {
                        "usage.changed" -> coordinator.notifyHostEvent(ev.name, host.id)
                        "usage.status" -> (ev.payload as? JsonObject)?.get("status")?.let { raw ->
                            val status = runCatching { YuyuJson.decodeFromJsonElement(UsageStatus.serializer(), raw) }
                            coordinator.notifyHostEvent(ev.name, host.id, status.getOrNull())
                        }
                    }
                }
            }
        }
    }

    // Fetch online hosts with generation tracking, bounded timeouts, and offline fallback
    val onlineKey = targetHosts.joinToString(",") { "${it.id}:${it.isOnline}" }
    LifecycleResumeEffect(coordinator, targetHosts, onlineKey, usageRange, selectedScope, todayMs, reloadNonce) {
        selectedTrendIndex = null
        val currentZone = ZoneId.systemDefault()
        val now = System.currentTimeMillis().toDouble()
        if (currentZone != zone || cal.day(now) != todayMs) {
            zone = currentZone
            nowMs = now
        } else coordinator.load(
            hosts = targetHosts.map { it.toUsageHostTarget(model, project, window?.span) },
            range = usageRange,
            usageScope = selectedScope,
            todayMs = todayMs,
            agent = selectedAgentFilter,
        )
        onPauseOrDispose { coordinator.cancel() }
    }

    // A selection can change one composition before the new load starts. Keep the old
    // charts in their own range and scope, but let the picker follow the selection.
    val offlineRange = pageState.effectiveRangeOverride?.takeIf { !anyOnline && usageRange == UsageRange.Days(1) }
    val targetKey = UsageLoadKey(targetHosts.map { it.id }, offlineRange ?: usageRange, selectedScope, todayMs)
    val currentSnapshot = pageState.pageSnapshot?.takeIf {
        pageState.snapshotMatches(targetKey) && (!pageState.includesDisk || selectedAgentFilter == null)
    }
    val behind = anyOnline && pageState.canKeepPrevious(targetKey, selectedAgentFilter)
    val activeSnapshot = if (behind) pageState.pageSnapshot else currentSnapshot
    val usageScope = pageState.snapshotKey?.scope ?: selectedScope
    val figuresModifier = if (behind) Modifier.alpha(0.5f) else Modifier
    val activeDayRange = activeSnapshot?.range ?: cal.range(usageRange, todayMs, null)
    val summary = activeSnapshot?.summary ?: UsageSummary()
    val agentOrder = remember(hostStatesKey, summary.agents) {
        (hostStatesKey.flatMap { h -> h.agents.listedAgents().map { it.id } } + summary.agents +
            summary.days.map { it.agentId }).distinct()
    }
    val agentNameMap = remember(hostStatesKey, langVersion, hidden, aliases, agentOrder) {
        val names = hostStatesKey.flatMap { it.agents }.associate { it.id to it.name }
        agentOrder.associateWith { id ->
            if (hidden) aliases.byId[id] ?: usageHarness(id) else names[id] ?: id
        }
    }
    val harnesses = remember(hostStatesKey, agentOrder) {
        val hostsByAgent = hostStatesKey.flatMap { it.agents }.associateBy { it.id }
        agentOrder.associateWith { id -> hostsByAgent[id]?.harnessId ?: id.substringBefore('~') }
    }
    val seen = remember(appState.hosts, harnesses) {
        (prefs.getString("seenHarnesses", null)?.lines().orEmpty() + appState.hosts.flatMap { it.state.value.agents }.map { it.harnessId ?: it.id.substringBefore('~') } +
            harnesses.values).distinct()
    }
    LaunchedEffect(seen) { prefs.edit().putString("seenHarnesses", seen.joinToString("\n")).apply() }
    val data = remember(activeSnapshot, usageScope, selectedAgentFilter, harnesses, focus, seen) {
        activeSnapshot?.let { usageStatistics(it, usageScope, selectedAgentFilter, harnesses, seen, focus, zone) }
    }
    var chosenCurrency by remember { mutableStateOf<String?>(null) }
    val currencies = data?.currencies.orEmpty()
    val currency = chosenCurrency?.takeIf { it in currencies } ?: currencies.firstOrNull() ?: "USD"
    val windows = remember(planCards, nowMs, langVersion) { windowChoices(planCards, nowMs) }
    val export = usageExport(app, data.takeUnless { behind })
    val wideStats = androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp >= 720 && !largeUsageText
    fun selectAccount(id: String?) {
        if (pinnedAgent != null) return
        selectedAgentFilter = id
        if (id != null) recent = (listOf(id) + recent).distinct().take(3)
        focus = null
        window = null
    }
    val filters = buildList<Pair<String, () -> Unit>> {
        if (pinnedAgent == null) selectedAgentFilter?.let { id ->
            add((agentNameMap[id] ?: usageHarness(id)) to { selectAccount(null) })
        }
        focus?.let { id -> add((data?.series?.find { it.key == id }?.let(::seriesName) ?: id) to { focus = null }) }
        model?.let { add(rankName(UsageDetail.MODEL, it, agentNameMap) to { model = null }) }
        project?.let { add(rankName(UsageDetail.PROJECT, it, agentNameMap) to { project = null }) }
        window?.let { add(it.label to { window = null }) }
        if (selectedScope == UsageScope.KETTU) add(words("Yuyu Code only", "仅鱼鱼 Code") to { selectedScope = UsageScope.COMPUTER })
    }
    val usedDaysSet = remember(currentSnapshot, pinnedAgent) {
        currentSnapshot?.dayTotals(pinnedAgent)?.filter { it.total > 0L }?.map { it.day }?.toSet().orEmpty()
    }

    fun triggerManualSync() {
        val online = targetHosts.filter { it.isOnline }
        if (online.isEmpty() || syncing) return
        syncing = true
        scope.launch {
            try {
                coroutineScope {
                    online.map { h ->
                        async {
                            coordinator.syncNow(h.id) { runSuspendCatching { h.client.syncUsage() } }
                            h.state.value.agents.listedAgents().forEach { ag ->
                                if (pinnedAgent != null && ag.id != pinnedAgent) return@forEach
                                if (ag.limits.isNotEmpty() || ag.account?.kind == "account" ||
                                    (subscriptionPlansEnabled && (ag.subscription != null || ag.limitsError != null || ag.needsPlanLogin))
                                ) {
                                    runSuspendCatching { h.client.refreshLimits(ag.id) }
                                }
                            }
                            runSuspendCatching { h.refreshAll() }
                        }
                    }.awaitAll()
                }
                app.showToast(trU(isZh, "Usage synced", "已同步最新用量与限额"))
            } finally {
                syncing = false
            }
        }
    }

    val topBarOverlayPad = if (onBack == null) LocalTopBarOverlayPadding.current else 0.dp
    val reportTopBarScrolled = if (onBack == null) LocalTopBarScrollReporter.current else null
    val topBarRefresh = if (onBack == null) LocalUsageTopBarRefreshState.current else null
    val isPrimaryPhoneTab = onBack == null && topBarRefresh != null
    var quota by rememberSaveable(initialQuota, pinnedAgent, fromSubscription) {
        mutableStateOf(initialQuota ?: when {
            fromSubscription -> true
            pinnedAgent != null -> false
            else -> prefs.getBoolean("quota", false)
        })
    }
    LaunchedEffect(quota) { prefs.edit().putBoolean("quota", quota).apply() }
    val statsList = rememberLazyListState()
    val quotaList = rememberLazyListState()
    val listState = if (quota) quotaList else statsList
    val listScrolled by rememberLazyListScrolledState(listState)
    val pastTabs by remember(listState) { derivedStateOf { listState.firstVisibleItemIndex > 0 } }
    LaunchedEffect(listScrolled, reportTopBarScrolled) { reportTopBarScrolled?.invoke(listScrolled) }
    val balanceOnly = planCards.isEmpty() && targetHosts.isNotEmpty() && targetHosts.all { it.hasAuthoritativeAgents }
    val tabs = listOf(words("Usage statistics", "用量统计"),
        if (balanceOnly) words("Balance", "余额") else words("Plan quota", "套餐额度"))
    val tabIndex = if (quota) 1 else 0
    val lastRead = if (quota) planCards.mapNotNull { it.readAt }.maxOrNull()
        else pageState.cachedAt.values.maxOrNull() ?: statuses.mapNotNull { it.syncedAt }.maxOrNull()
    val subtitle = listOfNotNull(
        if (!quota && usageRange !in UsageRange.segments) formatDayRangeLabel(activeDayRange, isZh) else null,
        lastRead?.let {
            if (anyOnline && nowMs - it < 60_000) words("Just now", "刚刚") else readClock.lastRead(it, !anyOnline)
        },
    ).joinToString("") { " · $it" }
    val title: @Composable () -> Unit = {
        UsageTitle(app, onNavigate, if (pastTabs) tabs[tabIndex] else YuyuStrings.t("Usage"),
            targetHosts.singleOrNull()?.state?.value?.name?.takeIf { effectiveHostId != null }
                ?: words("All computers", "所有电脑"), hostIdFilter != null, subtitle) {
            scope.launch { listState.animateScrollToItem(0) }
        }
    }
    val actions: @Composable () -> Unit = {
        Box {
            UsageButtons(quota, balanceOnly, hidden, filters.isNotEmpty(), toggle,
                { filterMenu = true }, anyOnline && !syncing, syncing, ::triggerManualSync)
            UsageFilterMenu(filterMenu, { filterMenu = false }, data?.series?.find { it.key == focus }?.let(::seriesName),
                selectedAgentFilter?.let { agentNameMap[it] ?: usageHarness(it) }, selectedScope,
                window?.label, windows.isNotEmpty(), hidden, pinnedAgent != null, { choice ->
                    when (choice) {
                        "hide" -> toggle()
                        "source" -> showFilterSheet = true
                        else -> chooser = choice
                    }
                }, export)
        }
    }
    if (topBarRefresh != null) {
        val currentTitle by rememberUpdatedState(title)
        val currentActions by rememberUpdatedState(actions)
        DisposableEffect(topBarRefresh) {
            val showTitle: @Composable () -> Unit = { currentTitle() }
            topBarRefresh.title = showTitle
            topBarRefresh.actions = { currentActions() }
            onDispose {
                if (topBarRefresh.title === showTitle) {
                    topBarRefresh.actions = null
                    topBarRefresh.title = null
                }
            }
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().background(usageColors.page)
            .then(if (onBack != null) Modifier.topSafeInsetPadding() else Modifier.padding(top = topBarOverlayPad)),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (!isPrimaryPhoneTab) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)) {
                if (onBack != null) YuyuGlassIconButton(icon = YuyuIcon.Back,
                    contentDescription = YuyuStrings.t("Back"), onClick = onBack, hazeState = null)
                Box(Modifier.align(Alignment.Center).fillMaxWidth().padding(horizontal = 80.dp)) { title() }
                Box(Modifier.align(Alignment.CenterEnd)) { actions() }
            }
        }

        if (pinnedAgent != null && pinnedAccount == null) {
            Text(YuyuStrings.t("This account is no longer available. Select it again."),
                Modifier.padding(20.dp), color = colors.ink2)
        } else if (allHosts.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(
                        top = 24.dp,
                        start = 24.dp,
                        end = 24.dp,
                        bottom = if (isPrimaryPhoneTab) 112.dp else 24.dp,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(YuyuIcon.Usage, size = 32.dp, tint = colors.ink3)
                        Text(
                            text = trU(isZh, "No computers connected", "尚未连接电脑"),
                            style = YuyuType.navTitle,
                            color = colors.ink,
                        )
                        Text(
                            text = trU(
                                isZh,
                                "Pair a computer to inspect plan limits, daily spend, token breakdowns, and activity heatmaps.",
                                "配对连接电脑后，即可在此查看套餐限额、每日花费、Token 构成与全年活跃热力图。",
                            ),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        YuyuButton(
                            text = trU(isZh, "Add computer", "添加电脑"),
                            icon = YuyuIcon.Plus,
                            onClick = { onNavigate(AppRoute.AddComputer) },
                        )
                    }
                }
            }
        } else {
            val requestBarHeightDp by app.requests.state.collectSliceAsState { it.barHeightDp }
            val closedBottomSafe = rememberClosedBottomSafeClearanceDp(minBottomWhenNoNavBar = 10.dp)
            val bottomClearance = if (isPrimaryPhoneTab) {
                86.dp + closedBottomSafe + requestBarHeightDp.dp + 12.dp
            } else {
                28.dp + closedBottomSafe
            }
            LazyColumn(
                state = listState,
                modifier = Modifier.widthIn(max = 900.dp).fillMaxSize(),
                contentPadding = PaddingValues(
                    top = 6.dp,
                    bottom = bottomClearance,
                ),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                item(key = "usage_tabs") {
                    UsageSegments(tabs, tabIndex, Modifier.padding(horizontal = 16.dp).fillMaxWidth(),
                        tabs = true, badge = planCards.count { it.status.attention(LocalDate.now()) != null }) {
                        quota = it == 1
                    }
                }
                if (!quota) stickyHeader(key = "usage_range") {
                    UsageRangeBar(usageRange, { window = null; usageRange = it }, { showCustomRangeSheet = true })
                }
                item(key = "usage_host_status") {
                    UsageHostStatus(targetHosts, pageState, readClock, hidden)
                }
                if (quota) {
                // 1. Plan limits section (with Used / Left switch and last-read timestamp)
                if (planCards.isNotEmpty()) {
                    item(key = "plan_limits_section") {
                        val latestPlan = remember(planCards) {
                            planCards.maxByOrNull { it.readAt ?: Double.NEGATIVE_INFINITY }
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            PlanLimitsHeaderRow(
                                title = YuyuStrings.t("Plan limits"),
                                count = planCards.size,
                                subtitle = latestPlan?.lastRead(readClock),
                                displayMode = appState.planLimitDisplayMode,
                                onSelectDisplayMode = { app.setPlanLimitDisplayMode(it) },
                            )
                            PlanLimitsGrid(
                                app = app,
                                cards = planCards,
                                nowMs = nowMs,
                                displayMode = appState.planLimitDisplayMode,
                                isZh = isZh,
                                onOpenCard = { card ->
                                    onNavigate(AppRoute.PlanLimits(card.primaryHostId, card.cardKey))
                                },
                                onOpenResets = { card -> activeResetCard = card },
                            )
                        }
                    }
                }

                if (subscriptionPlansEnabled && planCards.isEmpty()) {
                    item(key = "plans_empty") {
                        val reading = loading || targetHosts.any { it.isOnline && !it.hasAuthoritativeAgents }
                        val message = when {
                            reading -> "Reading plan limits…"
                            targetHosts.any { !it.isOnline } -> "Plan limits unavailable while offline"
                            else -> "No plan limits yet"
                        }
                        Text(YuyuStrings.t(message), Modifier.padding(horizontal = 20.dp),
                            style = YuyuType.facts, color = colors.ink3)
                    }
                }

                } else {
                if (filters.isNotEmpty()) item("filters") { UsageFilterChips(filters) }
                val scanning = statuses.firstOrNull { it.scanning != null }?.scanning
                if (scanning != null || behind || loading) item(key = "usage_loading") {
                    Text(if (scanning != null) YuyuStrings.tf("Scanning %lld/%lld…", scanning.doneFiles, scanning.files)
                        else YuyuStrings.t("Loading…"), Modifier.padding(horizontal = 20.dp),
                        style = YuyuType.facts, color = colors.ink3)
                }

                // Error banner
                if (loadError != null && !behind) {
                    item(key = "usage_error") {
                        YuyuCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp),
                            backgroundColor = colors.dangerTint,
                            borderColor = colors.dangerBorder,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(YuyuIcon.AlertCircle, size = 16.dp, tint = colors.dangerStrong)
                                SelectionContainer(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (hidden) words("Could not read usage", "没读到用量") else loadError.orEmpty(),
                                        style = YuyuType.facts,
                                        color = colors.danger,
                                    )
                                }
                                Text(
                                    text = YuyuStrings.t("Try again"),
                                    style = YuyuType.buttonSmall,
                                    color = colors.control,
                                    modifier = Modifier.clickable { reloadNonce++ },
                                )
                            }
                        }
                    }
                }

                if (data != null && data.totals.total == 0L && !loading) {
                    item("usage_empty") {
                        UsageCaption(YuyuStrings.t(if (summary.first == null) "No usage yet" else "No usage in this range"),
                            Modifier.padding(horizontal = 20.dp))
                    }
                }
                if (data != null && data.totals.total > 0) {
                    val frame = figuresModifier.padding(horizontal = 16.dp, vertical = 2.dp)
                    item("usage_metrics") {
                        Box(frame) {
                            UsageTiles(data, measure, currency, selectedTrendIndex, focus) { selected ->
                                cacheMetric = selected == UsageMeasure.CACHE
                                if (!cacheMetric) metric = UsageMetric.valueOf(selected.name)
                            }
                        }
                    }
                    val trend: @Composable () -> Unit = {
                        if (pageState.loadingHours) UsageCaption(YuyuStrings.t("Loading…"))
                        else UsageTrend(data, measure, currency, focus, selectedTrendIndex,
                            { chosenCurrency = it }, { selectedTrendIndex = it }) { row ->
                            if (row.key == "other") chooser = "other"
                            else focus = row.key.takeUnless { it == focus }
                        }
                    }
                    val details: @Composable () -> Unit = {
                        UsageDetails(data, measure, currency, agentNameMap) { kind, id ->
                            when (kind) {
                                UsageDetail.MODEL -> model = id.takeUnless { it == model }
                                UsageDetail.PROJECT -> project = id.takeUnless { it == project }
                                UsageDetail.AGENT -> selectAccount(id.takeUnless { it == selectedAgentFilter })
                            }
                        }
                    }
                    if (wideStats) item("usage_wide") {
                        Row(frame.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                trend()
                                TokenComposition(data.totals)
                                UsageHours(data, measure, currency)
                            }
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                details()
                                if (!pageState.includesDisk) UsageActivity(data, measure, currency)
                            }
                        }
                    } else {
                        item("usage_trend") { Box(frame) { trend() } }
                        item("usage_mix") { Box(frame) { TokenComposition(data.totals) } }
                        item("usage_detail") { Box(frame) { details() } }
                        if (!pageState.includesDisk) item("usage_heat") { Box(frame) { UsageActivity(data, measure, currency) } }
                        item("usage_hours") { Box(frame) { UsageHours(data, measure, currency) } }
                    }
                    item("usage_note") {
                        val note = if (summary.pricesAsOf.isNotBlank())
                            YuyuStrings.tf("Costs are estimates at API prices of %@; on a subscription they are not what you pay.", summary.pricesAsOf)
                        else YuyuStrings.t("Cost is estimated at API prices.")
                        val missing = if (data.totals.unpricedTokens > 0)
                            words(" Unpriced models are excluded from costs.", "没有单价的模型不算进费用。") else ""
                        UsageCaption(note + missing + words(" Times are local to this phone.", "时间是这部手机的时区。"),
                            Modifier.padding(20.dp), 12)
                    }
                }
                }
            }
        }
    }

    chooser?.let { mode ->
        val account = mode == "account" || mode == "other"
        val choices = when (mode) {
            "window" -> windows.mapIndexed { i, w -> Triple(i.toString(), harnesses[w.agent] ?: w.agent,
                (agentNameMap[w.agent] ?: usageHarness(w.agent)) + " · " + w.label) }
            "agent" -> usageSeries(seen).map { Triple(it.key, it.agents.first(), seriesName(it)) }
            else -> agentOrder.filter { mode != "other" || harnesses[it] in
                data?.series?.find { it.key == "other" }?.agents.orEmpty() }.map {
                Triple(it, harnesses[it] ?: it, agentNameMap[it] ?: usageHarness(it))
            }
        }
        UsageChooser(when (mode) {
            "window" -> words("Quota window", "额度窗口")
            "agent" -> YuyuStrings.t("Agent")
            else -> words("Account", "账号")
        }, choices, recent, account, if (account) words("All accounts", "所有账号") else YuyuStrings.t("All"),
            { chooser = null }) { id ->
            chooser = null
            when (mode) {
                "window" -> {
                    val selected = id?.toIntOrNull()?.let(windows::getOrNull)
                    if (selected != null) {
                        selectAccount(selected.agent)
                        usageRange = UsageRange.Custom(selected.span.from, minOf(nowMs, selected.span.to - 1))
                    }
                    window = selected
                }
                "agent" -> { selectAccount(null); focus = id }
                else -> selectAccount(id)
            }
        }
    }

    // Time range sheet (Yesterday, This week, Last week, This month, Last month, This year + custom calendar)
    if (showCustomRangeSheet) {
        CustomDateRangeSheet(
            cal = cal,
            todayMs = todayMs,
            currentRange = currentSnapshot?.range ?: cal.range(usageRange, todayMs, null),
            activeUsageRange = usageRange,
            firstUsageMs = currentSnapshot?.summary?.first,
            usedDays = usedDaysSet,
            isZh = isZh,
            onApply = { chosen ->
                window = null
                usageRange = chosen
                showCustomRangeSheet = false
            },
            onDismiss = { showCustomRangeSheet = false },
        )
    }

    // 筛选弹窗（主机 / Agent / 统计口径 / 指标）
    if (showFilterSheet) {
        UsageFilterSheet(
            hosts = allHosts,
            hostLocked = hostIdFilter != null,
            selectedHostId = effectiveHostId,
            onSelectHost = { id ->
                if (hostIdFilter == null) app.setHostFilter(id)
            },
            agents = if (pinnedAgent == null && agentOrder.size <= 16) agentOrder else emptyList(),
            agentNameMap = agentNameMap,
            selectedAgentId = selectedAgentFilter,
            onSelectAgent = ::selectAccount,
            scope = selectedScope,
            onSelectScope = { selectedScope = it },
            metric = metric,
            onSelectMetric = { metric = it; cacheMetric = false },
            isZh = isZh,
            onDismiss = { showFilterSheet = false },
        )
    }

    // Reset Credits 详情与消耗弹窗
    val resetCard = activeResetCard
    if (resetCard != null && resetCard.resets != null) {
        val resetHost = resetCard.resetSource?.let { app.hostById(it.hostId) }
        if (resetHost != null) {
            ResetCreditsSheet(
                card = resetCard,
                host = resetHost,
                isZh = isZh,
                onSpent = {
                    scope.launch { resetHost.refreshAll() }
                    app.showToast(trU(isZh, "Rate limit reset applied", "已成功消耗 1 次重置额度"))
                    activeResetCard = null
                },
                onDismiss = { activeResetCard = null },
            )
        }
    }
}

// ============================================================================
// Usage Greeting, 6-Segment Range Row & Plan Limits
// ============================================================================

@Composable
private fun UsageHostStatus(hosts: List<HostModel>, pageState: UsagePageUiState, readClock: UsageReadClock, hidden: Boolean) {
    val colors = Palette.colors
    Column(Modifier.padding(horizontal = 20.dp)) {
        hosts.forEach { host ->
            val pending = host.id in pageState.readingHosts
            val error = pageState.hostErrors[host.id]?.let { if (hidden) words("Could not read usage", "没读到用量") else it }
            if (host.isOnline && !pending && error == null) return@forEach
            val hState by host.state.collectAsState()
            val read = pageState.cachedAt[host.id]?.let { readClock.lastRead(it, offline = !host.isOnline) }
            val note = when {
                host.isOnline -> listOfNotNull(error ?: YuyuStrings.t("Loading…"), read).joinToString(" · ")
                read != null -> read
                else -> YuyuStrings.t("is offline · its usage shows once it is back")
            }
            UsageRow(
                largeItemsPerRow = 2,
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                HostSystemIcon(system = hState.platform, size = 13.dp, tint = colors.ink3)
                Text(
                    text = hState.name,
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                    maxLines = usageLineLimit,
                )
                Text(
                    text = note,
                    style = YuyuType.facts.tabular,
                    color = colors.ink3,
                    maxLines = usageLineLimit,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun PlanLimitsHeaderRow(
    title: String,
    count: Int?,
    subtitle: String?,
    displayMode: PlanLimitDisplayMode,
    onSelectDisplayMode: (PlanLimitDisplayMode) -> Unit,
) {
    val colors = Palette.colors
    UsageRow(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = if (subscriptionPlansEnabled) 20.dp else 16.dp, end = 16.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(1.dp),
        ) {
            Text(
                text = if (count != null) "$title  $count" else title,
                style = if (subscriptionPlansEnabled) YuyuType.button.tabular else YuyuType.section.tabular,
                color = colors.ink2,
                maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else usageLineLimit,
                overflow = TextOverflow.Ellipsis,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = if (subscriptionPlansEnabled) YuyuType.facts.tabular.copy(fontSize = 12.sp) else YuyuType.tag.tabular,
                    color = colors.ink3,
                    maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else usageLineLimit,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        PlanLimitDisplaySwitch(
            mode = displayMode,
            onSelect = onSelectDisplayMode,
        )
    }
}

/**
 * Full-width 6-segment range bar (`Today · 7d · 30d · 90d · 1y · All`) with balanced slot weights
 * so neither English nor Chinese labels wrap or crowd, paired with Calendar and Filter buttons.
 */
internal fun usageRangeShortLabel(range: UsageRange): String = when (range) {
    UsageRange.Days(1) -> YuyuStrings.t("Today")
    UsageRange.Days(365) -> YuyuStrings.t("1y")
    is UsageRange.Days -> YuyuStrings.tf("%lldd", range.count)
    UsageRange.All -> YuyuStrings.t("All")
    is UsageRange.Custom -> YuyuStrings.t("Custom")
}

private fun formatUsageMetricName(metric: UsageMetric, scope: UsageScope): String = when (metric.kind(scope)) {
    UsageMetric.Kind.TOKENS -> YuyuStrings.t("Tokens")
    UsageMetric.Kind.REQUESTS -> YuyuStrings.t("Requests")
    UsageMetric.Kind.TURNS -> YuyuStrings.t("Turns")
    UsageMetric.Kind.COST -> YuyuStrings.t("Cost")
}

/** Compact Used / Left segmented toggle synced globally via AppModel. */
@Composable
private fun PlanLimitDisplaySwitch(
    mode: PlanLimitDisplayMode,
    onSelect: (PlanLimitDisplayMode) -> Unit,
    modifier: Modifier = Modifier,
) {
    YuyuSegmentedControl(
        options = listOf(
            PlanLimitDisplayMode.USED to YuyuStrings.t("Plan limit display: Used"),
            PlanLimitDisplayMode.LEFT to YuyuStrings.t("Plan limit display: Left"),
        ),
        selected = mode,
        onSelect = onSelect,
        modifier = if (largeUsageText) modifier.fillMaxWidth() else modifier.width(124.dp),
    )
}

@Composable
private fun PlanLimitsGrid(
    app: AppModel,
    cards: List<PlanCardItem>,
    nowMs: Double,
    displayMode: PlanLimitDisplayMode,
    isZh: Boolean,
    onOpenCard: (PlanCardItem) -> Unit,
    onOpenResets: (PlanCardItem) -> Unit,
) {
    if (subscriptionPlansEnabled) {
        SubscriptionRows(app, cards, nowMs, displayMode, onOpenCard, onOpenResets)
        return
    }
    // 将卡片分为通栏卡（含多分组或全网格仅 1 张）与 2 列网格卡
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        val fullWidth = mutableListOf<PlanCardItem>()
        val pairable = mutableListOf<PlanCardItem>()
        cards.forEach { c ->
            val groups = c.limits.cardGroups(nowMs)
            if (largeUsageText || shouldPlanCardSpanFullWidth(groups, cards.size)) {
                fullWidth.add(c)
            } else {
                pairable.add(c)
            }
        }

        // 先绘制通栏卡片
        fullWidth.forEach { card ->
            PlanLimitCardView(
                card = card,
                nowMs = nowMs,
                displayMode = displayMode,
                isWide = true,
                isZh = isZh,
                onClick = { onOpenCard(card) },
                onClickResets = { onOpenResets(card) },
                modifier = Modifier.fillMaxWidth(),
            )
        }

        // 再按 2 列网格绘制其余卡片
        pairable.chunked(2).forEach { rowItems ->
            if (rowItems.size == 1) {
                PlanLimitCardView(
                    card = rowItems.first(),
                    nowMs = nowMs,
                    displayMode = displayMode,
                    isWide = true,
                    isZh = isZh,
                    onClick = { onOpenCard(rowItems.first()) },
                    onClickResets = { onOpenResets(rowItems.first()) },
                    modifier = Modifier.fillMaxWidth(),
                )
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    rowItems.forEach { item ->
                        PlanLimitCardView(
                            card = item,
                            nowMs = nowMs,
                            displayMode = displayMode,
                            isWide = false,
                            isZh = isZh,
                            onClick = { onOpenCard(item) },
                            onClickResets = { onOpenResets(item) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PlanLimitCardView(
    card: PlanCardItem,
    nowMs: Double,
    displayMode: PlanLimitDisplayMode,
    isWide: Boolean,
    isZh: Boolean,
    onClick: () -> Unit,
    onClickResets: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val groups = remember(card.limits, nowMs) { card.limits.cardGroups(nowMs) }
    val bodyLayout = remember(groups, isWide, isZh) {
        buildPlanLimitCardBodyLayout(groups = groups, isWide = isWide, isZh = isZh)
    }
    val hasReached = remember(groups) { groups.any { g -> g.windows.any { it.reached } } }

    YuyuCard(
        modifier = modifier.clickable(onClick = onClick),
        borderColor = if (hasReached) colors.dangerBorder else Color.Unspecified,
        padding = PaddingValues(12.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            // Card header: AgentMark + account title + plan tier badge
            UsageRow(
                largeItemsPerRow = 2,
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                AgentMark(agentId = card.agentId, size = 20.dp)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = card.title,
                        style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = usageLineLimit,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (isWide && !card.subtitle.isNullOrBlank()) {
                        Text(
                            text = card.subtitle,
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = usageLineLimit,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (!card.planTier.isNullOrBlank()) {
                    YuyuTag(
                        text = card.planTier,
                        color = colors.ink2,
                        background = colors.subtle,
                        borderColor = colors.line,
                    )
                }
            }

            // Middle section: limit rings and window rows
            when (bodyLayout) {
                PlanLimitCardBodyLayout.Empty -> Unit
                is PlanLimitCardBodyLayout.ModelGroups -> {
                    if (bodyLayout.twoColumnRows && !largeUsageText) {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            bodyLayout.sections.chunked(2).forEachIndexed { rowIdx, rowSections ->
                                if (rowIdx > 0) {
                                    HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(IntrinsicSize.Min),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.Top,
                                ) {
                                    PlanCardModelGroupCell(
                                        section = rowSections[0],
                                        nowMs = nowMs,
                                        displayMode = displayMode,
                                        isZh = isZh,
                                        ringSize = 38.dp,
                                        ringStroke = 3.8.dp,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (rowSections.size > 1) {
                                        Box(
                                            modifier = Modifier
                                                .width(0.5.dp)
                                                .fillMaxHeight()
                                                .background(colors.line),
                                        )
                                        PlanCardModelGroupCell(
                                            section = rowSections[1],
                                            nowMs = nowMs,
                                            displayMode = displayMode,
                                            isZh = isZh,
                                            ringSize = 38.dp,
                                            ringStroke = 3.8.dp,
                                            modifier = Modifier.weight(1f),
                                        )
                                    } else {
                                        Spacer(modifier = Modifier.weight(1f))
                                    }
                                }
                            }
                        }
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            bodyLayout.sections.forEachIndexed { idx, section ->
                                if (idx > 0) {
                                    HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                                }
                                PlanCardModelGroupCell(
                                    section = section,
                                    nowMs = nowMs,
                                    displayMode = displayMode,
                                    isZh = isZh,
                                    ringSize = if (isWide) 42.dp else 34.dp,
                                    ringStroke = if (isWide) 4.2.dp else 3.4.dp,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        }
                    }
                }
                is PlanLimitCardBodyLayout.BasePoolWithExtras -> {
                    // Wide card with a plan-wide base pool on the left and per-model slices on the right
                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            modifier = Modifier.weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            ConcentricLimitRings(
                                ratios = bodyLayout.primaryRatios,
                                size = 44.dp,
                                strokeWidth = 4.5.dp,
                                showRemaining = displayMode.showsRemaining,
                            )
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                bodyLayout.primaryGroup.windows.forEach { w ->
                                    CompactWindowLine(w, nowMs, displayMode, isZh)
                                }
                            }
                        }
                        if (largeUsageText) {
                            HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                        } else Box(
                            modifier = Modifier
                                .width(0.5.dp)
                                .height(46.dp)
                                .background(colors.line),
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            bodyLayout.extraGroups.forEach { grp ->
                                grp.windows.take(2).forEach { w ->
                                    CompactWindowLine(w, nowMs, displayMode, isZh, prefix = grp.scope)
                                }
                            }
                        }
                    }
                }
                is PlanLimitCardBodyLayout.SinglePool -> {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        ConcentricLimitRings(
                            ratios = bodyLayout.primaryRatios,
                            size = if (isWide) 46.dp else 38.dp,
                            strokeWidth = if (isWide) 4.5.dp else 3.8.dp,
                            showRemaining = displayMode.showsRemaining,
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            bodyLayout.visibleWindows.forEach { w ->
                                CompactWindowLine(w, nowMs, displayMode, isZh)
                            }
                        }
                    }
                }
            }

            // 余额展示（若有）
            val balanceLocale = YuyuStrings.activeLocale()
            val hasExpiringBalances = card.balances.any { it.expiryNote(nowMs = nowMs, locale = balanceLocale) != null }
            if (hasExpiringBalances) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    card.balances.forEach { bal ->
                        val expiry = bal.expiryNote(nowMs = nowMs, locale = balanceLocale)
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            verticalArrangement = Arrangement.spacedBy(1.dp),
                        ) {
                            UsageRow(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = bal.localizedLabel(balanceLocale).ifBlank {
                                        localizedBalanceLabel("Balance", balanceLocale)
                                    },
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    maxLines = usageLineLimit,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = bal.formattedAmount(balanceLocale),
                                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold).tabular,
                                    color = colors.ink,
                                )
                            }
                            if (expiry != null) {
                                Text(
                                    text = expiry,
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    maxLines = usageLineLimit,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            } else {
                card.balanceTotal?.let { bal ->
                    val singleLabel = bal.wallets.singleOrNull()
                        ?.localizedLabel(balanceLocale)
                        ?.takeIf { it.isNotBlank() }
                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = singleLabel ?: localizedBalanceLabel("Balance", balanceLocale),
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = usageLineLimit,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = formatPlanBalance(bal.amount, bal.currency, balanceLocale),
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold).tabular,
                            color = colors.ink,
                        )
                    }
                }
            }

            // Reset Credits 徽章（Codex 等支持速率重置额度的账号）
            val resets = card.resets
            if (resets != null && (resets.count > 0 || resets.error != null)) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.primaryBg)
                        .clickable(onClick = onClickResets)
                        .padding(horizontal = 8.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        YuyuIconView(YuyuIcon.Refresh, size = 12.dp, tint = colors.primaryInk)
                        Text(
                            text = if (resets.count > 0) {
                                trU(
                                    isZh,
                                    CountForms.english("%lld reset {credit|credits}", resets.count),
                                    "${resets.count} 次重置额度",
                                )
                            } else {
                                trU(isZh, "Reset credits", "重置额度")
                            },
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold).tabular,
                            color = colors.primaryInk,
                        )
                    }
                    YuyuIconView(YuyuIcon.ChevronRight, size = 12.dp, tint = colors.primaryInk)
                }
            }
        }
    }
}

internal data class PlanCardGroupSection(
    val heading: String,
    val windows: List<CardWindow>,
    val ratios: List<Float>,
)

internal sealed interface PlanLimitCardBodyLayout {
    data object Empty : PlanLimitCardBodyLayout

    /** Symmetrical per-model-group layout (e.g. Antigravity Gemini and Claude and GPT pools). */
    data class ModelGroups(
        val sections: List<PlanCardGroupSection>,
        val twoColumnRows: Boolean,
    ) : PlanLimitCardBodyLayout

    /** Plan-wide base pool on the left with per-model slices on the right (e.g. Claude Code). */
    data class BasePoolWithExtras(
        val primaryGroup: CardGroup,
        val primaryRatios: List<Float>,
        val extraGroups: List<CardGroup>,
    ) : PlanLimitCardBodyLayout

    /** Single plan-wide pool (e.g. Codex or OpenCode) in wide or narrow card layout. */
    data class SinglePool(
        val primaryGroup: CardGroup,
        val primaryRatios: List<Float>,
        val visibleWindows: List<CardWindow>,
    ) : PlanLimitCardBodyLayout
}

/**
 * Returns true when a plan card should span the full row width rather than pair in a 2-column
 * grid (single card, multiple scope groups, or any multi-window model group).
 */
internal fun shouldPlanCardSpanFullWidth(
    groups: List<CardGroup>,
    totalCardCount: Int,
): Boolean = totalCardCount == 1 || groups.size > 1 || groups.hasMultiWindowModelGroups()

/**
 * Builds the layout model for [PlanLimitCardView] so multi-group model pools (such as Google
 * Antigravity) render every model group in upstream order with its own heading, rings, and
 * period lines (longest-first) in both wide and narrow layouts, while single base-pool accounts
 * keep their existing primary-pool layout unchanged.
 */
internal fun buildPlanLimitCardBodyLayout(
    groups: List<CardGroup>,
    isWide: Boolean,
    isZh: Boolean,
): PlanLimitCardBodyLayout {
    if (groups.isEmpty()) return PlanLimitCardBodyLayout.Empty
    if (groups.usesModelGroupPresentation()) {
        val hasBasePool = groups.hasTimedBasePool()
        val sections = groups.map { group ->
            val heading = group.scope ?: if (hasBasePool) {
                trU(isZh, "All models", "所有模型")
            } else {
                trU(isZh, "Other", "其他")
            }
            PlanCardGroupSection(
                heading = heading,
                windows = group.windows,
                ratios = group.windows.map { it.percent / 100f },
            )
        }
        return PlanLimitCardBodyLayout.ModelGroups(
            sections = sections,
            twoColumnRows = isWide && sections.size > 1,
        )
    }

    val primaryGroup = groups.first()
    val extraGroups = groups.drop(1)
    val primaryRatios = primaryGroup.windows.map { it.percent / 100f }
    return if (isWide && extraGroups.isNotEmpty()) {
        PlanLimitCardBodyLayout.BasePoolWithExtras(
            primaryGroup = primaryGroup,
            primaryRatios = primaryRatios,
            extraGroups = extraGroups.take(2),
        )
    } else {
        PlanLimitCardBodyLayout.SinglePool(
            primaryGroup = primaryGroup,
            primaryRatios = primaryRatios,
            visibleWindows = primaryGroup.windows.take(2),
        )
    }
}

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
private fun PlanCardModelGroupCell(
    section: PlanCardGroupSection,
    nowMs: Double,
    displayMode: PlanLimitDisplayMode,
    isZh: Boolean,
    ringSize: Dp,
    ringStroke: Dp,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Text(
            text = section.heading,
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = colors.ink2,
            maxLines = usageLineLimit,
            overflow = TextOverflow.Ellipsis,
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ConcentricLimitRings(
                ratios = section.ratios,
                size = ringSize,
                strokeWidth = ringStroke,
                showRemaining = displayMode.showsRemaining,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                section.windows.forEach { w ->
                    CompactWindowLine(w, nowMs, displayMode, isZh)
                }
            }
        }
    }
}

@Composable
private fun CompactWindowLine(
    window: CardWindow,
    nowMs: Double,
    displayMode: PlanLimitDisplayMode,
    isZh: Boolean,
    prefix: String? = null,
) {
    val colors = Palette.colors
    val pctColor = when (window.level) {
        PlanLimitLevel.BAD -> colors.planBadText
        PlanLimitLevel.WARN -> colors.planWarnText
        PlanLimitLevel.OK -> colors.ink
    }
    val shortTitle = prefix ?: shortWindowLabel(window.limit, isZh)
    val resetText = window.limit.resetsAt?.let { formatResetShort(it, nowMs, isZh) }

    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        UsageRow(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = shortTitle,
                style = YuyuType.tag,
                color = colors.ink3,
                maxLines = usageLineLimit,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = window.formattedPercent(displayMode),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold).tabular,
                color = pctColor,
            )
        }
        if (!resetText.isNullOrBlank()) {
            Text(
                text = resetText,
                style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                color = colors.faint,
                maxLines = usageLineLimit,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

// ============================================================================
// 2. PlanLimits 套餐限额详情页（窗口明细 + 进度条 + 精确重置时间 + 余额 + Reset Credits + 刷新）
// ============================================================================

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

    // 实时监听所有主机状态，以便跨主机账号归并与刷新即时生效
    val allHosts = appState.hosts.ifEmpty { listOf(host) }
    val hostSnapshots = allHosts.map { it.state.collectAsState().value }
    val prefs = remember(app) { app.context.getSharedPreferences("usage", 0) }
    val hidden = prefs.getBoolean("usageHideAccountNames", false)
    val aliases = usageAliases(prefs, allHosts, emptyList())
    val cards = remember(allHosts, hostSnapshots, hidden, aliases) {
        buildPlanCards(allHosts).let { if (hidden) it.map(aliases::mask) else it }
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
                // 1. 账号总览头部卡片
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

                // 2. 完整限额窗口列表（按全套餐 / 单模型分组）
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
                    Text(
                        text = if (appState.planLimitDisplayMode == PlanLimitDisplayMode.LEFT) {
                            YuyuStrings.t("At 0% left, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.")
                        } else {
                            YuyuStrings.t("At 100%, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.")
                        },
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 20.dp),
                    )
                }

                // 3. 余额明细（若有）
                if (card.balances.isNotEmpty()) {
                    YuyuSectionHeader(title = trU(isZh, "Balances", "可用余额"))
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
                                        style = YuyuType.navTitle.tabular,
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
                                        style = YuyuType.buttonSmall.tabular,
                                        color = colors.ink,
                                    )
                                }
                            }
                        }
                    }
                }

                // 4. Reset Credits 详情区
                val resets = card.resets
                if (resets != null) {
                    YuyuSectionHeader(title = trU(isZh, "Reset credits", "速率重置额度"))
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
                                    text = trU(
                                        isZh,
                                        CountForms.english("%lld {credit|credits} available", resets.count),
                                        "当前持有 ${resets.count} 次重置额度",
                                    ),
                                    style = YuyuType.rowTitle.tabular,
                                    color = colors.ink,
                                )
                                YuyuButton(
                                    text = trU(isZh, "Use one…", "使用 1 次…"),
                                    style = YuyuButtonStyle.Primary,
                                    compact = true,
                                    enabled = card.canSpendReset,
                                    onClick = { showResetSheet = true },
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

                // 5. 多主机分布（Used on）：非 OpenCode 供应商卡支持点击直达对应主机的智能体详情页
                if (card.hosts.isNotEmpty()) {
                    YuyuSectionHeader(title = trU(isZh, "Used on", "用在"))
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
                style = YuyuType.mono.copy(fontWeight = FontWeight.SemiBold).tabular,
                color = pctTextColor,
            )
        }

        // 水平进度条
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

        // 精确重置时间与倒计时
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

// ============================================================================
// 三个底部弹窗：自定义日期区间、筛选 Sheet、Reset Credits 消耗确认 Sheet
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun CustomDateRangeSheet(
    cal: UsageCalendar,
    todayMs: Double,
    currentRange: DayRange,
    activeUsageRange: UsageRange,
    firstUsageMs: Double?,
    usedDays: Set<Double>,
    isZh: Boolean,
    onApply: (UsageRange) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val zone = remember { ZoneId.systemDefault() }
    val todayDate = remember(todayMs) { Instant.ofEpochMilli(todayMs.toLong()).atZone(zone).toLocalDate() }
    val firstDate = remember(firstUsageMs, todayDate) {
        firstUsageMs?.takeIf { it.isFinite() && it > 0.0 }?.let {
            Instant.ofEpochMilli(cal.day(it).toLong()).atZone(zone).toLocalDate()
        }
    }
    val initStart = remember(currentRange) { Instant.ofEpochMilli(currentRange.from.toLong()).atZone(zone).toLocalDate() }
    val initEnd = remember(currentRange) {
        val inclusive = cal.addDays(-1, currentRange.to)
        Instant.ofEpochMilli(inclusive.toLong()).atZone(zone).toLocalDate().coerceAtMost(todayDate)
    }

    var startDate by remember { mutableStateOf(initStart) }
    var endDate by remember { mutableStateOf<LocalDate?>(initEnd) }
    var pickingEnd by remember { mutableStateOf(false) }
    var displayMonth by remember { mutableStateOf(YearMonth.from(initEnd)) }
    val presets = remember(todayMs) { cal.presets(todayMs) }

    fun toStartOfDayMs(date: LocalDate): Double =
        date.atStartOfDay(zone).toInstant().toEpochMilli().toDouble()

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = YuyuStrings.t("Time range"),
                style = YuyuType.navTitle,
                color = colors.ink,
            )

            // Calendar period presets (Yesterday, This week, Last week, This month, Last month, This year)
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                presets.forEach { preset ->
                    val label = when (preset.period) {
                        UsagePreset.Period.YESTERDAY -> YuyuStrings.t("Yesterday")
                        UsagePreset.Period.THIS_WEEK -> YuyuStrings.t("This week")
                        UsagePreset.Period.LAST_WEEK -> YuyuStrings.t("Last week")
                        UsagePreset.Period.THIS_MONTH -> YuyuStrings.t("This month")
                        UsagePreset.Period.LAST_MONTH -> YuyuStrings.t("Last month")
                        UsagePreset.Period.THIS_YEAR -> YuyuStrings.t("This year")
                    }
                    val target = UsageRange.Custom(preset.from, preset.to)
                    SmallOptionPill(
                        label = label,
                        selected = activeUsageRange == target,
                        onClick = { onApply(target) },
                    )
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            val effectiveEnd = endDate ?: startDate
            val daySpan = java.time.temporal.ChronoUnit.DAYS.between(startDate, effectiveEnd).toInt() + 1
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.t("Custom"),
                    style = YuyuType.section,
                    color = colors.ink3,
                )
                Text(
                    text = YuyuStrings.tf("%lld days", daySpan),
                    style = YuyuType.facts.tabular,
                    color = colors.ink3,
                )
            }

            // Interactive Start / End readout fields
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                DateReadoutBox(
                    label = YuyuStrings.t("Start"),
                    value = startDate.format(DateTimeFormatter.ISO_LOCAL_DATE),
                    highlighted = !pickingEnd,
                    modifier = Modifier
                        .weight(1f)
                        .clickable {
                            pickingEnd = false
                            displayMonth = YearMonth.from(startDate)
                        },
                )
                DateReadoutBox(
                    label = YuyuStrings.t("End"),
                    value = effectiveEnd.format(DateTimeFormatter.ISO_LOCAL_DATE),
                    highlighted = pickingEnd,
                    modifier = Modifier
                        .weight(1f)
                        .clickable {
                            pickingEnd = true
                            displayMonth = YearMonth.from(effectiveEnd)
                        },
                )
            }

            // Month navigation header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    CalendarNavBtn("«") { displayMonth = displayMonth.minusYears(1) }
                    CalendarNavBtn("‹") { displayMonth = displayMonth.minusMonths(1) }
                }
                val monthFmt = DateTimeFormatter.ofPattern(
                    if (isZh) "yyyy年 M月" else "MMMM yyyy",
                    if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH,
                )
                Text(
                    text = displayMonth.atDay(1).format(monthFmt),
                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold).tabular,
                    color = colors.ink,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    val canNextMonth = displayMonth < YearMonth.from(todayDate)
                    CalendarNavBtn("›", enabled = canNextMonth) { displayMonth = displayMonth.plusMonths(1) }
                    CalendarNavBtn("»", enabled = displayMonth.plusYears(1) <= YearMonth.from(todayDate)) {
                        displayMonth = minOf(displayMonth.plusYears(1), YearMonth.from(todayDate))
                    }
                }
            }

            // Weekday header row
            val headers = if (isZh) {
                listOf("一", "二", "三", "四", "五", "六", "日")
            } else {
                listOf("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")
            }
            Row(modifier = Modifier.fillMaxWidth()) {
                headers.forEach { h ->
                    Text(
                        text = h,
                        style = YuyuType.tag,
                        color = colors.ink3,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            // Month day grid with usage dots
            val firstOfMonth = displayMonth.atDay(1)
            val leadingBlank = (firstOfMonth.dayOfWeek.value - DayOfWeek.MONDAY.value + 7) % 7
            val daysInMonth = displayMonth.lengthOfMonth()
            val totalCells = leadingBlank + daysInMonth
            val rowsCount = ceil(totalCells / 7.0).toInt()

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (r in 0 until rowsCount) {
                    Row(modifier = Modifier.fillMaxWidth()) {
                        for (c in 0 until 7) {
                            val cellIdx = r * 7 + c
                            val dayNum = cellIdx - leadingBlank + 1
                            if (dayNum !in 1..daysInMonth) {
                                Spacer(Modifier.weight(1f).height(38.dp))
                            } else {
                                val d = displayMonth.atDay(dayNum)
                                val disabled = d.isAfter(todayDate) || (firstDate != null && d.isBefore(firstDate.withDayOfMonth(1)))
                                val isStart = d == startDate
                                val isEnd = d == effectiveEnd
                                val inBetween = !d.isBefore(startDate) && !d.isAfter(effectiveEnd)
                                val hasUsage = toStartOfDayMs(d) in usedDays

                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(38.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(
                                            when {
                                                isStart || isEnd -> colors.control
                                                inBetween -> colors.primaryBg
                                                else -> Color.Transparent
                                            },
                                        )
                                        .clickable(enabled = !disabled) {
                                            if (pickingEnd) {
                                                if (d.isBefore(startDate)) {
                                                    endDate = startDate
                                                    startDate = d
                                                } else {
                                                    endDate = d
                                                }
                                                pickingEnd = false
                                            } else {
                                                startDate = d
                                                endDate = null
                                                pickingEnd = true
                                            }
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = dayNum.toString(),
                                        style = YuyuType.facts.copy(
                                            fontWeight = if (isStart || isEnd || d == todayDate) FontWeight.SemiBold else FontWeight.Normal,
                                        ).tabular,
                                        color = when {
                                            disabled -> colors.disabled
                                            isStart || isEnd -> colors.onFill
                                            inBetween -> colors.primaryInk
                                            d == todayDate -> colors.control
                                            else -> colors.ink
                                        },
                                    )
                                    if (hasUsage) {
                                        Box(
                                            modifier = Modifier
                                                .align(Alignment.BottomCenter)
                                                .padding(bottom = 4.dp)
                                                .size(4.dp)
                                                .clip(CircleShape)
                                                .background(
                                                    when {
                                                        isStart || isEnd -> colors.onFill.copy(alpha = 0.8f)
                                                        inBetween -> colors.primaryInk
                                                        else -> colors.faint
                                                    },
                                                ),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            Text(
                text = YuyuStrings.t("Days with a dot have usage. The first tap picks the start, the second the end."),
                style = YuyuType.tag,
                color = colors.ink3,
            )

            // Apply button
            val appliedRange = DayRange(from = toStartOfDayMs(startDate), to = cal.addDays(1, toStartOfDayMs(effectiveEnd)))
            YuyuButton(
                text = YuyuStrings.tf("Show %@", formatDayRangeLabel(appliedRange, isZh)),
                style = YuyuButtonStyle.Primary,
                onClick = {
                    onApply(UsageRange.Custom(toStartOfDayMs(startDate), toStartOfDayMs(effectiveEnd)))
                },
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(6.dp))
        }
    }
}

@Composable
private fun DateReadoutBox(
    label: String,
    value: String,
    highlighted: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(if (highlighted) colors.primaryBg else colors.subtle)
            .border(
                0.5.dp,
                if (highlighted) colors.control.copy(alpha = 0.4f) else colors.line,
                RoundedCornerShape(10.dp),
            )
            .padding(horizontal = 10.dp, vertical = 8.dp),
    ) {
        Text(text = label, style = YuyuType.tag, color = colors.ink3)
        Text(text = value, style = YuyuType.mono.copy(fontSize = 13.sp).tabular, color = colors.ink)
    }
}

@Composable
private fun CalendarNavBtn(
    symbol: String,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Surface(
        modifier = Modifier
            .size(30.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable(enabled = enabled, onClick = onClick),
        shape = RoundedCornerShape(8.dp),
        color = colors.subtle,
        border = BorderStroke(0.5.dp, colors.line),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Text(
                text = symbol,
                style = YuyuType.button,
                color = if (enabled) colors.ink else colors.disabled,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun UsageFilterSheet(
    hosts: List<HostModel>,
    hostLocked: Boolean,
    selectedHostId: String?,
    onSelectHost: (String?) -> Unit,
    agents: List<String>,
    agentNameMap: Map<String, String>,
    selectedAgentId: String?,
    onSelectAgent: (String?) -> Unit,
    scope: UsageScope,
    onSelectScope: (UsageScope) -> Unit,
    metric: UsageMetric,
    onSelectMetric: (UsageMetric) -> Unit,
    isZh: Boolean,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = trU(isZh, "Filters", "筛选条件"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                Text(
                    text = trU(isZh, "Reset", "重置"),
                    style = YuyuType.buttonSmall,
                    color = colors.control,
                    modifier = Modifier.clickable {
                        if (!hostLocked) onSelectHost(null)
                        onSelectAgent(null)
                        onSelectScope(UsageScope.COMPUTER)
                        onSelectMetric(UsageMetric.TOKENS)
                    },
                )
            }

            // 1. 电脑筛选
            if (!hostLocked && hosts.size > 1) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(text = trU(isZh, "Computer", "电脑范围"), style = YuyuType.section, color = colors.ink3)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SmallOptionPill(
                            label = trU(isZh, "All computers", "全部电脑"),
                            selected = selectedHostId == null,
                            onClick = { onSelectHost(null) },
                        )
                        hosts.forEach { h ->
                            val st by h.state.collectAsState()
                            SmallOptionPill(
                                label = st.name,
                                selected = selectedHostId == h.id,
                                onClick = { onSelectHost(h.id) },
                            )
                        }
                    }
                }
            }

            // 2. Agent 筛选
            if (agents.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(text = YuyuStrings.t("Agent"), style = YuyuType.section, color = colors.ink3)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SmallOptionPill(
                            label = trU(isZh, "All agents", "全部智能体"),
                            selected = selectedAgentId == null,
                            onClick = { onSelectAgent(null) },
                        )
                        agents.forEach { aid ->
                            SmallOptionPill(
                                label = agentNameMap[aid] ?: aid,
                                selected = selectedAgentId == aid,
                                leading = { AgentMark(aid, size = 14.dp) },
                                onClick = { onSelectAgent(aid) },
                            )
                        }
                    }
                }
            }

            // 3. 统计口径
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(text = trU(isZh, "Data source", "统计来源"), style = YuyuType.section, color = colors.ink3)
                YuyuSegmentedControl(
                    options = listOf(
                        UsageScope.COMPUTER to trU(isZh, "All computer logs", "整机日志"),
                        UsageScope.KETTU to trU(isZh, "Only Yuyu Code", "仅鱼鱼 Code 会话"),
                    ),
                    selected = scope,
                    onSelect = onSelectScope,
                )
            }

            // 4. 图表主指标
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(text = trU(isZh, "Chart metric", "图表指标"), style = YuyuType.section, color = colors.ink3)
                YuyuSegmentedControl(
                    options = listOf(
                        UsageMetric.COST to trU(isZh, "Cost", "费用"),
                        UsageMetric.TOKENS to "Tokens",
                        UsageMetric.REQUESTS to if (scope == UsageScope.KETTU) trU(isZh, "Turns", "轮次") else trU(isZh, "Requests", "请求"),
                    ),
                    selected = metric,
                    onSelect = onSelectMetric,
                )
            }

            YuyuButton(
                text = trU(isZh, "Done", "完成"),
                style = YuyuButtonStyle.InkFill,
                onClick = onDismiss,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(6.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ResetCreditsSheet(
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

    // 同一弹窗内重试复用同一个 requestId，防止网络重试导致重复消耗（对齐 iOS UsageResetSheet.swift）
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

@Composable
private fun SmallOptionPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    leading: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(999.dp)
    Row(
        modifier = Modifier
            .clip(shape)
            .background(if (selected) colors.primaryBg else colors.subtle)
            .border(0.5.dp, if (selected) colors.control.copy(alpha = 0.35f) else colors.line, shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 11.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        leading?.invoke()
        Text(
            text = label,
            style = YuyuType.pill.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium),
            color = if (selected) colors.primaryInk else colors.ink2,
            maxLines = 1,
        )
    }
}

// ============================================================================
// 数值、货币、日期与标签格式化工具
// ============================================================================

private fun trU(isZh: Boolean, en: String, zh: String): String = if (isZh) zh else en

private fun buildUsageSubtitle(
    hosts: List<HostModel>,
    effectiveHostId: String?,
    agentName: String?,
    scope: UsageScope,
    isZh: Boolean,
): String {
    val parts = mutableListOf<String>()
    if (effectiveHostId != null) {
        hosts.firstOrNull { it.id == effectiveHostId }?.state?.value?.name?.let { parts.add(it) }
    } else if (hosts.size > 1) {
        parts.add(trU(isZh, CountForms.english("%lld {computer|computers}", hosts.size), "${hosts.size} 台电脑汇总"))
    }
    if (!agentName.isNullOrBlank()) parts.add(agentName)
    if (scope == UsageScope.KETTU) parts.add(trU(isZh, "Only Yuyu Code", "仅鱼鱼 Code"))
    return parts.joinToString(" · ")
}

internal fun formatUsd(amount: Double): String = when {
    amount == 0.0 -> "$0.00"
    amount < 0.01 -> "<$0.01"
    amount < 100.0 -> "$%.2f".format(Locale.US, amount)
    amount < 1000.0 -> "$%.1f".format(Locale.US, amount)
    else -> "$%,.0f".format(Locale.US, amount)
}

private fun formatCurrency(amount: Double, currency: String): String {
    val code = currency.uppercase(Locale.ROOT)
    return when (code) {
        "USD", "$" -> formatUsd(amount)
        "CNY", "RMB" -> "¥%.2f".format(Locale.US, amount)
        "EUR" -> "€%.2f".format(Locale.US, amount)
        else -> "%.2f %s".format(Locale.US, amount, code)
    }
}

internal fun formatCompactNumber(n: Double): String {
    if (!n.isFinite()) return "0"
    val sign = if (n < 0.0) "-" else ""
    val absVal = abs(n)
    return when {
        absVal >= 1_000_000_000_000.0 -> "$sign%.2fT".format(Locale.US, absVal / 1_000_000_000_000.0)
        absVal >= 1_000_000_000.0 -> "$sign%.2fB".format(Locale.US, absVal / 1_000_000_000.0)
        absVal >= 1_000_000.0 -> "$sign%.1fM".format(Locale.US, absVal / 1_000_000.0)
        absVal >= 10_000.0 -> "$sign%.1fK".format(Locale.US, absVal / 1_000.0)
        absVal >= 1_000.0 -> "$sign%.2fK".format(Locale.US, absVal / 1_000.0)
        else -> "$sign${absVal.roundToLong()}"
    }
}

internal fun formatInteger(n: Int): String = "%,d".format(Locale.US, n)

internal fun formatLongInteger(n: Long): String = "%,d".format(Locale.US, n)

internal fun formatUsageCost(amount: Double, currency: String): String = when {
    currency == "USD" -> formatUsd(amount)
    amount > 0 && amount < 0.01 -> "<${formatCurrency(0.01, currency)}"
    else -> formatCurrency(amount, currency)
}

internal fun formatMetricValue(value: Double, metric: UsageMetric, scope: UsageScope, currency: String = "USD"): String =
    when (metric.kind(scope)) {
        UsageMetric.Kind.COST -> formatUsageCost(value, currency)
        UsageMetric.Kind.TOKENS -> formatCompactNumber(value)
        UsageMetric.Kind.REQUESTS, UsageMetric.Kind.TURNS -> formatLongInteger(value.roundToLong())
    }

internal fun shortWindowLabel(limit: PlanLimit, isZh: Boolean): String = when {
    limit.window == "five_hour" || limit.window == "rolling" || limit.window.startsWith("five_hour_") ->
        trU(isZh, "5-hour", "5 小时")
    limit.window == "seven_day" || limit.window == "weekly" || limit.window.startsWith("seven_day_") ->
        trU(isZh, "7-day", "7 天")
    limit.window == "daily" || limit.window == "1_day" ->
        trU(isZh, "Daily", "每日")
    limit.window == "monthly" ->
        trU(isZh, "Monthly", "月度")
    limit.window == "annual" ->
        trU(isZh, "Annual", "年度")
    else -> {
        val raw = if (':' in limit.window) limit.label else limit.label.substringBefore(" · ")
        localizedPlanLimitLabel(raw, limit.window, isZh)
    }
}

internal fun formatResetShort(resetsAtMs: Double, nowMs: Double, isZh: Boolean): String {
    val remainSec = ((resetsAtMs - nowMs) / 1000.0).toLong()
    if (remainSec <= 0L) return trU(isZh, "Resetting", "即将重置")
    val days = remainSec / 86_400L
    val hours = (remainSec % 86_400L) / 3600L
    val mins = (remainSec % 3600L) / 60L
    return when {
        days >= 1L -> if (isZh) "${days}天${hours}时" else "in ${days}d ${hours}h"
        hours >= 1L -> if (isZh) "${hours}时${mins}分" else "in ${hours}h ${mins}m"
        else -> if (isZh) "${max(1L, mins)}分钟" else "in ${max(1L, mins)}m"
    }
}

internal fun formatExactDateTime(ms: Double, isZh: Boolean): String {
    val zone = ZoneId.systemDefault()
    val zdt = Instant.ofEpochMilli(ms.toLong()).atZone(zone)
    val pattern = if (isZh) "M月d日 E HH:mm" else "EEE, MMM d · HH:mm"
    return zdt.format(DateTimeFormatter.ofPattern(pattern, if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH))
}

private fun formatUsageClockShort(ms: Double): String {
    val zdt = Instant.ofEpochMilli(ms.toLong()).atZone(ZoneId.systemDefault())
    return zdt.format(DateTimeFormatter.ofPattern("HH:mm"))
}

private fun formatDateFull(ms: Double, isZh: Boolean): String {
    val zdt = Instant.ofEpochMilli(ms.toLong()).atZone(ZoneId.systemDefault())
    val pattern = if (isZh) "yyyy年M月d日 E" else "EEE, MMM d, yyyy"
    return zdt.format(DateTimeFormatter.ofPattern(pattern, if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH))
}

private fun formatDayRangeLabel(range: DayRange, isZh: Boolean): String {
    val zone = ZoneId.systemDefault()
    val start = Instant.ofEpochMilli(range.from.toLong()).atZone(zone).toLocalDate()
    val end = Instant.ofEpochMilli((range.to - 1.0).toLong()).atZone(zone).toLocalDate()
    val fmt = DateTimeFormatter.ofPattern(if (isZh) "yyyy/M/d" else "MMM d, yyyy", if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH)
    return if (start == end) start.format(fmt) else "${start.format(fmt)} – ${end.format(fmt)}"
}

internal fun formatTrendBarDate(bar: TrendBar, unit: TrendUnit, isZh: Boolean): String {
    val zone = ZoneId.systemDefault()
    val locale = if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH
    val start = Instant.ofEpochMilli(bar.from.toLong()).atZone(zone)
    val end = Instant.ofEpochMilli((bar.to - 1.0).toLong()).atZone(zone)
    return when (unit) {
        TrendUnit.HOUR -> start.format(DateTimeFormatter.ofPattern("HH:00", locale))
        TrendUnit.DAY -> start.format(DateTimeFormatter.ofPattern(if (isZh) "M月d日 E" else "EEE, MMM d", locale))
        TrendUnit.WEEK -> {
            val fmt = DateTimeFormatter.ofPattern(if (isZh) "M/d" else "MMM d", locale)
            "${start.format(fmt)} – ${end.format(fmt)}"
        }
        TrendUnit.MONTH -> start.format(DateTimeFormatter.ofPattern(if (isZh) "yyyy年M月" else "MMM yyyy", locale))
    }
}

internal fun formatAxisTick(ms: Double, unit: TrendUnit, isZh: Boolean): String {
    val zone = ZoneId.systemDefault()
    val locale = if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH
    val zdt = Instant.ofEpochMilli(ms.toLong()).atZone(zone)
    return when (unit) {
        TrendUnit.HOUR -> zdt.format(DateTimeFormatter.ofPattern("HH:mm", locale))
        TrendUnit.MONTH -> zdt.format(DateTimeFormatter.ofPattern(if (isZh) "yy/M" else "MMM yy", locale))
        else -> zdt.format(DateTimeFormatter.ofPattern(if (isZh) "M/d" else "MMM d", locale))
    }
}

internal fun weekdayLabel(dow: Int, isZh: Boolean): String {
    val names = if (isZh) {
        listOf("周日", "周一", "周二", "周三", "周四", "周五", "周六")
    } else {
        listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
    }
    return names.getOrElse(dow) { "" }
}
