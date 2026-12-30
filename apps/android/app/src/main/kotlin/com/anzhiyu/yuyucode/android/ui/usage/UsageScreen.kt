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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UsageTabScreen(
    app: AppModel,
    hostIdFilter: String? = null,
    accountAgentId: String? = null,
    accountPlanKey: String? = null,
    fromSubscription: Boolean = false,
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
    var localHostFilter by remember(hostIdFilter) { mutableStateOf(hostIdFilter) }
    val effectiveHostId = hostIdFilter ?: localHostFilter ?: appState.hostFilter
    // An earlier login can have cached usage for the same host ID.
    val usageCache = if (fromSubscription) remember(app.usageCache) { UsageSessionCacheStore() } else app.usageCache
    val allHosts = if (fromSubscription) appState.hosts.filter { it.id == hostIdFilter } else appState.hosts
    val targetHosts = remember(allHosts, effectiveHostId) {
        if (effectiveHostId == null) allHosts else allHosts.filter { it.id == effectiveHostId }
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

    // Generation-tracked usage loader (atomic snapshot, cancellation-safe, timeout-bounded)
    val coordinator = remember(scope, cal, usageCache, pinnedAgent, accountPlanKey) {
        UsagePageCoordinator(
            scope = scope,
            calendar = cal,
            cache = usageCache,
        )
    }
    val pageState by key(coordinator) { coordinator.state.collectAsState() }
    SideEffect { coordinator.selectAgent(selectedAgentFilter) }
    val statuses = pageState.statuses
    val todayByHost = pageState.todayByHost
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
    var hiddenAgents by remember { mutableStateOf<Set<String>>(emptySet()) }
    var selectedTrendIndex by remember { mutableStateOf<Int?>(null) }
    var selectedHour by remember { mutableStateOf<Int?>(null) }
    var expandModels by remember { mutableStateOf(false) }
    var expandProjects by remember { mutableStateOf(false) }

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
    var selectedHeatDay by remember(coordinator, targetHosts, usageRange, selectedScope, selectedAgentFilter, todayMs) {
        mutableStateOf<DayTotal?>(null)
    }

    // Observe each target host's state stream for live plan limits and connectivity changes
    val hostStatesKey = targetHosts.map { host ->
        key(host.id) { host.state.collectAsState().value }
    }
    val pinnedAccount = if (pinnedAgent != null) hostStatesKey.singleOrNull()?.agents?.singleOrNull {
        it.id == pinnedAgent && it.planKey(effectiveHostId.orEmpty()) == accountPlanKey
    } else null
    val planCards = remember(targetHosts, hostStatesKey, pinnedAgent, accountPlanKey) {
        buildPlanCards(targetHosts).filter { pinnedAgent == null || it.cardKey == accountPlanKey }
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
        selectedHour = null
        val currentZone = ZoneId.systemDefault()
        val now = System.currentTimeMillis().toDouble()
        if (currentZone != zone || cal.day(now) != todayMs) {
            zone = currentZone
            nowMs = now
        } else coordinator.load(
            hosts = targetHosts.map { it.toUsageHostTarget() },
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
    val cardModifier = figuresModifier.padding(horizontal = 16.dp)
    val allSummary = activeSnapshot?.summary ?: UsageSummary()
    var chosenCurrency by remember { mutableStateOf<String?>(null) }
    val currencies = remember(allSummary, selectedAgentFilter) {
        allSummary.currencyTotals(selectedAgentFilter).pricedCurrencies.map { it.currency }
    }
    val currency = chosenCurrency?.takeIf { it in currencies } ?: currencies.firstOrNull() ?: "USD"
    val chartCurrency = currency.takeIf { metric == UsageMetric.COST }
    val summary = remember(allSummary, chartCurrency) {
        chartCurrency?.let(allSummary::selectingCost) ?: allSummary
    }
    val activeDayRange = remember(activeSnapshot, usageRange, todayMs) {
        activeSnapshot?.range ?: cal.range(usageRange, todayMs, null)
    }
    val allDayTotals = remember(activeSnapshot, summary, selectedAgentFilter) {
        activeSnapshot?.let { cal.dayTotals(summary, it.starts, selectedAgentFilter) }.orEmpty()
    }
    val overviewFigures = remember(activeSnapshot, selectedAgentFilter, activeDayRange) {
        cal.figures(activeSnapshot?.dayTotals(selectedAgentFilter).orEmpty(), activeDayRange)
    }
    val figures = remember(allDayTotals, activeDayRange, metric, usageScope) {
        cal.figures(allDayTotals, activeDayRange, metric, usageScope)
    }
    val isOneDay = remember(activeDayRange) { cal.isOneDay(activeDayRange) }
    val hourlyTotals = remember(activeSnapshot, selectedAgentFilter, chartCurrency) {
        activeSnapshot?.hourly?.let { hourly ->
            val hourlySummary = chartCurrency?.let(hourly.summary::selectingCost) ?: hourly.summary
            cal.dayTotals(hourlySummary, hourly.starts, selectedAgentFilter)
        }
    }
    val trendSeries = remember(allDayTotals, activeSnapshot, hourlyTotals, activeDayRange, metric, usageScope, isOneDay) {
        val hourlySnap = activeSnapshot?.hourly
        if (isOneDay && hourlySnap != null && hourlyTotals != null) {
            TrendSeries(
                unit = TrendUnit.HOUR,
                bars = cal.hourBars(hourlyTotals, hourlySnap.starts, metric, usageScope),
            )
        } else {
            cal.trend(allDayTotals, activeDayRange, metric, usageScope)
        }
    }
    val agentOrder = remember(summary, hostStatesKey) {
        val fromHosts = targetHosts.flatMap { it.state.value.agents }.map { it.id }.distinct()
        (fromHosts + summary.agents).distinct()
    }
    val seriesAgents = remember(trendSeries, agentOrder) {
        UsageCalendar.series(trendSeries.bars, agentOrder)
    }
    val agentNameMap = remember(hostStatesKey, langVersion) {
        buildMap {
            put("", YuyuStrings.t("All agents"))
            for (h in targetHosts) {
                for (a in h.state.value.agents) put(a.id, a.name)
            }
        }
    }
    val agentRows = remember(summary, selectedAgentFilter, metric, usageScope) {
        UsageCalendar.agentRows(summary, selectedAgentFilter, metric, usageScope)
    }
    val modelRows = remember(summary, selectedAgentFilter, metric, usageScope) {
        UsageCalendar.modelRows(summary, selectedAgentFilter, metric, usageScope)
    }
    val projectRows = remember(summary, selectedAgentFilter, metric, usageScope) {
        UsageCalendar.projectRows(summary, selectedAgentFilter, metric, usageScope)
    }
    // The summary clock spans 30 days on a one-day query. Only use the actual hourly response there.
    val hourValues = remember(summary.clock, isOneDay, hourlyTotals, zone, selectedAgentFilter, metric, usageScope) {
        if (isOneDay) {
            val values = DoubleArray(24)
            for (row in hourlyTotals.orEmpty()) {
                val hour = Instant.ofEpochMilli(row.day.toLong()).atZone(zone).hour
                values[hour] += metric.value(row.parts, usageScope) ?: 0.0
            }
            values.toList()
        } else UsageCalendar.hourValues(summary.clock, selectedAgentFilter, metric, usageScope)
    }
    val busiestHours = remember(hourValues) { UsageCalendar.busiestHours(hourValues, 9) }

    // 53-week heatmap sliced directly from the unified snapshot's daily array
    val heatRange = remember(activeSnapshot, todayMs) {
        cal.heatmapRange(activeSnapshot?.todayMs ?: todayMs)
    }
    val heatDayTotals = remember(allDayTotals, heatRange) {
        allDayTotals.filter { it.day >= heatRange.from && it.day < heatRange.to }
    }
    val heatLevels = remember(heatDayTotals, metric, usageScope) {
        computeHeatLevels(heatDayTotals, metric, usageScope)
    }
    val streaks = remember(heatDayTotals, heatRange, activeSnapshot, todayMs) {
        cal.streaks(heatDayTotals, heatRange, activeSnapshot?.todayMs ?: todayMs)
    }
    val busiestWeekday = remember(heatDayTotals, heatRange, metric, usageScope) {
        cal.busiestWeekday(heatDayTotals, heatRange, metric, usageScope)
    }
    val usedDaysSet = remember(currentSnapshot, pinnedAgent) {
        currentSnapshot?.dayTotals(pinnedAgent)?.filter { it.total > 0L }?.map { it.day }?.toSet().orEmpty()
    }

    val fromComputer = statuses.any { it.fromComputer }
    val activeFilterCount = (if (selectedAgentFilter != null) 1 else 0) +
        (if (selectedScope == UsageScope.KETTU && fromComputer) 1 else 0) +
        (if (metric != UsageMetric.TOKENS) 1 else 0) +
        (if (hostIdFilter == null && effectiveHostId != null) 1 else 0)

    val onlineTodayTotals = remember(targetHosts, hostStatesKey, todayByHost, todayMs) {
        targetHosts.filter { it.isOnline }.mapNotNull { host ->
            todayByHost[host.id]?.takeIf { it.dayMs == todayMs }?.total
        }
    }
    val todayTokenSum = remember(onlineTodayTotals, pinnedAgent) {
        onlineTodayTotals.sumOf { if (pinnedAgent == null) it.total else it.byAgent[pinnedAgent] ?: 0L }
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
    val canManualSync = !syncing && targetHosts.any { it.isOnline }
    val latestTriggerSync by rememberUpdatedState(::triggerManualSync)
    val registeredRefreshAction = remember { { latestTriggerSync() } }

    if (topBarRefresh != null) {
        SideEffect {
            topBarRefresh.busy = syncing
            topBarRefresh.enabled = canManualSync
            topBarRefresh.onRefresh = registeredRefreshAction
        }
        DisposableEffect(topBarRefresh) {
            onDispose {
                if (topBarRefresh.onRefresh === registeredRefreshAction) {
                    topBarRefresh.busy = false
                    topBarRefresh.enabled = false
                    topBarRefresh.onRefresh = null
                }
            }
        }
    }

    val listState = rememberLazyListState()
    val listScrolled by rememberLazyListScrolledState(listState)
    LaunchedEffect(allHosts.isNotEmpty(), listScrolled, reportTopBarScrolled) {
        reportTopBarScrolled?.invoke(allHosts.isNotEmpty() && listScrolled)
    }

    val usageSubtitle = buildUsageSubtitle(
        hosts = targetHosts,
        effectiveHostId = effectiveHostId,
        agentName = selectedAgentFilter?.let { agentNameMap[it] ?: it },
        scope = selectedScope,
        isZh = isZh,
    )

    val standaloneHeaderBlock: @Composable () -> Unit = {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.app)
                    .padding(
                        start = if (onBack != null) 8.dp else 16.dp,
                        end = 16.dp,
                        top = 10.dp,
                        bottom = 10.dp,
                    ),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (onBack != null) {
                    YuyuGlassIconButton(
                        icon = YuyuIcon.Back,
                        contentDescription = YuyuStrings.t("Back"),
                        onClick = onBack,
                        hazeState = null,
                    )
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("Usage"),
                        style = if (onBack != null) YuyuType.navTitle else YuyuType.pageTitle,
                        color = colors.ink,
                    )
                    if (usageSubtitle.isNotBlank()) {
                        Text(
                            text = usageSubtitle,
                            style = YuyuType.facts.tabular,
                            color = colors.ink3,
                            maxLines = usageLineLimit,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                // Filter button
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(if (activeFilterCount > 0) colors.primaryBg else colors.subtle)
                        .clickable { showFilterSheet = true },
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(
                        YuyuIcon.Filter,
                        size = 17.dp,
                        tint = if (activeFilterCount > 0) colors.primaryInk else colors.ink2,
                    )
                }

                // Manual sync button (for pushed secondary route or tablet layout)
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(colors.subtle)
                        .clickable(enabled = canManualSync) { triggerManualSync() },
                    contentAlignment = Alignment.Center,
                ) {
                    if (syncing) {
                        DotMatrix(size = 13.dp, color = colors.ink3, animated = true)
                    } else {
                        YuyuIconView(YuyuIcon.Refresh, size = 17.dp, tint = colors.ink2)
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .then(if (onBack != null) Modifier.topSafeInsetPadding() else Modifier),
    ) {
        if (!isPrimaryPhoneTab) {
            standaloneHeaderBlock()
        }

        if (pinnedAgent != null && pinnedAccount == null) {
            Text(YuyuStrings.t("This account is no longer available. Select it again."),
                Modifier.padding(20.dp), color = colors.ink2)
        } else if (allHosts.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(
                        top = if (isPrimaryPhoneTab) topBarOverlayPad + 24.dp else 24.dp,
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
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(
                    top = if (isPrimaryPhoneTab) topBarOverlayPad + 8.dp else 12.dp,
                    bottom = bottomClearance,
                ),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                // 0. Usage greeting (today's tokens / offline notice + tightest plan limit) & offline host lines
                item(key = "usage_tab_intro") {
                    UsageHelloHeader(
                        anyOnline = anyOnline,
                        hasTodayTotals = onlineTodayTotals.isNotEmpty(),
                        todayTokens = todayTokenSum,
                        planCards = planCards,
                        nowMs = nowMs,
                        displayMode = appState.planLimitDisplayMode,
                        hosts = targetHosts,
                        pageState = pageState,
                        readClock = readClock,
                        isZh = isZh,
                    )
                }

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

                // 2. Full-width 6-segment range bar (Today · 7d · 30d · 90d · 1y · All) + calendar + filter
                if (targetHosts.isNotEmpty()) {
                    item(key = "range_controls") {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            UsageSixSegmentRangeRow(
                                selectedRange = usageRange,
                                activeFilterCount = activeFilterCount,
                                onSelectRange = { picked ->
                                    if (picked == usageRange && !loading) reloadNonce++ else usageRange = picked
                                },
                                onOpenRangeSheet = { showCustomRangeSheet = true },
                                onOpenFilterSheet = { showFilterSheet = true },
                            )

                            // Compact filter summary & sync status line
                            UsageRow(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                val filterLine = remember(
                                    behind,
                                    selectedScope,
                                    selectedAgentFilter,
                                    agentNameMap,
                                    usageScope,
                                    fromComputer,
                                    metric,
                                    usageRange,
                                    activeDayRange,
                                    isZh,
                                ) {
                                    val source = if (usageScope == UsageScope.COMPUTER) {
                                        YuyuStrings.t("This computer")
                                    } else YuyuStrings.t("Only Kettu")
                                    if (behind) {
                                        val dates = formatDayRangeLabel(activeDayRange, isZh)
                                        return@remember if (selectedScope == usageScope) dates else "$dates · $source"
                                    }
                                    val parts = mutableListOf<String>()
                                    parts.add(
                                        selectedAgentFilter?.let { agentNameMap[it] ?: it }
                                            ?: YuyuStrings.t("All agents"),
                                    )
                                    if (fromComputer) parts.add(source)
                                    parts.add(formatUsageMetricName(metric, usageScope))
                                    if (usageRange !in UsageRange.segments) {
                                        parts.add(formatDayRangeLabel(activeDayRange, isZh))
                                    }
                                    parts.joinToString(" · ")
                                }
                                Text(
                                    text = filterLine,
                                    style = YuyuType.facts.tabular,
                                    color = colors.ink3,
                                    maxLines = if (behind) Int.MAX_VALUE else usageLineLimit,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                val scanning = statuses.firstOrNull { it.scanning != null }?.scanning
                                val lastSynced = statuses.mapNotNull { it.syncedAt }.maxOrNull()
                                if (scanning != null) {
                                    Text(
                                        text = YuyuStrings.tf(
                                            "Scanning %lld/%lld…",
                                            scanning.doneFiles,
                                            scanning.files,
                                        ),
                                        style = YuyuType.facts.tabular,
                                        color = colors.ink3,
                                    )
                                } else if (behind || loading ||
                                    (selectedAgentFilter != null && activeSnapshot == null && loadError == null)
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        DotMatrix(size = 11.dp, color = colors.ink3, animated = true)
                                        Text(
                                            text = YuyuStrings.t("Loading…"),
                                            style = YuyuType.facts.tabular,
                                            color = colors.ink3,
                                        )
                                    }
                                } else if (lastSynced != null) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        YuyuIconView(YuyuIcon.Refresh, size = 12.dp, tint = colors.ink3)
                                        Text(
                                            text = YuyuStrings.tf("Synced %@", formatUsageClockShort(lastSynced)),
                                            style = YuyuType.facts.tabular,
                                            color = colors.ink3,
                                        )
                                    }
                                }
                            }
                        }
                    }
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
                                        text = loadError.orEmpty(),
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

                if (activeSnapshot != null) {
                    // 3. Overview metrics card and token composition bar
                    item(key = "overview_figures") {
                        OverviewMetricsCard(
                            figures = overviewFigures,
                            scope = usageScope,
                            isZh = isZh,
                            modifier = cardModifier,
                        )
                    }

                    // 4. Interactive stacked trend chart
                    item(key = "trend_chart") {
                        if (!behind && pageState.loadingHours) {
                            Text(YuyuStrings.t("Loading…"), figuresModifier.padding(horizontal = 20.dp),
                                style = YuyuType.facts, color = colors.ink3)
                            return@item
                        }
                        InteractiveTrendChartCard(
                            bars = trendSeries.bars,
                            unit = trendSeries.unit,
                            seriesAgents = seriesAgents,
                            agentNameMap = agentNameMap,
                            hiddenAgents = hiddenAgents,
                            onToggleAgent = { id ->
                                hiddenAgents = if (id in hiddenAgents) hiddenAgents - id else hiddenAgents + id
                            },
                            metric = metric,
                            currency = currency,
                            onSelectMetric = { metric = it },
                            currencies = currencies,
                            onSelectCurrency = { chosenCurrency = it },
                            scope = usageScope,
                            selectedIndex = selectedTrendIndex,
                            onSelectIndex = { if (!behind) selectedTrendIndex = it },
                            figures = figures,
                            isZh = isZh,
                            modifier = cardModifier,
                        )
                    }

                    // 5. Breakdown by agent with donut chart
                    if (agentRows.isNotEmpty()) {
                        item(key = "breakdown_agents") {
                            AgentBreakdownCard(
                                rows = agentRows,
                                agentNameMap = agentNameMap,
                                metric = metric,
                                currency = currency,
                                scope = usageScope,
                                hasUnpricedTokens = figures.parts.unpricedTokens > 0L,
                                isZh = isZh,
                                modifier = cardModifier,
                            )
                        }
                    }

                    // 6. Breakdown by model
                    if (modelRows.isNotEmpty()) {
                        item(key = "breakdown_models") {
                            RankedBreakdownCard(
                                title = trU(isZh, "Models", "模型分布"),
                                rows = modelRows,
                                expanded = expandModels,
                                onToggleExpand = { expandModels = !expandModels },
                                metric = metric,
                                currency = currency,
                                scope = usageScope,
                                hasUnpricedTokens = figures.parts.unpricedTokens > 0L,
                                isZh = isZh,
                                emptyName = YuyuStrings.t("Unknown model"),
                                modifier = cardModifier,
                            )
                        }
                    }

                    // 7. Breakdown by project
                    if (projectRows.isNotEmpty()) {
                        item(key = "breakdown_projects") {
                            RankedBreakdownCard(
                                title = trU(isZh, "Projects", "项目分布"),
                                rows = projectRows,
                                expanded = expandProjects,
                                onToggleExpand = { expandProjects = !expandProjects },
                                metric = metric,
                                currency = currency,
                                scope = usageScope,
                                hasUnpricedTokens = figures.parts.unpricedTokens > 0L,
                                isZh = isZh,
                                emptyName = YuyuStrings.t("No project"),
                                modifier = cardModifier,
                            )
                        }
                    }

                    // 8. Time-of-day distribution chart
                    if (if (isOneDay) hourlyTotals != null else summary.clock.isNotEmpty()) item(key = "time_of_day") {
                        TimeOfDayChartCard(
                            values = hourValues,
                            busiest = busiestHours,
                            selectedHour = selectedHour,
                            onSelectHour = { if (!behind) selectedHour = it },
                            metric = metric,
                            currency = currency,
                            scope = usageScope,
                            hasUsageTokens = figures.tokens > 0L,
                            isZh = isZh,
                            modifier = cardModifier,
                        )
                    }

                    // 9. Year activity heatmap
                    if (!pageState.includesDisk) item(key = "heatmap") {
                        YearActivityHeatmapCard(
                            days = heatDayTotals,
                            levels = heatLevels,
                            streaks = streaks,
                            busiestWeekday = busiestWeekday,
                            selectedDay = selectedHeatDay,
                            onSelectDay = { if (!behind) selectedHeatDay = it },
                            agentNameMap = agentNameMap,
                            metric = metric,
                            currency = currency,
                            scope = usageScope,
                            isZh = isZh,
                            modifier = cardModifier,
                        )
                    }

                    // 10. Estimated API pricing footnote in cost mode
                    if (metric == UsageMetric.COST && (figures.tokens > 0L || agentRows.isNotEmpty())) {
                        item(key = "cost_estimate_footnote") {
                            val note = if (summary.pricesAsOf.isNotBlank()) {
                                YuyuStrings.tf(
                                    "Costs are estimates at API prices of %@; on a subscription they are not what you pay.",
                                    summary.pricesAsOf,
                                )
                            } else {
                                YuyuStrings.t("Cost is estimated at API prices.")
                            }
                            Text(
                                text = note,
                                style = YuyuType.tag,
                                color = colors.ink3,
                                modifier = figuresModifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 20.dp),
                            )
                        }
                    }
                }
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
                localHostFilter = id
                if (hostIdFilter == null) app.setHostFilter(id)
            },
            agents = if (pinnedAgent == null) agentOrder else emptyList(),
            agentNameMap = agentNameMap,
            selectedAgentId = selectedAgentFilter,
            onSelectAgent = { selectedAgentFilter = it },
            scope = selectedScope,
            onSelectScope = { selectedScope = it },
            metric = metric,
            onSelectMetric = { metric = it },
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
private fun UsageHelloHeader(
    anyOnline: Boolean,
    hasTodayTotals: Boolean,
    todayTokens: Long,
    planCards: List<PlanCardItem>,
    nowMs: Double,
    displayMode: PlanLimitDisplayMode,
    hosts: List<HostModel>,
    pageState: UsagePageUiState,
    readClock: UsageReadClock,
    isZh: Boolean,
) {
    val colors = Palette.colors
    val headlineText = when {
        !anyOnline -> YuyuStrings.t("No computer is online")
        !hasTodayTotals -> YuyuStrings.t("Reading today's usage…")
        todayTokens == 0L -> YuyuStrings.t("Nothing used today")
        else -> YuyuStrings.tf("%@ tokens today", formatCompactNumber(todayTokens.toDouble()))
    }
    val headlineMuted = !anyOnline || !hasTodayTotals

    val fullest = remember(planCards, nowMs) {
        val weekMs = 7.0 * 86_400_000.0
        fun pick(selector: (PlanCardItem) -> CardWindow?): Pair<PlanCardItem, CardWindow>? =
            planCards.mapNotNull { c -> selector(c)?.let { c to it } }
                .maxWithOrNull { a, b ->
                    if (a.second.reached != b.second.reached) {
                        if (a.second.reached) 1 else -1
                    } else {
                        a.second.percent.compareTo(b.second.percent)
                    }
                }
        pick { it.limits.leadTightest(nowMs, weekMs) } ?: pick { it.limits.leadTightest(nowMs) }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            text = headlineText,
            style = YuyuType.hello,
            color = if (headlineMuted) colors.ink3 else colors.ink,
            maxLines = if (largeUsageText) Int.MAX_VALUE else 2,
            overflow = TextOverflow.Ellipsis,
        )
        val today = LocalDate.now()
        if (subscriptionPlansEnabled && planCards.any { it.status.attention(today) != null }) {
            PlanAttentionSummary(planCards, today)
        } else if (fullest != null) {
            val (card, window) = fullest
            val pools = card.limits.planSummary(nowMs)?.pools.orEmpty()
            val shownPct = window.shownPercent(displayMode)
            val scope = window.limit.scope.takeIf { pools.size <= 1 }
            val subject = scope?.let { "${card.title} · $it" } ?: card.title
            val prefix = if (displayMode == PlanLimitDisplayMode.LEFT) {
                YuyuStrings.tf("Plan limit hello left", subject)
            } else {
                YuyuStrings.tf("%@ is at", subject)
            }
            val periodLabel = shortWindowLabel(window.limit, isZh)
            val suffix = if (displayMode == PlanLimitDisplayMode.LEFT) {
                trU(isZh, "$shownPct% left ($periodLabel)", "$periodLabel $shownPct%")
            } else {
                trU(isZh, "$shownPct% of $periodLabel", "$periodLabel $shownPct%")
            }
            UsageRow(
                largeItemsPerRow = 2,
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                AgentMark(agentId = card.agentId, size = 16.dp)
                Text(
                    text = prefix,
                    style = YuyuType.facts,
                    color = colors.ink2,
                    maxLines = usageLineLimit,
                    overflow = TextOverflow.Ellipsis,
                )
                val shown = if (pools.size > 1) {
                    // The number first: with large text the end of each is cut off.
                    pools.map { it.window to "${it.window.formattedPercent(displayMode)} ${it.name}" }
                } else {
                    listOf(window to suffix)
                }
                shown.forEach { (reading, text) ->
                    ConcentricLimitRings(
                        ratios = listOf(reading.percent / 100f),
                        size = 15.dp,
                        strokeWidth = 2.dp,
                        showRemaining = displayMode.showsRemaining,
                    )
                    Text(
                        text = text,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium).tabular,
                        color = colors.ink,
                        maxLines = usageLineLimit,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                }
            }
        }
        hosts.forEach { host ->
            val pending = host.id in pageState.readingHosts
            val error = pageState.hostErrors[host.id]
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
@Composable
private fun UsageSixSegmentRangeRow(
    selectedRange: UsageRange,
    activeFilterCount: Int,
    onSelectRange: (UsageRange) -> Unit,
    onOpenRangeSheet: () -> Unit,
    onOpenFilterSheet: () -> Unit,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val segments = UsageRange.segments
    val isOtherRange = selectedRange !in segments

    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // 6-segment equal/balanced bar
        UsageRow(
            largeItemsPerRow = 3,
            modifier = Modifier
                .weight(1f)
                .heightIn(min = 40.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(colors.subtle)
                .padding(3.dp),
            horizontalArrangement = Arrangement.spacedBy(1.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            segments.forEach { range ->
                val selected = !isOtherRange && selectedRange == range
                val weight = when (range) {
                    UsageRange.Days(1) -> 1.24f
                    UsageRange.Days(30), UsageRange.Days(90) -> 1.0f
                    else -> 0.92f
                }
                val label = usageRangeShortLabel(range)
                Box(
                    modifier = Modifier
                        .weight(weight)
                        .heightIn(min = 34.dp)
                        .clip(RoundedCornerShape(9.dp))
                        .then(
                            if (selected) {
                                Modifier
                                    .background(colors.card, RoundedCornerShape(9.dp))
                                    .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(9.dp))
                            } else {
                                Modifier
                            },
                        )
                        .clickable {
                            if (selectedRange != range) {
                                haptics.segmentTick()
                                onSelectRange(range)
                            }
                        }
                        .padding(horizontal = 2.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = label,
                        style = YuyuType.tag.copy(
                            fontSize = 11.5.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        ).tabular,
                        color = if (selected) colors.ink else colors.ink2,
                        maxLines = usageLineLimit,
                        softWrap = largeUsageText,
                        overflow = TextOverflow.Clip,
                    )
                }
            }
        }

        // Calendar (Time range sheet) button
        Box(
            modifier = Modifier
                .size(40.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(if (isOtherRange) colors.primaryBg else colors.subtle)
                .clickable(onClick = onOpenRangeSheet),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = YuyuIcon.Calendar,
                size = 18.dp,
                tint = if (isOtherRange) colors.primaryInk else colors.ink2,
            )
        }

        // Filter button with numeric badge
        Box(modifier = Modifier.size(40.dp)) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (activeFilterCount > 0) colors.primaryBg else colors.subtle)
                    .clickable(onClick = onOpenFilterSheet),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Filter,
                    size = 18.dp,
                    tint = if (activeFilterCount > 0) colors.primaryInk else colors.ink2,
                )
            }
            if (activeFilterCount > 0) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 3.dp, y = (-3).dp)
                        .widthIn(min = 17.dp)
                        .heightIn(min = 17.dp)
                        .clip(CircleShape)
                        .background(colors.control)
                        .border(1.5.dp, colors.app, CircleShape)
                        .padding(horizontal = 4.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = activeFilterCount.toString(),
                        style = YuyuType.tag.copy(fontSize = 10.sp, fontWeight = FontWeight.SemiBold).tabular,
                        color = colors.onFill,
                    )
                }
            }
        }
    }
}

