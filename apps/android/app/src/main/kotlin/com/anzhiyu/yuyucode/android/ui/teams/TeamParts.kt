package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.AccountAvatar
import com.anzhiyu.yuyucode.android.ui.common.PHONE_TOP_BAR_HEIGHT_DP
import com.anzhiyu.yuyucode.android.ui.common.StepNote
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.rememberTopSafeInsetDp
import com.anzhiyu.yuyucode.android.ui.settings.SettingsTopBar
import com.anzhiyu.yuyucode.kit.teams.HandledDevice
import com.anzhiyu.yuyucode.kit.teams.JoinedBy
import com.anzhiyu.yuyucode.kit.teams.TeamAccess
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import com.anzhiyu.yuyucode.kit.teams.TeamNotice
import com.anzhiyu.yuyucode.kit.teams.TeamNoticeKind
import com.anzhiyu.yuyucode.kit.teams.WaitingDevice
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** The time, which moves on while something says how long ago it was. */
@Composable
internal fun rememberNow(stepMs: Long = CLOCK_STEP_MS): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(stepMs) {
        while (true) {
            delay(stepMs)
            now = System.currentTimeMillis()
        }
    }
    return now
}

/** "2 min ago" */
internal fun agoText(atMs: Long, nowMs: Long): String {
    val minutes = ((nowMs - atMs) / 60_000).coerceAtLeast(0)
    return when {
        minutes < 1 -> YuyuTeamStrings.t("just now")
        minutes < 60 -> YuyuTeamStrings.tf("%@ min ago", minutes)
        minutes < 24 * 60 -> YuyuTeamStrings.tf("%@ h ago", minutes / 60)
        else -> YuyuTeamStrings.tf("%@ d ago", minutes / (24 * 60))
    }
}

/** "Dec 18", and with the year when it is another one. */
internal fun dayText(atMs: Long, nowMs: Long = System.currentTimeMillis()): String {
    val day = dayOf(atMs)
    val isThisYear = day.year == dayOf(nowMs).year
    val pattern = when {
        YuyuStrings.isChinese() -> if (isThisYear) "M 月 d 日" else "yyyy 年 M 月 d 日"
        else -> if (isThisYear) "MMM d" else "MMM d, yyyy"
    }
    return DateTimeFormatter.ofPattern(pattern, YuyuStrings.activeLocale()).format(day)
}

/** "9:12" */
internal fun clockText(atMs: Long): String = DateTimeFormatter.ofPattern("H:mm", YuyuStrings.activeLocale())
    .format(Instant.ofEpochMilli(atMs).atZone(ZoneId.systemDefault()))

internal fun isToday(atMs: Long): Boolean = dayOf(atMs) == dayOf(System.currentTimeMillis())

private fun dayOf(atMs: Long): LocalDate = Instant.ofEpochMilli(atMs).atZone(ZoneId.systemDefault()).toLocalDate()

/** Whose device waits, as the title of its row. */
internal val WaitingDevice.title: String get() = deviceTitle(kind, name, isMine)

/** The same for one that does not wait any more. */
internal val HandledDevice.title: String get() = deviceTitle(kind, name, isMine)

private fun deviceTitle(kind: TeamDeviceKind, name: String?, isMine: Boolean): String = when {
    isMine -> YuyuTeamStrings.t(if (kind == TeamDeviceKind.PHONE) "Your new phone" else "Your new computer")
    else -> YuyuTeamStrings.tf(
        if (kind == TeamDeviceKind.PHONE) "%@’s phone" else "%@’s computer",
        name ?: YuyuTeamStrings.t("the new member"),
    ).asStart
}

/** How it came to wait, and since when. */
internal fun WaitingDevice.detail(nowMs: Long): String {
    val ago = agoText(askedAtMs, nowMs)
    return when (joinedBy) {
        null -> YuyuTeamStrings.tf("Requested %@", ago)
        JoinedBy.WEB_LINK, JoinedBy.OPEN_INVITE -> YuyuTeamStrings.tf("Joined with a web link · %@", ago)
        JoinedBy.APP_LINK -> YuyuTeamStrings.tf("Joined with an in-app invite link · %@", ago)
    }
}

internal val TeamDeviceKind.icon: YuyuIcon
    get() = if (this == TeamDeviceKind.PHONE) YuyuIcon.Phone else YuyuIcon.Computer

internal val TeamDeviceKind.label: String
    get() = YuyuTeamStrings.t(if (this == TeamDeviceKind.PHONE) "Phone" else "Computer")

/** Why something cannot be opened, or null when it can or nobody knows yet. */
internal val TeamAccess.trouble: String?
    get() = when (this) {
        TeamAccess.UNREAD, TeamAccess.READY -> null
        TeamAccess.WAITING -> "Waiting for its key"
        TeamAccess.BROKEN -> "The key we received doesn’t work"
    }

