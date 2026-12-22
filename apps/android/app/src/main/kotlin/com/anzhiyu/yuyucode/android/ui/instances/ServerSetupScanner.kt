package com.anzhiyu.yuyucode.android.ui.instances

import android.Manifest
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
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.android.ui.hosts.CameraQrScannerPreview
import com.anzhiyu.yuyucode.android.ui.hosts.ScannerReticleOverlay
import com.anzhiyu.yuyucode.android.ui.settings.SettingsTopBar
import kotlinx.coroutines.delay

/**
 * Reads the QR code a company's IT hands out, or without a camera the same as text. [onRead] gets
 * what was read and how to call its source, and returns whether there was anything to go on with.
 */
@Composable
internal fun ServerSetupScanner(onRead: (text: String, source: String) -> Boolean, onClose: () -> Unit) {
    val t = YuyuInstanceStrings::t
    val colors = Palette.colors
    val context = LocalContext.current
    fun mayUseCamera() =
        ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    var hasPermission by remember { mutableStateOf(mayUseCamera()) }
    var isCameraBroken by remember { mutableStateOf(false) }
    val askForCamera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        hasPermission = it
    }
    LaunchedEffect(Unit) { if (!hasPermission) askForCamera.launch(Manifest.permission.CAMERA) }
    // The user may come back from the system settings with the permission.
    LifecycleResumeEffect(Unit) {
        hasPermission = mayUseCamera()
        onPauseOrDispose {}
    }

    Column(modifier = Modifier.fillMaxSize().background(colors.desk).navigationBarsPadding()) {
        SettingsTopBar(title = t("Scan QR code"), onBack = onClose)
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(16.dp)
                .clip(RoundedCornerShape(20.dp))
                .background(if (hasPermission && !isCameraBroken) Color.Black else colors.card),
            contentAlignment = Alignment.Center,
        ) {
            if (hasPermission && !isCameraBroken) {
                CameraReader(onRead = onRead, onBroken = { isCameraBroken = true })
            } else {
                WithoutCamera(
                    text = if (isCameraBroken) {
                        t("Camera scan isn’t available on this device. Paste the setup text from IT instead.")
                    } else {
                        t("No camera access. You can paste the setup text from IT instead.")
                    },
                    onRead = onRead,
                    onAllowCamera = {
                        context.startActivity(
                            Intent(
                                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.fromParts("package", context.packageName, null),
                            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        )
                    }.takeIf { !isCameraBroken },
                )
            }
        }
    }
}

@Composable
private fun CameraReader(onRead: (text: String, source: String) -> Boolean, onBroken: () -> Unit) {
    val context = LocalContext.current
    val colors = Palette.colors
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    var isTorchOn by remember { mutableStateOf(false) }
    var wasUnreadable by remember { mutableStateOf(false) }
    var isPaused by remember { mutableStateOf(false) }
    LaunchedEffect(isPaused) {
        if (isPaused) {
            delay(PAUSE_AFTER_UNREADABLE_MS)
            isPaused = false
        }
    }
    Box(modifier = Modifier.fillMaxSize()) {
        CameraQrScannerPreview(
            torchOn = isTorchOn,
            paused = isPaused,
            onCodeDetected = { text ->
                wasUnreadable = !onRead(text, YuyuInstanceStrings.t("From the QR code you scanned"))
                isPaused = wasUnreadable
            },
            onCameraError = { onBroken() },
            modifier = Modifier.fillMaxSize(),
            accepts = { true },
        )
        ScannerReticleOverlay(active = animationsOn && !isPaused, modifier = Modifier.fillMaxSize())
        Text(
            text = YuyuInstanceStrings.t(
                if (wasUnreadable) {
                    "Yuyu Code can’t read this QR code. Scan the one from your company’s IT."
                } else {
                    "Point the camera at the QR code from IT"
                },
            ),
            style = YuyuType.facts,
            color = Color.White,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .align(Alignment.TopCenter)
                .padding(top = 18.dp, start = 20.dp, end = 20.dp)
                .clip(RoundedCornerShape(18.dp))
                .background(Color.Black.copy(alpha = 0.56f))
                .padding(horizontal = 14.dp, vertical = 7.dp)
                .semantics { liveRegion = LiveRegionMode.Polite },
        )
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
            YuyuIconView(icon = YuyuIcon.Bolt, size = 16.dp, tint = Color.White)
            Text(
                text = if (isTorchOn) YuyuStrings.t("Flashlight on") else YuyuStrings.t("Flashlight"),
                style = YuyuType.buttonSmall,
                color = Color.White,
            )
        }
    }
}

@Composable
private fun WithoutCamera(
    text: String,
    onRead: (text: String, source: String) -> Boolean,
    onAllowCamera: (() -> Unit)?,
) {
    val t = YuyuInstanceStrings::t
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    var wasUnreadable by remember { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .widthIn(max = 420.dp)
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Camera, size = 24.dp, tint = colors.ink2)
        }
        Text(text = text, style = YuyuType.body, color = colors.ink2, textAlign = TextAlign.Center)
        if (wasUnreadable) {
            Text(
                text = t("Yuyu Code can’t read this setup text. Paste all of it, exactly as IT sent it."),
                style = YuyuType.facts,
                color = colors.danger,
                textAlign = TextAlign.Center,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        YuyuButton(
            text = t("Paste"),
            onClick = {
                val pasted = clipboard.getText()?.text.orEmpty()
                wasUnreadable = !onRead(pasted, t("From the setup text you pasted"))
            },
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        )
        if (onAllowCamera != null) {
            YuyuButton(
                text = t("Allow camera"),
                style = YuyuButtonStyle.Subtle,
                onClick = onAllowCamera,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            )
        }
    }
}

private const val PAUSE_AFTER_UNREADABLE_MS = 1_500L
