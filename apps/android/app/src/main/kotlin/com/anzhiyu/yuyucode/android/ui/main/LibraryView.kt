package com.anzhiyu.yuyucode.android.ui.main

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType

@Composable
internal fun LibraryView(app: AppModel, onNavigate: (AppRoute) -> Unit) {
    val ui by app.state.collectAsState()
    val snapshot by app.requests.state.collectAsState()
    val colors = Palette.colors
    val scoped = ui.hosts.filter { ui.hostFilter == null || ui.hostFilter == it.id }
    val routines = scoped.flatMap { host ->
        snapshot.routinesByHost[host.id].orEmpty().map { host.id to it }
    }.sortedByDescending { it.second.updatedAt }
    Column(
        modifier = Modifier.fillMaxSize().background(colors.desk)
            .verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(YuyuStrings.t("Library"), style = YuyuType.section, color = colors.ink)
        Column(Modifier.fillMaxWidth().background(colors.card, RoundedCornerShape(18.dp))) {
            LibraryHeading(YuyuIcon.Artifacts, YuyuStrings.t("Artifacts")) {
                app.setSection(AppSection.Artifacts)
            }
        }
        Column(Modifier.fillMaxWidth().background(colors.card, RoundedCornerShape(18.dp))) {
            LibraryHeading(YuyuIcon.Routines, YuyuStrings.t("Routines")) {
                onNavigate(AppRoute.Routines(ui.hostFilter))
            }
            for ((host, routine) in routines.take(3)) {
                HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = colors.line)
                Text(
                    routine.name, style = YuyuType.rowTitle, color = colors.ink,
                    modifier = Modifier.fillMaxWidth().clickable {
                        onNavigate(AppRoute.RoutineDetail(host, routine.id))
                    }.padding(16.dp),
                )
            }
        }
    }
}

@Composable
private fun LibraryHeading(icon: YuyuIcon, title: String, onClick: () -> Unit) {
    val colors = Palette.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(onClick = onClick).padding(16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(icon = icon, size = 22.dp, tint = colors.control)
        Text(title, style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold), color = colors.ink, modifier = Modifier.weight(1f))
        Text(YuyuStrings.t("View all"), style = YuyuType.facts, color = colors.control)
    }
}
