package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.client.providerPresets
import com.anzhiyu.yuyucode.kit.client.refreshProviderBalance
import com.anzhiyu.yuyucode.kit.model.*
import java.util.Locale
import kotlinx.coroutines.launch

internal class UsageProviders(hosts: List<HostModel>, states: Map<String, HostUiState>) {
    private val balances = usageBalances(hosts.flatMap { host ->
        val state = states.getValue(host.id)
        val users = state.agentProviders.flatMap { (agent, config) ->
            config.bindings.map { it.providerId to agent }
        }.groupBy({ it.first }, { it.second })
        state.providers.map {
            BalanceSource(host.id, state.name, it, users[it.id].orEmpty(), host.isOnline)
        }
    })
    val rows = balances.rows
    val page = balances.page
    val contributingAccounts = balances.contributingAccounts
    val lastRead = rows.values.mapNotNull { it.provider.balance?.fetchedAt?.takeIf { t -> t > 0 } }.maxOrNull()

    suspend fun refresh(app: AppModel, one: ProviderRow? = null) {
        val targets = (one?.let(::listOf) ?: rows.values).map { it.target }.filter {
            it.online && it.provider.balanceSpec != null && it.reading.kind != "unsupported"
        }
        refreshVisibleFirst(targets, { it.reading.priority < 3 }) { row ->
            app.hostById(row.hostId)?.let { host -> runSuspendCatching { host.client.refreshProviderBalance(row.provider.id) } }
        }
        for (host in targets.map { it.hostId }.distinct()) app.hostById(host)?.refreshProviders()
    }
}

private fun money(value: Double?, currency: String?) = if (value == null) "—" else
    usageCurrency(currency ?: "USD") + "%,.2f".format(Locale.US, value)

private fun UsagePageSnapshot.recentDays(n: Int): List<DayTotal> {
    val start = calendar.addDays(1 - n, todayMs)
    return dayTotals(null).filter { it.day in start..todayMs }.takeIf { it.size == n }.orEmpty()
}

private fun List<DayTotal>.costs() = fold(TokenParts()) { sum, day -> sum + day.parts }.pricedCurrencies

@Composable
private fun ProviderHeader(data: UsageProviders, page: UsagePageSnapshot?, showUsage: () -> Unit) {
    val title = data.page.title
    val totals = title.sums.joinToString(" + ") { money(it.amount, it.currency) }
    val cost = remember(page, title.sums) {
        page?.recentDays(7)?.costs()?.filter { part -> title.sums.any { it.currency == part.currency } }
            ?.mapNotNull { part -> part.parts.cost?.let { money(it / 7, part.currency) } }?.joinToString(" + ").orEmpty()
    }
    val caption = when (title.kind) {
        "need" -> words(CountForms.english("%lld {needs|need} attention", title.count), "${title.count} 家要你处理")
        "metered" -> words("Pay as you go", "按用量付费")
        "unlimited" -> words("Unlimited", "不限额")
        "failed" -> words("Couldn’t read balances", "没读到余额")
        "reading" -> words("Reading balances…", "正在读余额")
        else -> ""
    }
    val count = data.contributingAccounts
    val subtitle = listOfNotNull(
        if (title.kind == "metered") words("No plan limit", "用多少扣多少，没有套餐额度") else null,
        if (title.out > 0) words("${title.out} used up", "${title.out} 家用完了") else null,
        if (title.key > 0) words(CountForms.english("%lld invalid {key|keys}", title.key), "${title.key} 家密钥失效") else null,
        if (title.failed > 0) words("${title.failed} unavailable", "${title.failed} 家没读到") else null,
        if (totals.isNotEmpty()) words(CountForms.english("Across %lld {account|accounts}", count), "$count 个账户加起来") else null,
        if (cost.isNotEmpty()) words("7-day daily average $cost", "最近 7 天平均每天花 $cost") else null,
    ).joinToString(" · ")
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp)) {
        if (totals.isNotEmpty()) {
            UsageValue(totals, 30)
            UsageCaption(subtitle)
        } else UsageHeadline(caption, subtitle)
        if (title.kind == "metered") {
            val days = remember(page) { page?.recentDays(30).orEmpty() }
            val amounts = remember(days) { days.costs() }
            if (amounts.isNotEmpty()) {
                Spacer(Modifier.height(14.dp))
                UsageSurface(Modifier.clickable(onClick = showUsage)) {
                    UsageRow(verticalAlignment = Alignment.Bottom) {
                        Column(Modifier.weight(1f)) {
                            UsageCaption(words("Estimated spend over 30 days", "最近 30 天约花了"))
                            UsageValue(amounts.joinToString(" + ") { money(it.parts.cost, it.currency) }, 27)
                        }
                        amounts.singleOrNull()?.let { amount ->
                            val values = days.map { it.parts.measure(UsageMeasure.COST, UsageScope.COMPUTER, amount.currency) }
                            Box(Modifier.weight(1f).height(38.dp)) {
                                MiniTrend(values, false, false, values.lastIndex, 220)
                            }
                        }
                    }
                    androidx.compose.material3.HorizontalDivider(Modifier.padding(vertical = 12.dp), color = Palette.colors.lineSubtle)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        UsageCaption(words("View usage", "看用量统计"), Modifier.weight(1f), color = usageColors.blue)
                        YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = usageColors.blue)
                    }
                }
            }
        }
    }
}

