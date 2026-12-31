package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.balanceRequestKey
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.client.providerPresets
import com.anzhiyu.yuyucode.kit.model.*
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.launch

internal enum class QuotaHome {
    PLANS, BALANCE, KEYS, READING, UNREAD;

    val showsProviders get() = this == BALANCE || this == KEYS
}

internal class UsageProviders(states: List<HostUiState>) {
    private val balances = usageBalances(states.flatMap { state ->
        val users = state.agentProviders.flatMap { (agent, config) ->
            config.bindings.map { it.providerId to agent }
        }.groupBy({ it.first }, { it.second })
        state.providers.map {
            BalanceSource(state.id, state.name, it, users[it.id].orEmpty(), state.onlineEpoch != null)
        }
    })
    val rows = balances.rows
    val page = balances.page
    val walletCount = balances.walletCount
    val keyTile = balances.keyTile
    val hasSeparateBalances = balances.hasSeparateBalances
    val showMeteredSpend get() = page.title.kind == "metered"
    val previous = rows.values.singleOrNull { it.scope == BalanceScope.ACCOUNT }?.reading?.takeIf { it.old != null }
    val lastRead = rows.values.mapNotNull { it.provider.balance?.fetchedAt?.takeIf { t -> t > 0 } }.maxOrNull()

    private val total = page.title.sums.joinToString(" + ") { money(it.amount, it.currency) }

    fun home(cards: List<PlanCardItem>, states: List<HostUiState>): QuotaHome {
        // Included provider limits are already in cards. Money-only rows are not plans.
        val plans = cards.count { card ->
            card.limits.isNotEmpty() || card.balances.isEmpty() || card.status.errors.isNotEmpty() ||
                card.status.subscription != null || card.status.loginRequired
        }
        if (secondUsageTab(plans, walletCount) == "balance") return QuotaHome.BALANCE
        if (plans > 0) return QuotaHome.PLANS
        val reachable = states.filter { it.linkVisual != HostLinkVisual.Offline && it.linkVisual != HostLinkVisual.Failed }
        if (reachable.any { it.agentsEpoch != it.connectionEpoch && !it.agentsReadFailed }) return QuotaHome.READING
        if (reachable.any { it.agentsReadFailed }) return QuotaHome.UNREAD
        return if (rows.isEmpty()) QuotaHome.PLANS else QuotaHome.KEYS
    }

    fun headline(): String {
        if (keyTile?.left != null) return money(keyTile.left, keyTile.currency)
        if (total.isNotEmpty()) return total
        if (previous != null) return money(previous.old, previous.currency)
        if (hasSeparateBalances) return words("Shown separately", "分开显示")
        return when (page.title.kind) {
            "need" -> words("Balance unavailable", "查不到余额")
            "keys" -> words("Available key quota", "密钥可用额度")
            "unlimited" -> words("Unlimited", "不限额")
            "failed" -> words("Couldn’t read balance", "没读到余额")
            "reading", "none" -> words("Reading…", "正在读取")
            else -> words("Pay as you go", "按用量付费")
        }
    }

    fun subtitle(): String {
        if (rows.isEmpty()) return ""
        val count = words(CountForms.english("%lld {provider|providers}", rows.size), "${rows.size} 家模型服务商")
        if (page.needs == 0) return count
        val action = words(CountForms.english("%lld {needs|need} attention", page.needs), "${page.needs} 家要处理")
        return "$count · $action"
    }
}

// Read every eligible configuration, including synced copies that share a single card.
internal suspend fun refreshUsageBalances(
    states: List<HostUiState>, sync: suspend () -> Unit,
    read: suspend (HostUiState, HostModelProvider) -> HostProviderBalance?,
): List<String> = coroutineScope {
    launch { withTimeoutOrNull(120_000L) { sync() } }
    states.filter { it.onlineEpoch != null }.map { state ->
        async {
            val failures = mutableListOf<String>()
            for (provider in state.providers) {
                if (provider.isLocal || provider.balanceSpec == null) continue
                val reading = read(state, provider)
                if (reading == null || !reading.error.isNullOrEmpty()) failures.add(provider.name)
            }
            failures
        }
    }.awaitAll().flatten().distinct().sorted()
}

// A row can leave composition while the page is still waiting for this same request.
internal fun balanceRetry(
    pageScope: CoroutineScope, read: suspend (BalanceSource) -> HostProviderBalance?, onFailure: (String) -> Unit,
): (BalanceSource) -> Unit = { target ->
    pageScope.launch {
        val reading = read(target)
        if (reading == null || !reading.error.isNullOrEmpty()) onFailure(target.provider.name)
    }
}

