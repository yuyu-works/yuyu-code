package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*

import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.client.providerPresets
import com.anzhiyu.yuyucode.kit.client.refreshProviderBalance
import kotlinx.coroutines.launch
import java.util.Locale

@Immutable
internal data class ProviderRow(
    val hostId: String, val provider: HostModelProvider, val users: List<String>, val online: Boolean,
) {
    val key = "$hostId/${provider.id}"
    val reading = usageMoney(provider.isLocal, provider.balanceSpec?.reader, provider.balance)
}

internal class UsageProviders(hosts: List<HostModel>, states: Map<String, HostUiState>) {
    val rows = hosts.flatMap { host ->
        val state = states.getValue(host.id)
        val users = state.agentProviders.flatMap { (agent, config) ->
            config.bindings.map { it.providerId to agent }
        }.groupBy({ it.first }, { it.second })
        state.providers.filterNot { it.isLocal }.map {
            ProviderRow(host.id, it, users[it.id].orEmpty().distinct(), host.isOnline)
        }
    }.associateBy { it.key }
    val page = balancePage(rows.mapValues { it.value.reading })
    val lastRead = rows.values.mapNotNull { it.provider.balance?.fetchedAt?.takeIf { t -> t > 0 } }.maxOrNull()

    suspend fun refresh(app: AppModel, one: ProviderRow? = null) {
        val targets = (one?.let(::listOf) ?: rows.values).filter { it.online && it.provider.balanceSpec != null &&
            it.reading.kind != "unsupported" }
        refreshVisibleFirst(targets, { it.reading.priority < 3 }) { row ->
            app.hostById(row.hostId)?.let { host -> runSuspendCatching { host.client.refreshProviderBalance(row.provider.id) } }
        }
        for (host in targets.map { it.hostId }.distinct()) app.hostById(host)?.refreshProviders()
    }
}

private fun money(value: Double?, currency: String?) = if (value == null) "—" else
    usageCurrency(currency ?: "USD") + "%,.2f".format(Locale.US, value)

private fun UsagePageSnapshot.costs(n: Int): List<UsageCurrencyParts> {
    val start = calendar.addDays(1 - n, todayMs)
    val days = dayTotals(null).filter { it.day in start..todayMs }
    if (days.size < n) return emptyList()
    return days.fold(TokenParts()) { sum, day -> sum + day.parts }.pricedCurrencies
}

@Composable
private fun ProviderHeader(data: UsageProviders, page: UsagePageSnapshot?, showUsage: () -> Unit) {
    val title = data.page.title
    val totals = title.sums.joinToString(" + ") { money(it.amount, it.currency) }
    val cost = remember(page, title.sums) {
        page?.costs(7)?.filter { part -> title.sums.any { it.currency == part.currency } }
            ?.mapNotNull { part -> part.parts.cost?.let { money(it / 7, part.currency) } }?.joinToString(" + ").orEmpty()
    }
    val caption = when (title.kind) {
        "need" -> words("${title.count} need attention", "${title.count} 家要你处理")
        "metered" -> words("Pay as you go", "按用量付费")
        "unlimited" -> words("Unlimited", "不限额")
        "failed" -> words("Couldn’t read balances", "没读到余额")
        "reading" -> words("Reading balances…", "正在读余额")
        else -> ""
    }
    val count = data.rows.values.count { row ->
        val r = row.reading
        if (title.kind == "keys") (r.left ?: 0.0) > 0 else (r.amount ?: r.old ?: 0.0) > 0
    }
    val subtitle = listOfNotNull(
        if (title.out > 0) words("${title.out} used up", "${title.out} 家用完了") else null,
        if (title.key > 0) words("${title.key} invalid keys", "${title.key} 家密钥失效") else null,
        if (title.failed > 0) words("${title.failed} unavailable", "${title.failed} 家没读到") else null,
        if (totals.isNotEmpty()) words("Across $count accounts", "$count 个账户加起来") else null,
        if (cost.isNotEmpty()) words("7-day daily average $cost", "最近 7 天平均每天花 $cost") else null,
    ).joinToString(" · ")
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp)) {
        if (totals.isNotEmpty()) {
            UsageValue(totals, 30)
            UsageCaption(subtitle)
        } else UsageHeadline(caption, subtitle)
        if (title.kind == "metered") {
            val spend = remember(page) { page?.costs(30)?.joinToString(" + ") { money(it.parts.cost, it.currency) } }
            if (!spend.isNullOrBlank()) {
                Spacer(Modifier.height(14.dp))
                UsageSurface(Modifier.clickable(onClick = showUsage)) {
                    UsageCaption(words("Estimated spend over 30 days", "最近 30 天约花了"))
                    UsageValue(spend, 27)
                    UsageCaption(words("View usage ›", "去看用量统计 ›"), color = usageColors.blue)
                }
            }
        }
    }
}

@Composable
private fun ProviderName(row: ProviderRow, modifier: Modifier = Modifier) {
    val provider = row.provider
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        AgentMark(provider.icon.ifBlank { provider.presetId ?: provider.name }, size = 18.dp)
        Text(provider.name, Modifier.weight(1f), color = Palette.colors.ink, fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold, maxLines = usageLineLimit, overflow = TextOverflow.Ellipsis)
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
            UsageCaption(words("Used", "已用"))
            UsageValue("$percent%", 23, color = color)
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
                UsageCaption(words("Invalid key", "密钥失效了"), color = colors.red)
                PlanButton(words("Replace key", "更换密钥"), row.online, onClick = edit)
            }
            "unlimited" -> UsageHeading(words("Unlimited", "不限额"))
            "failed", "unread" -> {
                if (r.old != null) UsageValue(money(r.old, r.currency), 27, Modifier.alpha(.45f))
                if (r.kind == "failed") UsageCaption(words("Couldn’t read", "没读到"), color = colors.red)
                PlanButton(if (r.kind == "failed") YuyuStrings.t("Try again") else words("Read balance", "查询余额"),
                    row.online, onClick = retry)
            }
            else -> {
                UsageValue(money(r.amount, r.currency), 27, color = if (r.out) colors.red else Palette.colors.ink)
                val parts = row.provider.balance?.parts.orEmpty().filter { it.kind == "topped_up" || it.kind == "granted" }
                if (parts.isEmpty() && !r.out) UsageCaption(words("Left in account", "账户里还剩"))
                for (part in parts) {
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
            PlanButton(words("Top up", "去充值"), onClick = website)
        }
        if (row.users.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                UsageCaption(words("${row.users.size} agents", "${row.users.size} 个智能体在用"), Modifier.weight(1f), 12)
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
    fun edit(row: ProviderRow) = navigate(AppRoute.ModelProviders(row.hostId, row.provider.id))
    suspend fun website(row: ProviderRow, context: android.content.Context) {
        val host = app.hostById(row.hostId) ?: return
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
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 3.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            for (key in keys) {
                val row = data.rows.getValue(key)
                BalanceCard(row, Modifier.weight(1f), { edit(row) }, { scope.launch { website(row, context) } },
                    { scope.launch { data.refresh(app, row) } })
            }
            if (keys.size < columns) Spacer(Modifier.weight((columns - keys.size).toFloat()))
        }
    }
    if (data.page.order.none.isNotEmpty()) {
        item("no-balance") {
            UsageHeading(words("Balance unavailable", "查不到余额"), Modifier.padding(horizontal = 20.dp, vertical = 12.dp))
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
}
