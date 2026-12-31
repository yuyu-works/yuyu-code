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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import kotlinx.coroutines.launch

@Composable
private fun DirectoryEntry(
    app: AppModel, row: AccountRow, left: Boolean, first: Boolean, last: Boolean,
    state: QuotaListState, modifier: Modifier, navigate: (AppRoute) -> Unit,
) {
    VisiblePlan(row, state.visible)
    val card = row.card
    val a = row.account
    val sheet = RoundedCornerShape(if (first) 21.dp else 0.dp, if (first) 21.dp else 0.dp,
        if (last) 21.dp else 0.dp, if (last) 21.dp else 0.dp)
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(sheet).background(usageColors.card)
        .clickable { state.searching = false; state.open(row) }.padding(horizontal = 16.dp)) {
        UsageRow(Modifier.fillMaxWidth().padding(vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Column(Modifier.weight(1f)) {
                AccountName(row, Modifier.fillMaxWidth())
                val note = listOfNotNull(card.planTier, row.date.takeUnless { row.unavailable }, card.listAccountLabel)
                    .distinct().joinToString(" · ")
                if (note.isNotBlank()) UsageCaption(note, Modifier.padding(start = 24.dp), 12,
                    if (a.attention == "soon") usageColors.warn else Palette.colors.ink3)
            }
            val window = a.fullest
            val color = usageColors.status(row, Palette.colors.ink)
            Column(Modifier.weight(.84f), horizontalAlignment = Alignment.End) {
                val percent = window?.quotaText(left)
                if (row.failed || row.unavailable) {
                    UsageCaption(row.message, color = color)
                    Recovery(app, row) { state.searching = false; navigate(it) }
                } else if (percent != null && window != null) {
                    if (a.kind in listOf("used", "early") && row.message.isNotBlank()) {
                        UsageCaption(row.message, color = color)
                        UsageCaption("${window.name} $percent", size = 12)
                    } else {
                        UsageValue(percent, 16, color = color)
                        UsageCaption(listOf(window.name, row.message).filter { it.isNotEmpty() }.joinToString(" · "), size = 12)
                    }
                } else UsageCaption(row.message)
            }
        }
        if (!last) HorizontalDivider(thickness = .5.dp, color = Palette.colors.lineSubtle)
    }
}

private fun LazyListScope.entries(
    app: AppModel, items: List<AccountRow>, state: QuotaListState, left: Boolean, navigate: (AppRoute) -> Unit,
    list: LazyListState? = null,
) {
    itemsIndexed(items, key = { _, row -> "entry-${row.id}" }, contentType = { _, _ -> "account" }) { i, row ->
        val modifier = if (list != null && !state.searching && state.sort == QuotaSort.CUSTOM) {
            Modifier.reorderAccount(i, 1, items.size, list, "entry-${row.id}", 0.dp) { from, to ->
                state.move(items, from, to)
            }
        } else Modifier
        DirectoryEntry(app, row, left, i == 0, i == items.lastIndex, state, modifier, navigate)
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
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(usageColors.page).safeDrawingPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                UsageSearch(term, accountSearchHint(rows.size), { term = it }, Modifier.weight(1f), autofocus = true)
                Text(YuyuStrings.t("Cancel"), Modifier.clickable(onClick = close).padding(start = 12.dp),
                    color = usageColors.blue)
            }
            UsageHeading(words("Found ${results.size}", "找到 ${results.size}"), Modifier.padding(16.dp))
            key(term) { LazyColumn { entries(app, results, state, left, navigate) } }
        }
    }
}

internal fun accountSearchHint(count: Int) =
    words(CountForms.english("Search %lld {account|accounts}", count), "搜 $count 个账号")

@OptIn(ExperimentalFoundationApi::class)
internal fun LazyListScope.quotaDirectory(
    app: AppModel, rows: List<AccountRow>, original: List<AccountRow>, state: QuotaListState, left: Boolean,
    now: Double, list: LazyListState, navigate: (AppRoute) -> Unit,
) {
    val accounts = rows.map { it.account }
    val counts = pageCounts(accounts)
    val kinds = listOf("all") + pageKinds.take(4)
    val current = state.kind
    fun choose(kind: String) { state.kind = kind; state.group = null }
    item("account-search") {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
            .clip(RoundedCornerShape(13.dp)).background(usageColors.tabTrack)
            .clickable { state.searching = true }.heightIn(min = 38.dp).padding(horizontal = 13.dp),
            horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
            YuyuIconView(YuyuIcon.Search, size = 16.dp, tint = Palette.colors.ink3)
            UsageCaption(accountSearchHint(rows.size), size = 15)
        }
    }
    item("quota-map") { QuotaMap(original, current, left, state::open) }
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
    for (kind in pageKinds) {
        if (current != "all" && current != kind) continue
        val group = rows.filter { it.account.kind == kind }
        if (group.isEmpty()) continue
        val showSort = first
        first = false
        item("section-$kind") {
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 12.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                UsageHeading("${kindLabel(kind)}  ${group.size}", Modifier.weight(1f))
                if (showSort) QuotaOrder(state.sort, left, state::choose, app::setPlanLimitDisplayMode)
            }
        }
        if (kind == "used") item("when-ready") {
            SixPeriods(remember(accounts, now) { resetRows(accounts, now).map { it.total } }, false)
        }
        if (kind == "ok" && current == "all") {
            val agents = pageAgents(group.map { it.account }, Int.MAX_VALUE)
            itemsIndexed(agents, key = { _, agent -> "agent-${agent.agent}" }) { i, agent ->
                val top = if (i == 0) 21.dp else 0.dp
                val bottom = if (i == agents.lastIndex) 21.dp else 0.dp
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)
                    .clip(RoundedCornerShape(top, top, bottom, bottom)).background(usageColors.card)
                    .clickable { choose("ok"); state.group = agent.agent }.padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    val name = agent.agent.orEmpty()
                    AgentMark(name, size = 22.dp)
                    Column(Modifier.weight(1f)) {
                        UsageHeading(usageHarness(name))
                        UsageCaption(agent.count.toString() + agent.average?.let {
                            words(" · Avg $it% used", " 个 · 平均用了 $it%")
                        }.orEmpty())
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
            entries(app, visible, state, left, navigate, list)
            if (visible.size < group.size) item("more-$kind") {
                Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 6.dp)
                    .background(usageColors.card, RoundedCornerShape(14.dp))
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
        SixPeriods(remember(accounts) { dueRows(accounts) }, true)
    }
}