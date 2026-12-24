package com.anzhiyu.yuyucode.android.ui.common

import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.YuyuType

/** Something about whom or what a step is about. */
internal class StepFact(
    val label: String,
    val value: String,
    /** What a screen reader says for [value]. */
    val spoken: String? = null,
    val isMono: Boolean = false,
    /** Whether the value stands below its name wherever it would fit beside it. */
    val isBelow: Boolean = false,
    val note: String? = null,
    val icon: YuyuIcon? = null,
)

/** Facts below each other, each value beside its name or, where both do not fit a line, under it. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun StepFacts(facts: List<StepFact>, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    val text = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp)
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(BLOCK)
            .background(stepBlockColor()),
    ) {
        facts.forEachIndexed { index, fact ->
            if (index > 0) HorizontalDivider(Modifier.padding(start = 16.dp), thickness = 0.5.dp, color = colors.line)
            val said = fact.spoken?.let { "${fact.label}, $it" }
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .semantics(mergeDescendants = true) { if (said != null) contentDescription = said }
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
                itemVerticalAlignment = Alignment.CenterVertically,
                maxItemsInEachRow = if (fact.isBelow || fact.isMono) 1 else 2,
            ) {
                Row(
                    modifier = Modifier.padding(end = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (fact.icon != null) YuyuIconView(icon = fact.icon, size = 18.dp, tint = colors.iconInk)
                    Text(fact.label, style = text, color = if (fact.icon == null) colors.ink2 else colors.ink)
                }
                Text(
                    text = fact.value,
                    style = if (fact.isMono) {
                        YuyuType.mono.copy(fontSize = 14.sp, lineHeight = 22.sp)
                    } else {
                        text.copy(fontWeight = FontWeight.Medium)
                    },
                    color = colors.ink,
                )
                if (fact.note != null) Text(fact.note, style = YuyuType.facts, color = colors.ink3)
            }
        }
    }
}

/** One of several things that a step is about. */
internal class StepChoice(
    val icon: YuyuIcon,
    val title: String,
    val detail: String,
    /** The start of its fingerprint, to tell it from the others. */
    val code: String,
    /** What the button of the row does. Without one the row itself is the button. */
    val action: String? = null,
    val isBusy: Boolean = false,
    val onClick: () -> Unit,
)

@Composable
internal fun StepChoices(choices: List<StepChoice>, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    val shownAt = remember { SystemClock.uptimeMillis() }
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(BLOCK)
            .background(stepBlockColor()),
    ) {
        choices.forEachIndexed { index, choice ->
            if (index > 0) HorizontalDivider(Modifier.padding(start = 48.dp), thickness = 0.5.dp, color = colors.line)
            val isRow = choice.action == null
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = isRow, role = Role.Button) {
                        if (SystemClock.uptimeMillis() - shownAt >= SETTLE_MS) choice.onClick()
                    }
                    .heightIn(min = 60.dp)
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                YuyuIconView(icon = choice.icon, size = 18.dp, tint = colors.iconInk)
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .semantics(mergeDescendants = true) {},
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(text = choice.title, style = YuyuType.rowTitle, color = colors.ink)
                    Text(text = choice.detail, style = YuyuType.facts, color = colors.ink3)
                    Text(
                        text = choice.code,
                        style = YuyuType.mono.copy(fontSize = 13.sp, lineHeight = 19.sp),
                        color = colors.ink2,
                        // Digit by digit for a screen reader.
                        modifier = Modifier.semantics { contentDescription = choice.code.toList().joinToString(" ") },
                    )
                }
                if (choice.action != null) {
                    YuyuButton(
                        text = choice.action,
                        onClick = choice.onClick,
                        compact = true,
                        loading = choice.isBusy,
                        maxLines = 2,
                    )
                } else {
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                }
            }
        }
    }
}

/** Has a screen reader say what [text] has become since the page appeared, as that takes no tap of the user's. */
@Composable
internal fun SaysChanges(text: String?) {
    val view = LocalView.current
    var last by remember { mutableStateOf(text) }
    LaunchedEffect(text) {
        if (text == last) return@LaunchedEffect
        last = text
        @Suppress("DEPRECATION")
        if (!text.isNullOrEmpty()) view.announceForAccessibility(text)
    }
}

