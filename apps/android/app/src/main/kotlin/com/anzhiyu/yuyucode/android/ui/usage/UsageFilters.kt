package com.anzhiyu.yuyucode.android.ui.usage

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.kit.model.*
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class UsageWindowFilter(val agent: String, val label: String, val span: DayRange)

internal fun windowChoices(cards: List<PlanCardItem>, now: Double): List<UsageWindowFilter> =
    cards.filterNot { it.isProvider || it.status.unavailable }.flatMap { card ->
        card.limits.mapNotNull { limit ->
            val length = limit.quotaLength ?: return@mapNotNull null
            val end = limit.resetsAt?.takeIf { it > now } ?: return@mapNotNull null
            val months = when (limit.window.substringAfter(':')) { "monthly" -> 1L; "annual" -> 12L; else -> 0L }
            val start = if (months == 0L) end - length else Instant.ofEpochMilli(end.toLong())
                .atZone(java.time.ZoneOffset.UTC).minusMonths(months).toInstant().toEpochMilli().toDouble()
            if (start > now || ((limit.usedPercent ?: 0.0) == 0.0 && limit.state != PlanLimit.State.REACHED &&
                    start >= limit.observedAt - 300_000)) return@mapNotNull null
            val quarter = 900_000.0
            UsageWindowFilter(card.agentId, shortWindowLabel(limit, YuyuStrings.isChinese()),
                DayRange(floor(start / quarter) * quarter, ceil(end / quarter) * quarter))
        }
    }.distinct()