@Composable
private fun ProviderName(row: ProviderRow, modifier: Modifier = Modifier) {
    val provider = row.provider
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // Initials are fallback artwork within the same fixed bounds as a provider logo.
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1f)) {
            AgentMark(provider.icon.ifBlank { provider.presetId ?: provider.name }, size = 18.dp)
        }
        Column(Modifier.weight(1f)) {
            Text(provider.name, color = Palette.colors.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold,
                maxLines = usageLineLimit, overflow = TextOverflow.Ellipsis)
            row.computer?.let { UsageCaption(it, size = 12) }
        }
    }
}

@Composable
private fun KeyRing(r: UsageMoney) {
    val color = when (r.tone) {
        "bad" -> usageColors.red
        "warn" -> usageColors.orange
        else -> usageColors.ring
    }
    val percent = r.percent ?: 0
    UsageRow(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Canvas(Modifier.size(48.dp)) {
            val pad = 3.dp.toPx()
            val side = size.width - pad * 2
            val stroke = Stroke(2 * pad, cap = StrokeCap.Round)
            drawCircle(color.copy(.16f), side / 2, style = stroke)
            drawArc(color, -90f, 3.6f * percent, false, Offset(pad, pad), Size(side, side), style = stroke)
        }
        Column(Modifier.weight(1f)) {
            if (!r.out) UsageCaption(words("Used", "已用"))
            if (r.out) UsageCaption(words("Used up", "已用完"), color = color)
            else UsageValue("$percent%", 23, color = color)
        }
    }
    UsageCaption(words("Limit", "上限") + " " + money(r.limit, r.currency))
    UsageCaption(words("Left", "还剩") + " " + money(r.left, r.currency))
}

@Composable
private fun BalanceCard(
    row: ProviderRow, modifier: Modifier, edit: () -> Unit, website: () -> Unit, retry: () -> Unit,
) {
    val r = row.reading
    val colors = usageColors
    UsageSurface(modifier.heightIn(min = 168.dp).clip(RoundedCornerShape(18.dp)).clickable(onClick = edit),
        18, PaddingValues(13.dp, 14.dp)) {
        ProviderName(row)
        Spacer(Modifier.height(12.dp))
        when (r.kind) {
            "quota" -> KeyRing(r)
            "key" -> {
                UsageCaption(words("Invalid key", "密钥失效了"), color = colors.warn)
                Spacer(Modifier.height(8.dp))
                PlanButton(words("Replace key", "更换密钥"), row.online, pill = true, onClick = edit)
            }
            "unlimited" -> {
                UsageHeading(words("Unlimited", "不限额"))
                UsageCaption(words("This key has no spending limit", "这把密钥没设上限"))
            }
            "failed", "unread" -> {
                if (r.old != null) UsageValue(money(r.old, r.currency), 27, Modifier.alpha(.45f))
                if (r.kind == "failed") {
                    UsageCaption(words("Couldn’t read", "没读到"), color = colors.red)
                    if (r.old != null) r.at?.takeIf { it > 0 }?.let { at ->
                        val age = remaining(System.currentTimeMillis().toDouble(), at)
                        UsageCaption(words("$age ago", "${age}前的数"), size = 12)
                    }
                }
                PlanButton(if (r.kind == "failed") YuyuStrings.t("Try again") else words("Read balance", "查询余额"),
                    row.online, pill = true, onClick = retry)
            }
            else -> {
                UsageValue(money(r.amount, r.currency), 27, color = if (r.out) colors.red else Palette.colors.ink)
                val parts = row.provider.balance?.parts.orEmpty().filter { it.kind == "topped_up" || it.kind == "granted" }
                if (parts.isEmpty() && !r.out) UsageCaption(words("Left in account", "账户里还剩"))
                if (!r.out) for (part in parts) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        UsageCaption(if (part.kind == "granted") words("Gift", "赠送") else words("Top-up", "充值"),
                            Modifier.weight(1f))
                        UsageValue(money(part.amount, part.currency), 14)
                    }
                }
            }
        }
        if (r.out) {
            UsageCaption(words("Messages will fail", "发消息会失败"), color = colors.red)
            Spacer(Modifier.height(8.dp))
            PlanButton(words("Top up", "去充值"), pill = true, onClick = website)
        }
        if (row.users.isNotEmpty()) {
            Spacer(Modifier.weight(1f))
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                UsageCaption(words(CountForms.english("%lld {agent|agents}", row.users.size), "${row.users.size} 个智能体在用"), Modifier.weight(1f), 12)
                row.users.take(3).forEach { AgentMark(it, size = 13.dp) }
            }
        }
    }
}