/** What to know about what is above it, in small type. */
@Composable
internal fun StepRemark(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
        color = Palette.colors.ink2,
        textAlign = TextAlign.Center,
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 14.dp),
    )
}

/** Something that few people have to read, behind a line that opens it. */
@Composable
internal fun StepDisclosure(title: String, text: String, isOpen: Boolean, onToggle: () -> Unit) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(BLOCK)
            .background(stepBlockColor())
            .clickable(role = Role.Button, onClick = onToggle)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = title,
                style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp),
                color = colors.ink,
                modifier = Modifier.weight(1f),
            )
            YuyuIconView(
                icon = if (isOpen) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                size = 16.dp,
                tint = colors.faint,
            )
        }
        AnimatedVisibility(visible = isOpen) {
            Text(
                text = text,
                style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
                color = colors.ink2,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
    }
}

/** Shows [content] softly, and at once where the system animates nothing. */
@Composable
internal fun FadesIn(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val shown = remember { Animatable(if (isSystemAnimationEnabled(context)) 0f else 1f) }
    LaunchedEffect(Unit) { shown.animateTo(1f, tween(FADE_MS)) }
    Box(modifier.graphicsLayer { alpha = shown.value }) { content() }
}

/**
 * Asks before something that is hard to take back, in the app's own colors and in no preview of recent apps.
 * It is not there while the app is locked.
 */
@Composable
internal fun StepDialog(
    activity: ComponentActivity,
    title: String,
    text: String,
    confirm: StepAction,
    cancel: StepAction,
    /** What holds up [confirm]. */
    note: String? = null,
) {
    if (LocalAppLocked.current) return
    YuyuProtectedSurface {
        Dialog(onDismissRequest = { cancel.run() }) {
            HiddenFromRecents(activity)
            val colors = Palette.colors
            val shownAt = remember { SystemClock.uptimeMillis() }
            Column(
                modifier = Modifier
                    .widthIn(max = 340.dp)
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(24.dp))
                    .background(colors.card)
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = title,
                    style = YuyuType.navTitle.copy(fontSize = 18.sp, lineHeight = 25.sp),
                    color = colors.ink,
                    modifier = Modifier.semantics { heading() },
                )
                Text(
                    text = text,
                    style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 22.sp),
                    color = colors.ink2,
                )
                SaysChanges(note)
                if (note != null) Text(text = note, style = YuyuType.facts, color = colors.ink3)
                DialogButtons(confirm, cancel, shownAt, Modifier.padding(top = 8.dp))
            }
        }
    }
}

/** [confirm] beside [cancel] where what each says fits a line there, and above it otherwise. */
@Composable
private fun DialogButtons(confirm: StepAction, cancel: StepAction, shownAt: Long, modifier: Modifier) {
    Layout(
        content = {
            StepButton(cancel, YuyuButtonStyle.Subtle, shownAt)
            StepButton(confirm, YuyuButtonStyle.Danger, shownAt)
        },
        modifier = modifier,
    ) { buttons, constraints ->
        val gap = 10.dp.roundToPx()
        val width = constraints.maxWidth
        val half = (width - gap) / 2
        if (buttons.all { it.maxIntrinsicWidth(Constraints.Infinity) <= half }) {
            val placed = buttons.map { it.measure(Constraints.fixedWidth(half)) }
            layout(width, placed.maxOf { it.height }) {
                placed.forEachIndexed { index, button -> button.placeRelative((half + gap) * index, 0) }
            }
        } else {
            val placed = buttons.reversed().map { it.measure(Constraints.fixedWidth(width)) }
            layout(width, placed.sumOf { it.height } + gap) {
                placed.fold(0) { top, button ->
                    button.placeRelative(0, top)
                    top + button.height + gap
                }
            }
        }
    }
}

private val BLOCK = RoundedCornerShape(18.dp)
private const val FADE_MS = 150
