package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.yuyuPressScale
import com.anzhiyu.yuyucode.android.ui.composer.ComposerSendFace
import com.anzhiyu.yuyucode.android.ui.composer.SendFace

/**
 * The line that floats over a workflow at work, to tell its step something. [spoken] says whom it
 * reaches, for someone who does not see the page around it.
 */
@Composable
internal fun NoteBar(
    text: String,
    onText: (String) -> Unit,
    placeholder: String,
    spoken: String,
    ready: Boolean,
    sending: Boolean,
    returnToSend: Boolean,
    send: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(27.dp)
    val focus = remember { FocusRequester() }
    val press = remember { MutableInteractionSource() }
    val style = cardText(16.5, 24.0)
    Row(
        modifier.fillMaxWidth().padding(horizontal = 16.dp).heightIn(min = 54.dp)
            .yuyuGlass(shape, YuyuGlassStyle.Surface, borderColor = colors.line)
            .clip(shape).clickable(remember { MutableInteractionSource() }, indication = null) { focus.requestFocus() }
            .padding(start = 20.dp, end = 5.dp),
        verticalAlignment = Alignment.Bottom,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(Modifier.weight(1f).padding(vertical = 15.dp), contentAlignment = Alignment.CenterStart) {
            if (text.isEmpty()) {
                Text(
                    placeholder, Modifier.clearAndSetSemantics {}, style = style, color = colors.faint,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            BasicTextField(
                text, onText,
                Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = spoken },
                textStyle = style.copy(color = colors.ink), cursorBrush = SolidColor(colors.control), maxLines = 5,
                keyboardOptions = KeyboardOptions(imeAction = if (returnToSend) ImeAction.Send else ImeAction.Default),
                keyboardActions = KeyboardActions(onSend = { if (returnToSend && ready) send() }),
            )
        }
        val label = YuyuStrings.t("Send")
        Box(
            Modifier.padding(vertical = 5.dp).size(44.dp).clip(CircleShape)
                .clickable(press, indication = null, enabled = ready, role = Role.Button, onClick = send)
                .semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            ComposerSendFace(
                if (sending) SendFace.Sending else if (ready) SendFace.Send else SendFace.Idle,
                Modifier.yuyuPressScale(pressedScale = 0.90f, enabled = ready, interactionSource = press), size = 36.dp,
            )
        }
    }
}
