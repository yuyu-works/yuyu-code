package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import kotlinx.coroutines.launch

@Composable
internal fun UsagePill(
    label: String, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, click: () -> Unit,
) {
    Row(modifier.clip(RoundedCornerShape(17.dp)).background(usageColors.track)
        .clickable(enabled = enabled, role = androidx.compose.ui.semantics.Role.Button, onClick = click)
        .heightIn(min = 34.dp).padding(horizontal = 13.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
        if (loading) DotMatrix(size = 14.dp, color = Palette.colors.ink3, animated = true)
        Text(label, fontSize = 13.5.sp, lineHeight = 17.sp, fontWeight = FontWeight.SemiBold,
            color = if (enabled) Palette.colors.ink else Palette.colors.ink3)
    }
}

@Composable
private fun CountHeading(title: String, count: Int, modifier: Modifier = Modifier) {
    Text(buildAnnotatedString {
        append(title)
        withStyle(SpanStyle(color = Palette.colors.ink3)) { append(usageFigures("  $count")) }
    }, modifier, color = Palette.colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
}

@Composable
private fun AttentionAction(app: AppModel, row: AccountRow, state: QuotaListState, navigate: (AppRoute) -> Unit) {
    val card = row.card
    val ref = card.hosts.firstOrNull { it.loginRequired } ?: card.hosts.firstOrNull()
    val url = card.billingUrl
    val context = LocalContext.current
    when {
        row.account.attention == "login" && ref != null -> UsagePill(words("Sign in again", "重新登录")) {
            state.searching = false
            navigate(AppRoute.AgentDetail(ref.hostId, ref.agentId))
        }
        row.failed && !row.unavailable -> {
            val actions = rememberSubscriptionActions(app)
            UsagePill(words("Retry", "重试"), enabled = !actions.press.waits && card.hosts.any { it.isOnline },
                loading = actions.press.shows) {
                if (actions.error == null) actions.run(card) else actions.retry(card)
            }
        }
        url != null -> UsagePill(words("Website", "打开官网")) { openExternalUrl(context, url) }
        else -> UsagePill(words("Details", "查看详情")) { state.searching = false; state.open(row) }
    }
}

internal val AccountRow.directoryNote: String
    get() = listOfNotNull(card.planTier, date, card.listAccountLabel).distinct().joinToString(" · ")

@Composable
private fun DirectoryEntry(
    app: AppModel, row: AccountRow, left: Boolean, first: Boolean, last: Boolean,
    state: QuotaListState, modifier: Modifier, navigate: (AppRoute) -> Unit,
) {
    VisiblePlan(row, state.visible)
    val card = row.card
    val a = row.account
    val sheet = RoundedCornerShape(if (first) 20.dp else 0.dp, if (first) 20.dp else 0.dp,
        if (last) 20.dp else 0.dp, if (last) 20.dp else 0.dp)
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(sheet).background(usageColors.card)
        .clickable { state.searching = false; state.open(row) }.padding(horizontal = 16.dp)) {
        val attention = a.kind == "need" || row.failed
        UsageRow(Modifier.fillMaxWidth().heightIn(min = 66.dp).padding(vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            AccountName(row, Modifier.weight(1f), 16, 26.dp) {
                if (attention) {
                    val status = if (a.attention == "soon" && !row.failed) {
                        val days = a.days ?: 0
                        if (days == 0) words("Ends today", "今天到期")
                        else words(CountForms.english("Ends in %lld {day|days}", days), "$days 天后到期")
                    } else row.message
                    val extra = if (row.failed && !row.unavailable) row.age else card.planTier
                    val tone = usageColors.status(row, usageColors.warn)
                    Text(buildAnnotatedString {
                        withStyle(SpanStyle(color = tone, fontWeight = FontWeight.Medium)) {
                            append(status)
                        }
                        if (!extra.isNullOrBlank()) append(" · $extra")
                    }, fontSize = 13.sp, lineHeight = 17.sp, color = Palette.colors.ink3)
                } else {
                    val note = row.directoryNote
                    if (note.isNotBlank()) UsageCaption(note)
                }
            }
            if (attention) AttentionAction(app, row, state, navigate)
            else Column(Modifier.weight(.84f), horizontalAlignment = Alignment.End) {
                val window = a.statusWindow
                val color = usageColors.status(row, Palette.colors.ink)
                val statusFirst = window == null || (a.kind in listOf("used", "early") && row.message.isNotBlank())
                if (statusFirst) {
                    Text(row.message, fontSize = 15.5.sp, lineHeight = 19.sp, fontWeight = FontWeight.SemiBold,
                        textAlign = androidx.compose.ui.text.style.TextAlign.End, color = color)
                } else if (window != null) {
                    val value = window.quotaText(left)
                    Text(value, style = usageNumber(16, value).copy(fontSize = 15.5.sp), color = color)
                }
                if (window != null) {
                    val note = buildAnnotatedString {
                        if (statusFirst) {
                            append("${window.name} ")
                            append(usageFigures(window.quotaText(left)))
                        } else append(listOf(window.name, row.message).filter { it.isNotEmpty() }.joinToString(" · "))
                    }
                    Text(note, fontSize = 12.5.sp, lineHeight = 16.sp, color = Palette.colors.ink3,
                        textAlign = androidx.compose.ui.text.style.TextAlign.End)
                }
            }
        }
        if (!last) HorizontalDivider(thickness = .5.dp, color = Palette.colors.lineSubtle)
    }
}

private fun LazyListScope.entries(
    app: AppModel, items: List<AccountRow>, state: QuotaListState, left: Boolean, navigate: (AppRoute) -> Unit,
    list: LazyListState? = null, hasHeader: Boolean = false, hasFooter: Boolean = false,
) {
    itemsIndexed(items, key = { _, row -> "entry-${row.id}" }, contentType = { _, _ -> "account" }) { i, row ->
        val modifier = if (list != null && !state.searching && state.sort == QuotaSort.CUSTOM) {
            Modifier.reorderAccount(i, 1, items.size, list, "entry-${row.id}", 0.dp) { from, to ->
                state.move(items, from, to)
            }
        } else Modifier
        DirectoryEntry(app, row, left, !hasHeader && i == 0, !hasFooter && i == items.lastIndex, state, modifier, navigate)
    }
}

@Composable
internal fun AccountSearch(
    app: AppModel, rows: List<AccountRow>, state: QuotaListState, left: Boolean, navigate: (AppRoute) -> Unit,
) {
    if (!state.searching) return
    var term by remember { mutableStateOf("") }
    val results = remember(term, rows) {
        rows.filter { row -> listOfNotNull(row.name, row.card.subtitle, row.card.listAccountLabel, row.card.planTier,
            usageHarness(row.account.agent)).any { it.contains(term.trim(), ignoreCase = true) } }
    }
    val close = { state.searching = false }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        val dark = usageColors.dark
        SideEffect {
            if (window != null) {
                window.setDimAmount(0f)
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
        }
        Column(Modifier.fillMaxSize().background(usageColors.page).safeDrawingPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                UsageSearch(term, accountSearchHint(rows.size), { term = it }, Modifier.weight(1f), autofocus = true)
                Text(YuyuStrings.t("Cancel"), Modifier.clickable(onClick = close).padding(start = 12.dp),
                    color = usageColors.blue)
            }
            CountHeading(words("Found", "找到"), results.size, Modifier.padding(16.dp))
            key(term) { LazyColumn { entries(app, results, state, left, navigate) } }
        }
    }
}

internal fun accountSearchHint(count: Int) =
    words(CountForms.english("Search %lld {account|accounts}", count), "搜 $count 个账号")

private fun recoveryHeading(slot: Int) = when (slot) {
    0 -> words("Within 1 hour", "1 小时内恢复")
    1 -> words("1–3 hours", "1–3 小时恢复")
    2 -> words("Later today", "今天晚些恢复")
    3 -> words("Tomorrow", "明天恢复")
    4 -> words("In 2 days", "后天恢复")
    else -> words("Later", "再往后恢复")
}

private val QuotaListState.byRecovery: Boolean
    get() = kind == "used" && (sort == QuotaSort.RISK || sort == QuotaSort.RESET)

// The summary and the directory share both ordering and recovery periods.
internal class QuotaDirectory(val rows: List<AccountRow>, now: Double) {
    val groups = if (rows.size > 16) rows.groupBy { it.account.kind } else emptyMap()
    val recovery = if (rows.size > 16) resetGroups(rows, now) { it.account } else emptyMap()
    val agents = pageAgents(groups["ok"].orEmpty().map { it.account }, Int.MAX_VALUE)

    fun preview(state: QuotaListState): List<AccountRow> {
        if (rows.size <= 16) return rows
        if (state.byRecovery) return recovery.values.flatten()
        if (state.kind == "all") return pageKinds.flatMap { kind ->
            val group = groups[kind].orEmpty()
            if (kind == "ok" || kind == "blank") group else group.take(3)
        }
        val group = groups[state.kind].orEmpty()
        val agent = state.group ?: return group
        return group.filter { it.account.agent == agent }
    }
}

@OptIn(ExperimentalFoundationApi::class)
internal fun LazyListScope.quotaDirectory(
    app: AppModel, directory: QuotaDirectory, counts: Map<String, Int>, state: QuotaListState, left: Boolean,
    list: LazyListState, navigate: (AppRoute) -> Unit,
) {
    val rows = directory.rows
    val kinds = listOf("all") + pageKinds.take(4)
    val current = state.kind
    fun choose(kind: String) { state.kind = kind; state.group = null }
    item("account-search") {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)
            .clip(RoundedCornerShape(13.dp)).background(usageColors.tabTrack)
            .clickable { state.searching = true }.heightIn(min = 38.dp).padding(horizontal = 13.dp),
            horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
            YuyuIconView(YuyuIcon.Search, size = 16.dp, tint = Palette.colors.ink3)
            UsageCaption(accountSearchHint(rows.size), size = 15)
        }
    }
    item("quota-map") { QuotaMap(rows, current, left, state::open) }
    stickyHeader("quota-kinds") {
        val scope = rememberCoroutineScope()
        val labels = kinds.map { kind -> listOfNotNull(kindLabel(kind), counts[kind]).joinToString(" ") }
        UsageSegments(labels, kinds.indexOf(current),
            Modifier.background(usageColors.page).padding(horizontal = 16.dp, vertical = 6.dp).fillMaxWidth()) {
            choose(kinds[it])
            val index = list.layoutInfo.visibleItemsInfo.find { item -> item.key == "quota-kinds" }?.index
            if (index != null && list.firstVisibleItemIndex > index) scope.launch { list.scrollToItem(index) }
        }
    }
    var first = true
    fun heading(key: String, count: Int, title: () -> String) {
        val showSort = first
        first = false
        item("section-$key") {
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 12.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                CountHeading(title(), count, Modifier.weight(1f))
                if (showSort) QuotaOrder(state.sort, left, state::choose, app::setPlanLimitDisplayMode, showIcon = true)
            }
        }
    }
    if (state.byRecovery) {
        for ((slot, group) in directory.recovery) {
            heading("reset-$slot", group.size) { recoveryHeading(slot) }
            entries(app, group, state, left, navigate)
        }
    } else for (kind in pageKinds) {
        if (current != "all" && current != kind) continue
        val group = directory.groups[kind].orEmpty()
        if (group.isEmpty()) continue
        heading(kind, group.size) { kindLabel(kind) }
        if (kind == "used") item("when-ready") {
            SixPeriods(remember(directory) { List(6) { directory.recovery[it].orEmpty().size } }, false)
        }
        if (kind == "ok" && current == "all") {
            val agents = directory.agents
            itemsIndexed(agents, key = { _, agent -> "agent-${agent.agent}" }) { i, agent ->
                val top = if (i == 0) 20.dp else 0.dp
                val bottom = if (i == agents.lastIndex) 20.dp else 0.dp
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)
                    .clip(RoundedCornerShape(top, top, bottom, bottom)).background(usageColors.card)
                    .clickable { choose("ok"); state.group = agent.agent }.padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    val name = agent.agent.orEmpty()
                    AgentMark(name, size = 22.dp)
                    Column(Modifier.weight(1f)) {
                        UsageHeading(usageHarness(name))
                        UsageCaption(usageFigures(agent.count.toString() + agent.average?.let {
                            words(" · Avg $it% used", " 个 · 平均用了 $it%")
                        }.orEmpty()))
                    }
                    YuyuIconView(YuyuIcon.ChevronRight, size = 16.dp, tint = Palette.colors.ink3)
                }
            }
        } else {
            val only = state.group
            val visible = when {
                current == "all" && kind != "blank" -> group.take(3)
                only != null -> group.filter { it.account.agent == only }
                else -> group
            }
            entries(app, visible, state, left, navigate, list, hasHeader = kind == "used", hasFooter = visible.size < group.size)
            if (visible.size < group.size) item("more-$kind") {
                Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp)
                    .clip(RoundedCornerShape(bottomStart = 20.dp, bottomEnd = 20.dp)).background(usageColors.card)
                    .clickable { choose(kind) }.padding(12.dp), contentAlignment = Alignment.Center) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        UsageCaption(words("See all ${group.size}", "看全部 ${group.size} 个"))
                        YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = Palette.colors.ink3)
                    }
                }
            }
        }
    }
    if (first) item("empty-kind") { UsageCaption(words("No accounts", "没有账号"), Modifier.padding(20.dp)) }
    if (current == "all") item("due") {
        SixPeriods(remember(rows) { dueRows(rows.map { it.account }) }, true)
    }
}
