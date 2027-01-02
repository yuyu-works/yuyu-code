package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import java.time.LocalDate
import kotlin.math.ceil

@Immutable
internal data class AccountRow(
    val card: PlanCardItem, val name: String, val account: PageAccount, val sort: QuotaCard,
    val rings: PageRings, val date: String?, val message: String, val age: String?,
) {
    val id get() = card.cardKey
    val previewRing = account.statusWindow?.let { window ->
        PageRing(window.name, window.name, window.percent, window)
    } ?: rings.show.maxByOrNull { it.percent }
    val failed get() = account.state == "failed"
    val unavailable get() = account.attention == "login" || account.attention == "stopped"
}

internal fun remaining(at: Double, now: Double): String {
    val minutes = maxOf(1, ceil((at - now) / 60_000).toInt())
    val d = minutes / 1440
    val h = minutes / 60 % 24
    val m = minutes % 60
    return listOfNotNull(
        if (d > 0) words("${d}d", "${d}天") else null,
        if (h > 0) words("${h}h", "${h}小时") else null,
        if (m > 0 && d == 0) words("${m}m", "${m}分钟") else null,
    ).joinToString(words(" ", ""))
}

internal fun PageWindow.resetText(now: Double): String? {
    if (analysis?.limit?.isStale(now) == true) return words("Resetting", "即将重置")
    val time = resetsAt?.let { remaining(it, now) } ?: return null
    return words("Resets in $time", "${time}后重置")
}

internal fun PageWindow.quotaText(left: Boolean): String =
    displayPercent(left)?.let { "$it%" } ?: words("Used up", "已用完")

private fun PageAccount.message(now: Double): String {
    val time = line.at?.let { remaining(it, now) }
    return when {
        attention == "stopped" -> words("Subscription ended", "订阅停了")
        attention == "login" -> words("Sign-in expired", "登录过期了")
        state == "failed" -> words("Couldn’t read", "没读到")
        state == "reading" -> words("Reading…", "正在读")
        line.kind == "back" -> if (time == null) words("Used up", "用完了")
            else words("Back in $time", "${time}后恢复")
        line.kind == "covered" -> when (lead.firstOrNull { it.covered }?.analysis?.cover) {
            QuotaCover.RESOURCE_PACK -> words("Using a resource pack", "正在用资源包")
            QuotaCover.CREDITS -> words("Using credits", "正在用积分")
            else -> words("Using extra usage", "正在用额外用量")
        }
        line.kind == "early" && time != null -> words("Runs out in $time", "预计${time}后用完")
        state == "notYet" -> words("Use it once to see quota", "用过一次以后才有额度")
        else -> fullest?.resetText(now).orEmpty()
    }
}

private fun PlanCardItem.readingState(reading: Boolean) = when {
    status.errors.isNotEmpty() -> "failed"
    limits.isNotEmpty() || staleLimits.isNotEmpty() || balances.isNotEmpty() -> "ready"
    reading -> "reading"
    else -> "notYet"
}