private fun usageRangeShortLabel(range: UsageRange): String = when (range) {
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
// 概览四指标卡片 + 五类 Token 构成条
// ============================================================================

@Composable
private fun OverviewMetricsCard(
    figures: com.anzhiyu.yuyucode.kit.model.UsageFigures,
    scope: UsageScope,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val parts = figures.parts
    val costs = parts.pricedCurrencies.mapNotNull { (currency, figures) ->
        figures.cost?.let { formatUsageCost(it, currency) }
    }
    val savings = parts.currencyParts.mapNotNull { (currency, figures) ->
        figures.cacheSaved.takeIf { it >= 0.01 }?.let { formatUsageCost(it, currency) }
    }.joinToString(" · ")
    val totalTokens = figures.tokens
    val turnsCount = parts.turns
    val reqsCount = parts.requests
    val cachePct = figures.cacheShare
        ?.takeIf { it.isFinite() }
        ?.let { "${(it.coerceIn(0.0, 1.0) * 100.0).roundToInt()}%" }
        ?: "—"

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            // 2 x 2 metrics grid
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                MetricTile(
                    label = YuyuStrings.t("Cost estimate"),
                    value = when {
                        totalTokens > 0L -> YuyuStrings.t("Unpriced")
                        else -> "—"
                    },
                    amounts = costs,
                    sub = when {
                        costs.isEmpty() -> null
                        savings.isNotEmpty() -> trU(isZh, "Saved $savings", "缓存省 $savings")
                        parts.currencyParts.any { it.parts.unpricedTokens > 0 } ->
                            trU(isZh, "Partly unpriced", "含未定价模型")
                        else -> null
                    },
                    subColor = if (costs.isNotEmpty() && savings.isNotEmpty()) colors.success else colors.ink3,
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = trU(isZh, "Total tokens", "Token 总量"),
                    value = formatCompactNumber(totalTokens.toDouble()),
                    sub = trU(
                        isZh,
                        CountForms.english("%lld/%lld active {day|days}", figures.activeDays, max(1, figures.days)),
                        "活跃 ${figures.activeDays}/${max(1, figures.days)} 天",
                    ),
                    modifier = Modifier.weight(1f),
                )
            }
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val activityVal = if (scope == UsageScope.KETTU) turnsCount else max(reqsCount, turnsCount)
                val activityLabel = if (scope == UsageScope.KETTU) {
                    trU(isZh, "Turns", "对话轮次")
                } else {
                    trU(isZh, "Sessions / Turns", "请求 / 轮次")
                }
                val activitySub = if (scope == UsageScope.COMPUTER && turnsCount > 0L && reqsCount > 0L) {
                    trU(
                        isZh,
                        CountForms.english("%lld {turn|turns} · %lld {req|reqs}", turnsCount, reqsCount),
                        "$turnsCount 轮 · $reqsCount 次请求",
                    )
                } else {
                    null
                }
                MetricTile(
                    label = activityLabel,
                    value = formatLongInteger(activityVal),
                    sub = activitySub,
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = trU(isZh, "Cache hit rate", "缓存命中率"),
                    value = cachePct,
                    sub = if (parts.cacheRead > 0L) {
                        trU(isZh, "${formatCompactNumber(parts.cacheRead.toDouble())} read", "命中 ${formatCompactNumber(parts.cacheRead.toDouble())}")
                    } else {
                        null
                    },
                    modifier = Modifier.weight(1f),
                )
            }

            // Five-color token composition bar and legend
            val segments = listOf(
                TokenSegment(YuyuStrings.t("Cache read"), parts.cacheRead, colors.tokenParts[0]),
                TokenSegment(YuyuStrings.t("Cache write"), parts.cacheWrite, colors.tokenParts[1]),
                TokenSegment(YuyuStrings.t("Input"), parts.input, colors.tokenParts[2]),
                TokenSegment(YuyuStrings.t("Output"), parts.output, colors.tokenParts[3]),
                TokenSegment(YuyuStrings.t("Reasoning"), parts.reasoning, colors.tokenParts[4]),
            ).filter { it.tokens > 0L }
            val totalForBar = segments.sumOf { it.tokens }
            if (totalForBar > 0L) {
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = YuyuStrings.t("Token composition"),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(10.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(colors.subtle),
                        horizontalArrangement = Arrangement.spacedBy(1.5.dp),
                    ) {
                        segments.forEach { seg ->
                            val weight = (seg.tokens.toDouble() / totalForBar.toDouble())
                                .coerceIn(0.0, 1.0)
                                .toFloat()
                                .coerceAtLeast(0.015f)
                            Box(
                                modifier = Modifier
                                    .weight(weight)
                                    .fillMaxHeight()
                                    .background(seg.color),
                            )
                        }
                    }
                    segments.chunked(2).forEach { pair ->
                        UsageRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            pair.forEach { seg ->
                                val pct = ((seg.tokens.toDouble() / totalForBar.toDouble()).coerceIn(0.0, 1.0) * 100.0).roundToInt()
                                UsageRow(
                                    largeItemsPerRow = 2,
                                    modifier = Modifier.weight(1f),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(8.dp)
                                            .clip(CircleShape)
                                            .background(seg.color),
                                    )
                                    Text(
                                        text = seg.label,
                                        style = YuyuType.tag,
                                        color = colors.ink2,
                                        modifier = Modifier.weight(1f),
                                        maxLines = usageLineLimit,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = "${formatCompactNumber(seg.tokens.toDouble())} ($pct%)",
                                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium).tabular,
                                        color = colors.ink3,
                                    )
                                }
                            }
                            if (pair.size == 1 && !largeUsageText) Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
        }
    }
}

