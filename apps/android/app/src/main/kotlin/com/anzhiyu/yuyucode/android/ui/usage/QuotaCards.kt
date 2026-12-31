package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import kotlin.math.roundToInt

internal fun UsageColors.tone(tone: QuotaTone?) = when (tone) {
    QuotaTone.BAD -> red
    QuotaTone.WARN -> orange
    QuotaTone.OK -> ring
    else -> gray
}

internal fun UsageColors.status(row: AccountRow, default: Color) = when {
    row.account.attention == "login" -> warn
    row.failed || row.account.attention == "stopped" || row.account.kind == "used" -> red
    row.account.kind == "early" -> warn
    else -> default
}

@Composable
internal fun QuotaHeading(
    count: Int, sort: QuotaSort, left: Boolean,
    choose: (QuotaSort) -> Unit, display: (PlanLimitDisplayMode) -> Unit,
) {
    UsageRow(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(usageFigures(words(CountForms.english("%lld {account|accounts}", count), "$count 个账号")),
            Modifier.weight(1f), fontSize = 13.5.sp, lineHeight = 20.sp, color = Palette.colors.ink3)
        QuotaOrder(sort, left, choose, display)
    }
}

@Composable
internal fun QuotaOrder(
    sort: QuotaSort, left: Boolean, choose: (QuotaSort) -> Unit, display: (PlanLimitDisplayMode) -> Unit,
    showIcon: Boolean = false,
) {
    var expanded by remember { mutableStateOf(false) }
    val labels = listOf(words("Highest risk", "风险最高"), words("First to reset", "最快恢复"),
        words("Earliest expiry", "最早到期"), words("Account name", "账号名称"), words("Custom order", "自定义顺序"))
    Box {
        Row(Modifier.clickable { expanded = true }.heightIn(min = 20.dp).padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            if (showIcon) YuyuIconView(YuyuIcon.Sort, size = 15.dp, tint = Palette.colors.ink2)
            Text(labels[sort.ordinal], Modifier.weight(1f, fill = false), fontSize = 13.5.sp, lineHeight = 20.sp, color = Palette.colors.ink2)
            YuyuIconView(YuyuIcon.ChevronDown, size = 14.dp, tint = Palette.colors.ink2)
        }
        DropdownMenu(expanded, { expanded = false }, containerColor = usageColors.card,
            shape = RoundedCornerShape(20.dp)) {
            QuotaSort.entries.forEach { mode ->
                DropdownMenuItem(text = { Text(labels[mode.ordinal], color = Palette.colors.ink) },
                    trailingIcon = { if (mode == sort) YuyuIconView(YuyuIcon.Check, size = 16.dp, tint = usageColors.blue) },
                    onClick = { expanded = false; choose(mode) })
            }
            HorizontalDivider(color = Palette.colors.line)
            PlanLimitDisplayMode.entries.forEach { mode ->
                DropdownMenuItem(text = { Text(if (mode.showsRemaining) words("Left", "剩余")
                    else words("Used", "已使用"), color = Palette.colors.ink) },
                    trailingIcon = { if (left == mode.showsRemaining) YuyuIconView(YuyuIcon.Check, size = 16.dp, tint = usageColors.blue) },
                    onClick = { expanded = false; display(mode) })
            }
        }
    }
}

