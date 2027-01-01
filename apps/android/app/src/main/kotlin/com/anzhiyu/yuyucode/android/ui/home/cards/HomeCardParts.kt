package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.text
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowRing
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.ProjectIcon
import com.anzhiyu.yuyucode.kit.model.TaskSummary

private val cardShape = RoundedCornerShape(18.dp)

@Composable
private fun Modifier.cardSurface(shape: RoundedCornerShape = cardShape): Modifier =
    clip(shape).background(Palette.colors.card).border(0.5.dp, Palette.colors.lineSubtle, shape)

@Composable
private fun Modifier.cardSurfaceUnclipped(shape: RoundedCornerShape = cardShape): Modifier =
    background(Palette.colors.card, shape).border(0.5.dp, Palette.colors.lineSubtle, shape)

@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.openRow(onClick: () -> Unit, onLongClick: (() -> Unit)?): Modifier =
    combinedClickable(role = Role.Button, onClick = onClick, onLongClick = onLongClick)

/** What the first words of a card's second line say, which gives them their color. */
internal enum class HomeLineTone { Plain, Strong, Waiting, Failed }

/** The list supplies 12dp outer gutters and 8dp between cards. */
@Composable
internal fun HomeSessionCard(
    title: String,
    subtitle: String,
    agentId: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    onLongClick: (() -> Unit)? = null,
    unread: Boolean = false,
    waiting: Int = 0,
    running: Boolean = false,
    stacked: Boolean = false,
    progress: String? = null,
    spokenSubtitle: String = subtitle,
    inlineStep: Boolean = false,
    tone: HomeLineTone = when {
        waiting > 0 -> HomeLineTone.Waiting
        running -> HomeLineTone.Strong
        else -> HomeLineTone.Plain
    },
    dimmed: Boolean = false,
    mark: (@Composable () -> Unit)? = null,
    tag: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    children: (@Composable ColumnScope.() -> Unit)? = null,
) {
    val colors = Palette.colors
    val faded = if (dimmed) Modifier.alpha(0.66f) else Modifier
    Box(modifier.fillMaxWidth()) {
        if (stacked) {
            for (layer in 2 downTo 1) {
                Box(
                    Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                        .padding(horizontal = (layer * 11).dp).padding(bottom = ((2 - layer) * 6).dp)
                        .height(34.dp).cardSurfaceUnclipped(),
                )
            }
        }
        Column(Modifier.padding(bottom = if (stacked) 12.dp else 0.dp).fillMaxWidth().cardSurface()) {
            Row(
                Modifier.fillMaxWidth().openRow(onClick, onLongClick)
                    .heightIn(min = 66.dp).padding(start = 13.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(40.dp).then(faded), contentAlignment = Alignment.Center) {
                    if (mark != null) mark() else HomeMarkTile(agentId)
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        title, faded, color = colors.ink, fontSize = 16.sp, lineHeight = 21.sp,
                        fontWeight = if (stacked || unread) FontWeight.SemiBold else FontWeight.Normal,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    HomeCardSubtitle(
                        subtitle, tone, tag, if (stacked) homeCountLine(subtitle, running, waiting > 0) else null,
                        running = running && !stacked && !inlineStep, inlineStep = inlineStep,
                        progress = progress, spoken = spokenSubtitle,
                    )
                }
                Box(Modifier.widthIn(min = 44.dp), contentAlignment = Alignment.Center) {
                    if (trailing != null) trailing() else HomeCardStatus(waiting, running, unread)
                }
            }
            if (children != null) {
                children()
                Spacer(Modifier.height(9.dp))
            }
        }
    }
}