internal val TeamNotice.icon: YuyuIcon
    get() = if (kind == TeamNoticeKind.DEVICES_REPLACED) YuyuIcon.Devices else YuyuIcon.Key

internal fun TeamNotice.title(hosted: Boolean): String = when (kind) {
    TeamNoticeKind.DEVICES_REPLACED -> YuyuTeamStrings.tf("All devices were replaced for %@", personName(name, hosted))
    TeamNoticeKind.OWNER_RECOVERED -> YuyuTeamStrings.t(if (hosted) YuyuTeamStrings.hostedOwner else "Ownership was transferred using company recovery")
}

internal fun TeamNotice.text(hosted: Boolean): String = when (kind) {
    TeamNoticeKind.DEVICES_REPLACED ->
        YuyuTeamStrings.t("Before you share anything important, call or meet to make sure it’s them.")
    TeamNoticeKind.OWNER_RECOVERED -> YuyuTeamStrings.tf(
        if (hosted) YuyuTeamStrings.hostedOwnerHelp else "The owner changed from %@ to %@. If this is news to you, ask your company’s IT.",
        personName(name, hosted),
        personName(otherName, hosted),
    )
}

/** The title of a group on the home, with an orange dot when it waits for the user. */
@Composable
internal fun TeamGroupTitle(text: String, modifier: Modifier = Modifier, count: Int? = null, waits: Boolean = false) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) { heading() }
            .padding(start = 20.dp, end = 16.dp, top = 18.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (waits) TeamDot(colors.attDot)
        Text(
            text = text,
            style = YuyuType.section.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink2,
        )
        if (count != null) {
            Text(text = count.toString(), style = YuyuType.facts.tabular, color = colors.ink3)
        }
    }
}

@Composable
internal fun TeamDot(color: Color, modifier: Modifier = Modifier, size: Dp = 6.5.dp) {
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(color),
    )
}

/** A row of the home itself, outside of any card. */
@Composable
internal fun TeamRow(
    title: String,
    detail: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
    leading: @Composable () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 58.dp)
            .padding(horizontal = 20.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        leading()
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                text = title,
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = detail,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        trailing?.invoke()
    }
}

/** What a press on a row does, drawn at its end like a small button. The whole row is what is pressed. */
@Composable
internal fun RowPill(text: String, isEnabled: Boolean = true) {
    val colors = Palette.colors
    val alpha = if (isEnabled) 1f else 0.45f
    Text(
        text = text,
        style = YuyuType.buttonSmall,
        color = colors.primaryInk.copy(alpha = alpha),
        maxLines = 1,
        softWrap = false,
        modifier = Modifier
            .clearAndSetSemantics {}
            .clip(RoundedCornerShape(8.dp))
            .background(colors.primaryBg.copy(alpha = colors.primaryBg.alpha * alpha))
            .padding(horizontal = 12.dp, vertical = 6.dp),
    )
}

/** What the user begins with to let a device in. */
internal val WaitingDevice.action: String get() = YuyuTeamStrings.t(if (isMine) "Scan" else "Check")

/** An icon on a tile of the size of an avatar. */
@Composable
internal fun TeamTile(icon: YuyuIcon, tint: Color = Palette.colors.iconInk, size: Dp = AVATAR_SIZE) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier = Modifier
            .size(size)
            .clip(shape)
            .background(colors.card)
            .border(0.5.dp, colors.line, shape),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(icon = icon, size = size / 2, tint = tint)
    }
}

/** The person whose device waits, with the kind of device in the corner, or only the device when it is the user's own. */
@Composable
internal fun WaitingDeviceMark(device: WaitingDevice, size: Dp = AVATAR_SIZE) {
    if (device.isMine) {
        TeamTile(device.kind.icon, size = size)
        return
    }
    val colors = Palette.colors
    Box(modifier = Modifier.clearAndSetSemantics {}) {
        AccountAvatar(name = device.name, avatarUrl = null, size = size)
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .offset(x = 4.dp, y = 4.dp)
                .size(17.dp)
                .clip(CircleShape)
                .background(colors.card)
                .border(0.5.dp, colors.line, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = device.kind.icon, size = 10.dp, tint = colors.ink2)
        }
    }
}

/** A card about the whole of a team or a project, above what is in it. */
@Composable
internal fun TeamBanner(
    icon: YuyuIcon,
    title: String,
    text: String?,
    modifier: Modifier = Modifier,
    isAlarming: Boolean = false,
    buttons: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    YuyuCard(
        modifier = modifier.fillMaxWidth(),
        backgroundColor = if (isAlarming) colors.dangerTint else colors.card,
        borderColor = if (isAlarming) colors.dangerBorder else colors.lineSubtle,
        padding = PaddingValues(16.dp),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = if (text == null) Alignment.CenterVertically else Alignment.Top,
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(RoundedCornerShape(11.dp))
                    .background(if (isAlarming) colors.danger.copy(alpha = 0.12f) else colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = icon, size = 20.dp, tint = if (isAlarming) colors.danger else colors.ink2)
            }
            Column(
                modifier = Modifier
                    .weight(1f)
                    .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = title,
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    modifier = Modifier.semantics { heading() },
                )
                if (text != null) {
                    Text(
                        text = text,
                        style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
                        color = colors.ink2,
                    )
                }
            }
        }
        if (buttons != null) {
            Spacer(Modifier.height(14.dp))
            buttons()
        }
    }
}

