package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarOverlayPadding
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarScrollReporter
import com.anzhiyu.yuyucode.android.ui.common.LocalUsageTopBarRefreshState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.rememberLazyListScrolledState
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.composer.localizedPlanLimitLabel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.*
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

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

@androidx.compose.runtime.Immutable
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
    val staleLimits: List<PlanLimit> = emptyList(),
    val verification: AgentStatus.LimitsErrorAction? = null,
) {
    val balanceTotal: BalanceTotal? get() = balances.total

    // A merged account can get its latest limits and its reset credits from different computers.
    val resetSource: PlanCardHostRef? get() = resets?.let { credits ->
        hosts.singleOrNull { it.hostId == credits.hostId && it.agentId == credits.agentId }
    }
    val canSpendReset: Boolean get() = resets?.spendable == true && resetSource?.isOnline == true
}

/** 跨筛选主机收集并归并套餐限额卡片（复用共享 `summarizePlanLimitSources`，与设置页预览严格同源）。 */
internal fun buildPlanCards(
    hosts: List<HostModel>,
    states: Map<String, com.anzhiyu.yuyucode.android.app.HostUiState> = hosts.associate { it.id to it.state.value },
    routeKey: (String) -> String = ::planRouteKey,
): List<PlanCardItem> {
    val hostsById = hosts.associateBy { it.id }
    val lookup = hosts.associate { it.id to states.getValue(it.id).agents.associateBy { agent -> agent.id } }
    val families = lookup.values.flatMap { it.values }.filter { it.harnessName != null }
        .associate { (it.harnessId ?: it.id.substringBefore('~')) to it.harnessName }
    val sources = summarizePlanLimitSources(
        hosts = hosts.map { HostPlanSnapshot(hostId = it.id, agents = states.getValue(it.id).agents) },
        includeUnreported = true,
    )
    return sources.map { source ->
        val primary = lookup[source.primaryHostId]?.get(source.agentId)
        PlanCardItem(
            cardKey = if (subscriptionPlansEnabled) routeKey(source.cardKey) else source.cardKey,
            status = source.status,
            staleLimits = primary?.limits.orEmpty().takeIf {
                source.status.errors.isNotEmpty() && source.limits.isEmpty() && !source.status.unavailable
            }.orEmpty(),
            verification = source.hostAgentRefs.firstNotNullOfOrNull { (h, a) ->
                lookup[h]?.get(a)?.limitsErrorAction?.takeIf { it.kind == "verify-account" }
            },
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
                val hState = states.getValue(host.id)
                val agentStatus = lookup[hostId]?.get(agentId)
                val harnessKey = agentStatus?.harnessId ?: agentId.substringBefore('~')
                val harnessName = agentStatus?.harnessName ?: families[harnessKey] ?: lookup[hostId]?.get(harnessKey)?.name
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
// Usage statistics, plan quota and provider balances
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
    val knownHosts by app.state.collectSliceAsState { it.hosts }
    val currentHost by app.state.collectSliceAsState { it.hostFilter }
    val displayMode by app.state.collectSliceAsState { it.planLimitDisplayMode }
    val scope = rememberCoroutineScope()
    var zone by remember { mutableStateOf(ZoneId.systemDefault()) }
    val cal = remember(zone) { UsageCalendar(zoneId = zone) }

    // Filter state: computer, agent, scope, time range, metric (persisted across visits)
    val effectiveHostId = hostIdFilter ?: currentHost
    // An earlier login can have cached usage for the same host ID.
    val usageCache = if (fromSubscription) remember(app.usageCache) { UsageSessionCacheStore() } else app.usageCache
    val allHosts = if (fromSubscription) knownHosts.filter { it.id == hostIdFilter } else knownHosts
    val targetHosts = remember(allHosts, effectiveHostId) {
        if (effectiveHostId == null) allHosts else allHosts.filter { it.id == effectiveHostId }
    }

    val prefs = remember(app) { app.context.getSharedPreferences("usage", 0) }
    val hidden by usageNamesHidden(prefs)
    val toggle = { prefs.edit().putBoolean("usageHideAccountNames", !hidden).apply() }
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
        mutableStateOf(HeatSelection(null))
    }

    // Observe each target host's state stream for live plan limits and connectivity changes
    val states = usageHostStates(knownHosts)
    val hostStatesKey = remember(states, targetHosts) { targetHosts.map { states.getValue(it.id) } }
    val pinnedAccount = if (pinnedAgent != null) hostStatesKey.singleOrNull()?.agents?.singleOrNull {
        it.id == pinnedAgent && it.planKey(effectiveHostId.orEmpty()) == accountPlanKey
    } else null
    val aliases = usageAliases(prefs, knownHosts, pageState.pageSnapshot?.summary?.agents.orEmpty(), states)
    val unmasked = remember(targetHosts, hostStatesKey, pinnedAgent, accountPlanKey) {
        buildPlanCards(targetHosts, states, aliases::routeKey).filter { pinnedAgent == null || it.cardKey == accountPlanKey }
    }
    val planCards = remember(unmasked, hidden, aliases) {
        if (hidden) unmasked.map(aliases::mask) else unmasked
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
    val days = remember(activeSnapshot, selectedAgentFilter) {
        activeSnapshot?.dayTotals(selectedAgentFilter).orEmpty()
    }
    val allDayTotals = remember(activeSnapshot, selectedAgentFilter, summary, chartCurrency) {
        if (chartCurrency == null) days
        else activeSnapshot?.let { cal.dayTotals(summary, it.starts, selectedAgentFilter) }.orEmpty()
    }
    val overviewFigures = remember(days, activeDayRange) { cal.figures(days, activeDayRange) }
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
    val agentOrder = remember(hostStatesKey, summary) {
        (hostStatesKey.flatMap { h -> h.agents.listedAgents().map { it.id } } + summary.agents +
            summary.days.map { it.agentId }).distinct()
    }
    val agentNameMap = remember(hostStatesKey, langVersion, hidden, aliases, agentOrder) {
        val names = hostStatesKey.flatMap { it.agents }.associate { it.id to it.name }
        agentOrder.associateWith { id ->
            if (hidden) aliases.byId[id] ?: usageHarness(id) else names[id] ?: id
        }
    }
    val seriesAgents = remember(trendSeries, agentOrder) {
        UsageCalendar.series(trendSeries.bars, agentOrder)
    }
    val trendFigures = remember(allDayTotals, activeDayRange, metric, usageScope, seriesAgents, hiddenAgents) {
        if (hiddenAgents.isEmpty()) figures
        else cal.trendFigures(allDayTotals, activeDayRange, metric, usageScope, seriesAgents, hiddenAgents)
    }
    LaunchedEffect(trendFigures == null) {
        if (trendFigures == null) selectedTrendIndex = null
    }
    val agentRows = remember(summary, selectedAgentFilter, metric, usageScope, allDayTotals, activeDayRange) {
        UsageCalendar.agentRows(summary, selectedAgentFilter, metric, usageScope, allDayTotals, activeDayRange)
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
    val usedDaysSet = remember(currentSnapshot, pinnedAgent, showCustomRangeSheet) {
        if (!showCustomRangeSheet) emptySet() else currentSnapshot?.dayTotals(pinnedAgent)?.filter { it.total > 0L }?.map { it.day }?.toSet().orEmpty()
    }

    val fromComputer = statuses.any { it.fromComputer }
    val activeFilterCount = (if (selectedAgentFilter != null) 1 else 0) +
        (if (selectedScope == UsageScope.KETTU && fromComputer) 1 else 0) +
        (if (metric != UsageMetric.TOKENS) 1 else 0) +
        (if (hostIdFilter == null && effectiveHostId != null) 1 else 0)

    val exportDays = remember(days, activeDayRange, behind) {
        if (behind || days.isEmpty()) null else days.filter { it.day >= activeDayRange.from && it.day < activeDayRange.to }
    }
    val export = usageExport(app, exportDays)
    val targetHostIds = remember(targetHosts) { targetHosts.map { it.id } }
    // Only a current-day reading for the active data source can fill the top summary tile.
    val topSummary = remember(
        targetHostIds,
        selectedScope,
        todayMs,
        pinnedAgent,
        selectedAgentFilter,
        pageState.todayByHost,
        pageState.todayScope,
        pageState.snapshotKey,
        activeSnapshot,
        days,
        cal,
    ) {
        resolveUsageTopSummary(
            targetHostIds = targetHostIds,
            selectedScope = selectedScope,
            todayMs = todayMs,
            pinnedAgent = pinnedAgent,
            selectedAgentFilter = selectedAgentFilter,
            pageState = pageState,
            activeSnapshot = activeSnapshot,
            days = days,
            cal = cal,
        )
    }
    val recentDays = topSummary.recentDays
    val plans = remember(prefs) { QuotaListState(prefs) }
    val accounts = accountRows(planCards, nowMs, targetHosts.any { it.isOnline && !it.hasAuthoritativeAgents } || syncing)
    val rows = orderedAccounts(accounts, plans, nowMs)
    val pageAccounts = remember(rows) { rows.map { it.account } }
    val quotaTitle = remember(pageAccounts, displayMode) {
        QuotaSummaryData(pageAccounts, displayMode.showsRemaining)
    }
    val directory = remember(rows, nowMs) { QuotaDirectory(rows, nowMs) }
    val preview = remember(directory, plans.kind, plans.group, plans.sort) { directory.preview(plans) }
    val maxColumns = usageColumns()
    val providers = remember(hostStatesKey, pinnedAgent) {
        UsageProviders(if (pinnedAgent == null) hostStatesKey else emptyList())
    }
    val home = providers.home(planCards, hostStatesKey)
    val showsProviders = home.showsProviders
    val retrying = remember { mutableStateSetOf<String>() }
    val retryBalance = balanceRetry(scope, retrying, read = { target ->
        app.hostById(target.hostId)?.refreshUsageBalance(target.provider)
    }) { name ->
        balanceRefreshFailure(listOf(name), isZh)?.let { app.showToast(it) }
    }
    fun triggerManualSync() {
        val online = targetHosts.filter { it.isOnline }
        if (online.isEmpty() || syncing) return
        val targets = if (pinnedAgent == null) online.map { it.state.value } else emptyList()
        syncing = true
        scope.launch {
            try {
                val failed = refreshUsageBalances(targets, sync = {
                    coordinator.refreshUsage(online, pinnedAgent, plans.visible.toSet())
                }) { state, provider ->
                    app.hostById(state.id)?.refreshUsageBalance(provider, state.onlineEpoch)
                }
                balanceRefreshFailure(failed, isZh)?.let { app.showToast(it) }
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
    if (accountAgentId == null && accountPlanKey == null && !fromSubscription) {
        LaunchedEffect(quota) { prefs.edit().putBoolean("quota", quota).apply() }
    }
    val statsList = rememberLazyListState()
    val quotaList = rememberLazyListState()
    val listState = if (quota) quotaList else statsList
    val listScrolled by rememberLazyListScrolledState(listState)
    LaunchedEffect(listScrolled, reportTopBarScrolled) { reportTopBarScrolled?.invoke(listScrolled) }
    val lastPlanRead = remember(planCards) { planCards.mapNotNull { it.readAt }.maxOrNull() }
    val lastRead = if (quota && showsProviders) providers.lastRead else if (quota) lastPlanRead
        else targetHosts.mapNotNull { usageCache.lastReadAtMs(it.id) ?: pageState.cachedAt[it.id] }.maxOrNull()
            ?: statuses.mapNotNull { it.syncedAt }.maxOrNull()
    val subtitle = listOfNotNull(
        if (!quota && usageRange !in UsageRange.segments) formatDayRangeLabel(activeDayRange, isZh) else null,
        lastRead?.let {
            when {
                !anyOnline -> readClock.lastRead(it, true)
                nowMs - it < 60_000 -> words("Just now", "刚刚")
                else -> readClock.lastRead(it, false)
            }
        },
    ).joinToString(" · ")
    val title: @Composable () -> Unit = {
        UsageTitle(app, onNavigate, YuyuStrings.t("Usage"),
            when {
                pinnedAgent != null -> agentNameMap[pinnedAgent] ?: usageHarness(pinnedAgent)
                knownHosts.size <= 1 -> words("All computers", "所有电脑")
                else -> targetHosts.singleOrNull()?.state?.value?.name ?: words("All computers", "所有电脑")
            }, hostIdFilter != null, subtitle) {
            scope.launch { listState.animateScrollToItem(0) }
        }
    }

    val actions: @Composable () -> Unit = {
        UsageButtons(hidden, toggle, anyOnline && !syncing, syncing, ::triggerManualSync)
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
        modifier = Modifier.fillMaxSize().background(colors.app)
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
                verticalArrangement = Arrangement.spacedBy(if (quota) 0.dp else 14.dp),
            ) {
                item(key = "usage_overview") {
                    UsageSummaryCards(
                        days = recentDays,
                        today = topSummary.today,
                        loading = loading,
                        title = quotaTitle,
                        preview = preview,
                        count = rows.size,
                        providers = providers,
                        home = home,
                        left = displayMode.showsRemaining,
                        now = nowMs,
                        quota = quota,
                        onSelect = { quota = it },
                    )
                }
                if (targetHosts.any { !it.isOnline || it.id in pageState.hostErrors } ||
                    (!quota && targetHosts.size > 1 && pageState.readingHosts.isNotEmpty() && !behind)) {
                    item(key = "usage_host_status") { UsageHostStatus(targetHosts, pageState, readClock, hidden) }
                }
                if (quota) {
                    if (rows.isNotEmpty()) {
                        if (rows.size > 16) quotaDirectory(app, directory, quotaTitle.counts, plans, displayMode.showsRemaining, listState, onNavigate)
                        else quotaTiles(app, rows, plans, nowMs, displayMode.showsRemaining, maxColumns, listState,
                            { activeResetCard = it }, onNavigate)
                        if (planCards.any { !it.status.unavailable && it.status.subscription?.date?.source == "estimated" }) {
                            item("approximate") {
                                UsageCaption(YuyuStrings.t("Approximate dates are based on the start date. Check the provider’s website. Tap an account to edit."),
                                    Modifier.padding(horizontal = 20.dp).padding(top = 10.dp))
                            }
                        }
                    }
                    balances(app, providers, showsProviders,
                        currentSnapshot.takeIf { selectedScope == UsageScope.COMPUTER && !pageState.includesDisk },
                        maxColumns, onNavigate, retrying, retryBalance) {
                        selectedAgentFilter = null
                        metric = UsageMetric.COST
                        usageRange = UsageRange.Days(30)
                        quota = false
                    }
                    if (rows.isNotEmpty()) item("quota-note") {
                        UsageCaption(words("Agents using API keys or custom providers only appear in usage statistics.",
                            "用 API 密钥或自定义服务商的智能体没有套餐，只出现在用量统计里。"), Modifier.padding(20.dp), 12)
                    }
                    if (subscriptionPlansEnabled && planCards.isEmpty() && !showsProviders) {
                        item(key = "plans_empty") {
                            val message = when {
                                home == QuotaHome.UNREAD -> words("Couldn’t read plan limits", "没读到套餐额度")
                                home == QuotaHome.READING || loading -> YuyuStrings.t("Reading plan limits…")
                                targetHosts.any { !it.isOnline } -> YuyuStrings.t("Plan limits unavailable while offline")
                                else -> YuyuStrings.t("No plan limits yet")
                            }
                            Text(message, Modifier.padding(horizontal = 20.dp),
                                style = YuyuType.facts, color = colors.ink3)
                        }
                    }
                } else {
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
                                            selectedAgentFilter?.let { agentNameMap[it] ?: if (hidden) usageHarness(it) else it }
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
                                    if (export != null) {
                                        val label = words("Export", "导出")
                                        Box(Modifier.clickable(onClick = export).padding(horizontal = 8.dp, vertical = 4.dp)) {
                                            YuyuIconView(YuyuIcon.Download, size = 16.dp, tint = colors.ink2, contentDescription = label)
                                        }
                                    }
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
                            InteractiveTrendChartCard(
                                loadingHours = !behind && pageState.loadingHours,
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
                                selectedIndex = selectedTrendIndex.takeIf { trendFigures != null },
                                onSelectIndex = { if (!behind) selectedTrendIndex = it },
                                figures = trendFigures,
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
                                selectedDay = selectedHeatDay.resolve(heatDayTotals),
                                onSelectDay = { if (!behind) selectedHeatDay = HeatSelection(it) },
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
    }

    AccountSearch(app, rows, plans, displayMode.showsRemaining, onNavigate)
    QuotaDrawer(app, plans, accounts, nowMs, displayMode.showsRemaining, { activeResetCard = it }, onNavigate)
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

    if (showFilterSheet) {
        UsageFilterSheet(
            hosts = allHosts,
            hostLocked = hostIdFilter != null,
            selectedHostId = effectiveHostId,
            onSelectHost = { id ->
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

    val resetCard = activeResetCard?.let { active -> planCards.find { it.cardKey == active.cardKey } }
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
// Read status, date controls and account details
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
                if (hosts.size > 1) {
                    HostSystemIcon(system = hState.platform, size = 13.dp, tint = colors.ink3)
                    Text(hState.name, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2, maxLines = usageLineLimit)
                }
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
internal fun PlanLimitDisplaySwitch(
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

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(text = trU(isZh, "Chart metric", "图表指标"), style = YuyuType.section, color = colors.ink3)
                YuyuSegmentedControl(
                    options = trendMetrics(scope, isZh),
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

internal fun trU(isZh: Boolean, en: String, zh: String): String = if (isZh) zh else en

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

private fun formatDayRangeLabel(range: DayRange, isZh: Boolean): String {
    val zone = ZoneId.systemDefault()
    val start = Instant.ofEpochMilli(range.from.toLong()).atZone(zone).toLocalDate()
    val end = Instant.ofEpochMilli((range.to - 1.0).toLong()).atZone(zone).toLocalDate()
    val fmt = DateTimeFormatter.ofPattern(if (isZh) "M月d日" else "MMM d", Locale.ENGLISH)
    if (start == end) return start.format(fmt)
    val through = if (start.month == end.month && start.year == end.year)
        DateTimeFormatter.ofPattern(if (isZh) "d日" else "d", Locale.ENGLISH) else fmt
    return "${start.format(fmt)}–${end.format(through)}"
}

internal class HeatSelection(selected: DayTotal?) {
    private val day = selected?.day
    fun resolve(days: List<DayTotal>) = day?.let { date -> days.firstOrNull { it.day == date } }
}

internal data class UsageTopSummary(
    val recentDays: List<DayTotal>,
    val today: Long?,
)

internal fun resolveUsageTopSummary(
    targetHostIds: List<String>,
    selectedScope: UsageScope,
    todayMs: Double,
    pinnedAgent: String?,
    selectedAgentFilter: String?,
    pageState: UsagePageUiState,
    activeSnapshot: UsagePageSnapshot?,
    days: List<DayTotal>,
    cal: UsageCalendar,
): UsageTopSummary {
    val scopedSnapshot = activeSnapshot?.takeIf { pageState.snapshotKey?.scope == selectedScope }
    val recentDays = scopedSnapshot?.let { page ->
        val start = cal.addDays(-29, todayMs)
        val source = if (pinnedAgent == selectedAgentFilter) days else page.dayTotals(pinnedAgent)
        source.filter { it.day in start..todayMs }
    }.orEmpty()
    val cachedToday = if (pageState.todayScope == selectedScope) {
        targetHostIds.mapNotNull { hostId ->
            pageState.todayByHost[hostId]?.takeIf { it.dayMs == todayMs }?.total
        }.takeIf { it.isNotEmpty() }?.sumOf {
            if (pinnedAgent == null) it.total else it.byAgent[pinnedAgent] ?: 0L
        }
    } else {
        null
    }
    val todayFromSnapshot = recentDays.lastOrNull()
        ?.takeIf { it.day == todayMs && scopedSnapshot?.todayMs == todayMs }
        ?.total
    return UsageTopSummary(
        recentDays = recentDays,
        today = todayFromSnapshot ?: cachedToday,
    )
}
