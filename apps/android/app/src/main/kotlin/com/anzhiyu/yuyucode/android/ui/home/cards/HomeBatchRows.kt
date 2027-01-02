package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.kit.model.StepState
import java.time.LocalDate
import java.time.ZoneId

internal const val HOME_BATCH_INITIAL_ROWS = 5

/** Waiting sessions lead an expanded Bot work batch, then running, then newest activity first. */
internal fun orderBatchRows(rows: List<CardHomeRow>): List<CardHomeRow> =
    rows.sortedWith(
        compareBy<CardHomeRow> {
            when {
                it.waiting > 0 -> 0
                it.running > 0 -> 1
                else -> 2
            }
        }.thenByDescending { it.node.updatedAt }.thenBy { it.key },
    )

/** Returns `(visibleRows, hiddenCount)` for an expanded Bot work batch card. */
internal fun visibleBatchRows(
    ordered: List<CardHomeRow>,
    showAll: Boolean,
    initialLimit: Int = HOME_BATCH_INITIAL_ROWS,
): Pair<List<CardHomeRow>, Int> {
    if (showAll || ordered.size <= initialLimit) return ordered to 0
    return ordered.take(initialLimit) to (ordered.size - initialLimit)
}

/** In-card child list for a project's folded Bot work batch row. */
@Composable
internal fun HomeBatchChildren(
    rows: List<CardHomeRow>,
    showAll: Boolean,
    nowMs: Long,
    zone: ZoneId,
    today: LocalDate?,
    onSession: (String) -> Unit,
    onToggleShowAll: () -> Unit,
    onOpenAll: () -> Unit,
) {
    val ordered = remember(rows) { orderBatchRows(rows) }
    val (visible, hiddenCount) = remember(ordered, showAll) { visibleBatchRows(ordered, showAll) }
    visible.forEachIndexed { index, item ->
        val status = when {
            item.waiting > 0 -> StepState.NEEDS_YOU
            item.running > 0 -> StepState.RUNNING
            item.node.stoppedReason != null -> StepState.ERROR
            else -> null
        }
        ChildLine(
            title = item.title,
            last = index == visible.lastIndex,
            status = status,
            onClick = { onSession(item.node.parentId) },
            detail = if (item.running > 0) item.node.session?.currentWorkText() else null,
            unread = item.fresh,
            time = formatCardTime(item.node.updatedAt, nowMs, zone, today),
        ) {
            AgentMark(item.agent, size = 17.dp)
        }
    }
    HomeBatchFooterRow(
        totalCount = ordered.size,
        hiddenCount = hiddenCount,
        expandedAll = showAll && ordered.size > HOME_BATCH_INITIAL_ROWS,
        onToggleShowAll = onToggleShowAll,
        onOpenAll = onOpenAll,
    )
}

@Composable
private fun HomeBatchFooterRow(
    totalCount: Int,
    hiddenCount: Int,
    expandedAll: Boolean,
    onToggleShowAll: () -> Unit,
    onOpenAll: () -> Unit,
) {
    val colors = Palette.colors
    val showToggle = hiddenCount > 0 || expandedAll
    val allWord = YuyuStrings.t("All")
    val allSpoken = YuyuStrings.tf("All ^[%lld session](inflect: true)", totalCount)
    val style = LocalTextStyle.current.copy(fontSize = 14.5.sp, lineHeight = 19.sp)

    if (!showToggle) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 42.dp)
                .padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                Modifier
                    .heightIn(min = 42.dp)
                    .clickable(role = Role.Button, onClick = onOpenAll)
                    .padding(horizontal = 4.dp)
                    .clearAndSetSemantics {
                        role = Role.Button
                        contentDescription = allSpoken
                    },
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(allWord, style = style, color = colors.ink3, maxLines = 1, softWrap = false)
                YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
            }
        }
        return
    }

    val primaryText = if (expandedAll) {
        YuyuStrings.t("Show less")
    } else {
        YuyuStrings.tf("Show %lld more (Home)", hiddenCount)
    }
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current

    BoxWithConstraints(
        Modifier
            .fillMaxWidth()
            .padding(start = 20.dp, end = 16.dp),
    ) {
        val leftLeadPx = with(density) { (26.dp + 19.dp).roundToPx() }
        val primaryPx = measurer.measure(primaryText, style, softWrap = false, maxLines = 1).size.width
        val allWordPx = measurer.measure(allWord, style, softWrap = false, maxLines = 1).size.width +
            with(density) { 4.dp.roundToPx() }
        val allChevronPx = with(density) { 24.dp.roundToPx() }
        val gapPx = with(density) { 8.dp.roundToPx() }
        val fit = resolveHomeMoreTailFit(
            availablePx = constraints.maxWidth,
            leftLeadPx = leftLeadPx,
            primaryPx = primaryPx,
            statusPx = 0,
            allWordPx = allWordPx,
            allChevronPx = allChevronPx,
            shortenPx = 0,
            gapPx = gapPx,
        )

        @Composable
        fun ToggleAction(rowModifier: Modifier) {
            Row(
                rowModifier
                    .heightIn(min = 42.dp)
                    .clickable(role = Role.Button, onClick = onToggleShowAll)
                    .clearAndSetSemantics {
                        role = Role.Button
                        contentDescription = primaryText
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.width(26.dp), contentAlignment = Alignment.Center) {
                    YuyuIconView(
                        if (expandedAll) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                        size = 15.dp,
                        tint = colors.ink2,
                    )
                }
                Spacer(Modifier.width(19.dp))
                Text(
                    text = primaryText,
                    style = style,
                    color = colors.ink2,
                    softWrap = fit.wrapSecondRow,
                    maxLines = if (fit.wrapSecondRow) 2 else 1,
                )
            }
        }

        @Composable
        fun AllAction() {
            Row(
                Modifier
                    .heightIn(min = 42.dp)
                    .clickable(role = Role.Button, onClick = onOpenAll)
                    .padding(horizontal = 4.dp)
                    .clearAndSetSemantics {
                        role = Role.Button
                        contentDescription = allSpoken
                    },
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (fit.showAllWord) {
                    Text(allWord, style = style, color = colors.ink3, maxLines = 1, softWrap = false)
                }
                YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
            }
        }

        if (fit.wrapSecondRow) {
            Column(Modifier.fillMaxWidth()) {
                ToggleAction(Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) { AllAction() }
            }
        } else {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 42.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ToggleAction(Modifier.weight(1f))
                Spacer(Modifier.width(8.dp))
                AllAction()
            }
        }
    }
}
