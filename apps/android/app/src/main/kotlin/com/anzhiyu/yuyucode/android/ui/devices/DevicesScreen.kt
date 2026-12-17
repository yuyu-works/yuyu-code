package com.anzhiyu.yuyucode.android.ui.devices

import androidx.compose.runtime.Composable
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.live.SurfaceInitialFocus
import com.anzhiyu.yuyucode.android.ui.live.SurfacesPanelScreen

/**
 * Backward-compatible entry point for `SessionPanelKind.Devices` in `SecondaryRouteHost`.
 *
 * Delegates to the unified hi-fi `Terminals and devices` surface screen ([SurfacesPanelScreen])
 * focused on open devices.
 */
@Composable
fun DevicesPanelScreen(
    app: AppModel,
    host: HostModel,
    sessionRef: SessionRef,
    onBack: () -> Unit,
) {
    SurfacesPanelScreen(
        app = app,
        host = host,
        sessionRef = sessionRef,
        onBack = onBack,
        initialFocus = SurfaceInitialFocus.Device,
    )
}
