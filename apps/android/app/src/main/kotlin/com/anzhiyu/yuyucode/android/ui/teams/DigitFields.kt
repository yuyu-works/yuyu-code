package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.LocalStepWindow
import com.anzhiyu.yuyucode.android.ui.common.SaysChanges
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.stepBlockColor
import com.anzhiyu.yuyucode.kit.teams.TypedDigits

/** How one group of digits stands. */
private enum class GroupState { TO_COME, CURRENT, RIGHT, WRONG }

/** What to do next with the digits, or what is wrong with the last ones, and how long there is while that is short. */
internal class DigitHint(val text: String?, val isWrong: Boolean, val timeLeft: String?)

/**
 * The digits that are typed in, a group in each box, with [hint] about them. The boxes are one field, so the keyboard
 * stays where it is from the first digit to the last, and what is pasted into any of them counts as [TypedDigits.after]
 * has it.
 */
@Composable
internal fun DigitFields(
    typed: String,
    rights: List<Boolean>,
    hint: DigitHint,
    isOpen: Boolean,
    onType: (String) -> Unit,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = remember { FocusRequester() }
    val isInFront = LocalWindowInfo.current.isWindowFocused
    LaunchedEffect(isInFront, isOpen) {
        if (!isInFront || !isOpen) return@LaunchedEffect
        focus.requestFocus()
        keyboard?.show()
    }
    DisposableEffect(keyboard) {
        onDispose { keyboard?.hide() }
    }
    val haptics = rememberYuyuHaptics()
    val right = rights.count { it }
    var felt by remember { mutableIntStateOf(right) }
    LaunchedEffect(right) {
        if (right > felt) haptics.segmentTick()
        felt = right
    }

    val groups = TypedDigits.groups(typed)
    val states = groups.mapIndexed { index, digits ->
        when {
            rights[index] -> GroupState.RIGHT
            digits.length == TypedDigits.GROUP_SIZE -> GroupState.WRONG
            isOpen && (0 until index).all { rights[it] } -> GroupState.CURRENT
            else -> GroupState.TO_COME
        }
    }
    val filled = groups.indices.filter { states[it] != GroupState.TO_COME }.map { index ->
        listOf(groupName(index), groups[index].spokenDigits).filter(String::isNotEmpty).joinToString(", ")
    }
    val said = (filled + listOfNotNull(hint.text, hint.timeLeft)).joinToString(". ")
    SaysChanges(hint.text)
    var last by remember { mutableStateOf(TextFieldValue(typed)) }
    // The next digit always goes to the end.
    val field = (if (last.text == typed) last else TextFieldValue(typed)).copy(selection = TextRange(typed.length))
    val nothing = Color.Transparent
    CompositionLocalProvider(LocalTextSelectionColors provides TextSelectionColors(nothing, nothing)) {
        BasicTextField(
            value = field,
            onValueChange = {
                last = it
                onType(it.text)
            },
            readOnly = !isOpen,
            singleLine = true,
            cursorBrush = SolidColor(nothing),
            keyboardOptions = KeyboardOptions(
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Number,
                imeAction = ImeAction.None,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .focusRequester(focus)
                .semantics { contentDescription = said },
            decorationBox = { text ->
                Box(Modifier.fillMaxWidth()) {
                    Box(Modifier.size(1.dp).alpha(0f)) { text() }
                    GroupBoxes(groups, states, hint)
                }
            },
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun GroupBoxes(groups: List<String>, states: List<GroupState>, hint: DigitHint) {
    // The keyboard may leave room for little more than the group at hand and what is said about it.
    val requester = remember { BringIntoViewRequester() }
    var height by remember { mutableIntStateOf(0) }
    val window = LocalStepWindow.current
    LaunchedEffect(groups, states, height, window) {
        // Where not even that has room, it is the end that is seen.
        val top = (height - window).coerceAtLeast(0)
        requester.bringIntoView(Rect(0f, top.toFloat(), 1f, height.toFloat()))
    }
    val atHand = Modifier.bringIntoViewRequester(requester).onSizeChanged { height = it.height }
    val isLow = window > 0 && with(LocalDensity.current) { window.toDp() } < LOW
    BoxWithConstraints(Modifier.fillMaxWidth().clearAndSetSemantics {}) {
        val digitSize = if (maxWidth < NARROW) 20.sp else 23.sp
        // The digits are as wide as each other, at six tenths of their size.
        val groupWidth = with(LocalDensity.current) { digitSize.toDp() } * 0.6f * TypedDigits.GROUP_SIZE + 10.dp
        if (groupWidth * TypedDigits.GROUPS + GAP * (TypedDigits.GROUPS - 1) <= maxWidth) {
            Column {
                Row(horizontalArrangement = Arrangement.spacedBy(GAP)) {
                    for (index in groups.indices) GroupLabel(index, Modifier.weight(1f))
                }
                Column(atHand) {
                    Row(Modifier.padding(top = if (isLow) 4.dp else 6.dp), Arrangement.spacedBy(GAP)) {
                        for (index in groups.indices) GroupBox(groups[index], states[index], digitSize, Modifier.weight(1f))
                    }
                    HintLines(hint, isLow)
                }
            }
        } else {
            val current = states.indexOfFirst { it != GroupState.RIGHT }.takeIf { it >= 0 } ?: states.lastIndex
            Column(verticalArrangement = Arrangement.spacedBy(GAP)) {
                for (index in groups.indices) {
                    Column {
                        GroupLabel(index, Modifier.fillMaxWidth())
                        Column(if (index == current) atHand else Modifier) {
                            GroupBox(groups[index], states[index], digitSize, Modifier.padding(top = 4.dp).fillMaxWidth())
                            // Below all of them it would be out of sight.
                            if (index == current) HintLines(hint, isLow)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HintLines(hint: DigitHint, isLow: Boolean) {
    val colors = Palette.colors
    val style = YuyuType.facts.tabular.copy(fontSize = 14.sp, lineHeight = 20.sp, textAlign = TextAlign.Center)
    Column(Modifier.fillMaxWidth().padding(top = if (isLow) 8.dp else 12.dp)) {
        if (hint.text != null) {
            Text(hint.text, Modifier.fillMaxWidth(), color = if (hint.isWrong) colors.danger else colors.ink3, style = style)
        }
        if (hint.timeLeft != null) Text(hint.timeLeft, Modifier.fillMaxWidth(), color = colors.ink3, style = style)
    }
}

@Composable
private fun GroupLabel(index: Int, modifier: Modifier) {
    Text(groupName(index), modifier, color = Palette.colors.ink3, style = YuyuType.facts, textAlign = TextAlign.Center)
}

@Composable
private fun GroupBox(digits: String, state: GroupState, digitSize: TextUnit, modifier: Modifier) {
    val colors = Palette.colors
    val edge by animateColorAsState(
        when (state) {
            GroupState.RIGHT -> colors.success
            GroupState.WRONG -> colors.danger
            GroupState.CURRENT -> colors.control
            GroupState.TO_COME -> Color.Transparent
        },
        tween(CHANGE_MS),
        label = "groupEdge",
    )
    val fill by animateColorAsState(
        when (state) {
            GroupState.RIGHT -> colors.successTint
            GroupState.WRONG -> colors.dangerTint
            GroupState.CURRENT -> colors.app
            GroupState.TO_COME -> stepBlockColor()
        },
        tween(CHANGE_MS),
        label = "groupFill",
    )
    val shape = RoundedCornerShape(14.dp)
    Box(modifier) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .background(fill, shape)
                .border(if (state == GroupState.CURRENT) 2.dp else 1.dp, edge, shape)
                .padding(vertical = 8.dp),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = digits,
                style = YuyuType.mono.copy(fontSize = digitSize, lineHeight = digitSize * 1.3f),
                color = when (state) {
                    GroupState.RIGHT -> colors.success
                    GroupState.WRONG -> colors.danger
                    else -> colors.ink
                },
                maxLines = 1,
                softWrap = false,
            )
            if (state == GroupState.CURRENT) {
                Box(Modifier.padding(start = 2.dp).width(2.dp).height(24.dp).background(colors.control))
            }
        }
        for (verdict in listOf(GroupState.RIGHT, GroupState.WRONG)) {
            AnimatedVisibility(
                visible = state == verdict,
                enter = fadeIn(tween(CHANGE_MS)),
                exit = fadeOut(tween(CHANGE_MS)),
                modifier = Modifier.align(Alignment.TopEnd).offset(x = 6.dp, y = (-6).dp),
            ) { VerdictBadge(isRight = verdict == GroupState.RIGHT) }
        }
    }
}

@Composable
private fun VerdictBadge(isRight: Boolean) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .size(20.dp)
            .background(if (isRight) colors.success else colors.danger, CircleShape)
            .border(1.5.dp, colors.app, CircleShape),
        contentAlignment = Alignment.Center,
    ) { YuyuIconView(if (isRight) YuyuIcon.Check else YuyuIcon.Close, size = 11.dp, tint = colors.app) }
}

private const val CHANGE_MS = 150
private val GAP = 10.dp
private val NARROW = 300.dp

/** Where the boxes and what is around them move closer together. */
private val LOW = 200.dp
