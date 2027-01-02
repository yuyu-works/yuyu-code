package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.loadBotChats
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.kit.model.BotView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Single highest-priority status phrase shown after "Show N more" or dispatched rows. */
internal data class HomeTailStatus(
    val text: String,
    val urgent: Boolean = false,
)

/** Picks only the single most pressing hidden status: waiting (orange) > running > fresh. */
internal fun homeTailStatus(waiting: Int, running: Int, fresh: Int): HomeTailStatus? = when {
    waiting > 0 -> HomeTailStatus(YuyuStrings.tf("%lld need you", waiting), urgent = true)
    running > 0 -> HomeTailStatus(YuyuStrings.tf("%lld running", running), urgent = false)
    fresh > 0 -> HomeTailStatus(YuyuStrings.tf("%lld new (Home)", fresh), urgent = false)
    else -> null
}

/** Progressive fit decision for the inline tail row so "Show N more" never truncates or overlaps. */
internal data class HomeMoreTailFit(
    val showStatus: Boolean,
    val showAllWord: Boolean,
    val wrapSecondRow: Boolean,
)

internal fun resolveHomeMoreTailFit(
    availablePx: Int,
    leftLeadPx: Int,
    primaryPx: Int,
    statusPx: Int,
    allWordPx: Int,
    allChevronPx: Int,
    shortenPx: Int,
    gapPx: Int,
): HomeMoreTailFit {
    val hasStatus = statusPx > 0
    val hasAllWord = allWordPx > 0
    if (availablePx <= 0) {
        return HomeMoreTailFit(showStatus = hasStatus, showAllWord = hasAllWord, wrapSecondRow = false)
    }
    val rightChevronOnly = allChevronPx + shortenPx
    val rightFull = allWordPx + rightChevronOnly
    if (leftLeadPx + primaryPx + (if (hasStatus) statusPx else 0) + gapPx + rightFull <= availablePx) {
        return HomeMoreTailFit(showStatus = hasStatus, showAllWord = hasAllWord, wrapSecondRow = false)
    }
    if (leftLeadPx + primaryPx + gapPx + rightFull <= availablePx) {
        return HomeMoreTailFit(showStatus = false, showAllWord = hasAllWord, wrapSecondRow = false)
    }
    if (leftLeadPx + primaryPx + gapPx + rightChevronOnly <= availablePx) {
        return HomeMoreTailFit(showStatus = false, showAllWord = false, wrapSecondRow = false)
    }
    return HomeMoreTailFit(showStatus = false, showAllWord = hasAllWord, wrapSecondRow = true)
}

/**
 * Coordinates background loading of remaining open Bot chat pages from Home's inline tail so
 * scrolling the tail item off-screen never cancels an in-flight load.
 */
@Stable
internal class HomeBotPagingController(
    private val scope: CoroutineScope,
    private val loadPages: suspend (HostModel, String, Double, Long) -> Unit = { host, botId, createdAt, epoch ->
        host.loadBotChats(
            botId = botId,
            createdAt = createdAt,
            connectionEpoch = epoch,
            archived = false,
            maxSteps = 200,
        )
    },
    private val isHostOnline: (HostModel) -> Boolean = { it.isOnline },
    private val onToast: (String) -> Unit,
    private val isAppLocked: () -> Boolean = { false },
) {
    val loading = mutableStateMapOf<String, Boolean>()
    private val jobs = mutableMapOf<String, Job>()

    fun isLoading(sectionKey: String): Boolean = loading[sectionKey] == true

    fun loadRemaining(
        sectionKey: String,
        host: HostModel,
        bot: BotView,
        connectionEpoch: Long,
    ) {
        if (!isHostOnline(host)) {
            onToast(YuyuStrings.t("This computer is offline."))
            return
        }
        if (jobs[sectionKey]?.isActive == true) return
        loading[sectionKey] = true
        lateinit var job: Job
        job = scope.launch {
            try {
                loadPages(host, bot.id, bot.createdAt, connectionEpoch)
            } catch (e: CancellationException) {
                if (!currentCoroutineContext().isActive) throw e
                if (!isAppLocked()) {
                    onToast(YuyuStrings.t("This computer is offline."))
                }
            } catch (e: Throwable) {
                if (currentCoroutineContext().isActive) {
                    val reason = if (!isHostOnline(host)) {
                        YuyuStrings.t("This computer is offline.")
                    } else {
                        e.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Action failed")
                    }
                    onToast(reason)
                }
            } finally {
                if (jobs[sectionKey] === job) {
                    jobs.remove(sectionKey)
                    loading.remove(sectionKey)
                }
            }
        }
        jobs[sectionKey] = job
    }

    fun cancel(sectionKey: String) {
        jobs.remove(sectionKey)?.cancel()
        loading.remove(sectionKey)
    }

    fun cancelAll() {
        val current = jobs.values.toList()
        jobs.clear()
        loading.clear()
        current.forEach { it.cancel() }
    }
}