@Composable
internal fun UsageSearch(value: String, hint: String, change: (String) -> Unit, modifier: Modifier = Modifier,
    autofocus: Boolean = false,
) {
    val requester = remember { FocusRequester() }
    LaunchedEffect(autofocus) { if (autofocus) requester.requestFocus() }
    Row(modifier.background(usageColors.tabTrack, RoundedCornerShape(13.dp)).heightIn(min = 38.dp)
        .padding(horizontal = 13.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        YuyuIconView(YuyuIcon.Search, size = 16.dp, tint = Palette.colors.ink2)
        BasicTextField(value, change, Modifier.weight(1f).focusRequester(requester), singleLine = true,
            textStyle = TextStyle(color = Palette.colors.ink, fontSize = 15.sp),
            decorationBox = { content ->
                if (value.isEmpty()) UsageCaption(hint, size = 15)
                content()
            })
        if (value.isNotEmpty()) Text("×", Modifier.clickable { change("") }, color = Palette.colors.ink3)
    }
}

@Composable
internal fun UsageFilterMenu(
    open: Boolean, close: () -> Unit, agent: String?, account: String?, source: UsageScope,
    window: String?, hasWindows: Boolean, hidden: Boolean, pinned: Boolean,
    select: (String) -> Unit, export: (() -> Unit)?,
) {
    DropdownMenu(expanded = open, onDismissRequest = close, modifier = Modifier.width(282.dp),
        shape = RoundedCornerShape(21.dp), containerColor = usageColors.card) {
        @Composable
        fun option(icon: YuyuIcon, name: String, key: String, current: String? = null) {
            Row(Modifier.fillMaxWidth().clickable(role = androidx.compose.ui.semantics.Role.Button) {
                close()
                if (key == "export") export?.invoke() else select(key)
            }.heightIn(min = 44.dp).padding(horizontal = 16.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically) {
                YuyuIconView(icon, size = 19.dp, tint = Palette.colors.ink2)
                Text(name, Modifier.padding(start = 10.dp), fontSize = 15.sp, color = Palette.colors.ink)
                if (key != "export" && key != "hide") {
                    Text(current.orEmpty(), Modifier.weight(1f).padding(horizontal = 6.dp), fontSize = 13.5.sp,
                        fontWeight = FontWeight.Normal, color = Palette.colors.ink3, maxLines = usageLineLimit,
                        overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.End)
                    YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = Palette.colors.faint)
                }
            }
        }
        if (!pinned) {
            option(YuyuIcon.Users, YuyuStrings.t("Agent"), "agent", agent)
            option(YuyuIcon.User, words("Account", "账号"), "account", account)
        }
        option(YuyuIcon.Database, words("Source", "来源"), "source",
            if (source == UsageScope.KETTU) words("Yuyu Code only", "仅鱼鱼 Code") else words("Logs + Yuyu Code", "日志 + 鱼鱼 Code"))
        if (hasWindows) option(YuyuIcon.Timer, words("Quota window", "额度窗口"), "window", window)
        HorizontalDivider(Modifier.padding(horizontal = 14.dp), thickness = .5.dp, color = Palette.colors.line)
        option(if (hidden) YuyuIcon.EyeOff else YuyuIcon.Eye, if (hidden) words("Show account names", "显示账号名")
            else words("Hide account names", "隐藏账号名"), "hide")
        if (export != null) option(YuyuIcon.Download, words("Export", "导出"), "export")
    }
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
internal fun UsageChooser(
    title: String, choices: List<Triple<String, String, String>>, recent: List<String>, recentNote: (String) -> String?,
    account: Boolean, selectedAccount: String?, clear: String, dismiss: () -> Unit, choose: (String?) -> Unit,
) {
    var search by remember { mutableStateOf("") }
    var family by remember { mutableStateOf<String?>(null) }
    val groups = remember(choices) { choices.groupBy { it.second } }
    val families = remember(groups) { groups.keys.sortedByDescending { groups.getValue(it).size } }
    val groupView = account && choices.size > 16 && search.isEmpty() && family == null
    val filtered = remember(choices, search, family, groupView, recent) {
        if (groupView) recent.mapNotNull { id -> choices.find { it.first == id } }
        else choices.filter { (family == null || it.second == family) && it.third.contains(search.trim(), true) }
    }
    ModalBottomSheet(
        onDismissRequest = dismiss,
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = account && choices.size > 16),
        containerColor = usageColors.card,
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            Box(Modifier.fillMaxWidth()) {
                UsageHeading(title, Modifier.align(Alignment.Center))
                YuyuIconView(YuyuIcon.Close, Modifier.align(Alignment.CenterEnd).clip(RoundedCornerShape(50))
                    .background(usageColors.track).clickable(onClick = dismiss).padding(9.dp),
                    size = 16.dp, tint = Palette.colors.ink2, contentDescription = YuyuStrings.t("Close"))
            }
            if (choices.size > 7) UsageSearch(search,
                if (account) accountSearchHint(choices.size) else YuyuStrings.t("Search"),
                { search = it }, Modifier.fillMaxWidth().padding(vertical = 8.dp))
            val list = if (groupView) Modifier else Modifier.heightIn(max = 460.dp)
            LazyColumn(list.fillMaxWidth().navigationBarsPadding()) {
                item {
                    val action = Modifier.fillMaxWidth().clickable { choose(null) }
                        .heightIn(min = 54.dp).padding(vertical = 8.dp)
                    if (groupView) {
                        Row(action, verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            YuyuIconView(YuyuIcon.User, size = 26.dp, tint = Palette.colors.ink2)
                            Text(clear, Modifier.weight(1f), fontSize = 15.5.sp, color = Palette.colors.ink, fontWeight = FontWeight.SemiBold)
                            UsageCaption(choices.size.toString())
                            if (selectedAccount == null) YuyuIconView(YuyuIcon.Check, size = 16.dp, tint = usageColors.blue)
                        }
                        HorizontalDivider(thickness = .5.dp, color = Palette.colors.lineSubtle)
                    } else Text(clear, action, color = usageColors.blue, fontWeight = FontWeight.SemiBold)
                }
                if (groupView) {
                    items(families, key = { "family:$it" }) { id ->
                        Row(Modifier.fillMaxWidth().clickable { family = id }.heightIn(min = 54.dp).padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            AgentMark(id, size = 26.dp)
                            Text(usageHarness(id), Modifier.weight(1f).padding(start = 10.dp), fontSize = 15.5.sp,
                                color = Palette.colors.ink, fontWeight = FontWeight.SemiBold)
                            UsageCaption(groups.getValue(id).size.toString())
                            YuyuIconView(YuyuIcon.ChevronRight, Modifier.padding(start = 10.dp), size = 16.dp, tint = Palette.colors.ink3)
                        }
                        HorizontalDivider(Modifier.padding(start = 36.dp), thickness = .5.dp, color = Palette.colors.lineSubtle)
                    }
                    if (filtered.isNotEmpty()) item {
                        Text(words("Recently viewed", "最近看过"), Modifier.padding(top = 14.dp, bottom = 2.dp),
                            fontSize = 13.sp, fontWeight = FontWeight.Medium, color = Palette.colors.ink3)
                    }
                }
                items(filtered, key = { "choice:${it.first}" }) { (id, harness, name) ->
                    if (groupView && id != filtered.first().first) {
                        HorizontalDivider(Modifier.padding(start = 36.dp), thickness = .5.dp, color = Palette.colors.lineSubtle)
                    }
                    val action = Modifier.fillMaxWidth().clickable { choose(id) }
                    Row(if (groupView) action.heightIn(min = 54.dp).padding(vertical = 6.dp)
                        else action.padding(vertical = 13.dp), verticalAlignment = Alignment.CenterVertically) {
                        AgentMark(harness, size = if (groupView) 26.dp else 23.dp)
                        Column(Modifier.weight(1f).padding(start = 10.dp)) {
                            if (groupView) {
                                Text(name, color = Palette.colors.ink, fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold)
                                recentNote(id)?.takeIf { it.isNotBlank() }?.let {
                                    Text(it, color = Palette.colors.ink3, fontSize = 12.5.sp, lineHeight = 16.sp)
                                }
                            } else Text(name, color = Palette.colors.ink)
                        }
                        if (account && selectedAccount == id) YuyuIconView(YuyuIcon.Check, size = 16.dp, tint = usageColors.blue)
                    }
                }
            }
        }
    }
}