private data class TokenSegment(
    val label: String,
    val tokens: Long,
    val color: Color,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MetricTile(
    label: String,
    value: String,
    amounts: List<String> = emptyList(),
    sub: String? = null,
    subColor: Color = Palette.colors.ink3,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.tag,
            color = colors.ink3,
            maxLines = usageLineLimit,
            overflow = TextOverflow.Ellipsis,
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (amount in amounts.ifEmpty { listOf(value) }) {
                Text(
                    text = amount,
                    style = YuyuType.navTitle.copy(fontSize = 19.sp, fontWeight = FontWeight.SemiBold).tabular,
                    color = colors.ink,
                    maxLines = usageLineLimit,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (!sub.isNullOrBlank()) {
            Text(
                text = sub,
                style = YuyuType.tag.tabular,
                color = subColor,
                maxLines = usageLineLimit,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

// ============================================================================
// 可触摸交互的自定义 Canvas 堆叠柱状趋势图
// ============================================================================

@Composable
private fun InteractiveTrendChartCard(
    bars: List<TrendBar>,
    unit: TrendUnit,
    seriesAgents: List<String>,
    agentNameMap: Map<String, String>,
    hiddenAgents: Set<String>,
    onToggleAgent: (String) -> Unit,
    metric: UsageMetric,
    currency: String,
    onSelectMetric: (UsageMetric) -> Unit,
    currencies: List<String>,
    onSelectCurrency: (String) -> Unit,
    scope: UsageScope,
    selectedIndex: Int?,
    onSelectIndex: (Int?) -> Unit,
    figures: com.anzhiyu.yuyucode.kit.model.UsageFigures,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val visibleAgents = remember(seriesAgents, hiddenAgents) {
        seriesAgents.filterNot { it in hiddenAgents }
    }
    val agentColorMap = remember(seriesAgents, colors) {
        seriesAgents.mapIndexed { idx, id ->
            id to colors.chartSeries[idx % colors.chartSeries.size]
        }.toMap()
    }

    // 计算每根柱在当前可见 Agent 下的净值
    val barTotals = remember(bars, visibleAgents) {
        bars.map { bar ->
            if (visibleAgents.isEmpty() && seriesAgents.isEmpty()) {
                bar.total
            } else {
                visibleAgents.sumOf { bar.byAgent[it] ?: 0.0 }
            }
        }
    }
    val maxVal = remember(barTotals) { (barTotals.maxOrNull() ?: 0.0).coerceAtLeast(1e-6) }
    var chartWidthPx by remember { mutableIntStateOf(1) }

    fun indexFromX(x: Float): Int? {
        if (bars.isEmpty() || chartWidthPx <= 0) return null
        val frac = (x / chartWidthPx.toFloat()).coerceIn(0f, 0.9999f)
        return (frac * bars.size).toInt().coerceIn(0, bars.lastIndex)
    }

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            // 顶部标题与 Cost / Tokens 快捷切换
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = trU(isZh, "Daily trend", "用量趋势"),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                )
                YuyuSegmentedControl(
                    options = listOf(
                        UsageMetric.COST to trU(isZh, "Cost", "费用"),
                        UsageMetric.TOKENS to "Tokens",
                    ),
                    selected = metric,
                    onSelect = onSelectMetric,
                    modifier = if (largeUsageText) Modifier.fillMaxWidth() else Modifier.width(136.dp),
                )
            }

            if (metric == UsageMetric.COST && currencies.size > 1) {
                var choosingCurrency by remember { mutableStateOf(false) }
                Box {
                    TextButton(onClick = { choosingCurrency = true }) {
                        Text("${YuyuStrings.t("Cost")} · $currency")
                    }
                    DropdownMenu(expanded = choosingCurrency, onDismissRequest = { choosingCurrency = false }) {
                        for (code in currencies) {
                            DropdownMenuItem(
                                text = { Text(code) },
                                onClick = {
                                    onSelectCurrency(code)
                                    choosingCurrency = false
                                },
                            )
                        }
                    }
                }
            }

            // 顶部实时焦点读数栏（选中任意柱子时实时显示日期与各 Agent 细分数值）
            val activeBar = selectedIndex?.let { bars.getOrNull(it) }
            val activeSum = selectedIndex?.let { barTotals.getOrNull(it) }
            if (activeBar != null && activeSum != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.primaryBg)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = formatTrendBarDate(activeBar, unit, isZh),
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold).tabular,
                            color = colors.primaryInk,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = formatMetricValue(activeSum, metric, scope, currency),
                                style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold).tabular,
                                color = colors.ink,
                            )
                            Text(
                                text = "×",
                                style = YuyuType.buttonSmall,
                                color = colors.ink3,
                                modifier = Modifier.clickable { onSelectIndex(null) },
                            )
                        }
                    }
                    val breakdown = visibleAgents
                        .mapNotNull { id ->
                            val v = activeBar.byAgent[id] ?: 0.0
                            if (v > 0.0) id to v else null
                        }
                        .sortedByDescending { it.second }
                    if (breakdown.isNotEmpty()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            breakdown.forEach { (id, v) ->
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(7.dp)
                                            .clip(CircleShape)
                                            .background(agentColorMap[id] ?: colors.chart),
                                    )
                                    Text(
                                        text = "${agentNameMap[id] ?: id}: ${formatMetricValue(v, metric, scope, currency)}",
                                        style = YuyuType.tag.tabular,
                                        color = colors.ink2,
                                    )
                                }
                            }
                        }
                    }
                }
            } else {
                val showCostMetrics = metric != UsageMetric.COST || figures.priced
                UsageRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    val avgText = if (showCostMetrics && figures.average != null) {
                        trU(
                            isZh,
                            "Avg ${formatMetricValue(figures.average!!, metric, scope, currency)}/day",
                            "日均 ${formatMetricValue(figures.average!!, metric, scope, currency)}",
                        )
                    } else if (metric == UsageMetric.COST && figures.tokens > 0 && !figures.priced) {
                        YuyuStrings.t("No cost in this range.")
                    } else {
                        trU(isZh, "Touch or drag bars to inspect", "点击或滑动柱条查看每日明细")
                    }
                    Text(text = avgText, style = YuyuType.facts.tabular, color = colors.ink3)
                    if (showCostMetrics) {
                        figures.peak?.let { pk ->
                            Text(
                                text = trU(
                                    isZh,
                                    "Peak ${formatMetricValue(pk.total, metric, scope, currency)}",
                                    "峰值 ${formatMetricValue(pk.total, metric, scope, currency)}",
                                ),
                                style = YuyuType.facts.tabular,
                                color = colors.ink2,
                            )
                        }
                    }
                }
            }

            if (bars.isEmpty() || barTotals.all { it <= 0.0 }) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(140.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (metric == UsageMetric.COST && figures.tokens > 0) {
                            YuyuStrings.t("No cost in this range.")
                        } else {
                            trU(isZh, "No activity in this range", "所选时间范围内暂无用量记录")
                        },
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            } else {
                // Y 轴刻度标签 + 自定义堆叠柱 Canvas
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(168.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxHeight()
                            .padding(vertical = 4.dp),
                        verticalArrangement = Arrangement.SpaceBetween,
                        horizontalAlignment = Alignment.End,
                    ) {
                        Text(
                            text = formatMetricValue(maxVal, metric, scope, currency),
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                        Text(
                            text = formatMetricValue(maxVal / 2.0, metric, scope, currency),
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                        Text(
                            text = "0",
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                    }

                    Canvas(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .onSizeChanged { chartWidthPx = max(1, it.width) }
                            .pointerInput(bars.size) {
                                detectTapGestures { offset ->
                                    val idx = indexFromX(offset.x)
                                    haptics.segmentTick()
                                    onSelectIndex(if (idx == selectedIndex) null else idx)
                                }
                            }
                            .pointerInput(bars.size) {
                                var lastDragIdx: Int? = null
                                detectHorizontalDragGestures(
                                    onDragStart = { offset ->
                                        val idx = indexFromX(offset.x)
                                        lastDragIdx = idx
                                        if (idx != null) haptics.segmentFrequentTick()
                                        onSelectIndex(idx)
                                    },
                                    onHorizontalDrag = { change, _ ->
                                        change.consume()
                                        val idx = indexFromX(change.position.x)
                                        if (idx != lastDragIdx) {
                                            lastDragIdx = idx
                                            if (idx != null) haptics.segmentFrequentTick()
                                            onSelectIndex(idx)
                                        }
                                    },
                                )
                            },
                    ) {
                        val w = size.width
                        val h = size.height
                        val topPad = 8.dp.toPx()
                        val bottomPad = 4.dp.toPx()
                        val plotH = (h - topPad - bottomPad).coerceAtLeast(10f)

                        // 三条极细水平参考虚线
                        val dash = PathEffect.dashPathEffect(floatArrayOf(6f, 6f))
                        for (i in 0..2) {
                            val y = topPad + plotH * (i / 2f)
                            drawLine(
                                color = colors.lineSubtle,
                                start = Offset(0f, y),
                                end = Offset(w, y),
                                strokeWidth = 1.dp.toPx(),
                                pathEffect = if (i < 2) dash else null,
                            )
                        }

                        val slotW = w / bars.size.toFloat()
                        val barW = min(slotW * 0.72f, 26.dp.toPx()).coerceAtLeast(1.dp.toPx())
                        val radius = CornerRadius(min(4.dp.toPx(), barW / 2f))

                        // 选中柱的垂直辅助线
                        if (selectedIndex != null && selectedIndex in bars.indices) {
                            val cx = slotW * selectedIndex + slotW / 2f
                            drawLine(
                                color = colors.control.copy(alpha = 0.35f),
                                start = Offset(cx, topPad),
                                end = Offset(cx, topPad + plotH),
                                strokeWidth = 1.5.dp.toPx(),
                            )
                        }

                        // 绘制堆叠柱
                        bars.forEachIndexed { idx, bar ->
                            val x = slotW * idx + (slotW - barW) / 2f
                            val dimmed = selectedIndex != null && selectedIndex != idx
                            val alpha = if (dimmed) 0.35f else 1f
                            var accY = topPad + plotH

                            if (visibleAgents.isEmpty()) {
                                val v = bar.total
                                if (v > 0.0) {
                                    val bh = ((v / maxVal) * plotH).toFloat().coerceAtLeast(2.dp.toPx())
                                    drawRoundRect(
                                        color = colors.chart.copy(alpha = alpha),
                                        topLeft = Offset(x, accY - bh),
                                        size = Size(barW, bh),
                                        cornerRadius = radius,
                                    )
                                }
                            } else {
                                val nonZero = visibleAgents.mapNotNull { aid ->
                                    val v = bar.byAgent[aid] ?: 0.0
                                    if (v > 0.0) aid to v else null
                                }
                                nonZero.forEachIndexed { sIdx, (aid, v) ->
                                    val bh = ((v / maxVal) * plotH).toFloat().coerceAtLeast(1.5.dp.toPx())
                                    val top = (accY - bh).coerceAtLeast(topPad)
                                    val segColor = (agentColorMap[aid] ?: colors.chart).copy(alpha = alpha)
                                    if (sIdx == nonZero.lastIndex) {
                                        drawRoundRect(
                                            color = segColor,
                                            topLeft = Offset(x, top),
                                            size = Size(barW, (accY - top).coerceAtLeast(1f)),
                                            cornerRadius = radius,
                                        )
                                    } else {
                                        drawRect(
                                            color = segColor,
                                            topLeft = Offset(x, top),
                                            size = Size(barW, (accY - top).coerceAtLeast(1f)),
                                        )
                                    }
                                    accY = top
                                }
                            }
                        }
                    }
                }

                // X 轴稀疏刻度（首 / 中 / 尾）
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 34.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = formatAxisTick(bars.first().from, unit, isZh),
                        style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                        color = colors.faint,
                    )
                    if (bars.size >= 3) {
                        Text(
                            text = formatAxisTick(bars[bars.size / 2].from, unit, isZh),
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                    }
                    if (bars.size >= 2) {
                        Text(
                            text = formatAxisTick(bars.last().from, unit, isZh),
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                    }
                }

                // 底部可点击切换的 Agent 系列图例
                if (seriesAgents.size > 1) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        seriesAgents.forEach { aid ->
                            val isHidden = aid in hiddenAgents
                            val dotColor = agentColorMap[aid] ?: colors.chart
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (isHidden) Color.Transparent else colors.subtle)
                                    .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                                    .clickable { onToggleAgent(aid) }
                                    .padding(horizontal = 8.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(8.dp)
                                        .clip(CircleShape)
                                        .background(if (isHidden) colors.disabled else dotColor),
                                )
                                Text(
                                    text = agentNameMap[aid] ?: aid,
                                    style = YuyuType.tag,
                                    color = if (isHidden) colors.disabled else colors.ink2,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

// ============================================================================
// 按 Agent / 按模型 / 按项目明细排行
// ============================================================================

@Composable
private fun AgentBreakdownCard(
    rows: List<BreakdownRow>,
    agentNameMap: Map<String, String>,
    metric: UsageMetric,
    currency: String,
    scope: UsageScope,
    hasUnpricedTokens: Boolean,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val metrics = remember(rows, metric, scope, hasUnpricedTokens) {
        computeBreakdownMetrics(
            rows = rows,
            metric = metric,
            scope = scope,
            hasUnpricedTokensInScope = hasUnpricedTokens,
        )
    }
    val donutSlices = remember(metrics) { computeDonutSlices(metrics) }

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = trU(isZh, "By agent", "按智能体分布"),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                )
                YuyuTag(
                    text = formatMetricBadgeLabel(metric, scope),
                    color = colors.ink2,
                    background = colors.subtle,
                    borderColor = colors.line,
                )
            }

            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                // Donut chart drawn strictly from priced, positive-value slices.
                Canvas(modifier = Modifier.size(88.dp)) {
                    val strokeW = 13.dp.toPx()
                    val inset = strokeW / 2f
                    val arcSize = Size(size.width - strokeW, size.height - strokeW)
                    drawArc(
                        color = colors.subtle,
                        startAngle = 0f,
                        sweepAngle = 360f,
                        useCenter = false,
                        topLeft = Offset(inset, inset),
                        size = arcSize,
                        style = Stroke(width = strokeW, cap = StrokeCap.Butt),
                    )
                    var startAngle = -90f
                    val singleSlice = donutSlices.size == 1
                    donutSlices.forEach { slice ->
                        val sweep = slice.sweepDegrees
                        if (sweep > 0.5f) {
                            drawArc(
                                color = colors.chartSeries[slice.rowIndex % colors.chartSeries.size],
                                startAngle = startAngle,
                                sweepAngle = if (singleSlice) 360f else (sweep - 2f).coerceAtLeast(1f),
                                useCenter = false,
                                topLeft = Offset(inset, inset),
                                size = arcSize,
                                style = Stroke(width = strokeW, cap = StrokeCap.Butt),
                            )
                        }
                        startAngle += sweep
                    }
                }

                // Breakdown rows ranked by the active metric.
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    metrics.entries.forEachIndexed { idx, entry ->
                        val row = entry.row
                        val barColor = colors.chartSeries[idx % colors.chartSeries.size]
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            UsageRow(
                                largeItemsPerRow = 2,
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                AgentMark(agentId = row.key, size = 16.dp)
                                Text(
                                    text = agentNameMap[row.key] ?: row.key,
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                    maxLines = usageLineLimit,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = formatBreakdownPrimaryValue(entry, metric, scope, currency),
                                    style = YuyuType.facts.copy(
                                        fontWeight = if (entry.isUnpriced) FontWeight.Medium else FontWeight.SemiBold,
                                    ).tabular,
                                    color = if (entry.isUnpriced) colors.ink3 else colors.ink,
                                )
                            }
                            UsageRow(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(5.dp)
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(colors.subtle),
                                ) {
                                    if (!entry.isUnpriced && entry.barRelativeToTotal > 0f) {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth(entry.barRelativeToTotal.coerceAtLeast(0.02f))
                                                .fillMaxHeight()
                                                .clip(RoundedCornerShape(999.dp))
                                                .background(barColor),
                                        )
                                    }
                                }
                                Text(
                                    text = formatBreakdownAgentMeta(entry, metrics.kind),
                                    style = YuyuType.tag.tabular,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }
            }

            BreakdownCoverageNotice(metrics = metrics)
        }
    }
}