@Composable
internal fun QuotaRings(
    row: AccountRow, left: Boolean, diameter: Int, strokeWidth: Float = diameter * .09f, gap: Float = strokeWidth * .36f,
    single: Boolean = false,
) {
    val colors = usageColors
    val stopped = row.account.attention in listOf("login", "stopped")
    val visible = remember(row, stopped, single) {
        when {
            stopped -> emptyList()
            single -> listOfNotNull(row.previewRing)
            else -> row.rings.show
        }
    }
    Canvas(Modifier.size(diameter.dp)) {
        val stroke = strokeWidth.dp.toPx()
        if (visible.isEmpty()) {
            val dash = if (row.account.state == "reading") null
                else PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 4.6.dp.toPx()))
            val width = if (dash != null) minOf(2.dp.toPx(), stroke) else stroke * .7f
            drawCircle(colors.gray, size.width / 2 - width / 2, style = Stroke(width, pathEffect = dash))
        }
        for ((i, ring) in visible.withIndex()) {
            val analysis = ring.source?.analysis
            val color = colors.tone(analysis?.tone)
            val inset = stroke / 2 + i * (stroke + gap.dp.toPx())
            val side = size.width - 2 * inset
            val origin = Offset(inset, inset)
            val box = androidx.compose.ui.geometry.Size(side, side)
            fun arc(value: Float, alpha: Float) {
                if (value > 0f) drawArc(color.copy(alpha), -90f, value * 360f, false,
                    origin, box, style = Stroke(stroke, cap = StrokeCap.Round))
            }
            arc(1f, if (colors.dark) .24f else .16f)
            if (analysis?.timeMark == true) arc(analysis.passed?.toFloat() ?: 0f, if (colors.dark) .26f else .20f)
            if (analysis?.tone != QuotaTone.IDLE) arc((if (left) 100 - ring.percent else ring.percent) / 100f, 1f)
        }
    }
}

@Composable
internal fun AccountName(row: AccountRow, modifier: Modifier, size: Int = 15, icon: Dp = 18.dp, note: (@Composable () -> Unit)? = null) {
    val mono = note == null && row.account.attention in listOf("login", "stopped")
    Row(modifier, verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(if (note == null) 6.dp else 10.dp)) {
        AgentMark(row.card.harness, size = icon, mono = mono, color = row.card.color.takeUnless { mono },
            modifier = Modifier.alpha(if (mono) .45f else 1f))
        val label = row.name
        val number = label.takeLastWhile { it.isDigit() }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row {
                Text(label.dropLast(number.length), Modifier.weight(1f, fill = false).alignByBaseline(), fontSize = size.sp,
                    lineHeight = (size + 3).sp, maxLines = usageLineLimit, overflow = TextOverflow.Ellipsis,
                    fontWeight = FontWeight.SemiBold, color = Palette.colors.ink)
                if (number.isNotEmpty()) Text(number, Modifier.alignByBaseline(), fontSize = size.sp,
                    lineHeight = (size + 3).sp, maxLines = 1, fontWeight = FontWeight.SemiBold, color = Palette.colors.ink)
            }
            note?.invoke()
        }
    }
}

@Composable
internal fun VisiblePlan(row: AccountRow, visible: MutableSet<Pair<String, String>>) {
    DisposableEffect(row.card.hosts, visible) {
        val entries = row.card.hosts.map { it.hostId to it.agentId }
        visible.addAll(entries)
        onDispose { entries.forEach { visible.remove(it) } }
    }
}

@Composable
internal fun Recovery(
    app: AppModel, row: AccountRow, navigate: (AppRoute) -> Unit,
    actions: SubscriptionActions? = null, showAge: Boolean = true,
) {
    val card = row.card
    val context = LocalContext.current
    val login = row.account.attention == "login"
    val ref = card.hosts.firstOrNull { it.loginRequired } ?: card.hosts.firstOrNull()
    when {
        row.account.attention == "stopped" -> PlanWebsiteButton(card, pill = true)
        login && ref != null -> PlanButton(words("Sign in again", "重新登录"), pill = true) {
            navigate(AppRoute.AgentDetail(ref.hostId, ref.agentId))
        }
        row.failed -> {
            if (showAge) row.age?.let { UsageCaption(it, size = 12) }
            SubscriptionFeedback(card, actions ?: rememberSubscriptionActions(app), showsFailure = true)
            if (PlanReadError.OFFLINE in card.status.errors.values && ref != null) {
                PlanButton(words("Check connection and proxy", "检查网络或代理")) {
                    navigate(AppRoute.HostSettings(ref.hostId))
                }
            }
            val action = card.verification
            listOf(action?.url to words("Verify account", "前往验证"),
                action?.learnMoreUrl to words("Learn more", "了解详情")).forEach { (url, label) ->
                if (url != null && runCatching { java.net.URI(url).let {
                        it.scheme == "https" && !it.host.isNullOrEmpty() && it.userInfo == null
                    } }.getOrDefault(false)) {
                    PlanButton(label, external = true) { openExternalUrl(context, url) }
                }
            }
        }
    }
}