@Composable
internal fun UsageFilterChips(filters: List<Pair<String, () -> Unit>>) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        filters.forEach { (name, clear) ->
            Text("$name  ×", Modifier.clip(RoundedCornerShape(14.dp)).background(usageColors.tabTrack)
                .clickable(onClick = clear).padding(horizontal = 10.dp, vertical = 5.dp),
                fontSize = 13.sp, color = usageColors.blue)
        }
    }
}

@Composable
internal fun usageExport(app: AppModel, data: UsageStatistics?): (() -> Unit)? {
    val scope = rememberCoroutineScope()
    var pending by remember { mutableStateOf<UsageStatistics?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri ->
        val report = pending
        pending = null
        if (report != null && uri != null) scope.launch {
            val result = runSuspendCatching {
                withContext(Dispatchers.IO) {
                    checkNotNull(app.context.contentResolver.openOutputStream(uri, "wt")).bufferedWriter().use { writer ->
                        writer.appendLine("date,tokens,requests,turns,input,output,reasoning,cache_read,cache_write,cache_rate,currency,cost")
                        for (day in report.days) {
                            val date = Instant.ofEpochMilli(day.day.toLong()).atZone(ZoneId.systemDefault()).toLocalDate()
                            for ((currency, p) in day.parts.currencyParts) {
                                val code = currency.filter { it.isLetter() }
                                val ratio = p.cacheRatio()?.let { "%.6f".format(Locale.US, it) }.orEmpty()
                                writer.appendLine(listOf(date, p.total, p.requests, p.turns, p.input, p.output, p.reasoning,
                                    p.cacheRead, p.cacheWrite, ratio, code, p.cost ?: "").joinToString(","))
                            }
                        }
                    }
                }
            }
            if (result.isFailure) app.showToast(words("Could not export usage", "用量导出失败"))
        }
    }
    if (data == null) return null
    return { pending = data; launcher.launch("usage.csv") }
}