/** Stands in for a row that is still to come, [index] being the how manieth of them. */
@Composable
internal fun GreyRow(
    index: Int = 0,
    padding: PaddingValues = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
    mark: @Composable () -> Unit = { GreyBar(width = 24.dp, height = 20.dp) },
) {
    Row(
        modifier = Modifier
            .clearAndSetSemantics {}
            .padding(padding),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        mark()
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            GreyBar(width = GREY_WIDTHS[index % GREY_WIDTHS.size], height = 10.dp)
            GreyBar(width = GREY_WIDTHS[(index + 1) % GREY_WIDTHS.size] + 28.dp, height = 8.dp)
        }
    }
}

@Composable
private fun GreyBar(width: Dp, height: Dp) {
    Box(
        modifier = Modifier
            .size(width = width, height = height)
            .clip(RoundedCornerShape(5.dp))
            .background(Palette.colors.subtle),
    )
}

/** A quiet remark below a list. */
@Composable
internal fun TeamRemark(icon: YuyuIcon, title: String, text: String, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 10.dp)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(modifier = Modifier.size(width = 18.dp, height = 20.dp), contentAlignment = Alignment.Center) {
            YuyuIconView(icon = icon, size = 17.dp, tint = colors.ink3)
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(text = title, style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp), color = colors.ink2)
            Text(text = text, style = YuyuType.facts, color = colors.ink3)
        }
    }
}

/** One of the buttons at the foot of a [TeamPage]. */
internal data class TeamPageButton(
    val text: String,
    val style: YuyuButtonStyle = YuyuButtonStyle.Subtle,
    val isBusy: Boolean = false,
    val onClick: () -> Unit,
)

/** A whole page about one thing, with what to do about it at its foot. */
@Composable
internal fun TeamPage(
    icon: YuyuIcon,
    title: String,
    text: String,
    buttons: List<TeamPageButton>,
    minHeight: Dp,
    modifier: Modifier = Modifier,
    isAlarming: Boolean = false,
    note: String? = null,
) {
    val colors = Palette.colors
    Box(modifier = modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        Column(
            modifier = Modifier
                .widthIn(max = 460.dp)
                .fillMaxWidth()
                .heightIn(min = minHeight)
                .padding(horizontal = 24.dp, vertical = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(
                modifier = Modifier
                    .padding(top = minHeight * 0.14f, bottom = 32.dp)
                    .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    modifier = Modifier
                        .size(60.dp)
                        .clip(CircleShape)
                        .background(if (isAlarming) colors.dangerTint else colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = icon, size = 26.dp, tint = if (isAlarming) colors.danger else colors.ink)
                }
                Spacer(Modifier.height(20.dp))
                Text(
                    text = title,
                    style = YuyuType.navTitle.copy(fontSize = 21.sp, lineHeight = 28.sp),
                    color = colors.ink,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.semantics { heading() },
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    text = text,
                    style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 22.sp),
                    color = colors.ink2,
                    textAlign = TextAlign.Center,
                )
            }
            Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (note != null) StepNote(note, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                buttons.forEach { button ->
                    YuyuButton(
                        text = button.text,
                        onClick = button.onClick,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp),
                        style = button.style,
                        loading = button.isBusy,
                        maxLines = 2,
                    )
                }
            }
        }
    }
}

/** A page of its own that has only one thing to say. */
@Composable
internal fun NoticeScreen(
    title: String,
    icon: YuyuIcon,
    heading: String,
    text: String,
    buttons: List<TeamPageButton>,
    onBack: () -> Unit,
    isAlarming: Boolean = false,
    note: String? = null,
) {
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(Palette.colors.app),
    ) {
        val top = rememberTopSafeInsetDp() + PHONE_TOP_BAR_HEIGHT_DP.dp
        val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
        val pageHeight = (maxHeight - top - bottom).coerceAtLeast(0.dp)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(top = top, bottom = bottom),
        ) {
            TeamPage(
                icon = icon,
                title = heading,
                text = text,
                buttons = buttons,
                minHeight = pageHeight,
                isAlarming = isAlarming,
                note = note,
            )
        }
        SettingsTopBar(title = title, onBack = onBack, overlaid = true, surfaceColor = Palette.colors.app)
    }
}

internal val AVATAR_SIZE = 34.dp
private const val CLOCK_STEP_MS = 30_000L
private val GREY_WIDTHS = listOf(92.dp, 70.dp, 108.dp)