@Composable
internal fun Modifier.reorderAccount(
    index: Int, columns: Int, count: Int, list: LazyListState, rowKey: String, gap: Dp,
    move: (Int, Int) -> Unit,
): Modifier {
    var offset by remember { mutableStateOf(Offset.Zero) }
    val reorder by rememberUpdatedState(move)
    return zIndex(if (offset == Offset.Zero) 0f else 1f).graphicsLayer {
        translationX = offset.x
        translationY = offset.y
    }.semantics {
        customActions = buildList {
            if (index > 0) add(CustomAccessibilityAction(words("Move up", "上移")) { reorder(index, index - 1); true })
            if (index + 1 < count) add(CustomAccessibilityAction(words("Move down", "下移")) {
                reorder(index, index + 1); true
            })
        }
    }.pointerInput(index, columns, count, list, rowKey, gap) {
        detectDragGesturesAfterLongPress(onDragEnd = {
            val x = (index % columns + (offset.x / (size.width + gap.toPx())).roundToInt()).coerceIn(0, columns - 1)
            val row = index / columns
            val visible = list.layoutInfo.visibleItemsInfo
            val origin = visible.find { it.key == rowKey }
            val y = if (origin == null) {
                row + (offset.y / (size.height + gap.toPx())).roundToInt()
            } else {
                // Rows of this group are contiguous. Use the measured bounds, including wrapped labels.
                val first = origin.index - row
                val center = origin.offset + origin.size / 2f + offset.y
                val target = visible.filter { it.index - first in 0..(count - 1) / columns }
                    .minByOrNull { item ->
                        val end = item.offset + item.size
                        maxOf(item.offset - center, center - end, 0f)
                    }
                (target ?: origin).index - first
            }
            offset = Offset.Zero
            reorder(index, (y * columns + x).coerceIn(0, count - 1))
        }, onDragCancel = { offset = Offset.Zero }) { change, delta ->
            change.consume()
            offset += delta
        }
    }
}