internal fun balanceRefreshFailure(names: List<String>, isZh: Boolean): String? {
    if (names.isEmpty()) return null
    val providers = names.joinToString(if (isZh) "、" else ", ")
    return trU(isZh, "Couldn’t refresh balances for $providers", "${providers} 的余额没刷到")
}

private fun money(value: Double?, currency: String?) = if (value == null) "—" else
    usageCurrency(currency ?: "USD") + "%,.2f".format(Locale.US, value)

@Composable
private fun MeteredSpendCard(page: UsagePageSnapshot, showUsage: () -> Unit) {
    val days = remember(page) {
        val start = page.calendar.addDays(-29, page.todayMs)
        page.dayTotals(null).filter { it.day in start..page.todayMs }
    }
    if (days.size != 30) return
    val amounts = remember(days) { days.fold(TokenParts()) { sum, day -> sum + day.parts }.pricedCurrencies }
    if (amounts.isEmpty()) return
    UsageSurface(Modifier.padding(horizontal = 16.dp).clip(RoundedCornerShape(20.dp)).clickable(onClick = showUsage)) {
        UsageRow(verticalAlignment = Alignment.Bottom) {
            Column(Modifier.weight(1f)) {
                UsageCaption(words("Estimated spend over 30 days", "最近 30 天约花了"))
                UsageValue(amounts.joinToString(" + ") { money(it.parts.cost, it.currency) }, 27)
            }
            amounts.singleOrNull()?.let { amount ->
                val values = remember(days, amount.currency) {
                    days.map { it.parts.measure(UsageMeasure.COST, UsageScope.COMPUTER, amount.currency) ?: 0.0 }
                }
                val colors = usageColors
                Canvas(Modifier.weight(2f).height(38.dp).padding(start = 4.dp)) {
                    val peak = values.maxOrNull()?.coerceAtLeast(.0001) ?: 1.0
                    val w = size.width / values.size
                    values.forEachIndexed { i, value ->
                        val h = size.height * (value / peak).toFloat()
                        drawRect(if (i == values.lastIndex) colors.blue else colors.gray,
                            Offset(i * w, size.height - h), Size(w * .68f, h))
                    }
                }
            }
        }
        HorizontalDivider(Modifier.padding(vertical = 12.dp), color = Palette.colors.lineSubtle)
        Row(verticalAlignment = Alignment.CenterVertically) {
            UsageCaption(words("View usage", "看用量统计"), Modifier.weight(1f), color = usageColors.blue)
            YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = usageColors.blue)
        }
    }
}

@Composable
private fun ProviderName(row: ProviderRow, modifier: Modifier = Modifier, list: Boolean = false) {
    val provider = row.provider
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // Initials are fallback artwork within the same fixed bounds as a provider logo.
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1f)) {
            ProviderMark(provider, size = if (list) 22.dp else 18.dp)
        }
        Column(Modifier.weight(1f)) {
            Text(provider.name, color = Palette.colors.ink, fontSize = if (list) 15.5.sp else 15.sp,
                fontWeight = if (list) FontWeight.Normal else FontWeight.SemiBold,
                maxLines = usageLineLimit, overflow = TextOverflow.Ellipsis)
            row.computer?.let { UsageCaption(it, size = 12) }
        }
    }
}

@Composable
private fun AmountLine(label: String, value: String) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        UsageCaption(label, Modifier.padding(end = 3.dp), 14)
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) { UsageValue(value, 14) }
    }
}

@Composable
internal fun PreviousReading(at: Double?) {
    val clock = rememberUsageReadClock(System.currentTimeMillis().toDouble())
    val time = at?.takeIf { it.isFinite() && it > 0 }?.let(clock::stamp)
    UsageCaption(if (time == null) words("Last reading", "上次读数")
        else words("Last reading: $time", "上次读数 $time"), size = 12, color = usageColors.warn)
}

@Composable
internal fun KeyQuotaRing(r: UsageMoney, diameter: Dp) {
    val color = when (r.tone) {
        "bad" -> usageColors.red
        "warn" -> usageColors.orange
        else -> usageColors.ring
    }
    val percent = r.percent ?: 0
    Canvas(Modifier.size(diameter)) {
        val pad = size.width / 20f
        val side = size.width - pad * 2
        val stroke = Stroke(2 * pad, cap = StrokeCap.Round)
        drawCircle(color.copy(.16f), side / 2, style = stroke)
        drawArc(color, -90f, 3.6f * percent, false, Offset(pad, pad), Size(side, side), style = stroke)
    }
}