@Composable
private fun RankedBreakdownCard(
    title: String,
    rows: List<BreakdownRow>,
    expanded: Boolean,
    onToggleExpand: () -> Unit,
    metric: UsageMetric,
    currency: String,
    scope: UsageScope,
    hasUnpricedTokens: Boolean,
    isZh: Boolean,
    emptyName: String,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val folded = remember(rows) { UsageCalendar.fold(rows) }
    val metrics = remember(rows, metric, scope, hasUnpricedTokens) {
        computeBreakdownMetrics(
            rows = rows,
            metric = metric,
            scope = scope,
            hasUnpricedTokensInScope = hasUnpricedTokens,
        )
    }
    val displayEntries = if (expanded) metrics.entries else metrics.entries.take(folded.rows.size)

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
                Text(
                    text = "${formatMetricBadgeLabel(metric, scope)} · ${rows.size}",
                    style = YuyuType.facts.tabular,
                    color = colors.ink3,
                )
            }

            displayEntries.forEachIndexed { idx, entry ->
                val row = entry.row
                val barColor = colors.share[idx % colors.share.size]
                val displayLabel = row.name?.takeIf { it.isNotBlank() } ?: emptyName

                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = displayLabel,
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = usageLineLimit,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = formatBreakdownPrimaryValue(entry, metric, scope, currency),
                            style = YuyuType.facts.copy(
                                fontWeight = if (entry.isUnpriced) FontWeight.Medium else FontWeight.SemiBold,
                            ).tabular,
                            color = if (entry.isUnpriced) colors.ink3 else colors.ink,
                        )
                        if (metrics.kind != UsageMetric.Kind.TOKENS) {
                            Text(
                                text = YuyuStrings.tf("%@ tokens", formatCompactNumber(row.total.toDouble())),
                                style = YuyuType.tag.tabular,
                                color = colors.ink3,
                            )
                        }
                    }

                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(6.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(colors.subtle),
                        ) {
                            if (!entry.isUnpriced && entry.barRelativeToMax > 0f) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth(entry.barRelativeToMax.coerceAtLeast(0.02f))
                                        .fillMaxHeight()
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(barColor),
                                )
                            }
                        }
                        Text(
                            text = formatBreakdownShare(entry.share),
                            style = YuyuType.tag.tabular,
                            color = colors.ink3,
                            modifier = Modifier.widthIn(min = 40.dp),
                            textAlign = TextAlign.End,
                        )
                    }
                }
            }

            // Folded remainder row and expand/collapse toggle.
            val rest = folded.rest
            if (rest != null) {
                UsageRow(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(onClick = onToggleExpand)
                        .padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = if (expanded) {
                            trU(isZh, "Show less", "收起")
                        } else {
                            trU(isZh, "Show ${rest.count} more", "展开其余 ${rest.count} 项")
                        },
                        style = YuyuType.buttonSmall.tabular,
                        color = colors.control,
                    )
                    if (!expanded) {
                        Text(
                            text = formatBreakdownRestValue(rest, metric, scope, currency),
                            style = YuyuType.facts.tabular,
                            color = colors.ink3,
                        )
                    }
                }
            }

            BreakdownCoverageNotice(metrics = metrics)
        }
    }
}