@Composable
internal fun QuotaTile(
    app: AppModel, row: AccountRow, now: Double, left: Boolean, big: Boolean, tileWidth: Dp,
    modifier: Modifier, open: (AccountRow) -> Unit, reset: (PlanCardItem) -> Unit, navigate: (AppRoute) -> Unit,
) {
    val card = row.card
    val colors = usageColors
    val stopped = row.account.attention in listOf("login", "stopped")
    val narrow = tileWidth < 197.dp
    val tier = card.planTier
    val tierBelow = if (big || tier == null) false else {
        val measurer = rememberTextMeasurer()
        val style = LocalTextStyle.current
        val nameWidth = measurer.measure(row.name, style.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
            softWrap = false).size.width
        val tierWidth = measurer.measure(tier, style.copy(fontSize = 12.sp), softWrap = false).size.width
        // Allow for the card insets, agent icon and two gaps.
        nameWidth + tierWidth > with(LocalDensity.current) { (tileWidth - 26.dp - 18.dp - 12.dp).roundToPx() }
    }
    val locale = YuyuStrings.activeLocale()
    UsageSurface(modifier.clip(RoundedCornerShape(20.dp)).clickable(role = Role.Button) { open(row) },
        20, PaddingValues(if (big) 18.dp else 13.dp, 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            AccountName(row, Modifier.weight(1f), if (big) 17 else 15)
            if (!tierBelow) tier?.let { UsageCaption(it, size = 12) }
        }
        if (tierBelow && stopped) tier?.let { UsageCaption(it, size = 12) }
        card.listAccountLabel?.let { UsageCaption(it, size = 12) }
        Spacer(Modifier.height(12.dp))
        val diameter = if (big) 104 else if (androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp < 392) 54 else 62
        UsageRow(Modifier.fillMaxWidth().alpha(if (row.failed && !stopped && row.rings.show.isNotEmpty()) .45f else 1f),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (big) 22.dp else if (narrow) 9.dp else 13.dp)) {
            QuotaRings(row, left, diameter)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(if (big) 8.dp else 2.dp)) {
                if (!stopped) for (ring in row.rings.show) {
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(ring.label, Modifier.weight(1f), fontSize = (if (big) 15 else 12).sp,
                                color = Palette.colors.ink2, maxLines = usageLineLimit, overflow = TextOverflow.Ellipsis)
                            val tone = ring.source?.analysis?.tone
                            val percent = ring.source?.displayPercent(left)
                            if (percent == null) {
                                UsageCaption(words("Used up", "已用完"), size = if (big) 15 else 12, color = colors.tone(tone))
                            } else {
                                UsageValue("$percent%", if (big) 19 else 14,
                                    color = when (tone) {
                                        QuotaTone.WARN -> colors.warn
                                        QuotaTone.BAD -> colors.red
                                        else -> Palette.colors.ink
                                    })
                            }
                        }
                        if (big) ring.source?.resetText(now)?.let { UsageCaption(it, size = 12) }
                    }
                }
                if (row.account.state == "reading" && !stopped) repeat(2) {
                    Box(Modifier.fillMaxWidth(if (it == 0) .9f else .65f).height(11.dp)
                        .background(colors.track, RoundedCornerShape(6.dp)))
                }
                if (stopped || row.rings.show.isEmpty() && row.account.state != "reading") {
                    Text(row.message, fontSize = if (!big && tileWidth < 176.dp) 13.sp else 15.sp,
                        lineHeight = 20.sp, fontWeight = FontWeight.SemiBold,
                        color = colors.status(row, Palette.colors.ink2))
                }
            }
        }
        Spacer(Modifier.weight(1f))
        Spacer(Modifier.height(10.dp))
        if (!stopped && (row.rings.show.isNotEmpty() || row.account.state == "reading") &&
            row.message.isNotBlank() && (!big || row.account.line.kind != "reset" || row.failed))
            UsageCaption(row.message, color = colors.status(row, Palette.colors.ink2))
        if (!stopped) {
            val note = listOfNotNull(tier.takeIf { tierBelow }, row.date).joinToString(" · ")
            if (note.isNotBlank()) {
                if (big) HorizontalDivider(Modifier.padding(vertical = 6.dp), color = Palette.colors.lineSubtle)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    UsageCaption(note, Modifier.weight(1f), 12,
                        if (row.account.attention == "soon") colors.warn else Palette.colors.ink3)
                    if (big && row.account.attention == null) row.account.days?.takeIf { it > 0 }?.let {
                        UsageCaption(YuyuStrings.tf("Plan: %lld days left", it), size = 12)
                    }
                }
            }
            for (balance in card.balances) {
                UsageCaption(buildAnnotatedString {
                    append(balance.localizedLabel(locale))
                    append(" · ")
                    append(usageFigures(balance.formattedAmount(locale)))
                    balance.expiryNote(now, locale)?.let { append(" · $it") }
                }, size = 12)
            }
            card.resets?.let { credits ->
                PlanButton(if (credits.count > 0) YuyuStrings.tf("Reset credits · %lld", credits.count)
                    else YuyuStrings.t("Reset credits"), enabled = card.resetSource != null) { reset(card) }
            }
        }
        Recovery(app, row, navigate)
    }
}