@Composable
internal fun HomeMarkTile(
    agentId: String,
    channel: String? = null,
    botAvatar: BotAvatar? = null,
    botName: String = "",
    run: TaskSummary? = null,
    away: Boolean = false,
    agents: List<String> = emptyList(),
    channelIcon: String? = null,
) {
    val colors = Palette.colors
    Box(Modifier.size(40.dp).background(colors.subtle, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
        when {
            run != null -> WorkflowRing(run, 23.dp, away = away)
            agents.isNotEmpty() -> agents.take(4).forEachIndexed { i, id ->
                AgentMark(
                    id, size = 15.dp,
                    modifier = Modifier.offset(
                        x = if (agents.size == 1) 0.dp else if (i % 2 == 0) (-9.5).dp else 9.5.dp,
                        y = if (agents.size <= 2) 0.dp else if (i < 2) (-9.5).dp else 9.5.dp,
                    ),
                )
            }
            else -> AgentMark(agentId, size = 24.dp)
        }
        if (!channel.isNullOrBlank() || botAvatar != null) {
            Box(
                Modifier.align(Alignment.BottomEnd).offset(5.dp, 5.dp).size(21.dp)
                    .background(colors.card, CircleShape).padding(1.5.dp).clip(CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                if (!channel.isNullOrBlank()) {
                    Box(
                        Modifier.fillMaxSize().background(colors.control).semantics { contentDescription = channel },
                        contentAlignment = Alignment.Center,
                    ) {
                        if (channelIcon != null && channelIcon.startsWith("data:image/")) {
                            ProjectIconMark(
                                ProjectIcon.Image(channel, dataUrl = channelIcon), size = 18.dp,
                                fallbackIcon = YuyuIcon.Message, useTwoToneFolder = false,
                            )
                        } else if (channel.equals("tg", true) || channel.startsWith("tele", true)) {
                            TelegramPlane()
                        } else {
                            val first = channel.substring(0, channel.offsetByCodePoints(0, 1))
                            Text(first.uppercase(), fontSize = 11.sp, color = Color.White, maxLines = 1) // color-role: the channel logo keeps its white initial
                        }
                    }
                } else if (botAvatar != null) {
                    BotAvatarView(botAvatar, botName, 18.dp)
                }
            }
        }
    }
}

@Composable
private fun TelegramPlane() {
    Canvas(Modifier.size(12.dp)) {
        val unit = size.minDimension / 12f
        val plane = Path().apply {
            moveTo(0.6f * unit, 5.5f * unit)
            lineTo(11.5f * unit, 1.1f * unit)
            lineTo(9.5f * unit, 11f * unit)
            lineTo(5.3f * unit, 7.8f * unit)
            lineTo(9.4f * unit, 3.3f * unit)
            lineTo(3.8f * unit, 6.6f * unit)
            close()
            moveTo(4.2f * unit, 7.1f * unit)
            lineTo(4.7f * unit, 10.1f * unit)
            lineTo(6.1f * unit, 8.9f * unit)
            close()
        }
        drawPath(plane, Color.White)
    }
}

/** With large text a card's tag has a line of its own. */
@Composable
internal fun homeTagWraps(): Boolean = LocalDensity.current.fontScale > 1.2f

/** [counts] is the line of a stack, which counts what it holds. */
@Composable
private fun HomeCardSubtitle(
    text: String,
    tone: HomeLineTone,
    tag: (@Composable () -> Unit)?,
    counts: AnnotatedString?,
    running: Boolean,
    inlineStep: Boolean,
    progress: String?,
    spoken: String,
) {
    val colors = Palette.colors
    val stacked = counts != null
    val line = counts ?: buildAnnotatedString {
        append(text)
        val color = when (tone) {
            HomeLineTone.Plain -> return@buildAnnotatedString
            HomeLineTone.Strong -> colors.ink
            HomeLineTone.Waiting -> colors.att
            HomeLineTone.Failed -> colors.danger
        }
        addStyle(SpanStyle(color, fontWeight = FontWeight.Medium), 0, text.substringBefore(" · ").length)
    }
    val wrapTag = tag != null && (running || homeTagWraps())
    val scale = LocalDensity.current.fontScale
    val lines = when {
        inlineStep -> if (wrapTag) 2 else 1
        stacked -> if (scale > 1.3f) 2 else 1
        scale > 1.3f -> 3
        scale > 1f -> 2
        else -> 1
    }
    Row(
        if (running) Modifier.clearAndSetSemantics { this.text = AnnotatedString(spoken) } else Modifier,
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val label = Modifier.weight(1f, fill = false)
        Text(
            line, if (progress == null) label else label.alignByBaseline(), fontSize = 13.5.sp, lineHeight = 18.sp,
            color = colors.ink3, minLines = if (running) lines else 1, maxLines = lines,
            overflow = TextOverflow.Ellipsis,
        )
        if (progress != null) {
            Text(
                "· $progress", Modifier.alignByBaseline(), fontSize = 13.5.sp, lineHeight = 18.sp,
                color = colors.ink3, maxLines = 1, softWrap = false,
            )
        }
        if (stacked) YuyuIconView(YuyuIcon.ChevronRight, size = 13.dp, tint = colors.ink3)
        if (!wrapTag) tag?.invoke()
    }
    if (wrapTag) tag?.invoke()
}

@Composable
internal fun HomeCardTag(label: String, expanded: Boolean, onClick: () -> Unit) {
    val colors = Palette.colors
    Row(
        Modifier.heightIn(min = 20.dp).clip(CircleShape).background(colors.subtle)
            .clickable(role = Role.Button, onClick = onClick).padding(horizontal = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, Modifier.weight(1f, false), color = colors.ink2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Disclosure(expanded)
    }
}

/** A workflow's place among its steps, which unfolds them. */
@Composable
internal fun HomeStepTag(at: Int, total: Int, expanded: Boolean, onClick: () -> Unit) {
    val spoken = YuyuStrings.tf("Step %lld of %lld", at, total)
    Row(
        Modifier.heightIn(min = 20.dp).clip(RoundedCornerShape(6.dp)).clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = spoken },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(
            (if (homeTagWraps()) "" else "· ") + "$at/$total", Modifier.clearAndSetSemantics {},
            color = Palette.colors.ink3, fontSize = 13.5.sp, lineHeight = 18.sp, maxLines = 1,
        )
        Disclosure(expanded)
    }
}

internal fun waitingBadgeDiameter(fontScale: Float): Float = 20f * fontScale.coerceIn(1f, 1.3f)

@Composable
internal fun HomeCardStatus(waiting: Int, running: Boolean, unread: Boolean) {
    val colors = Palette.colors
    when {
        waiting > 0 -> {
            val density = LocalDensity.current
            val diameter = waitingBadgeDiameter(density.fontScale).dp
            val textSize = with(density) { (diameter * 0.65f).toSp() }
            val badge = if (waiting < 10) Modifier.size(diameter)
                else Modifier.height(diameter).widthIn(min = diameter)
            Box(
                badge.background(colors.attDot, CircleShape)
                    .semantics { contentDescription = YuyuStrings.tf("%lld need you", waiting) },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    waiting.toString(), Modifier.padding(horizontal = if (waiting < 10) 0.dp else diameter * 0.23f),
                    color = Color.White, fontWeight = FontWeight.SemiBold,
                    fontSize = textSize, lineHeight = textSize, maxLines = 1,
                )
            }
        }
        running -> DotMatrix(Modifier.semantics { contentDescription = YuyuStrings.t("Running") })
        unread -> Box(Modifier.size(9.dp).background(colors.control, CircleShape).semantics {
            contentDescription = YuyuStrings.t("Unread")
        })
    }
}

@Composable
internal fun HomeStackCard(
    title: String,
    subtitle: String,
    agents: List<String>,
    onClick: () -> Unit,
    shortened: Boolean = false,
    onToggle: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    running: Boolean = false,
    waiting: Int = 0,
) {
    HomeSessionCard(
        title, subtitle, agents.firstOrNull().orEmpty(), onClick, modifier, stacked = true,
        running = running, waiting = waiting,
        mark = { HomeMarkTile(agents.firstOrNull().orEmpty(), agents = agents) },
        trailing = {
            if (onToggle != null) {
                val label = YuyuStrings.t(if (shortened) "Show more (Home)" else "Show fewer (Home)")
                Box(
                    Modifier.size(44.dp).clickable(role = Role.Button, onClick = onToggle)
                        .semantics { contentDescription = label },
                    contentAlignment = Alignment.Center,
                ) { ShortenArrow(shortened) }
            }
        },
    )
}

@Composable
private fun ShortenArrow(shortened: Boolean, standalone: Boolean = false) {
    val colors = Palette.colors
    val surface = if (standalone) {
        Modifier.background(colors.card, CircleShape).border(0.5.dp, colors.lineSubtle, CircleShape)
    } else Modifier.background(colors.subtle, CircleShape)
    Box(Modifier.size(30.dp).then(surface), contentAlignment = Alignment.Center) {
        YuyuIconView(
            if (shortened) YuyuIcon.ChevronDown else YuyuIcon.ChevronUp,
            size = 15.dp, tint = Palette.colors.ink2,
        )
    }
}

@Composable
internal fun HomeShortenRow(onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button, onClick = onClick).padding(end = 11.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(YuyuStrings.t("Show fewer (Home)"), color = Palette.colors.ink3, fontSize = 14.sp)
        ShortenArrow(false, standalone = true)
    }
}

