package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState

/** Follow the server's existing update policy, including company-managed installs. */
@Composable
private fun updateAction(app: AppModel): TeamPageButton? {
    val canCheck by app.state.collectSliceAsState { it.instancePolicy.allowUpdateChecks }
    if (!canCheck) return null
    return TeamPageButton(YuyuInstanceStrings.t("Check for updates"), YuyuButtonStyle.Primary) {
        app.updater.checkForUpdates(manual = true)
    }
}

private fun updateMessage(action: TeamPageButton?): String {
    val message = YuyuTeamStrings.t(YuyuTeamStrings.updateRequired)
    if (action != null) return message
    val managed = YuyuInstanceStrings.t("Your company manages updates on this device. Ask IT for the new version.")
    return "$message\n\n$managed"
}

/** Keep the saved content available under the notice. */
@Composable
internal fun TeamUpdateBanner(app: AppModel, modifier: Modifier = Modifier) {
    val action = updateAction(app)
    TeamBanner(
        icon = YuyuIcon.Refresh,
        title = YuyuInstanceStrings.t("Update Yuyu Code first"),
        text = updateMessage(action),
        modifier = modifier,
    ) {
        if (action != null) YuyuButton(text = action.text, onClick = action.onClick, modifier = Modifier.fillMaxWidth())
    }
}

@Composable
internal fun TeamUpdateScreen(app: AppModel, title: String, close: TeamPageButton, onBack: () -> Unit) {
    val action = updateAction(app)
    NoticeScreen(
        title = title,
        icon = YuyuIcon.Refresh,
        heading = YuyuInstanceStrings.t("Update Yuyu Code first"),
        text = updateMessage(action),
        buttons = listOfNotNull(action, close),
        onBack = onBack,
    )
}

@Composable
internal fun TeamUpdateDialog(app: AppModel, onClose: () -> Unit = {}) {
    fun close() {
        app.teams.updatePrompt = false
        app.hostedTeams.updatePrompt = false
        onClose()
    }
    key(LocalLanguageVersion.current) {
        val action = updateAction(app)
        AlertDialog(
            onDismissRequest = ::close,
            title = { Text(YuyuInstanceStrings.t("Update Yuyu Code first")) },
            text = { Text(updateMessage(action)) },
            confirmButton = {
                if (action != null) {
                    TextButton(onClick = {
                        close()
                        action.onClick()
                    }) { Text(action.text) }
                } else {
                    TextButton(onClick = ::close) { Text(YuyuTeamStrings.t("Got it")) }
                }
            },
            dismissButton = {
                if (action != null) TextButton(onClick = ::close) { Text(YuyuTeamStrings.t("Not now")) }
            },
        )
    }
}
