package com.anzhiyu.yuyucode.android.ui.composer

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftDocument

/** The artifacts that go with a draft, side by side over its text; a tap opens one or leaves it out. */
@Composable
internal fun DraftDocuments(
    documents: List<NewSessionDraftDocument>,
    onOpen: (NewSessionDraftDocument) -> Unit,
    onRemove: (NewSessionDraftDocument) -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyRow(
        modifier = modifier,
        contentPadding = PaddingValues(horizontal = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        items(items = documents, key = { it.id }) { document ->
            var asking by remember { mutableStateOf(false) }
            Box {
                DocumentChip(document.title) { asking = true }
                DropdownMenu(expanded = asking, onDismissRequest = { asking = false }) {
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Open"), style = YuyuType.body, color = Palette.colors.ink) },
                        leadingIcon = { YuyuIconView(YuyuIcon.Doc, size = 18.dp, tint = Palette.colors.ink) },
                        onClick = {
                            asking = false
                            onOpen(document)
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Remove"), style = YuyuType.body, color = Palette.colors.dangerStrong) },
                        leadingIcon = { YuyuIconView(YuyuIcon.Trash, size = 18.dp, tint = Palette.colors.dangerStrong) },
                        onClick = {
                            asking = false
                            onRemove(document)
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun DocumentChip(title: String, onClick: () -> Unit) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 32.dp)
            .widthIn(max = 170.dp)
            .padding(horizontal = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        YuyuIconView(YuyuIcon.Doc, size = 15.dp, tint = colors.iconInk)
        Text(
            text = title,
            style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 19.sp),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** At the end of a composer's tray, while it holds words the app wrote and the user has not sent. */
@Composable
internal fun WrittenNotSent(modifier: Modifier = Modifier) {
    Text(
        text = YuyuStrings.t("Written, not sent yet"),
        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
        color = Palette.colors.ink,
        maxLines = 1,
        modifier = modifier,
    )
}
