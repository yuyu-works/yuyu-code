package com.anzhiyu.yuyucode.android.ui.settings

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withLink
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/**
 * About's line saying Yuyu Code is a modified version of Kettu and since when, as section 5 of the
 * AGPL asks of a modified version, with links to Kettu and to the license, which open through
 * [onOpenUrl]. Our own text, so it stays out of the string table that syncs write again; the
 * desktop's is `src/renderer/src/features/settings/yuyu-based-on.tsx`.
 */
@Composable
internal fun YuyuBasedOn(onOpenUrl: (String) -> Unit, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    val linkStyles = TextLinkStyles(style = SpanStyle(color = colors.control))
    val text = buildAnnotatedString {
        val kettu = {
            withLink(LinkAnnotation.Clickable("kettu", linkStyles) { onOpenUrl(YuyuBrand.UPSTREAM_URL) }) {
                append("Kettu")
            }
        }
        val license = {
            withLink(LinkAnnotation.Clickable("license", linkStyles) { onOpenUrl(YuyuBrand.LICENSE_URL) }) {
                append("AGPL-3.0")
            }
        }
        if (YuyuStrings.isChinese()) {
            append("自 2026 年 12 月 15 日起基于 ")
            kettu()
            append(" 修改 · ")
            license()
        } else {
            append("Modified from ")
            kettu()
            append(" since December 15, 2026 · ")
            license()
        }
    }
    Text(
        text = text,
        style = YuyuType.facts,
        color = colors.ink3,
        textAlign = TextAlign.Center,
        modifier = modifier,
    )
}
