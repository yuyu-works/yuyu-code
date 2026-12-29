package com.anzhiyu.yuyucode.android.ui.hosts

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled

/** Asks for the camera as soon as this is shown, and says whether it may be used. */
@Composable
internal fun rememberCameraPermission(): Boolean {
    val context = LocalContext.current
    fun mayUseCamera() =
        ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    var isGranted by remember { mutableStateOf(mayUseCamera()) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { isGranted = it }
    LaunchedEffect(Unit) { if (!isGranted) ask.launch(Manifest.permission.CAMERA) }
    // The user may come back from the system settings with the permission.
    LifecycleResumeEffect(Unit) {
        isGranted = mayUseCamera()
        onPauseOrDispose {}
    }
    return isGranted
}

/** Opens the page of the system's settings where the user can allow this app the camera. */
internal fun openAppSettings(context: Context) = context.startActivity(
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
)

/** The camera with a frame to hold a QR code in, whatever it says, and a switch for the flashlight. */
@Composable
internal fun QrReader(
    isPaused: Boolean,
    onRead: (text: String) -> Unit,
    onBroken: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val colors = Palette.colors
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    var isTorchOn by remember { mutableStateOf(false) }
    Box(modifier = modifier) {
        CameraQrScannerPreview(
            torchOn = isTorchOn,
            paused = isPaused,
            onCodeDetected = onRead,
            onCameraError = { onBroken() },
            modifier = Modifier.fillMaxSize(),
            accepts = { true },
        )
        ScannerReticleOverlay(active = animationsOn && !isPaused, modifier = Modifier.fillMaxSize())
        Row(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(16.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(if (isTorchOn) colors.control else Color.Black.copy(alpha = 0.6f))
                .clickable(role = Role.Switch) { isTorchOn = !isTorchOn }
                .heightIn(min = 44.dp)
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Bolt, size = 16.dp, tint = if (isTorchOn) colors.onFill else Color.White)
            Text(
                text = if (isTorchOn) YuyuStrings.t("Flashlight on") else YuyuStrings.t("Flashlight"),
                style = YuyuType.buttonSmall,
                color = if (isTorchOn) colors.onFill else Color.White,
            )
        }
    }
}