private fun accountRow(card: PlanCardItem, name: String, now: Double, today: LocalDate, state: String): AccountRow {
    val status = card.status
    val limits = card.limits.ifEmpty { card.staleLimits }
    val attention = status.attention(today) ?: PlanAttention.LOGIN.takeIf {
        PlanReadError.SIGN_IN in status.errors.values
    }
    val analyzed = limits.associateWith {
        analyzeQuotaWindow(it, now, card.balances.any { b -> b.amount > 0 },
            limits.any { l -> l.window.endsWith("resource_pack") && (l.usedPercent ?: 0.0) < 100 })
    }
    val windows = analyzed.mapValues { (limit, a) ->
        val money = limit.amount != null
        val budget = limit.isEnterpriseBudget(card.harness, card.planTier)
        val name = if (budget) words("Monthly budget", "月预算")
            else shortWindowLabel(limit, YuyuStrings.isChinese())
        // A rounded percentage alone does not mean the host blocked spending.
        val reached = a.reached && (!money || limit.state == PlanLimit.State.REACHED)
        PageWindow(name, limit.quotaLength?.div(60000)?.toInt(),
            a.percent, reached, a.covered, money, limit.resetsAt?.takeIf { it > now }, a.pace?.outAt, a, enterpriseBudget = budget)
    }
    val blocked = windows.filterValues { it.enterpriseBudget && it.reached && !it.covered }.keys
    val main = (limits.leadCardWindows(now).map { it.limit }.filterNot { it.isExtraUsage } + blocked).distinct()
    val groups = buildList {
        if (main.isNotEmpty()) add(PageGroup("main", null, main.mapNotNull(windows::get)))
        limits.filterNot { it in main }.cardGroups(now).forEach { g ->
            val kind = if (g.windows.all { it.limit.isExtraUsage }) "extra" else "model"
            add(PageGroup(kind, g.planScopeLabel(),
                g.windows.mapNotNull { windows[it.limit] }))
        }
    }
    val account = PageAccount(card.cardKey, card.harness, attention?.name?.lowercase(), state,
        status.subscription?.daysLeft(today)?.toInt(), groups)
    val sort = QuotaCard(card.cardKey, name, card.planTier, state, attention, status.subscription?.date?.day,
        analyzed.values.toList(), main.mapNotNull(analyzed::get))
    val date = card.subscriptionText(today)?.let {
        if (attention == PlanAttention.SOON && status.subscription?.date?.source == "estimated")
            listOfNotNull(it.top, it.bottom).joinToString(" · ") else it.top
    }
    val age = card.readAt?.let {
        val hours = ((now - it) / 3_600_000).toInt()
        val age = if (hours in 1..23) words("${hours}h", "$hours 小时") else remaining(now, it)
        words("$age ago", "${age}前的数")
    }
    return AccountRow(card, name, account, sort, account.rings(), date, account.message(now), age)
}

@Composable
internal fun accountRows(cards: List<PlanCardItem>, now: Double, reading: Boolean): List<AccountRow> {
    val language = LocalLanguageVersion.current
    val previous = remember(now, language) { mutableMapOf<String, AccountRow>() }
    return remember(cards, previous, reading) {
        val computers = cards.groupBy { it.title }.mapValues { (_, sameName) ->
            sameName.map { it.primaryHostId }.distinct().size
        }
        val today = LocalDate.now()
        val current = cards.map { card ->
            val name = if (computers.getValue(card.title) > 1) {
                listOfNotNull(card.title, card.hosts.firstOrNull { it.hostId == card.primaryHostId }?.hostName)
                    .joinToString(" · ")
            } else card.title
            val state = card.readingState(reading)
            previous[card.cardKey]?.takeIf { it.card == card && it.name == name && it.account.state == state }
                ?: accountRow(card, name, now, today, state)
        }
        previous.clear()
        current.associateByTo(previous) { it.id }
        current
    }
}

internal fun TitlePart.headline(now: Double, left: Boolean): String {
    val time = at?.let { remaining(it, now) }
    val back = time?.let { words(if (kind == "used") "one back in $it" else "One back in $it", "${it}后恢复一个") }
    fun join(vararg parts: String?) = parts.filterNotNull().joinToString(words(", ", "，"))
    return when (kind) {
        "need" -> if (count != null) words(CountForms.english("%lld {needs|need} attention", count), "$count 个要你处理")
            else join(if (stopped > 0) words("$stopped ended", "$stopped 个停了") else null,
                if (login > 0) words(CountForms.english("%lld {needs|need} sign-in", login), "$login 个要重新登录") else null,
                if (soon > 0) words("$soon ending soon", "$soon 个快到期") else null)
        "used" -> join(words("$count used up", "$count 个用完了"), back)
        "usable" -> words("$count ready", "$count 个能用")
        "allUsed" -> words("All used up", "都用完了")
        "back" -> back.orEmpty()
        "early" -> join(words(CountForms.english("%lld {runs|run} out early", count), "$count 个会提前用完"),
            time?.let { words("first in $it", "最早${it}后") })
        "fine" -> words("All have enough", "都够用")
        "tightest" -> join(if (left) words("Lowest has $percent% left", "最紧的剩 $percent%")
            else words("Highest used $percent%", "最紧的用了 $percent%"),
            time?.let { words("resets in $it", "${it}后重置") })
        "unread" -> join(if (failed > 0) words("$failed unavailable", "$failed 个没读到") else null,
            if (reading > 0) words("$reading reading", "$reading 个正在读") else null)
        "reading" -> words("Reading…", "正在读")
        "failed" -> words("Couldn’t read", "没读到")
        "accounts" -> words(CountForms.english("%lld {account|accounts}", count), "$count 个账号")
        else -> words("No plans", "没有套餐账号")
    }
}
