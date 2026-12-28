package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.workflow.SourceLack.Remedy

private fun Remedy.words(busy: Boolean): String = when (this) {
    Remedy.Restore -> YuyuStrings.t("Restore (workflow)")
    Remedy.Reconnect -> YuyuStrings.t(if (busy) "Connecting (workflow)" else "Reconnect")
    Remedy.Carry -> YuyuStrings.t("Start a conversation with the results")
    Remedy.Start -> YuyuStrings.t("New conversation")
    Remedy.Retry -> YuyuStrings.t("Retry")
}

/** What is missing of a workflow's conversation, on a card of its page, with the one thing to do about it. */
@Composable
internal fun SourceNotice(
    lack: SourceLack,
    busy: Boolean,
    act: (Remedy) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = Palette.colors
    val shape = workflowCardShape(24.dp)
    Column(
        modifier.fillMaxWidth().background(colors.warningTint, shape)
            .border(0.5.dp, colors.warning.copy(alpha = 0.18f), shape)
            .padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 16.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            YuyuIconView(lack.icon, size = 18.dp, tint = colors.warning)
            Text(
                lack.title, Modifier.semantics { heading() },
                style = cardText(16.0, 22.0, FontWeight.SemiBold), color = colors.ink,
            )
        }
        if (lack.detail != null) {
            Text(
                lack.detail, Modifier.padding(top = 5.dp),
                style = cardText(15.0, 22.0).copy(lineBreak = LineBreak.Paragraph), color = colors.ink2,
            )
        }
        WorkflowButton(
            lack.remedy.words(busy), { act(lack.remedy) }, Modifier.padding(top = 13.dp),
            height = 36.dp, radius = 18.dp, enabled = enabled, busy = busy,
        )
    }
}

private val SENTENCE_END = Regex("(?<=。)(?=.)|(?<=\\.) +")

/** The same where that conversation itself would be, for one there is no way back to. */
@Composable
internal fun LostSource(lack: SourceLack, act: (Remedy) -> Unit, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(start = 28.dp, end = 28.dp, top = 24.dp, bottom = 60.dp),
        // In the middle of the whole screen rather than of what the title bar leaves.
        verticalArrangement = Arrangement.spacedBy(0.dp, BiasAlignment.Vertical(-0.25f)),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        WorkflowTile(60.dp) { YuyuIconView(lack.icon, size = 28.dp, tint = colors.ink2) }
        Text(
            lack.title, Modifier.padding(top = 20.dp).semantics { heading() },
            style = cardText(20.0, 27.0, FontWeight.SemiBold), color = colors.ink, textAlign = TextAlign.Center,
        )
        if (lack.detail != null) {
            // A sentence starts a line of its own, so that none breaks after a word or two of the next.
            Text(
                lack.detail.replace(SENTENCE_END, "\n"), Modifier.padding(top = 8.dp).widthIn(max = 384.dp),
                style = cardText(15.5, 24.0).copy(lineBreak = LineBreak.Heading), color = colors.ink2,
                textAlign = TextAlign.Center,
            )
        }
        WorkflowButton(
            lack.remedy.words(false), { act(lack.remedy) }, Modifier.padding(top = 22.dp), look = WorkflowButtonLook.Main,
        )
    }
}
