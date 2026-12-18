package com.anzhiyu.yuyucode.android.ui.genui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.kit.model.GenUiActionNotice
import com.anzhiyu.yuyucode.kit.model.encodeGenUiState

@OptIn(ExperimentalSerializationApi::class)
private val PrettyGenUiJson = Json {
    prettyPrint = true
    prettyPrintIndent = "  "
}

/**
 * Quiet semantic action row rendered in place of a raw JSON user bubble whenever a user message
 * matches a passive GenUI submission notice. Tapping expands or collapses the structured payload.
 */
@Composable
fun GenUiActionRow(
    notice: GenUiActionNotice,
    onCopied: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    var expanded by rememberSaveable(notice.entryId, notice.action, notice.summary) {
        mutableStateOf(false)
    }

    val payloadText = remember(notice) {
        val obj = buildJsonObject {
            put("action", notice.action)
            put("state", encodeGenUiState(notice.state))
            notice.payload?.let { put("payload", it) }
        }
        PrettyGenUiJson.encodeToString(JsonObject.serializer(), obj)
    }

    val shape = RoundedCornerShape(10.dp)
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(shape)
            .background(colors.codeBlock)
            .border(0.5.dp, colors.lineSubtle, shape),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { expanded = !expanded }
                .padding(horizontal = 11.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            YuyuIconView(
                icon = YuyuIcon.CheckCircle,
                size = 14.dp,
                tint = colors.success,
            )
            Text(
                text = notice.title,
                style = YuyuType.facts.copy(fontSize = 12.5.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "·",
                style = YuyuType.facts.copy(fontSize = 12.5.sp),
                color = colors.ink3,
            )
            Text(
                text = notice.summary,
                style = YuyuType.facts.copy(fontSize = 12.5.sp),
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = if (expanded) YuyuStrings.t("Hide params") else YuyuStrings.t("View params"),
                    style = YuyuType.tag.copy(fontSize = 11.5.sp),
                    color = colors.ink3,
                )
                YuyuIconView(
                    icon = if (expanded) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                    size = 12.dp,
                    tint = colors.ink3,
                )
            }
        }

        AnimatedVisibility(
            visible = expanded,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 11.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = notice.action,
                        style = YuyuType.code.copy(fontSize = 11.5.sp),
                        color = colors.ink3,
                    )
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable {
                                clipboard.setText(AnnotatedString(payloadText))
                                onCopied()
                            }
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Copy, size = 12.dp, tint = colors.ink2)
                        Text(
                            text = YuyuStrings.t("Copy"),
                            style = YuyuType.tag,
                            color = colors.ink2,
                        )
                    }
                }
                Text(
                    text = payloadText,
                    style = YuyuType.code.copy(fontSize = 11.5.sp, lineHeight = 16.5.sp),
                    color = colors.ink2,
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(start = 11.dp, end = 11.dp, bottom = 10.dp),
                )
            }
        }
    }
}