@Composable
internal fun rememberHomeBotPaging(app: AppModel): HomeBotPagingController {
    val scope = rememberCoroutineScope()
    val controller = remember(scope, app) {
        HomeBotPagingController(
            scope = scope,
            onToast = { app.showToast(it) },
            isAppLocked = { app.lock.locked.value },
        )
    }
    DisposableEffect(controller) {
        onDispose { controller.cancelAll() }
    }
    return controller
}

@Composable
internal fun HomeShortenArrowButton(
    shortened: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val label = YuyuStrings.t(if (shortened) "Show more (Home)" else "Show fewer (Home)")
    Box(
        modifier
            .size(44.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(30.dp)
                .background(colors.card, CircleShape)
                .border(0.5.dp, colors.lineSubtle, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                if (shortened) YuyuIcon.ChevronDown else YuyuIcon.ChevronUp,
                size = 15.dp,
                tint = colors.ink2,
            )
        }
    }
}

/**
 * Single-line text tail placed directly on the page background below a section's cards:
 * - Normal / shortened: `⌄ Show X more · <status>        All › (○)`
 * - Expanded all:       `⌃ Show less                     All ›`
 * - All listed + short: `                                     (○)`
 */
@Composable
internal fun HomeMoreTailRow(
    more: Int,
    expandedAll: Boolean,
    loading: Boolean,
    status: HomeTailStatus?,
    allSpokenLabel: String,
    shortened: Boolean,
    onPrimaryClick: (() -> Unit)?,
    onOpenAll: () -> Unit,
    onToggleShorten: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val showPrimary = more > 0 || expandedAll
    if (!showPrimary && onToggleShorten == null) return

    if (!showPrimary) {
        Row(
            modifier
                .fillMaxWidth()
                .heightIn(min = 44.dp)
                .padding(end = 12.dp),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            HomeShortenArrowButton(shortened = shortened, onClick = onToggleShorten!!)
        }
        return
    }

    val isCollapse = more <= 0 && expandedAll
    val primaryText = if (isCollapse) YuyuStrings.t("Show less") else YuyuStrings.tf("Show %lld more (Home)", more)
    val allWord = YuyuStrings.t("All")
    val spokenPrimary = if (!isCollapse && status != null) "$primaryText · ${status.text}" else primaryText
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val primaryStyle = LocalTextStyle.current.copy(fontSize = 15.sp, lineHeight = 20.sp)
    val allStyle = LocalTextStyle.current.copy(fontSize = 15.sp, lineHeight = 20.sp)

    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .padding(start = 25.dp, end = 12.dp),
    ) {
        val leftLeadPx = with(density) { (40.dp + 12.dp).roundToPx() }
        val primaryPx = measurer.measure(primaryText, primaryStyle, softWrap = false, maxLines = 1).size.width
        val statusSuffix = if (!isCollapse && status != null) " · ${status.text}" else ""
        val statusPx = if (statusSuffix.isEmpty()) 0 else {
            measurer.measure(statusSuffix, primaryStyle, softWrap = false, maxLines = 1).size.width
        }
        val allWordPx = measurer.measure(allWord, allStyle, softWrap = false, maxLines = 1).size.width +
            with(density) { 4.dp.roundToPx() }
        val allChevronPx = with(density) { 30.dp.roundToPx() }
        val shortenPx = if (!isCollapse && onToggleShorten != null) with(density) { 44.dp.roundToPx() } else 0
        val gapPx = with(density) { 8.dp.roundToPx() }
        val fit = resolveHomeMoreTailFit(
            availablePx = constraints.maxWidth,
            leftLeadPx = leftLeadPx,
            primaryPx = primaryPx,
            statusPx = statusPx,
            allWordPx = allWordPx,
            allChevronPx = allChevronPx,
            shortenPx = shortenPx,
            gapPx = gapPx,
        )

        val primaryLabel: AnnotatedString = buildAnnotatedString {
            append(primaryText)
            if (fit.showStatus && status != null) {
                val sepStart = length
                append(" · ")
                addStyle(SpanStyle(color = colors.ink3), sepStart, length)
                val statusStart = length
                append(status.text)
                addStyle(
                    SpanStyle(color = if (status.urgent) colors.att else colors.ink3),
                    statusStart,
                    length,
                )
            }
        }

        @Composable
        fun PrimaryAction(rowModifier: Modifier) {
            Row(
                rowModifier
                    .heightIn(min = 44.dp)
                    .then(
                        if (onPrimaryClick != null) Modifier.clickable(role = Role.Button, onClick = onPrimaryClick)
                        else Modifier,
                    )
                    .clearAndSetSemantics {
                        role = Role.Button
                        contentDescription = spokenPrimary
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.width(40.dp), contentAlignment = Alignment.Center) {
                    if (loading) {
                        DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                    } else {
                        YuyuIconView(
                            if (isCollapse) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                            size = 16.dp,
                            tint = colors.ink2,
                        )
                    }
                }
                Spacer(Modifier.width(12.dp))
                Text(
                    text = primaryLabel,
                    style = primaryStyle,
                    color = colors.ink2,
                    softWrap = fit.wrapSecondRow,
                    maxLines = if (fit.wrapSecondRow) 2 else 1,
                )
            }
        }

        @Composable
        fun TrailingActions() {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(
                    Modifier
                        .heightIn(min = 44.dp)
                        .clickable(role = Role.Button, onClick = onOpenAll)
                        .padding(horizontal = 6.dp)
                        .clearAndSetSemantics {
                            role = Role.Button
                            contentDescription = allSpokenLabel
                        },
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (fit.showAllWord) {
                        Text(allWord, style = allStyle, color = colors.ink3, maxLines = 1, softWrap = false)
                    }
                    YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
                }
                if (!isCollapse && onToggleShorten != null) {
                    HomeShortenArrowButton(shortened = shortened, onClick = onToggleShorten)
                }
            }
        }

        if (fit.wrapSecondRow) {
            Column(Modifier.fillMaxWidth()) {
                PrimaryAction(Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TrailingActions()
                }
            }
        } else {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 44.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PrimaryAction(Modifier.weight(1f))
                Spacer(Modifier.width(8.dp))
                TrailingActions()
            }
        }
    }
}

