package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.kit.model.OverviewSide

/** Both the primary tab and a restored legacy route use the same two views. */
@Composable
internal fun OverviewScreen(
    app: AppModel,
    onNavigate: (AppRoute) -> Unit,
    onBack: (() -> Unit)? = null,
) {
    var side by rememberSaveable { mutableStateOf(OverviewSide.OVERVIEW) }
    val ui by app.state.collectAsState()
    val locked by app.lock.locked.collectAsState()
    var batch by remember(app, ui.hostFilter) { mutableStateOf<OverviewAnswerBatch?>(null) }
    val colors = Palette.colors
    Column(
        Modifier.fillMaxSize().background(colors.app)
            .then(if (onBack != null) Modifier.topSafeInsetPadding() else Modifier),
    ) {
        batch?.let { page ->
            DisposableEffect(page) { onDispose { page.invalidate() } }
            if (!locked) {
                OverviewAnswerPage(page, submit = {
                    app.launchPersistentAction {
                        page.confirm { app.lock.mayAllow() }
                        page.rows.filter { it.id in page.finished || it.id in page.problems }.forEach { entry ->
                            entry.sessionId?.let { app.requests.rereadSession(entry.host, it) }
                        }
                    }
                }) { batch = null }
            }
            return@Column
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (onBack != null) {
                YuyuGlassIconButton(
                    icon = YuyuIcon.Back,
                    contentDescription = YuyuStrings.t("Back"),
                    onClick = onBack,
                )
            }
            Row(
                Modifier.weight(1f).selectableGroup()
                    .background(colors.subtle, RoundedCornerShape(14.dp)).padding(4.dp),
                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
            ) {
                for ((value, label) in listOf(
                    OverviewSide.OVERVIEW to YuyuStrings.t("Overview"),
                    OverviewSide.INBOX to YuyuStrings.t("Inbox"),
                )) {
                    val active = side == value
                    Text(
                        text = label,
                        style = YuyuType.rowTitle.copy(fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal),
                        textAlign = TextAlign.Center,
                        color = if (active) colors.ink else colors.ink2,
                        modifier = Modifier.weight(1f)
                            .testTag(if (value == OverviewSide.INBOX) "overview_tab_inbox" else "overview_tab_overview")
                            .then(if (active) Modifier.background(colors.card, RoundedCornerShape(10.dp)) else Modifier)
                            .selectable(selected = active, role = Role.Tab) { side = value }
                            .heightIn(min = 40.dp).padding(horizontal = 4.dp, vertical = 9.dp),
                    )
                }
            }
        }
        when (side) {
            OverviewSide.OVERVIEW -> OverviewView(
                app = app, onNavigate = onNavigate, onBatch = { batch = it }, onOpenInbox = { side = OverviewSide.INBOX },
                modifier = Modifier.weight(1f).fillMaxWidth(),
            )
            OverviewSide.INBOX -> InboxView(
                app = app, onNavigate = onNavigate, modifier = Modifier.weight(1f).fillMaxWidth(),
            )
        }
    }
}