@Composable
private fun BreakdownCoverageNotice(metrics: BreakdownCardMetrics) {
    val note = when {
        metrics.hasNoCostData ->
            YuyuStrings.t("No pricing data for these items. Switch to Tokens to compare shares.")
        metrics.hasPartialCostCoverage ->
            YuyuStrings.t("Shares reflect known estimated cost only; unpriced usage is excluded.")
        else -> null
    }
    if (note != null) {
        Text(
            text = note,
            style = YuyuType.tag,
            color = Palette.colors.ink3,
        )
    }
}

// ============================================================================
// 24 小时活跃时段分布柱图（自定义 Canvas 24 柱 + 0h/6h/12h/18h/24h 刻度）
// ============================================================================

@Composable
private fun TimeOfDayChartCard(
    values: List<Double>,
    busiest: Pair<Int, Double>?,
    selectedHour: Int?,
    onSelectHour: (Int?) -> Unit,
    metric: UsageMetric,
    currency: String,
    scope: UsageScope,
    hasUsageTokens: Boolean,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val maxVal = remember(values) { (values.maxOrNull() ?: 0.0).coerceAtLeast(1e-6) }
    val peakSet = remember(busiest) {
        if (busiest == null) emptySet()
        else (0 until 9).map { (busiest.first + it) % 24 }.toSet()
    }
    var canvasW by remember { mutableIntStateOf(1) }

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = trU(isZh, "Time of day", "24 小时活跃时段"),
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                    )
                    if (selectedHour != null && selectedHour in values.indices) {
                        val hStr = "%02d:00–%02d:00".format(Locale.US, selectedHour, (selectedHour + 1) % 24)
                        Text(
                            text = "$hStr · ${formatMetricValue(values[selectedHour], metric, scope, currency)}",
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium).tabular,
                            color = colors.primaryInk,
                        )
                    } else if (busiest != null) {
                        val startH = busiest.first
                        val endH = (startH + 9) % 24
                        val pct = (busiest.second * 100.0).roundToInt()
                        Text(
                            text = trU(
                                isZh,
                                "Peak %02d:00–%02d:00 · $pct%%".format(Locale.US, startH, endH),
                                "主力时段 %02d:00–%02d:00 · 占 $pct%%".format(Locale.US, startH, endH),
                            ),
                            style = YuyuType.facts.tabular,
                            color = colors.ink3,
                        )
                    }
                }
                if (selectedHour != null) {
                    Text(
                        text = trU(isZh, "Clear", "清除"),
                        style = YuyuType.tag,
                        color = colors.control,
                        modifier = Modifier.clickable { onSelectHour(null) },
                    )
                } else {
                    YuyuTag(
                        text = formatMetricBadgeLabel(metric, scope),
                        color = colors.ink2,
                        background = colors.subtle,
                        borderColor = colors.line,
                    )
                }
            }

            if (values.all { it <= 0.0 }) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(104.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (metric == UsageMetric.COST && hasUsageTokens) {
                            YuyuStrings.t("No cost in this range.")
                        } else {
                            trU(isZh, "No hourly distribution yet", "暂无时段分布数据")
                        },
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            } else {
                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(112.dp)
                        .onSizeChanged { canvasW = max(1, it.width) }
                        .pointerInput(values.size) {
                            detectTapGestures { offset ->
                                val idx = ((offset.x / canvasW.toFloat()) * 24f).toInt().coerceIn(0, 23)
                                onSelectHour(if (idx == selectedHour) null else idx)
                            }
                        },
                ) {
                    val w = size.width
                    val h = size.height
                    val topPad = 8.dp.toPx()
                    val bottomPad = 4.dp.toPx()
                    val plotH = (h - topPad - bottomPad).coerceAtLeast(10f)
                    val slotW = w / 24f
                    val barW = (slotW * 0.68f).coerceAtLeast(3.dp.toPx())
                    val radius = CornerRadius(3.dp.toPx())

                    // 基线
                    drawLine(
                        color = colors.lineSubtle,
                        start = Offset(0f, topPad + plotH),
                        end = Offset(w, topPad + plotH),
                        strokeWidth = 1.dp.toPx(),
                    )

                    // 24 根小时柱
                    for (hour in 0 until 24) {
                        val v = values.getOrElse(hour) { 0.0 }
                        val x = slotW * hour + (slotW - barW) / 2f
                        val isPeak = hour in peakSet
                        val isSelected = selectedHour == hour

                        // 最忙时段淡色底带
                        if (isPeak) {
                            drawRect(
                                color = colors.todPeak.copy(alpha = 0.07f),
                                topLeft = Offset(slotW * hour, topPad),
                                size = Size(slotW, plotH),
                            )
                        }

                        if (v > 0.0) {
                            val bh = ((v / maxVal) * plotH).toFloat().coerceAtLeast(2.dp.toPx())
                            val baseColor = if (isPeak) colors.todPeak else colors.todBar
                            val barAlpha = if (selectedHour != null && !isSelected) 0.35f else 1f
                            drawRoundRect(
                                color = baseColor.copy(alpha = barAlpha),
                                topLeft = Offset(x, topPad + plotH - bh),
                                size = Size(barW, bh),
                                cornerRadius = radius,
                            )
                        }
                    }
                }

                // 0h / 6h / 12h / 18h / 24h 刻度栏
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    val isZh = YuyuStrings.isChinese()
                    listOf(0, 6, 12, 18, 24).forEach { hour ->
                        Text(
                            text = if (isZh) "${hour}时" else "${hour}h",
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                    }
                }
            }
        }
    }
}

