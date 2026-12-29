package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.text.input.TextFieldValue
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.composer.InlineSlashCommandPopup
import com.anzhiyu.yuyucode.android.ui.composer.applySlashCommandSelection
import com.anzhiyu.yuyucode.android.ui.composer.filterSlashCommands
import com.anzhiyu.yuyucode.android.ui.composer.findActiveSlashTrigger
import com.anzhiyu.yuyucode.kit.model.SlashCommand

@Composable
internal fun BotSlashCommands(
    value: TextFieldValue,
    command: SlashCommand?,
    onPick: (TextFieldValue) -> Unit,
) {
    if (command == null) return
    val haptics = rememberYuyuHaptics()
    val commands = remember(command) { listOf(command) }
    val trigger = remember(value, commands) {
        findActiveSlashTrigger(value, commands)?.takeIf { token ->
            token.start == value.text.indexOfFirst { !it.isWhitespace() }
        }
    }
    val matches = remember(trigger, commands) {
        if (trigger == null) emptyList() else filterSlashCommands(commands, trigger.query)
    }
    AnimatedVisibility(
        visible = matches.isNotEmpty(),
        enter = expandVertically() + fadeIn(),
        exit = shrinkVertically() + fadeOut(),
    ) {
        InlineSlashCommandPopup(
            commands = matches,
            onPick = { chosen ->
                onPick(applySlashCommandSelection(value, chosen, commands, trigger))
                haptics.contextClick()
            },
        )
    }
}