/** Single-line text row for a Bot's non-project dispatched sessions, placed right after the Bot's tail. */
@Composable
internal fun HomeDispatchedTailRow(
    count: Int,
    status: HomeTailStatus?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val primaryText = YuyuStrings.tf("^[%lld dispatched session](inflect: true)", count)
    val spoken = if (status != null) "$primaryText · ${status.text}" else primaryText
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val style = LocalTextStyle.current.copy(fontSize = 15.sp, lineHeight = 20.sp)

    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .padding(start = 25.dp, end = 18.dp),
    ) {
        val leadPx = with(density) { (40.dp + 12.dp).roundToPx() }
        val chevronPx = with(density) { 24.dp.roundToPx() }
        val primaryPx = measurer.measure(primaryText, style, softWrap = false, maxLines = 1).size.width
        val statusSuffix = if (status != null) " · ${status.text}" else ""
        val statusPx = if (statusSuffix.isEmpty()) 0 else {
            measurer.measure(statusSuffix, style, softWrap = false, maxLines = 1).size.width
        }
        val showStatus = status != null && leadPx + primaryPx + statusPx + chevronPx <= constraints.maxWidth
        val label = buildAnnotatedString {
            append(primaryText)
            if (showStatus) {
                val tailStatus = status!!
                val sepStart = length
                append(" · ")
                addStyle(SpanStyle(color = colors.ink3), sepStart, length)
                val statusStart = length
                append(tailStatus.text)
                addStyle(
                    SpanStyle(color = if (tailStatus.urgent) colors.att else colors.ink3),
                    statusStart,
                    length,
                )
            }
        }
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 44.dp)
                .clickable(role = Role.Button, onClick = onClick)
                .clearAndSetSemantics {
                    role = Role.Button
                    contentDescription = spoken
                },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Spacer(Modifier.width(40.dp + 12.dp))
            Text(
                text = label,
                modifier = Modifier.weight(1f),
                style = style,
                color = colors.ink2,
                maxLines = if (density.fontScale > 1.3f) 2 else 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.width(6.dp))
            YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
        }
    }
}
