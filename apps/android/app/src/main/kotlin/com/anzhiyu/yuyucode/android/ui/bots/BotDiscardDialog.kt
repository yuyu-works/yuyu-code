package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog

/** Asks once before a Bot's change is thrown away: the computer deletes its worktree and local branch at once. */
@Composable
fun BotDiscardDialog(onDismiss: () -> Unit, onDiscard: () -> Unit) {
    val colors = Palette.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Text(YuyuStrings.t("Discard this change?"), style = YuyuType.navTitle, color = colors.ink)
        },
        text = {
            Text(
                text = YuyuStrings.t(
                    "This deletes its worktree and local branch on the computer, with anything not committed or pushed. This can’t be undone.",
                ),
                style = YuyuType.body,
                color = colors.ink2,
            )
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(YuyuStrings.t("Cancel"), color = colors.ink2)
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    onDismiss()
                    onDiscard()
                },
            ) {
                Text(YuyuStrings.t("Discard"), color = colors.dangerStrong)
            }
        },
    )
}