@Composable
private fun KeyRing(r: UsageMoney) {
    val percent = r.percent ?: 0
    UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        KeyQuotaRing(r, 62.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            AmountLine(words("Used", "已用"), "$percent%")
            AmountLine(words("Limit", "上限"), money(r.limit, r.currency).removeSuffix(".00"))
        }
    }
}

@Composable
private fun Users(row: ProviderRow) {
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        row.users.take(3).forEach { AgentMark(it, size = 15.dp) }
    }
}

@Composable
private fun BalanceAmount(row: ProviderRow, old: Boolean) {
    val r = row.reading
    Column(Modifier.fillMaxWidth().alpha(if (old) .42f else 1f)) {
        UsageValue(money(if (old) r.old else r.amount, r.currency), 27)
        val parts = row.provider.balance?.parts.orEmpty().filter { it.kind == "topped_up" || it.kind == "granted" }
        if (parts.isEmpty() && !old) UsageCaption(words("Left in account", "账户里还剩"))
        for (part in parts) {
            AmountLine(if (part.kind == "granted") words("Gift", "赠送") else words("Top-up", "充值"),
                money(part.amount, part.currency))
        }
    }
}

@Composable
private fun BalanceCard(
    row: ProviderRow, modifier: Modifier, loading: Boolean, edit: () -> Unit, website: () -> Unit, retry: () -> Unit,
) {
    val r = row.reading
    val colors = usageColors
    UsageSurface(modifier.heightIn(min = 149.dp).clip(RoundedCornerShape(20.dp)).clickable(onClick = edit),
        20, PaddingValues(13.dp, 14.dp)) {
        ProviderName(row)
        Spacer(Modifier.height(12.dp))
        when (r.kind) {
            "quota" -> KeyRing(r)
            "keyQuota" -> {
                UsageValue(money(r.left, r.currency), 27, color = if (r.out) colors.red else Palette.colors.ink)
                UsageCaption(words("Available key quota", "密钥可用额度"))
            }
            "key" -> {
                Text(words("Invalid key", "密钥失效了"), fontSize = 20.sp, fontWeight = FontWeight.SemiBold, color = colors.warn)
                val name = row.provider.name
                UsageCaption(words("$name doesn’t recognize this key", "${name}不认这把密钥"))
            }
            "out" -> {
                UsageValue(money(r.amount, r.currency), 27, color = colors.red)
                UsageCaption(words("Used up. Messages will fail.", "用完了，发消息会失败"))
            }
            "unlimited" -> {
                UsageHeading(words("Unlimited", "不限额"))
                UsageCaption(words("This key has no spending limit", "这把密钥没设上限"))
            }
            "failed", "unread" -> when {
                r.old == null -> UsageHeading(words("No reading", "暂无读数"))
                row.scope == BalanceScope.KEY -> {
                    UsageValue(money(r.old, r.currency), 27)
                    UsageCaption(words("Available key quota", "密钥可用额度"))
                }
                else -> BalanceAmount(row, old = true)
            }
            else -> BalanceAmount(row, old = false)
        }
        Spacer(Modifier.weight(1f))
        Spacer(Modifier.height(10.dp))
        when (r.kind) {
            "out" -> UsagePill(words("Top up", "去充值"), Modifier.fillMaxWidth(), click = website)
            "key" -> UsagePill(words("Replace key", "更换密钥"), Modifier.fillMaxWidth(), enabled = row.online, click = edit)
            "unread" -> UsagePill(words("Read balance", "查询余额"), enabled = row.online && !loading, loading = loading, click = retry)
            "failed" -> UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    UsageCaption(words("Couldn’t read", "没读到"), color = colors.red)
                    if (r.old != null) PreviousReading(r.at)
                }
                UsagePill(words("Retry", "重试"), enabled = row.online && !loading, loading = loading, click = retry)
            }
            else -> UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                if (r.kind == "quota") {
                    val left = money(r.left, r.currency)
                    val color = when (r.tone) {
                        "bad" -> colors.red
                        "warn" -> colors.warn
                        else -> Palette.colors.ink2
                    }
                    UsageCaption(usageFigures(if (r.out) words("Used up", "已用完") else words("$left left", "还剩 $left")),
                        Modifier.weight(1f), 13, color)
                } else if (row.users.isNotEmpty()) {
                    UsageCaption(words(CountForms.english("%lld {agent|agents}", row.users.size), "${row.users.size} 个智能体在用"),
                        Modifier.weight(1f), 12)
                }
                Users(row)
            }
        }
    }
}

