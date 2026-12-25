package com.anzhiyu.yuyucode.android.ui.tasks

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.WorktreeQuestions
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.kit.model.TaskKeptWorktree

private fun keptWords(count: Int): String =
    YuyuStrings.tf("%lld worktrees were kept", count)

/**
 * The worktrees of parallel branches an ended task left on disk, a row each: its branch, what
 * keeps it there, where it is, and Delete.
 */
@Composable
internal fun TaskKeptWorktrees(
    kept: List<TaskKeptWorktree>,
    connected: Boolean,
    onRemove: (TaskKeptWorktree) -> Unit,
) {
    val colors = Palette.colors
    YuyuCard(modifier = Modifier.fillMaxWidth()) {
        Text(text = keptWords(kept.size), style = YuyuType.section, color = colors.ink3)
        Spacer(Modifier.height(8.dp))
        kept.forEachIndexed { index, worktree ->
            if (index > 0) {
                HorizontalDivider(
                    modifier = Modifier.padding(vertical = 10.dp),
                    thickness = 0.5.dp,
                    color = colors.lineSubtle,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(
                        text = worktree.branch,
                        style = YuyuType.code.copy(fontSize = 13.5.sp),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.MiddleEllipsis,
                    )
                    Text(
                        text = WorktreeQuestions.holdReasons(worktree.holds).joinToString(" · "),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    Text(
                        text = worktree.path,
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.MiddleEllipsis,
                    )
                }
                // What could not be read is looked at again first; nothing there can be removed unseen.
                YuyuButton(
                    text = YuyuStrings.t(if (worktree.isUnchecked) "Check again" else "Delete…"),
                    onClick = { onRemove(worktree) },
                    style = if (worktree.isUnchecked) YuyuButtonStyle.Subtle else YuyuButtonStyle.Danger,
                    compact = true,
                    enabled = connected,
                )
            }
        }
    }
}

/** On the Flowchart of an ended task: how many worktrees it left, which opens them. */
@Composable
internal fun TaskKeptPill(count: Int, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .height(38.dp)
            .yuyuGlass(shape = CircleShape, style = YuyuGlassStyle.Surface)
            .clip(CircleShape)
            .clickable(onClick = onOpen)
            .padding(start = 13.dp, end = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Folder, size = 15.dp, tint = colors.ink2)
        Text(
            text = keptWords(count),
            style = YuyuType.body.copy(fontSize = 14.5.sp),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.ink3)
    }
}