internal fun LazyListScope.balances(
    app: AppModel, data: UsageProviders, only: Boolean, snapshot: UsagePageSnapshot?, columns: Int,
    navigate: (AppRoute) -> Unit, showUsage: () -> Unit,
) {
    if (data.rows.isEmpty()) return
    item("balance-title") {
        if (only) ProviderHeader(data, snapshot, showUsage)
        else UsageHeading(words("Model providers", "模型服务商"), Modifier.padding(20.dp))
    }
    fun edit(row: ProviderRow) = navigate(AppRoute.ModelProviders(row.target.hostId, row.target.provider.id))
    suspend fun website(row: ProviderRow, context: android.content.Context) {
        val host = app.hostById(row.target.hostId) ?: return
        val id = row.provider.presetId
        val url = if (id == null || !host.isOnline) null else runSuspendCatching {
            host.client.providerPresets().presets.find { it.id == id }?.keyUrl
        }.getOrNull()
        if (url != null && runCatching { java.net.URI(url).let {
                it.scheme == "https" && !it.host.isNullOrEmpty() && it.userInfo == null
            } }.getOrDefault(false)) openExternalUrl(context, url)
        else edit(row)
    }
    items(data.page.order.cards.chunked(columns), key = { "balance-${it.first()}" }) { keys ->
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        val base = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp)
        Row(if (columns == 1) base else base.height(IntrinsicSize.Min),
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            for (key in keys) {
                val row = data.rows.getValue(key)
                val tile = if (columns == 1) Modifier.weight(1f) else Modifier.weight(1f).fillMaxHeight()
                BalanceCard(row, tile, { edit(row) }, { scope.launch { website(row, context) } },
                    { scope.launch { data.refresh(app, row) } })
            }
            if (keys.size < columns) Spacer(Modifier.weight((columns - keys.size).toFloat()))
        }
    }
    if (data.page.order.none.isNotEmpty()) {
        item("no-balance") {
            val metered = data.page.title.kind == "metered"
            UsageRow(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                UsageHeading(if (metered) words("Check on the website", "余额到官网看")
                    else words("Balance unavailable", "查不到余额"), Modifier.weight(1f))
                if (metered) UsageCaption(words("No balance API", "这几家没有查询接口"), size = 12)
            }
        }
        items(data.page.order.none, key = { "unavailable-$it" }) { key ->
            val row = data.rows.getValue(key)
            val scope = rememberCoroutineScope()
            val context = LocalContext.current
            UsageSurface(Modifier.padding(horizontal = 16.dp), 16) {
                UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    ProviderName(row, Modifier.weight(1f).clickable { edit(row) })
                    if (row.provider.presetId != null && row.online) {
                        PlanButton(words("Website", "去官网看"), external = true) { scope.launch { website(row, context) } }
                    } else PlanButton(words("Provider settings", "服务商设置")) { edit(row) }
                }
            }
        }
    }
    if (only) item("balance-note") {
        UsageCaption(if (data.page.title.kind == "metered")
            words("There’s no reset time. Check your provider’s website for the remaining balance.",
                "没有重置时间。要看还剩多少，到服务商的官网查。")
        else words("No plan or reset time. Tap refresh to read the balances from your providers.",
            "按用量付费，没有套餐，也没有重置时间。余额由服务商给出，点右上角重新读。"),
            Modifier.padding(20.dp), 12)
    }
}