internal fun LazyListScope.balances(
    app: AppModel, data: UsageProviders, only: Boolean, snapshot: UsagePageSnapshot?, columns: Int,
    navigate: (AppRoute) -> Unit, retry: (BalanceSource) -> Unit, showUsage: () -> Unit,
) {
    if (data.rows.isEmpty()) return
    if (!only) item("balance-title") {
        UsageRow(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(top = 16.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            UsageHeading(words("Model providers", "模型服务商"), Modifier.weight(1f))
            UsageCaption(words("Pay as you go", "按用量付费"))
        }
    } else if (data.showMeteredSpend && snapshot != null) {
        item("metered-spend") { MeteredSpendCard(snapshot, showUsage) }
    }
    if (data.hasSeparateBalances) item("separate-balances") {
        UsageCaption(words("Balances that may share a wallet are shown separately and left out of the total.",
            "这几笔余额可能来自同一个钱包，分开显示，不计入合计。"),
            Modifier.padding(horizontal = 20.dp).padding(bottom = 10.dp))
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
    itemsIndexed(data.page.order.cards.chunked(columns), key = { _, keys -> "balance-${keys.first()}" }) { i, keys ->
        val scope = rememberCoroutineScope()
        val context = LocalContext.current
        val base = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = if (i == 0) 0.dp else 10.dp)
        Row(if (columns == 1) base else base.height(IntrinsicSize.Min),
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            for (key in keys) {
                val row = data.rows.getValue(key)
                val tile = if (columns == 1) Modifier.weight(1f) else Modifier.weight(1f).fillMaxHeight()
                val target = row.target
                val host = app.hostById(target.hostId)
                val requestKey = remember(target.provider) { target.provider.balanceRequestKey }
                val loading = host?.balanceRequests?.inFlight?.collectSliceAsState(requestKey) { requestKey in it }?.value == true
                BalanceCard(row, tile, loading, { edit(row) }, { scope.launch { website(row, context) } }) {
                    retry(target)
                }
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
                UsageCaption(words("No balance API", "这几家没有查询接口"), size = 13)
            }
        }
        val links = data.page.order.none
        itemsIndexed(links, key = { _, key -> "link-$key" }) { index, key ->
            val scope = rememberCoroutineScope()
            val context = LocalContext.current
            val row = data.rows.getValue(key)
            val top = if (index == 0) 20.dp else 0.dp
            val bottom = if (index == links.lastIndex) 20.dp else 0.dp
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)
                .background(usageColors.card, RoundedCornerShape(top, top, bottom, bottom))
                .padding(horizontal = 15.dp)) {
                if (index > 0) HorizontalDivider(thickness = .5.dp, color = Palette.colors.lineSubtle)
                UsageRow(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    ProviderName(row, Modifier.weight(1f).clickable { edit(row) }, list = true)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Users(row)
                        val web = row.provider.presetId != null && row.online
                        Row(Modifier.clickable {
                            if (web) scope.launch { website(row, context) } else edit(row)
                        }.heightIn(min = 34.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(if (web) words("Website", "去官网看") else words("Provider settings", "服务商设置"),
                                fontSize = 14.sp, color = usageColors.blue)
                            if (web) YuyuIconView(YuyuIcon.External, size = 13.dp, tint = usageColors.blue)
                        }
                    }
                }
            }
        }
    }
    if (only) item("balance-note") {
        UsageCaption(if (data.walletCount == 0) words("Tap refresh to check the available quota for each key.",
            "点右上角刷新，查看每把密钥还剩多少额度。")
        else if (data.page.title.kind == "metered" && !data.hasSeparateBalances)
            words("There’s no reset time. Check your provider’s website for the remaining balance.",
                "没有重置时间。要看还剩多少，到服务商的官网查。")
        else words("No plan or reset time. Tap refresh to read the balances from your providers.",
            "按用量付费，没有套餐，也没有重置时间。余额由服务商给出，点右上角重新读。"),
            Modifier.padding(20.dp), 12)
    }
}