@Composable
private fun Disclosure(expanded: Boolean) {
    YuyuIconView(
        if (expanded) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
        size = 12.dp, tint = Palette.colors.ink3,
        contentDescription = YuyuStrings.t(if (expanded) "Collapse" else "Expand"),
    )
}

@Composable
private fun HeaderEnd(
    waiting: Int,
    running: Int,
    label: String,
    onAdd: (() -> Unit)?,
    record: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    if (waiting > 0) HomeCardStatus(waiting, false, false)
    if (running > 0) {
        Spacer(Modifier.width(9.dp))
        DotMatrix(size = 12.dp)
        Spacer(Modifier.width(5.dp))
        Text(
            running.toString(), Modifier.semantics { contentDescription = YuyuStrings.tf("%lld running", running) },
            color = colors.ink2, fontSize = 15.sp,
        )
    }
    if (record != null) {
        Spacer(Modifier.width(8.dp))
        record()
    }
    if (onAdd != null) {
        Spacer(Modifier.width(if (record != null) 2.dp else 6.dp))
        Box(
            Modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onAdd),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(YuyuIcon.Plus, tint = colors.ink3, contentDescription = label)
        }
    } else {
        Spacer(Modifier.width(12.dp))
    }
}

@Composable
internal fun HomeDeviceHeader(
    name: String,
    detail: String,
    running: Int,
    waiting: Int,
    expanded: Boolean,
    onClick: (() -> Unit)?,
    onAdd: (() -> Unit)?,
    modifier: Modifier = Modifier,
    offline: Boolean = false,
    reconnecting: Boolean = false,
    optionalDetail: Boolean = false,
    onLongClick: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    Row(
        modifier.fillMaxWidth().heightIn(min = 50.dp).padding(start = 12.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).then(if (onClick != null) Modifier.openRow(onClick, onLongClick) else Modifier)
                .heightIn(min = 48.dp).semantics { heading() },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            // The right-hand counters and disclosure have already reserved their space.
            BoxWithConstraints(Modifier.weight(1f, fill = false)) {
                val nameStyle = LocalTextStyle.current.copy(fontSize = 22.sp, fontWeight = FontWeight.Bold)
                val detailStyle = LocalTextStyle.current.copy(fontSize = 14.sp)
                val showDetail = when {
                    detail.isBlank() -> false
                    !optionalDetail -> true
                    LocalDensity.current.fontScale > 1.3f && detail == YuyuStrings.t("Online") -> false
                    else -> {
                        val measurer = rememberTextMeasurer()
                        val nameWidth = measurer.measure(name, nameStyle, softWrap = false, maxLines = 1).size.width
                        val detailWidth = measurer.measure(detail, detailStyle, softWrap = false, maxLines = 1).size.width
                        nameWidth + with(LocalDensity.current) { 7.dp.roundToPx() } + detailWidth <= constraints.maxWidth
                    }
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Text(
                        name, Modifier.weight(1f, false), style = nameStyle,
                        color = if (offline) colors.ink3 else colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    if (showDetail) {
                        Text(
                            detail, Modifier.widthIn(max = 138.dp), style = detailStyle,
                            color = if (reconnecting) colors.warning else colors.ink3,
                            maxLines = 1, overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            if (onClick != null) Disclosure(expanded)
        }
        HeaderEnd(waiting, running, YuyuStrings.t("New session here"), if (offline) null else onAdd)
    }
}

/** Running and waiting counts come first, followed by neutral totals or names. */
@Composable
internal fun homeCountLine(text: String, running: Boolean, waiting: Boolean): AnnotatedString {
    val colors = Palette.colors
    return buildAnnotatedString {
        append(text)
        var start = 0
        fun emphasize(style: SpanStyle) {
            if (start >= text.length) return
            val end = text.indexOf(" · ", start).takeIf { it >= 0 } ?: text.length
            addStyle(style, start, end)
            start = end + " · ".length
        }
        if (running) emphasize(SpanStyle(color = colors.ink, fontWeight = FontWeight.Medium))
        if (waiting) emphasize(SpanStyle(color = colors.att))
    }
}

@Composable
private fun HomeHostLabel(name: String) {
    Text(
        name, Modifier.widthIn(max = 85.dp), color = Palette.colors.ink3, fontSize = 14.sp,
        maxLines = 1, overflow = TextOverflow.Ellipsis,
    )
}

internal fun botDetailText(full: AnnotatedString, measuredWidth: Int, availableWidth: Int): AnnotatedString {
    val total = full.text.lastIndexOf(" · ")
    return if (measuredWidth > availableWidth && total > 0) full.subSequence(0, total) else full
}

@Composable
private fun BotDetailLine(detail: AnnotatedString, expanded: Boolean) {
    val measurer = rememberTextMeasurer()
    val style = LocalTextStyle.current.copy(fontSize = 14.sp)
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val space = constraints.maxWidth - with(LocalDensity.current) { 12.dp.roundToPx() + 6.dp.roundToPx() }
        val large = LocalDensity.current.fontScale > 1.3f
        val shown = if (large) detail else {
            val width = measurer.measure(detail, style, softWrap = false, maxLines = 1).size.width
            botDetailText(detail, width, space)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                shown,
                Modifier.weight(1f, fill = false).clearAndSetSemantics { text = detail },
                style = style, color = Palette.colors.ink3, maxLines = if (large) 2 else 1,
                overflow = TextOverflow.Ellipsis,
            )
            Disclosure(expanded)
        }
    }
}

@Composable
internal fun HomeBotHeader(
    name: String,
    agentId: String,
    avatar: @Composable () -> Unit,
    detail: AnnotatedString,
    expanded: Boolean,
    onClick: () -> Unit,
    onAdd: (() -> Unit)?,
    modifier: Modifier = Modifier,
    onLongClick: (() -> Unit)? = null,
    hostName: String? = null,
    gesture: Modifier? = null,
) {
    val colors = Palette.colors
    val surface = when {
        expanded -> Modifier
        gesture != null -> Modifier.cardSurfaceUnclipped()
        else -> Modifier.cardSurface()
    }
    Row(
        modifier.fillMaxWidth().then(surface)
            .heightIn(min = if (expanded) 62.dp else 66.dp).padding(start = 12.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(Modifier.weight(1f).then(gesture ?: Modifier.openRow(onClick, onLongClick)).heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(42.dp), contentAlignment = Alignment.Center) { avatar() }
            Spacer(Modifier.width(11.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        name, Modifier.weight(1f, false).semantics { heading() },
                        color = colors.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    AgentMark(agentId, size = 14.dp)
                    if (hostName != null) HomeHostLabel(hostName)
                }
                BotDetailLine(detail, expanded)
            }
        }
        HeaderEnd(0, 0, YuyuStrings.t("New chat"), onAdd)
    }
}

/** Keep each folder independently keyed and draggable even when adjacent closed rows share a surface. */
@Composable
internal fun HomeFolderHeader(
    name: String,
    count: Int,
    icon: @Composable () -> Unit,
    running: Int,
    waiting: Int,
    expanded: Boolean,
    onClick: () -> Unit,
    onAdd: (() -> Unit)?,
    modifier: Modifier = Modifier,
    hostName: String? = null,
    pinned: Boolean = false,
    joinTop: Boolean = false,
    joinBottom: Boolean = false,
    onLongClick: (() -> Unit)? = null,
    gesture: Modifier? = null,
    record: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    val top = if (joinTop) 0.dp else 18.dp
    val bottom = if (joinBottom) 0.dp else 18.dp
    val shape = RoundedCornerShape(top, top, bottom, bottom)
    val surface = when {
        expanded -> Modifier
        !joinTop && !joinBottom -> if (gesture != null) Modifier.cardSurfaceUnclipped(shape) else Modifier.cardSurface(shape)
        else -> Modifier.clip(shape).background(colors.card).drawBehind {
            // Move shared edges beyond the clip so only the outer outline and the inset divider remain.
            val stroke = kotlin.math.ceil(0.5.dp.toPx())
            val inset = stroke / 2
            val radius = 18.dp.toPx()
            val start = if (joinTop) -radius else inset
            val end = if (joinBottom) size.height + radius else size.height - inset
            drawRoundRect(
                color = colors.lineSubtle, topLeft = Offset(inset, start),
                size = Size(size.width - stroke, end - start), cornerRadius = CornerRadius(radius - inset),
                style = Stroke(stroke),
            )
        }
    }
    Box(modifier.fillMaxWidth().then(surface)) {
        if (!expanded && joinTop) {
            HorizontalDivider(Modifier.padding(start = 65.dp), thickness = 0.5.dp, color = colors.line)
        }
        Row(
            Modifier.fillMaxWidth()
                .heightIn(min = if (expanded) 52.dp else 54.dp).padding(start = 12.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(Modifier.weight(1f).then(gesture ?: Modifier.openRow(onClick, onLongClick)).heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(42.dp), contentAlignment = Alignment.Center) { icon() }
                Spacer(Modifier.width(11.dp))
                Row(
                    Modifier.weight(1f).semantics { heading() },
                    horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        name, Modifier.weight(1f, false), fontSize = 17.sp, color = colors.ink,
                        fontWeight = if (expanded) FontWeight.SemiBold else FontWeight.Medium,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    if (hostName != null) HomeHostLabel(hostName)
                    if (pinned) YuyuIconView(YuyuIcon.Pin, size = 13.dp, tint = colors.ink3, contentDescription = YuyuStrings.t("Pinned"))
                    Text(
                        count.toString(), Modifier.semantics { stateDescription = YuyuStrings.tf("%lld sessions", count) },
                        fontSize = 15.sp, color = colors.ink3,
                    )
                    Disclosure(expanded)
                }
            }
            HeaderEnd(waiting, running, YuyuStrings.tf("New session in %@", name), onAdd, record)
        }
    }
}