// ============================================================================
// 全年 53 周 × 7 天四档活跃度热力图（横向滚动 + 点击弹窗/气泡 + 连胜统计）
// ============================================================================

@Composable
private fun YearActivityHeatmapCard(
    days: List<DayTotal>,
    levels: List<Int>,
    streaks: com.anzhiyu.yuyucode.kit.model.Streaks,
    busiestWeekday: Pair<Int, Double>?,
    selectedDay: DayTotal?,
    onSelectDay: (DayTotal?) -> Unit,
    agentNameMap: Map<String, String>,
    metric: UsageMetric,
    currency: String,
    scope: UsageScope,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val scrollState = rememberScrollState()
    val zone = remember { ZoneId.systemDefault() }

    // 首次加载完热力图自动滚动至最右侧（最新日期）
    LaunchedEffect(days.size) {
        if (days.isNotEmpty()) {
            delay(50)
            scrollState.scrollTo(scrollState.maxValue)
        }
    }

    // 组织为按周分列的二维结构（每列最多 7 天）
    val columns = remember(days, levels) {
        val totalWeeks = ceil(days.size / 7.0).toInt()
        List(totalWeeks) { col ->
            List(7) { row ->
                val idx = col * 7 + row
                if (idx in days.indices) {
                    HeatCell(day = days[idx], level = levels.getOrElse(idx) { 0 })
                } else {
                    null
                }
            }
        }
    }

    // 识别每列是否开启了新月份，用于顶部月份标注
    val monthLabels = remember(columns, isZh) {
        var prevMonth = -1
        val fmt = DateTimeFormatter.ofPattern(if (isZh) "M月" else "MMM", if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH)
        columns.map { col ->
            val firstDay = col.firstOrNull { it != null }?.day?.day
            if (firstDay != null) {
                val ld = Instant.ofEpochMilli(firstDay.toLong()).atZone(zone).toLocalDate()
                if (ld.monthValue != prevMonth) {
                    prevMonth = ld.monthValue
                    ld.format(fmt)
                } else {
                    ""
                }
            } else {
                ""
            }
        }
    }

    val cellSize = if (largeUsageText) 20.dp else 12.dp
    val monthHeight = if (largeUsageText) 20.dp else 15.dp
    val cellGap = 3.dp

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = trU(isZh, "Activity · Past year", "全年活跃热力图"),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                )
                // 4 档色阶图例（Less -> More）
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Text(
                        text = trU(isZh, "Less", "少"),
                        style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                        color = colors.faint,
                    )
                    colors.activity.forEach { swatch ->
                        Box(
                            modifier = Modifier
                                .size(9.dp)
                                .clip(RoundedCornerShape(2.dp))
                                .background(swatch),
                        )
                    }
                    Text(
                        text = trU(isZh, "More", "多"),
                        style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                        color = colors.faint,
                    )
                }
            }

            // 点击某天方格弹出的该日汇总气泡
            if (selectedDay != null) {
                val dateLabel = formatDateFull(selectedDay.day, isZh)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.primaryBg)
                        .border(0.5.dp, colors.control.copy(alpha = 0.28f), RoundedCornerShape(10.dp))
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = dateLabel,
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold).tabular,
                            color = colors.primaryInk,
                        )
                        Text(
                            text = "×",
                            style = YuyuType.buttonSmall,
                            color = colors.ink3,
                            modifier = Modifier.clickable { onSelectDay(null) },
                        )
                    }
                    val costMode = metric.kind(scope) == UsageMetric.Kind.COST
                    val amounts = if (costMode) {
                        selectedDay.parts.cost?.let { listOf(formatUsageCost(it, currency)) }
                            ?: listOf(YuyuStrings.t("Unpriced"))
                    } else {
                        selectedDay.parts.pricedCurrencies.mapNotNull { (code, parts) ->
                            parts.cost?.let { formatUsageCost(it, code) }
                        }
                    }
                    val costPart = if (amounts.isEmpty()) "" else amounts.joinToString(" · ", prefix = " · ")
                    Text(
                        text = if (selectedDay.total > 0) {
                            "${formatCompactNumber(selectedDay.total.toDouble())} tokens$costPart" // not a count: shortened, such as 1.2M
                        } else {
                            trU(isZh, "No recorded usage on this day", "当日无用量记录")
                        },
                        style = YuyuType.facts.tabular,
                        color = colors.ink,
                    )
                    if (selectedDay.byAgent.isNotEmpty()) {
                        val agentsLine = selectedDay.byAgent.entries
                            .sortedByDescending { it.value }
                            .joinToString(" · ") { (aid, t) ->
                                "${agentNameMap[aid] ?: aid} ${formatCompactNumber(t.toDouble())}"
                            }
                        Text(
                            text = agentsLine,
                            style = YuyuType.tag.tabular,
                            color = colors.ink2,
                            maxLines = if (largeUsageText) Int.MAX_VALUE else 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            // 热力图主体：左侧星期刻度 + 右侧可横向滚动的 53 周方格矩阵
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                // 左侧周几标签（留出顶部月份高度）
                Column(
                    modifier = Modifier.padding(top = monthHeight + cellGap),
                    verticalArrangement = Arrangement.spacedBy(cellGap),
                ) {
                    val weekdayShort = if (isZh) {
                        listOf("日", "一", "二", "三", "四", "五", "六")
                    } else {
                        listOf("S", "M", "T", "W", "T", "F", "S")
                    }
                    val firstDow = remember { UsageCalendar().firstWeekday }
                    for (r in 0 until 7) {
                        val label = if (r % 2 == 1) weekdayShort[(firstDow + r) % 7] else ""
                        Box(modifier = Modifier.height(cellSize), contentAlignment = Alignment.CenterEnd) {
                            Text(
                                text = label,
                                style = YuyuType.tag.copy(fontSize = 9.sp),
                                color = colors.faint,
                            )
                        }
                    }
                }

                // 53 列横向滚动矩阵
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .horizontalScroll(scrollState),
                    horizontalArrangement = Arrangement.spacedBy(cellGap),
                ) {
                    columns.forEachIndexed { colIdx, col ->
                        Column(verticalArrangement = Arrangement.spacedBy(cellGap)) {
                            Box(modifier = Modifier.height(monthHeight), contentAlignment = Alignment.CenterStart) {
                                val m = monthLabels.getOrElse(colIdx) { "" }
                                if (m.isNotEmpty()) {
                                    Text(
                                        text = m,
                                        style = YuyuType.tag.copy(fontSize = 9.sp).tabular,
                                        color = colors.ink3,
                                        maxLines = 1,
                                    )
                                }
                            }
                            col.forEach { cell ->
                                if (cell == null) {
                                    Spacer(Modifier.size(cellSize))
                                } else {
                                    val isSelected = selectedDay?.day == cell.day.day
                                    val swatch = colors.activity[cell.level.coerceIn(0, colors.activity.lastIndex)]
                                    Box(
                                        modifier = Modifier
                                            .size(cellSize)
                                            .clip(RoundedCornerShape(3.dp))
                                            .background(swatch)
                                            .then(
                                                if (isSelected) {
                                                    Modifier.border(1.5.dp, colors.ink, RoundedCornerShape(3.dp))
                                                } else {
                                                    Modifier
                                                },
                                            )
                                            .clickable {
                                                onSelectDay(if (isSelected) null else cell.day)
                                            },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 底部连胜天数与最忙星期统计
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = trU(isZh, "Current streak: ${streaks.current}d", "当前连续 ${streaks.current} 天"),
                    style = YuyuType.tag.tabular,
                    color = colors.ink2,
                )
                streaks.longest?.let { longest ->
                    Text(
                        text = trU(isZh, "Longest: ${longest.days}d", "最长 ${longest.days} 天"),
                        style = YuyuType.tag.tabular,
                        color = colors.ink3,
                    )
                }
                busiestWeekday?.let { (dow, share) ->
                    val wdName = weekdayLabel(dow, isZh)
                    Text(
                        text = trU(
                            isZh,
                            "Peak $wdName (${(share * 100.0).roundToInt()}%)",
                            "最忙$wdName (${(share * 100.0).roundToInt()}%)",
                        ),
                        style = YuyuType.tag.tabular,
                        color = colors.ink3,
                    )
                }
            }
        }
    }
}

private data class HeatCell(
    val day: DayTotal,
    val level: Int,
)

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
    val cards = remember(allHosts, hostSnapshots) { buildPlanCards(allHosts) }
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
                                    feedback = err.message ?: trU(isZh, "Request failed", "请求失败")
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

private fun formatTrendBarDate(bar: TrendBar, unit: TrendUnit, isZh: Boolean): String {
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

private fun formatAxisTick(ms: Double, unit: TrendUnit, isZh: Boolean): String {
    val zone = ZoneId.systemDefault()
    val locale = if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH
    val zdt = Instant.ofEpochMilli(ms.toLong()).atZone(zone)
    return when (unit) {
        TrendUnit.HOUR -> zdt.format(DateTimeFormatter.ofPattern("HH:mm", locale))
        TrendUnit.MONTH -> zdt.format(DateTimeFormatter.ofPattern(if (isZh) "yy/M" else "MMM yy", locale))
        else -> zdt.format(DateTimeFormatter.ofPattern(if (isZh) "M/d" else "MMM d", locale))
    }
}

private fun weekdayLabel(dow: Int, isZh: Boolean): String {
    val names = if (isZh) {
        listOf("周日", "周一", "周二", "周三", "周四", "周五", "周六")
    } else {
        listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
    }
    return names.getOrElse(dow) { "" }
}
