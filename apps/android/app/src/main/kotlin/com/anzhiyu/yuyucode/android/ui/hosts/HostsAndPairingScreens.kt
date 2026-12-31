package com.anzhiyu.yuyucode.android.ui.hosts
import androidx.compose.runtime.rememberUpdatedState
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Size as AndroidSize
import android.view.MotionEvent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import com.anzhiyu.yuyucode.android.app.ExternalPairing
import com.anzhiyu.yuyucode.kit.remote.PairingException.Handoff.Problem
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUpdateBadge
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.OwnRelayDiscoveryInputError
import com.anzhiyu.yuyucode.android.app.OwnRelayDiscoveryStore
import com.anzhiyu.yuyucode.android.app.OwnRelayDiscoverySummary
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.app.SaveOwnRelayDiscoveryResult
import com.anzhiyu.yuyucode.android.system.AppUpdateState
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AttentionCountBadge
import com.anzhiyu.yuyucode.android.ui.common.secretFieldKeyboardOptions
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.LocalAppLocked
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.instances.signInFailureText
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.client.renameDevice
import com.anzhiyu.yuyucode.kit.instance.EffectiveInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.model.FleetOverallPhase
import com.anzhiyu.yuyucode.kit.model.HostLoad
import com.anzhiyu.yuyucode.kit.model.LoadLevel
import com.anzhiyu.yuyucode.kit.remote.AccountComputer
import com.anzhiyu.yuyucode.kit.remote.AccountHost
import com.anzhiyu.yuyucode.kit.remote.AccountHosts
import com.anzhiyu.yuyucode.kit.remote.AccountPairing
import com.anzhiyu.yuyucode.kit.remote.AccountPairingFailure
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.Discovery
import com.anzhiyu.yuyucode.kit.remote.DiscoveryTranscript
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.OwnRelayHosts
import com.anzhiyu.yuyucode.kit.remote.PairGroup
import com.anzhiyu.yuyucode.kit.remote.PairingCode
import com.anzhiyu.yuyucode.kit.remote.ShortPairingCode
import com.anzhiyu.yuyucode.kit.remote.PairingDevice
import com.anzhiyu.yuyucode.kit.remote.PairingException
import com.anzhiyu.yuyucode.kit.remote.PairingRollbackOutcome
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

// ============================================================================
// 主机管理通用内部 UI 组件与格式化工具（同包共享）
// ============================================================================

/** Unified top navigation bar for host management and pairing screens. */
@Composable
internal fun HostPageTopBar(
    title: String,
    subtitle: String? = null,
    titlePlatform: String? = null,
    subtitlePlatform: String? = null,
    subtitleOnClick: (() -> Unit)? = null,
    onBack: (() -> Unit)?,
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.app)
            .topSafeInsetPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp)
                .padding(horizontal = 12.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onBack != null) Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(colors.card)
                    .border(0.5.dp, colors.line, CircleShape)
                    .clickable(onClick = onBack),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Back,
                    size = 18.dp,
                    tint = colors.ink,
                    contentDescription = YuyuStrings.t("Back"),
                )
            }
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 10.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (!titlePlatform.isNullOrBlank()) {
                        HostSystemIcon(system = titlePlatform, size = 16.dp, tint = colors.ink)
                    }
                    Text(
                        text = title,
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (!subtitle.isNullOrBlank()) {
                    if (subtitleOnClick != null) {
                        Spacer(Modifier.height(2.dp))
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(colors.card)
                                .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                                .clickable(onClick = subtitleOnClick)
                                .padding(horizontal = 8.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            if (!subtitlePlatform.isNullOrBlank()) {
                                HostSystemIcon(system = subtitlePlatform, size = 12.dp, tint = colors.ink2)
                            }
                            Text(
                                text = subtitle,
                                style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            YuyuIconView(icon = YuyuIcon.ChevronDown, size = 11.dp, tint = colors.ink3)
                        }
                    } else {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            if (!subtitlePlatform.isNullOrBlank()) {
                                HostSystemIcon(system = subtitlePlatform, size = 12.dp, tint = colors.ink3)
                            }
                            Text(
                                text = subtitle,
                                style = YuyuType.tag,
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
            if (trailing != null) {
                trailing()
            } else {
                Spacer(Modifier.size(38.dp))
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
    }
}

/** 圆形图标操作按钮（用于顶栏右侧 + / 刷新 / 更多按钮）。 */
@Composable
internal fun HostTopBarIconButton(
    icon: YuyuIcon,
    onClick: () -> Unit,
    enabled: Boolean = true,
    tint: Color = Palette.colors.ink,
    contentDescription: String? = null,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .size(38.dp)
            .clip(CircleShape)
            .background(colors.card)
            .border(0.5.dp, colors.line, CircleShape)
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(icon = icon, size = 18.dp, tint = tint, contentDescription = contentDescription)
    }
}

/** 卡片内的标准单行导航或展示项。 */
@Composable
internal fun HostNavRow(
    title: String,
    icon: YuyuIcon? = null,
    subtitle: String? = null,
    value: String? = null,
    badgeCount: Int = 0,
    tagText: String? = null,
    tagColor: Color = Palette.colors.primaryInk,
    tagBg: Color = Palette.colors.primaryBg,
    iconTint: Color = Palette.colors.iconInk,
    titleColor: Color = Palette.colors.ink,
    enabled: Boolean = true,
    showChevron: Boolean = true,
    leading: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.45f)
            .then(if (onClick != null && enabled) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (leading != null) {
            leading()
        } else if (icon != null) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = icon, size = 17.dp, tint = iconTint)
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = YuyuType.rowTitle,
                color = titleColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!subtitle.isNullOrBlank()) {
                Spacer(Modifier.height(1.dp))
                Text(
                    text = subtitle,
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (badgeCount > 0) {
            AttentionCountBadge(count = badgeCount)
        }
        if (!tagText.isNullOrBlank()) {
            YuyuTag(text = tagText, color = tagColor, background = tagBg)
        }
        if (!value.isNullOrBlank()) {
            Text(
                text = value,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (showChevron && onClick != null) {
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
        }
    }
}

/** 卡片内部发丝分割线。 */
@Composable
internal fun HostCardDivider(startIndent: Dp = 14.dp) {
    HorizontalDivider(
        modifier = Modifier.padding(start = startIndent),
        thickness = 0.5.dp,
        color = Palette.colors.lineSubtle,
    )
}

/** 通用单行/多行表单输入框。 */
@Composable
internal fun HostTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    mono: Boolean = false,
    secret: Boolean = false,
    singleLine: Boolean = true,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else 6,
    enabled: Boolean = true,
) {
    val colors = Palette.colors
    val textStyle = (if (mono) YuyuType.code else YuyuType.body).copy(color = colors.ink)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        if (value.isEmpty()) {
            Text(
                text = placeholder,
                style = if (mono) YuyuType.code else YuyuType.body,
                color = colors.faint,
                maxLines = if (singleLine) 1 else 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            enabled = enabled,
            singleLine = singleLine,
            minLines = minLines,
            maxLines = maxLines,
            textStyle = textStyle,
            cursorBrush = SolidColor(colors.control),
            visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = secretFieldKeyboardOptions(secret),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** 错误/告警/信息/狐狸橙提示横幅。 */
@Composable
internal fun HostBanner(
    text: String,
    icon: YuyuIcon? = YuyuIcon.AlertCircle,
    tone: String = "danger",
    modifier: Modifier = Modifier,
    title: String? = null,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    onDismiss: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val (bg, border, fg) = when (tone) {
        "warn" -> Triple(colors.warningTint, colors.warning.copy(alpha = 0.25f), colors.warning)
        "info" -> Triple(colors.primaryBg, colors.control.copy(alpha = 0.22f), colors.primaryInk)
        "ok" -> Triple(colors.successTint, colors.successEdge, colors.success)
        "fox" -> Triple(colors.attTint, colors.attRing, colors.att)
        "neutral" -> Triple(colors.subtle, colors.line, colors.ink2)
        else -> Triple(colors.dangerTint, colors.dangerBorder, colors.dangerStrong)
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(bg)
            .border(0.5.dp, border, RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (icon != null) YuyuIconView(icon = icon, size = 18.dp, tint = fg)
        SelectionContainer(modifier = Modifier.weight(1f)) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                if (!title.isNullOrBlank()) {
                    Text(
                        text = title,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                        color = fg,
                    )
                }
                if (text.isNotBlank()) {
                    Text(
                        text = text,
                        style = YuyuType.facts,
                        color = if (title.isNullOrBlank()) fg else colors.ink2,
                    )
                }
            }
        }
        if (!actionLabel.isNullOrBlank() && onAction != null) {
            YuyuButton(
                text = actionLabel,
                onClick = onAction,
                style = YuyuButtonStyle.Subtle,
                compact = true,
            )
        }
        if (onDismiss != null) {
            Box(
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Close,
                    size = 14.dp,
                    tint = colors.ink3,
                    contentDescription = YuyuStrings.t("Dismiss"),
                )
            }
        }
    }
}

/** 将字节数格式化为易读单位（十进制，与主机/macOS 保持一致）。 */
internal fun formatByteSize(bytes: Double): String {
    if (!bytes.isFinite() || bytes <= 0.0) return "0 B"
    val units = arrayOf("B", "KB", "MB", "GB", "TB")
    var value = bytes
    var idx = 0
    while (value >= 1000.0 && idx < units.lastIndex) {
        value /= 1000.0
        idx++
    }
    return if (idx == 0) {
        "${value.roundToInt()} B"
    } else if (value >= 100.0) {
        String.format(Locale.US, "%.0f %s", value, units[idx])
    } else {
        String.format(Locale.US, "%.1f %s", value, units[idx])
    }
}

/** 将每秒字节速率格式化为 B/s、KB/s、MB/s。 */
internal fun formatRate(bytesPerSec: Double): String {
    if (!bytesPerSec.isFinite() || bytesPerSec <= 0.0) return "0 B/s"
    return "${formatByteSize(bytesPerSec)}/s"
}

/** 格式化电池剩余时间文本。 */
internal fun formatMinutesLeft(minutes: Double?): String? {
    if (minutes == null || !minutes.isFinite() || minutes <= 0.0) return null
    val total = minutes.roundToInt()
    val h = total / 60
    val m = total % 60
    return if (YuyuStrings.isChinese()) {
        if (h > 0) "${h} 小时 ${m} 分钟" else "${m} 分钟"
    } else {
        if (h > 0) "${h}h ${m}m" else "${m}m"
    }
}

/** 格式化相对时间（毫秒时间戳）。 */
internal fun formatRelativeMs(epochMs: Double?): String {
    if (epochMs == null || epochMs <= 0.0) return ""
    val diffMs = System.currentTimeMillis() - epochMs.toLong()
    val sec = (diffMs / 1000L).coerceAtLeast(0L)
    return when {
        sec < 60L -> YuyuStrings.t("Just now")
        sec < 3600L -> YuyuStrings.tf("%lldm ago", sec / 60L)
        sec < 86_400L -> YuyuStrings.tf("%lldh ago", sec / 3600L)
        sec < 7 * 86_400L -> YuyuStrings.tf("%lldd ago", sec / 86_400L)
        else -> {
            val isZh = YuyuStrings.isChinese()
            val pattern = if (isZh) "M月d日" else "MMM d"
            val locale = if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.US
            SimpleDateFormat(pattern, locale).format(Date(epochMs.toLong()))
        }
    }
}

/** 将平台标识符规整为友好操作系统名称。 */
internal fun platformDisplayName(platform: String?): String = when (platform?.lowercase(Locale.ROOT)) {
    "darwin", "macos" -> "macOS"
    "win32", "windows" -> "Windows"
    "linux" -> "Linux"
    else -> platform?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Computer")
}

/** 离线使用 ZXing 生成二维码位图（用于远程访问页展示主机配对码）。 */
internal fun generateQrBitmap(content: String, sizePx: Int = 512): ImageBitmap? = runCatching {
    val hints = mapOf(EncodeHintType.MARGIN to 1)
    val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
    val pixels = IntArray(sizePx * sizePx)
    for (y in 0 until sizePx) {
        val offset = y * sizePx
        for (x in 0 until sizePx) {
            pixels[offset + x] = if (matrix.get(x, y)) android.graphics.Color.BLACK else android.graphics.Color.WHITE
        }
    }
    Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888).apply {
        setPixels(pixels, 0, sizePx, 0, 0, sizePx, sizePx)
    }.asImageBitmap()
}.getOrNull()

/** 触发轻触震动反馈（配对扫码识别成功时调用）。 */
private fun vibrateConfirm(context: Context) {
    runCatching {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        } ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createOneShot(45L, VibrationEffect.DEFAULT_AMPLITUDE))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(45L)
        }
    }
}

// ============================================================================
// 1. HostsListScreen：电脑主机总览列表（含实时负载条与多账号折叠隔离区）
// ============================================================================

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun HostsListScreen(
    app: AppModel,
    onBack: (() -> Unit)?,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val knownHosts by app.knownHostStore.hostsFlow.collectAsState()
    val pairingsReadout by app.knownHostStore.readout.collectAsState()
    val regionSnapshot by app.regionSnapshot.collectAsState()
    val fleetState by app.fleetUpdates.state.collectAsState()
    val localUpdateState by app.updater.state.collectAsState()
    val pairingState by app.pairingRequests.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val isSignedIn = accountStatus is AccountStatus.SignedIn
    val currentAccountId = (accountStatus as? AccountStatus.SignedIn)?.account?.profile?.id
    val accountGroups = remember(knownHosts, currentAccountId) {
        app.knownHostStore.accountGroups(currentAccountId)
    }
    var otherAccountsExpanded by remember { mutableStateOf(false) }
    var showFleetUpdateSheet by remember { mutableStateOf(false) }

    // Same-account discovery state directly below paired computers (Frame 6).
    var accountComputers by remember { mutableStateOf<List<AccountComputer>?>(null) }
    var discoveryRelay by remember { mutableStateOf<AccountHosts?>(null) }
    var discoveryLoading by remember { mutableStateOf(false) }
    var discoveryFailed by remember { mutableStateOf(false) }
    var activeAccountPair by remember { mutableStateOf<AccountHost?>(null) }
    var activeGroupPair by remember { mutableStateOf<List<AccountHost>?>(null) }
    var accountPairError by remember { mutableStateOf<String?>(null) }
    val ownRelayScope = ownRelayDiscoveryKey(ui.activeInstance, currentAccountId, ui.instancePolicy)
    var ownRelayResult by remember(ownRelayScope) { mutableStateOf<OwnRelayHosts?>(null) }
    var ownRelayLoading by remember(ownRelayScope) { mutableStateOf(false) }
    var ownRelayPairError by remember { mutableStateOf<String?>(null) }
    var showOwnRelaySetupSheet by remember { mutableStateOf(false) }
    var editingOwnRelaySummary by remember { mutableStateOf<OwnRelayDiscoverySummary?>(null) }
    var pairedSuccessHost by remember { mutableStateOf<KnownHost?>(null) }

    val pairedHostIds = remember(knownHosts) { knownHosts.mapTo(HashSet()) { it.id } }
    val pairedRelayIds = remember(knownHosts) { knownHosts.mapNotNullTo(HashSet()) { it.relay?.id } }
    val otherAccountComputers = remember(accountComputers, pairedHostIds, pairedRelayIds) {
        filterUndiscoveredAccountComputers(
            rows = accountComputers.orEmpty(),
            pairedHostIds = pairedHostIds,
            pairedRelayIds = pairedRelayIds,
        )
    }
    val connectableOtherComputers = remember(otherAccountComputers) {
        otherAccountComputers.mapNotNull { it.host }
    }
    val ownRelayHosts = remember(ownRelayResult, pairedHostIds, pairedRelayIds) {
        filterUndiscoveredOwnRelayHosts(
            hosts = (ownRelayResult as? OwnRelayHosts.Listed)?.hosts.orEmpty(),
            pairedHostIds = pairedHostIds,
            pairedRelayIds = pairedRelayIds,
        )
    }

    suspend fun loadAccountComputers() {
        if (!isSignedIn) {
            accountComputers = null
            discoveryRelay = null
            discoveryFailed = false
            return
        }
        discoveryLoading = true
        discoveryFailed = false
        val read = app.accountComputers()
        if (read != null) {
            accountComputers = read.rows
            discoveryRelay = read.relay
        } else if (accountComputers == null) {
            discoveryFailed = true
        }
        discoveryLoading = false
    }

    suspend fun loadOwnRelayHosts() {
        if (ui.ownRelayDiscoveries.isEmpty()) {
            ownRelayResult = null
            ownRelayLoading = false
            return
        }
        ownRelayLoading = true
        ownRelayResult = app.ownRelayDiscoveryHosts()
        ownRelayLoading = false
    }

    LaunchedEffect(ui.hosts) {
        app.fleetUpdates.bind(ui.hosts)
    }

    LaunchedEffect(isSignedIn, ui.relayEnabled, ui.localMode, ui.hosts.size) {
        loadAccountComputers()
    }

    LaunchedEffect(ui.ownRelayDiscoveries, knownHosts.size, ownRelayScope) {
        loadOwnRelayHosts()
    }

    // 分别拆分在线/连接中主机与离线/失败主机，对齐 iOS HostsView
    val onlineHosts = ui.hosts.filter { h ->
        val visual = h.state.collectAsState().value.linkVisual
        visual != HostLinkVisual.Offline && visual != HostLinkVisual.Failed
    }
    val offlineHosts = ui.hosts.filter { h ->
        val visual = h.state.collectAsState().value.linkVisual
        visual == HostLinkVisual.Offline || visual == HostLinkVisual.Failed
    }

    val fleetSummary = app.fleetUpdates.summary(hosts = ui.hosts, controllerState = fleetState)
    val hasLocalAndroidUpdate = localUpdateState is AppUpdateState.Available ||
        localUpdateState is AppUpdateState.ReadyToInstall ||
        localUpdateState is AppUpdateState.NeedsInstallPermission
    val showFleetBanner = ui.hosts.isNotEmpty() && (
        fleetSummary.overallPhase != FleetOverallPhase.Idle ||
            fleetSummary.primaryHosts.isNotEmpty() ||
            hasLocalAndroidUpdate
        )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Computers"),
            onBack = onBack,
            trailing = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    if (onBack == null) {
                        HostTopBarIconButton(
                            icon = YuyuIcon.Usage,
                            contentDescription = YuyuStrings.t("Usage"),
                            onClick = { onNavigate(AppRoute.Usage(quota = true)) },
                        )
                    }
                    if (onlineHosts.isNotEmpty()) {
                        if (fleetState.checkingAll) {
                            Box(
                                modifier = Modifier.size(36.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                DotMatrix(size = 15.dp, color = colors.ink3)
                            }
                        } else {
                            HostTopBarIconButton(
                                icon = YuyuIcon.Refresh,
                                onClick = { app.fleetUpdates.checkAll(ui.hosts) },
                                contentDescription = YuyuStrings.t("Check all updates"),
                            )
                        }
                    }
                    HostTopBarIconButton(
                        icon = YuyuIcon.Plus,
                        onClick = { onNavigate(AppRoute.AddComputer) },
                        contentDescription = YuyuStrings.t("Add a computer"),
                    )
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 12.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!pairingsReadout.complete) {
                item(key = "damaged_pairings") {
                    DamagedPairingsCard(app.knownHostStore, Modifier.padding(horizontal = 16.dp))
                }
            }
            if (pairingState.dismissedCards.isNotEmpty()) {
                item(key = "pending_pairing_banner") {
                    PendingPairingBanner(
                        app = app,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }
            if (showFleetBanner) {
                item(key = "fleet_update_banner") {
                    FleetUpdateBanner(
                        summary = fleetSummary,
                        localUpdateState = localUpdateState,
                        onOpen = { showFleetUpdateSheet = true },
                        onUpdateAll = {
                            showFleetUpdateSheet = true
                            app.fleetUpdates.startUpdateAll(ui.hosts)
                        },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }
            if (ui.hosts.isEmpty()) {
                item {
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(52.dp)
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(colors.subtle),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Computer, size = 26.dp, tint = colors.ink2)
                            }
                            Text(
                                text = YuyuStrings.t("No computers paired yet"),
                                style = YuyuType.navTitle,
                                color = colors.ink,
                            )
                            Text(
                                text = YuyuStrings.t("Kettu must be running on the computer, as the app or as the daemon."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                textAlign = TextAlign.Center,
                            )
                            Spacer(Modifier.height(4.dp))
                            YuyuButton(
                                text = YuyuStrings.t("Add a computer"),
                                icon = YuyuIcon.Plus,
                                onClick = { onNavigate(AppRoute.AddComputer) },
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            }

            if (onlineHosts.isNotEmpty()) {
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Online"), count = onlineHosts.size)
                }
                items(onlineHosts, key = { "online_${it.id}" }) { host ->
                    HostListItemCard(
                        host = host,
                        regionSnapshot = regionSnapshot,
                        relayMain = app.regions.main,
                        onOpen = { onNavigate(AppRoute.Host(host.id)) },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }

            if (offlineHosts.isNotEmpty()) {
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Offline"), count = offlineHosts.size)
                }
                items(offlineHosts, key = { "offline_${it.id}" }) { host ->
                    HostListItemCard(
                        host = host,
                        regionSnapshot = regionSnapshot,
                        relayMain = app.regions.main,
                        onOpen = { onNavigate(AppRoute.Host(host.id)) },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }

            // Same-account discovery section directly below paired computers (Frame 6).
            if (isSignedIn) {
                item(key = "account_discovery_section") {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        YuyuSectionHeader(
                            title = YuyuStrings.t("Other computers on your account"),
                            count = otherAccountComputers.size,
                            trailing = {
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable(enabled = !discoveryLoading) {
                                            scope.launch { loadAccountComputers() }
                                        }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    if (discoveryLoading) {
                                        DotMatrix(size = 12.dp, color = colors.ink3, animated = true)
                                    } else {
                                        YuyuIconView(icon = YuyuIcon.Refresh, size = 13.dp, tint = colors.ink3)
                                    }
                                    Text(
                                        text = YuyuStrings.t("Refresh"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            },
                        )

                        if (!accountPairError.isNullOrBlank()) {
                            HostBanner(
                                text = accountPairError!!,
                                tone = "danger",
                                onDismiss = { accountPairError = null },
                                modifier = Modifier.padding(horizontal = 16.dp),
                            )
                        }

                        YuyuCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp),
                            padding = PaddingValues(0.dp),
                        ) {
                            when {
                                accountComputers == null && discoveryFailed -> {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 14.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Text(
                                            text = YuyuStrings.t("Couldn't load your computers."),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            modifier = Modifier.weight(1f),
                                        )
                                        YuyuButton(
                                            text = YuyuStrings.t("Try again"),
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                            enabled = !discoveryLoading,
                                            onClick = { scope.launch { loadAccountComputers() } },
                                        )
                                    }
                                }
                                accountComputers == null -> {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 14.dp, vertical = 14.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                                        Text(
                                            text = YuyuStrings.t("Looking for your computers…"),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                }
                                otherAccountComputers.isEmpty() -> {
                                    val emptyMessage = when {
                                        ui.localMode || !ui.relayEnabled ->
                                            YuyuStrings.t(
                                                "Turn on the official Kettu relay in Connection settings to find other computers on your account.",
                                            )
                                        discoveryRelay == AccountHosts.Unavailable ->
                                            YuyuStrings.t("Your other computers show up here once the relay answers.")
                                        else ->
                                            YuyuStrings.t("No other computers on your account yet.")
                                    }
                                    Text(
                                        text = emptyMessage,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        modifier = Modifier.padding(14.dp),
                                    )
                                }
                                else -> {
                                    otherAccountComputers.forEachIndexed { idx, computer ->
                                        if (idx > 0) HostCardDivider()
                                        AccountComputerRow(
                                            computer = computer,
                                            onPair = { host ->
                                                accountPairError = null
                                                activeAccountPair = host
                                            },
                                        )
                                    }
                                    if (connectableOtherComputers.size >= 2) {
                                        HostCardDivider()
                                        HostNavRow(
                                            title = YuyuStrings.tf(
                                                "Connect all %lld with one code",
                                                connectableOtherComputers.size,
                                            ),
                                            icon = YuyuIcon.Link,
                                            iconTint = colors.primaryInk,
                                            titleColor = colors.primaryInk,
                                            onClick = {
                                                accountPairError = null
                                                activeGroupPair = connectableOtherComputers
                                            },
                                        )
                                    }
                                }
                            }
                        }

                        Text(
                            text = YuyuStrings.t(
                                "Connecting shows a 6-digit code on both devices. Confirm it on that computer or on another paired device.",
                            ),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            modifier = Modifier.padding(horizontal = 20.dp),
                        )
                    }
                }
            }

            // 自建中继免账号发现区：只要本机保存了 1..N 个自建中继发现链接，未登录官方账号也可查看并一键配对
            val savedOwnRelays = ui.ownRelayDiscoveries
            if (savedOwnRelays.isNotEmpty()) {
                item(key = "own_relay_discovery_section") {
                    OwnRelayDiscoveryCardSection(
                        summaries = savedOwnRelays,
                        result = ownRelayResult,
                        hosts = ownRelayHosts,
                        loading = ownRelayLoading,
                        pairError = ownRelayPairError,
                        onDismissPairError = { ownRelayPairError = null },
                        onRefresh = { scope.launch { loadOwnRelayHosts() } },
                        onAddRelay = {
                            editingOwnRelaySummary = null
                            showOwnRelaySetupSheet = true
                        },
                        onEditRelay = { summary ->
                            editingOwnRelaySummary = summary
                            showOwnRelaySetupSheet = true
                        },
                        onRemoveRelay = { summary ->
                            app.removeOwnRelayDiscovery(summary.id)
                            ownRelayPairError = null
                            scope.launch { loadOwnRelayHosts() }
                        },
                        onClearAllRelays = {
                            app.clearOwnRelayDiscovery()
                            ownRelayResult = null
                            ownRelayPairError = null
                        },
                        onPair = { host ->
                            ownRelayPairError = null
                            activeAccountPair = host
                        },
                        onPairAll = { hosts ->
                            ownRelayPairError = null
                            activeGroupPair = hosts
                        },
                        horizontalPadding = 16.dp,
                    )
                }
            }

            // Add computer entry card.
            if (ui.hosts.isNotEmpty()) {
                item {
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                        padding = PaddingValues(0.dp),
                    ) {
                        HostNavRow(
                            title = YuyuStrings.t("Add a computer…"),
                            icon = YuyuIcon.Plus,
                            iconTint = colors.primaryInk,
                            titleColor = colors.primaryInk,
                            onClick = { onNavigate(AppRoute.AddComputer) },
                        )
                    }
                }
            }

            // 多账号折叠隔离区：当 knownHostStore 中存在其他账号主机时默认折叠
            val otherAccounts = accountGroups.otherAccounts
            if (otherAccounts.isNotEmpty()) {
                val totalOtherCount = otherAccounts.values.sumOf { it.size }
                item {
                    YuyuSectionHeader(
                        title = YuyuStrings.t("Other accounts"),
                        count = totalOtherCount,
                    )
                }
                item {
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                        padding = PaddingValues(0.dp),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { otherAccountsExpanded = !otherAccountsExpanded }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(34.dp)
                                    .clip(RoundedCornerShape(9.dp))
                                    .background(colors.subtle),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Lock, size = 18.dp, tint = colors.ink3)
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = YuyuStrings.tf("%lld computers under other accounts", totalOtherCount),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink2,
                                )
                                Text(
                                    text = YuyuStrings.t("Switch accounts to view and connect"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                            YuyuIconView(
                                icon = if (otherAccountsExpanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                                size = 16.dp,
                                tint = colors.faint,
                            )
                        }

                        AnimatedVisibility(visible = otherAccountsExpanded) {
                            Column(modifier = Modifier.fillMaxWidth()) {
                                otherAccounts.entries.forEach { (acctId, list) ->
                                    HostCardDivider()
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .background(colors.subtle.copy(alpha = 0.45f))
                                            .padding(horizontal = 14.dp, vertical = 10.dp),
                                        verticalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            YuyuIconView(icon = YuyuIcon.User, size = 14.dp, tint = colors.ink3)
                                            Text(
                                                text = YuyuStrings.tf("Account · %@", acctId.take(8) + "…"),
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                                modifier = Modifier.weight(1f),
                                            )
                                            YuyuTag(
                                                text = YuyuStrings.t("Read-only"),
                                                color = colors.ink3,
                                                background = colors.card,
                                            )
                                        }
                                        // 仅展示脱敏只读占位行，不暴露具体主机详情
                                        list.forEach { hiddenHost ->
                                            Row(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .alpha(0.65f)
                                                    .padding(vertical = 2.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            ) {
                                                HostSystemIcon(
                                                    system = hiddenHost.platform,
                                                    size = 16.dp,
                                                    tint = colors.ink3,
                                                )
                                                Text(
                                                    text = hiddenHost.effectiveName,
                                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                                    color = colors.ink2,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    modifier = Modifier.weight(1f),
                                                )
                                                Text(
                                                    text = YuyuStrings.t("Switch account"),
                                                    style = YuyuType.tag,
                                                    color = colors.faint,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (!showFleetBanner && onlineHosts.isNotEmpty()) {
                item(key = "automatic_updates") {
                    YuyuCard(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp), padding = PaddingValues(0.dp)) {
                        HostNavRow(
                            title = YuyuStrings.t("Automatic updates"),
                            icon = YuyuIcon.Download,
                            onClick = { showFleetUpdateSheet = true },
                        )
                    }
                }
            }

            // 账号配额脚注
            val signedIn = (accountStatus as? AccountStatus.SignedIn)?.account
            if (signedIn?.plan != null && signedIn.usage != null) {
                item {
                    Text(
                        text = YuyuStrings.tf(
                            "%lld of %lld devices used on your Kettu account",
                            signedIn.usage!!.devices,
                            signedIn.plan!!.maxDevices,
                        ),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 20.dp),
                    )
                }
            }
        }
    }

    if (showFleetUpdateSheet) {
        ModalBottomSheet(
            onDismissRequest = { showFleetUpdateSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            FleetUpdateSheetContent(
                app = app,
                hosts = ui.hosts,
                onDismiss = { showFleetUpdateSheet = false },
            )
        }
    }

    activeAccountPair?.let { targetHost ->
        val consent = rememberDiscoveryConsent(app, listOf(targetHost)) { activeAccountPair = null } ?: return@let
        ModalBottomSheet(
            onDismissRequest = {
                app.externalPairing.close(consent)
                activeAccountPair = null
                scope.launch {
                    loadAccountComputers()
                    loadOwnRelayHosts()
                }
            },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            AccountPairingModalContent(
                consent = consent,
                app = app,
                target = targetHost,
                accountId = if (targetHost.ownRelay != null) null else currentAccountId,
                onPaired = { known ->
                    activeAccountPair = null
                    pairedSuccessHost = known
                    scope.launch {
                        loadAccountComputers()
                        loadOwnRelayHosts()
                    }
                },
                onFailed = { failure ->
                    activeAccountPair = null
                    if (failure != null) {
                        val message = describeAccountPairFailure(targetHost.name, failure, targetHost.ownRelay)
                        if (targetHost.ownRelay != null) {
                            ownRelayPairError = message
                        } else {
                            accountPairError = message
                        }
                    }
                    scope.launch {
                        loadAccountComputers()
                        loadOwnRelayHosts()
                    }
                },
            )
        }
    }

    activeGroupPair?.let { targets ->
        val consent = rememberDiscoveryConsent(app, targets) { activeGroupPair = null } ?: return@let
        ModalBottomSheet(
            onDismissRequest = {
                app.externalPairing.close(consent)
                activeGroupPair = null
                scope.launch {
                    loadAccountComputers()
                    loadOwnRelayHosts()
                }
            },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            GroupAccountPairingModalContent(
                consent = consent,
                app = app,
                targets = targets,
                accountId = if (targets.any { it.ownRelay != null }) null else currentAccountId,
                onDismiss = {
                    activeGroupPair = null
                    scope.launch {
                        loadAccountComputers()
                        loadOwnRelayHosts()
                    }
                },
            )
        }
    }

    if (showOwnRelaySetupSheet) {
        val editing = editingOwnRelaySummary
        OwnRelayDiscoverySetupSheet(
            summary = editing,
            guideUrl = app.account.page("/docs/relay/"),
            onSave = { link -> app.addOwnRelayDiscovery(link) },
            onClear = {
                if (editing != null) {
                    app.removeOwnRelayDiscovery(editing.id)
                } else {
                    app.clearOwnRelayDiscovery()
                }
                ownRelayResult = null
                ownRelayPairError = null
            },
            onSaved = {
                showOwnRelaySetupSheet = false
                editingOwnRelaySummary = null
                ownRelayPairError = null
                scope.launch { loadOwnRelayHosts() }
            },
            onDismiss = {
                showOwnRelaySetupSheet = false
                editingOwnRelaySummary = null
            },
        )
    }

    pairedSuccessHost?.let { paired ->
        PairedHostSuccessSheet(
            host = paired,
            hostModel = app.hostById(paired.id),
            regionSnapshot = regionSnapshot,
            relayMain = app.regions.main,
            onDone = {
                pairedSuccessHost = null
                onNavigate(AppRoute.Host(paired.id))
            },
            onDismiss = { pairedSuccessHost = null },
        )
    }
}

/**
 * Filters account-discovered computers so already-paired hosts are never shown twice under
 * "Other computers on your account".
 */
internal fun filterUndiscoveredAccountComputers(
    rows: List<AccountComputer>,
    pairedHostIds: Set<String>,
    pairedRelayIds: Set<String>,
): List<AccountComputer> = rows.filter { computer ->
    if (computer.state is AccountComputer.State.Added) return@filter false
    val host = computer.host
    if (host != null) {
        if (host.relayId in pairedRelayIds) return@filter false
        val derivedId = KnownHost(name = "", publicKey = host.publicKey).id
        if (derivedId in pairedHostIds) return@filter false
    }
    true
}

/** Discard pending reads and their UI state together when the applicable company policy changes. */
internal data class OwnRelayDiscoveryKey(
    val server: String,
    val account: String? = null,
    val allowed: Set<String>? = null,
    val listed: Boolean = false,
    val locked: Boolean = false,
)

internal fun ownRelayDiscoveryKey(
    server: ServerInstance,
    account: String?,
    policy: EffectiveInstancePolicy,
): OwnRelayDiscoveryKey {
    if (!server.isSelfHosted) return OwnRelayDiscoveryKey(server.key)
    return OwnRelayDiscoveryKey(
        server.key, account, policy.allowedRelayOrigins, policy.hasServerRelayList, policy.isLockedDown,
    )
}

/**
 * 过滤自建中继发现的在线主机列表，排除当前设备已配对的电脑（按公钥派生 ID 或 relayId 匹配）。
 */
internal fun filterUndiscoveredOwnRelayHosts(
    hosts: List<AccountHost>,
    pairedHostIds: Set<String>,
    pairedRelayIds: Set<String>,
): List<AccountHost> = hosts.filter { host ->
    if (host.relayId in pairedRelayIds) return@filter false
    val derivedId = KnownHost(name = "", publicKey = host.publicKey).id
    derivedId !in pairedHostIds
}

@Composable
internal fun routePillColors(tone: RelayDisplay.RoutePillTone): Pair<Color, Color> {
    val colors = Palette.colors
    return when (tone) {
        RelayDisplay.RoutePillTone.Success -> colors.success to colors.successTint
        RelayDisplay.RoutePillTone.Warning -> colors.warning to colors.warningTint
        RelayDisplay.RoutePillTone.Neutral -> colors.ink2 to colors.subtle
    }
}

/** The ink of an update's badge and the tint under it. */
@Composable
internal fun updateBadgeColors(tone: HostUpdateBadge.Tone?): Pair<Color, Color> {
    val colors = Palette.colors
    return when (tone) {
        HostUpdateBadge.Tone.Fox -> colors.att to colors.attTint
        HostUpdateBadge.Tone.Gray -> colors.info to colors.infoTint
        else -> colors.primaryInk to colors.primaryBg
    }
}

/** 列表中的单台主机卡片：展示平台图标、连接灯、路由标签、实时负载条、待办角标与版本。 */
@Composable
private fun HostListItemCard(
    host: HostModel,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val visualLink = hostUi.effectiveLinkVisual()
    val away = visualLink == HostLinkVisual.Offline
    val updateBadge = hostUi.updateBadge()

    // 列表可见且在线时开启轻量负载观察，离开页面即自动退订
    DisposableEffect(host.id, hostUi.linkVisual == HostLinkVisual.Online) {
        val watch = hostUi.linkVisual == HostLinkVisual.Online
        if (watch) host.startWatchingLoad()
        onDispose {
            if (watch) host.stopWatchingLoad()
        }
    }

    YuyuCard(
        modifier = modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .clip(RoundedCornerShape(11.dp))
                    .background(colors.subtle)
                    .alpha(if (away) 0.5f else 1f),
                contentAlignment = Alignment.Center,
            ) {
                HostSystemIcon(system = hostUi.platform, size = 22.dp, tint = colors.ink)
            }

            Column(modifier = Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = hostUi.name,
                        style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                        color = if (away) colors.faint else colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (updateBadge != null) {
                        val (badgeColor, badgeBg) = updateBadgeColors(updateBadge.tone)
                        YuyuTag(
                            text = updateBadge.label,
                            color = badgeColor,
                            background = badgeBg,
                        )
                    } else {
                        val routePill = RelayDisplay.formatHostRoutePill(
                            hostUi = hostUi,
                            snapshot = regionSnapshot,
                            main = relayMain,
                        )
                        if (routePill != null) {
                            val (pillColor, pillBg) = routePillColors(routePill.tone)
                            YuyuTag(
                                text = routePill.label,
                                color = pillColor,
                                background = pillBg,
                            )
                        }
                    }
                    if (hostUi.waitingCount > 0) {
                        AttentionCountBadge(count = hostUi.waitingCount)
                    }
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                }

                // Operating system and Kettu version line.
                val sysParts = buildList {
                    hostUi.platform?.takeIf { it.isNotBlank() }?.let { add(platformDisplayName(it)) }
                    hostUi.effectiveVersion?.takeIf { it.isNotBlank() }?.let { add("${YuyuBrand.shownName(YuyuStrings.isChinese())} $it") }
                }
                if (sysParts.isNotEmpty()) {
                    Text(
                        text = sysParts.joinToString(" · "),
                        style = YuyuType.facts,
                        color = if (away) colors.faint else colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Spacer(Modifier.height(6.dp))

                // Privacy-safe localized connection route summary.
                val connDesc = when {
                    hostUi.linkVisual == HostLinkVisual.Offline &&
                        !hostUi.isActivelyRestartingForUpdate() &&
                        hostUi.displayNotice().isNullOrBlank() -> {
                        val seen = hostUi.lastOnlineMs?.let { formatRelativeMs(it.toDouble()) }
                        if (!seen.isNullOrBlank()) "${YuyuStrings.t("Offline")} · $seen" else YuyuStrings.t("Offline")
                    }
                    else -> RelayDisplay.formatHostListConnectionLine(
                        hostUi = hostUi,
                        snapshot = regionSnapshot,
                        main = relayMain,
                    )
                }
                Text(
                    text = connDesc,
                    style = YuyuType.facts,
                    color = if (away) colors.ink3 else colors.ink2,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )

                // 活跃会话与项目统计行
                Spacer(Modifier.height(4.dp))
                val summaryLine = if (hostUi.linkVisual == HostLinkVisual.Online) {
                    buildList {
                        if (hostUi.runningCount > 0) add(YuyuStrings.tf("%lld running", hostUi.runningCount))
                        if (hostUi.waitingCount > 0) add(YuyuStrings.tf("%lld needs you", hostUi.waitingCount))
                        add(YuyuStrings.tf("%lld projects", hostUi.projects.count { !it.missing }))
                    }.joinToString(" · ")
                } else {
                    YuyuStrings.tf("%lld sessions saved on this device", hostUi.visibleSessions.size)
                }
                Text(
                    text = summaryLine,
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )

                // 最新实时负载精简条
                val load = hostUi.load
                if (load != null && hostUi.linkVisual == HostLinkVisual.Online) {
                    Spacer(Modifier.height(8.dp))
                    CompactLoadStrip(load = load)
                }

                // Offer Retry for both Failed and Offline computers (unless permanently forgotten).
                if ((hostUi.linkVisual == HostLinkVisual.Failed || hostUi.linkVisual == HostLinkVisual.Offline) &&
                    hostUi.canRetry &&
                    host.remote != null
                ) {
                    Spacer(Modifier.height(8.dp))
                    YuyuButton(
                        text = YuyuStrings.t("Retry"),
                        icon = YuyuIcon.Refresh,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = { host.remote.retry() },
                    )
                }
            }
        }
    }
}

/** Compact inline CPU + Memory (+ optional primary power draw) load strip for host list rows. */
@Composable
private fun CompactLoadStrip(load: HostLoad) {
    val colors = Palette.colors
    val cpuRatio = (load.cpu.percent / 100.0).toFloat().coerceIn(0f, 1f)
    val memRatio = (load.memory.percent / 100.0).toFloat().coerceIn(0f, 1f)
    val memColor = when (load.memory.level) {
        LoadLevel.CRITICAL -> colors.dangerStrong
        LoadLevel.WARN -> colors.limitWarn
        LoadLevel.OK -> colors.violet
    }
    val powerSpec = buildHostPowerDisplaySpec(load.power)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(colors.subtle)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(text = "CPU", style = YuyuType.tag, color = colors.ink3)
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(5.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(colors.line),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(cpuRatio)
                        .height(5.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(colors.control),
                )
            }
            Text(
                text = "${load.cpu.percent.roundToInt()}%",
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink2,
            )
        }
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(text = YuyuStrings.t("Mem"), style = YuyuType.tag, color = colors.ink3)
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(5.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(colors.line),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(memRatio)
                        .height(5.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(memColor),
                )
            }
            Text(
                text = "${load.memory.percent.roundToInt()}%",
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink2,
            )
        }
        if (powerSpec?.compactChipText != null && powerSpec.headerBadgeText != null) {
            Row(
                modifier = Modifier.semantics(mergeDescendants = true) {
                    contentDescription = powerSpec.headerBadgeText
                },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Bolt, size = 12.dp, tint = colors.ink3)
                Text(
                    text = powerSpec.compactChipText,
                    style = YuyuType.tag.copy(
                        fontWeight = FontWeight.SemiBold,
                        fontFeatureSettings = "tnum",
                    ),
                    color = colors.ink2,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

// ============================================================================
// 2. AddComputerScreen：添加电脑页（同账号免扫码发现配对 + 扫码/粘贴/SSH 指引）
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddComputerScreen(
    app: AppModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val knownHosts by app.knownHostStore.hostsFlow.collectAsState()
    val regionSnapshot by app.regionSnapshot.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current

    val isSignedIn = accountStatus is AccountStatus.SignedIn
    val currentAccountId = (accountStatus as? AccountStatus.SignedIn)?.account?.profile?.id

    // Same-account discovered computers state.
    var discoveryResult by remember { mutableStateOf<AccountHosts?>(null) }
    var accountComputers by remember { mutableStateOf<List<AccountComputer>>(emptyList()) }
    var computersFailed by remember { mutableStateOf(false) }
    var loadingDiscovery by remember { mutableStateOf(false) }

    // 自建中继免账号发现状态（无论是否登录官方账号均可使用）
    val ownRelayScope = ownRelayDiscoveryKey(ui.activeInstance, currentAccountId, ui.instancePolicy)
    var ownRelayResult by remember(ownRelayScope) { mutableStateOf<OwnRelayHosts?>(null) }
    var loadingOwnRelay by remember(ownRelayScope) { mutableStateOf(false) }
    var ownRelayPairError by remember { mutableStateOf<String?>(null) }
    var showOwnRelaySetupSheet by remember { mutableStateOf(false) }
    var editingOwnRelaySummary by remember { mutableStateOf<OwnRelayDiscoverySummary?>(null) }
    var ownRelaySetupPrefill by remember { mutableStateOf<String?>(null) }

    // Active 6-digit account pairing modal and post-pairing D4 one-way success sheet state.
    var activeAccountPair by remember { mutableStateOf<AccountHost?>(null) }
    var activeGroupPair by remember { mutableStateOf<List<AccountHost>?>(null) }
    var accountPairError by remember { mutableStateOf<String?>(null) }
    var pairedSuccessHost by remember { mutableStateOf<KnownHost?>(null) }

    val pairedHostIds = remember(knownHosts) { knownHosts.mapTo(HashSet()) { it.id } }
    val pairedRelayIds = remember(knownHosts) { knownHosts.mapNotNullTo(HashSet()) { it.relay?.id } }
    val ownRelayHosts = remember(ownRelayResult, pairedHostIds, pairedRelayIds) {
        filterUndiscoveredOwnRelayHosts(
            hosts = (ownRelayResult as? OwnRelayHosts.Listed)?.hosts.orEmpty(),
            pairedHostIds = pairedHostIds,
            pairedRelayIds = pairedRelayIds,
        )
    }

    // Inline paste-link pairing panel state
    var showPasteInline by remember { mutableStateOf(false) }
    var pasteText by remember { mutableStateOf("") }
    var pasteBusy by remember { mutableStateOf(false) }
    var pasteJob by remember { mutableStateOf<Job?>(null) }
    var pasteStatus by remember { mutableStateOf<String?>(null) }
    var pasteVerificationCode by remember { mutableStateOf<String?>(null) }
    var pasteError by remember { mutableStateOf<String?>(null) }
    var pasteFailure by remember { mutableStateOf<Throwable?>(null) }

    fun cancelPaste() {
        pasteJob?.cancel()
        pasteJob = null
        pasteBusy = false
        pasteStatus = null
        pasteVerificationCode = null
    }

    DisposableEffect(app) { onDispose { pasteJob?.cancel() } }

    // 外链确认弹窗
    var confirmUrl by remember { mutableStateOf<String?>(null) }

    suspend fun loadAccountComputers() {
        if (!isSignedIn) return
        loadingDiscovery = true
        accountPairError = null
        val read = app.accountComputers()
        if (read != null) {
            discoveryResult = read.relay
            accountComputers = read.rows
        }
        computersFailed = read == null
        loadingDiscovery = false
    }

    suspend fun loadOwnRelayHosts() {
        if (ui.ownRelayDiscoveries.isEmpty()) {
            ownRelayResult = null
            loadingOwnRelay = false
            return
        }
        loadingOwnRelay = true
        ownRelayResult = app.ownRelayDiscoveryHosts()
        loadingOwnRelay = false
    }

    LaunchedEffect(isSignedIn, ui.hosts.size) {
        if (isSignedIn) loadAccountComputers()
    }

    LaunchedEffect(ui.ownRelayDiscoveries, knownHosts.size, ownRelayScope) {
        loadOwnRelayHosts()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Add a computer"),
            onBack = onBack,
            trailing = if (isSignedIn || ui.ownRelayDiscoveries.isNotEmpty()) {
                {
                    HostTopBarIconButton(
                        icon = YuyuIcon.Refresh,
                        enabled = !loadingDiscovery && !loadingOwnRelay,
                        onClick = {
                            scope.launch {
                                if (isSignedIn) loadAccountComputers()
                                if (ui.ownRelayDiscoveries.isNotEmpty()) loadOwnRelayHosts()
                            }
                        },
                    )
                }
            } else null,
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // 同账号发现区域（仅已登录账号展示）
            if (isSignedIn) {
                item {
                    YuyuSectionHeader(
                        title = YuyuStrings.t("On your account"),
                        count = accountComputers.size,
                    )
                    Spacer(Modifier.height(6.dp))
                    if (!accountPairError.isNullOrBlank()) {
                        HostBanner(
                            text = accountPairError!!,
                            tone = "danger",
                            modifier = Modifier.padding(bottom = 8.dp),
                        )
                    }
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        if (loadingDiscovery && discoveryResult == null) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(16.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                DotMatrix(size = 15.dp, color = colors.ink3, animated = true)
                                Text(
                                    text = YuyuStrings.t("Looking for your computers…"),
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                            }
                        } else if (computersFailed && accountComputers.isEmpty()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.t("Couldn't load your computers."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Try again"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !loadingDiscovery,
                                    onClick = { scope.launch { loadAccountComputers() } },
                                )
                            }
                        } else if (accountComputers.isEmpty()) {
                            val msg = when {
                                ui.localMode || !ui.relayEnabled ->
                                    YuyuStrings.t("Your other computers show up here while the Kettu relay is on for this device.")
                                discoveryResult == AccountHosts.Unavailable ->
                                    YuyuStrings.t("Your other computers show up here once the relay answers.")
                                else ->
                                    YuyuStrings.t("No other computers yet. Sign in to Kettu on your computer to see it here.")
                            }
                            Text(
                                text = msg,
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(14.dp),
                            )
                        } else {
                            val connectable = accountComputers.mapNotNull { it.host }
                            accountComputers.forEachIndexed { idx, computer ->
                                if (idx > 0) HostCardDivider()
                                AccountComputerRow(
                                    computer = computer,
                                    onPair = { host -> activeAccountPair = host },
                                )
                            }
                            if (connectable.size >= 2) {
                                HostCardDivider()
                                HostNavRow(
                                    title = YuyuStrings.tf("Connect all %lld with one code", connectable.size),
                                    icon = YuyuIcon.Link,
                                    iconTint = colors.primaryInk,
                                    titleColor = colors.primaryInk,
                                    onClick = { activeGroupPair = connectable },
                                )
                            }
                        }
                    }
                }
            }

            // 自建中继免账号发现区域（支持多个自建中继链接，无论是否登录官方账号均展示）
            item(key = "add_computer_own_relay_discovery") {
                val savedOwnRelays = ui.ownRelayDiscoveries
                if (savedOwnRelays.isEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        YuyuSectionHeader(title = YuyuStrings.t("On your own relay"))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            HostNavRow(
                                title = YuyuStrings.t("Find on your own relay"),
                                subtitle = YuyuStrings.t("Save your kettu-relay link to discover online computers without a Kettu account."),
                                icon = YuyuIcon.Relay,
                                onClick = {
                                    editingOwnRelaySummary = null
                                    ownRelaySetupPrefill = null
                                    showOwnRelaySetupSheet = true
                                },
                            )
                        }
                    }
                } else {
                    OwnRelayDiscoveryCardSection(
                        summaries = savedOwnRelays,
                        result = ownRelayResult,
                        hosts = ownRelayHosts,
                        loading = loadingOwnRelay,
                        pairError = ownRelayPairError,
                        onDismissPairError = { ownRelayPairError = null },
                        onRefresh = { scope.launch { loadOwnRelayHosts() } },
                        onAddRelay = {
                            editingOwnRelaySummary = null
                            ownRelaySetupPrefill = null
                            showOwnRelaySetupSheet = true
                        },
                        onEditRelay = { summary ->
                            editingOwnRelaySummary = summary
                            ownRelaySetupPrefill = null
                            showOwnRelaySetupSheet = true
                        },
                        onRemoveRelay = { summary ->
                            app.removeOwnRelayDiscovery(summary.id)
                            ownRelayPairError = null
                            scope.launch { loadOwnRelayHosts() }
                        },
                        onClearAllRelays = {
                            app.clearOwnRelayDiscovery()
                            ownRelayResult = null
                            ownRelayPairError = null
                        },
                        onPair = { host ->
                            ownRelayPairError = null
                            activeAccountPair = host
                        },
                        onPairAll = { hosts ->
                            ownRelayPairError = null
                            activeGroupPair = hosts
                        },
                        horizontalPadding = 0.dp,
                    )
                }
            }

            // 扫码与粘贴配对入口
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Pair with a code"))
                Spacer(Modifier.height(6.dp))
                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                    HostNavRow(
                        title = YuyuStrings.t("Scan QR code"),
                        subtitle = YuyuStrings.t("Point the camera at the QR code shown on your computer."),
                        icon = YuyuIcon.Scan,
                        onClick = { onNavigate(AppRoute.Pairing) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Enter code or link"),
                        subtitle = YuyuStrings.t("Enter an 8-character code (K7M9-P4X2) or paste a kettu.sh/pair link."),
                        icon = YuyuIcon.Link,
                        showChevron = false,
                        onClick = {
                            if (showPasteInline) cancelPaste()
                            showPasteInline = !showPasteInline
                        },
                    )

                    // Inline pairing code / link panel
                    AnimatedVisibility(visible = showPasteInline) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 14.dp, end = 14.dp, bottom = 14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            HostTextField(
                                value = pasteText,
                                onValueChange = {
                                    pasteText = it
                                    pasteError = null
                                    pasteFailure = null
                                },
                                placeholder = "K7M9-P4X2 / ${PairingCode.PAGE}#...",
                                mono = true,
                                singleLine = false,
                                minLines = 2,
                                maxLines = 4,
                                enabled = !pasteBusy,
                            )
                            val parsedPreview = remember(pasteText) {
                                val t = pasteText.trim()
                                if (t.isEmpty()) null else PairingCode.parseLink(t) ?: PairingCode.parseFragment(t)
                            }
                            val shortCodePreview = remember(pasteText, parsedPreview) {
                                val t = pasteText.trim()
                                if (parsedPreview != null || t.isEmpty()) null else ShortPairingCode.normalize(t)
                            }
                            val pastedRelayLink = remember(pasteText, parsedPreview, shortCodePreview) {
                                val t = pasteText.trim()
                                parsedPreview == null && shortCodePreview == null && t.isNotEmpty() && OwnRelay.parse(t)?.key != null
                            }
                            if (pastedRelayLink) {
                                HostBanner(
                                    text = ownRelayLinkInPairingHint(),
                                    tone = "warn",
                                    actionLabel = YuyuStrings.t("Use for discovery"),
                                    onAction = {
                                        val candidate = pasteText.trim()
                                        when (app.saveOwnRelayDiscovery(candidate)) {
                                            is SaveOwnRelayDiscoveryResult.Saved -> {
                                                pasteText = ""
                                                pasteError = null
                                                pasteFailure = null
                                                showPasteInline = false
                                                app.showToast(YuyuStrings.t("Self-hosted relay saved"))
                                                scope.launch { loadOwnRelayHosts() }
                                            }
                                            is SaveOwnRelayDiscoveryResult.Failed -> {
                                                ownRelaySetupPrefill = candidate
                                                showOwnRelaySetupSheet = true
                                            }
                                        }
                                    },
                                )
                            } else if (pasteText.isNotBlank() && parsedPreview == null && shortCodePreview == null) {
                                SelectionContainer {
                                    Text(
                                        text = YuyuStrings.t("Not a valid Kettu pairing link or code"),
                                        style = YuyuType.facts,
                                        color = colors.dangerStrong,
                                    )
                                }
                            } else if (shortCodePreview != null) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.CheckCircle, size = 14.dp, tint = colors.ok)
                                    Text(
                                        text = YuyuStrings.t("8-character pairing code · Ready to connect"),
                                        style = YuyuType.facts,
                                        color = colors.success,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            } else if (parsedPreview != null) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.CheckCircle, size = 14.dp, tint = colors.ok)
                                    Text(
                                        text = describePairingCodeRoute(parsedPreview, app.regions.main),
                                        style = YuyuType.facts,
                                        color = colors.success,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                if (parsedPreview.needsAccount(app.regions.main) && !isSignedIn) {
                                    HostBanner(
                                        text = YuyuStrings.t("This code uses the Kettu relay. Sign in to your Kettu account first."),
                                        tone = "warn",
                                    )
                                }
                            }
                            if (!pasteVerificationCode.isNullOrBlank()) {
                                VerificationCodeBox(code = pasteVerificationCode!!)
                                Row(
                                    verticalAlignment = Alignment.Top,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    DotMatrix(
                                        size = 15.dp,
                                        color = colors.ink3,
                                        animated = true,
                                        modifier = Modifier.padding(top = 2.dp),
                                    )
                                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = YuyuStrings.t("Confirm on your computer"),
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = YuyuStrings.t("Check that your computer shows this same 6-digit code before approving."),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                }
                            } else if (!pasteStatus.isNullOrBlank()) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    DotMatrix(size = 15.dp, color = colors.ink3, animated = true)
                                    Text(text = pasteStatus!!, style = YuyuType.facts, color = colors.ink2)
                                }
                            }
                            if (!LocalAppLocked.current && !pasteError.isNullOrBlank()) {
                                val pasteFix = pairingFix(pasteFailure)
                                HostBanner(
                                    text = pasteError!!,
                                    tone = "danger",
                                    actionLabel = if (pasteFix == PairingFix.ManageDevices) pasteFix.label() else null,
                                    onAction = if (pasteFix == PairingFix.ManageDevices) {
                                        {
                                            openExternalUrl(context, app.account.page("/account/devices/"), inAppTab = true)
                                        }
                                    } else {
                                        null
                                    },
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                if (pasteBusy) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Cancel"),
                                        style = YuyuButtonStyle.Subtle,
                                        modifier = Modifier.fillMaxWidth(),
                                        onClick = {
                                            cancelPaste()
                                        },
                                    )
                                } else {
                                    YuyuButton(
                                        text = YuyuStrings.t("Paste"),
                                        icon = YuyuIcon.Copy,
                                        style = YuyuButtonStyle.Subtle,
                                        onClick = {
                                            val clip = clipboard.getText()?.text?.trim().orEmpty()
                                            if (clip.isNotEmpty()) {
                                                pasteText = clip
                                                pasteError = null
                                                pasteFailure = null
                                            }
                                        },
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Pair computer"),
                                        icon = YuyuIcon.Check,
                                        enabled = parsedPreview != null || shortCodePreview != null,
                                        modifier = Modifier.weight(1f),
                                        onClick = {
                                            pasteBusy = true
                                            pasteError = null
                                            pasteFailure = null
                                            pasteVerificationCode = null
                                            pasteStatus = YuyuStrings.t("Connecting…")
                                            pasteJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
                                                var rollback: PairingRollbackOutcome? = null
                                                val res = app.pairWithCode(
                                                    pasteText,
                                                    onConfirming = { code ->
                                                        pasteVerificationCode = code
                                                        pasteStatus = YuyuStrings.t("Confirm on your computer")
                                                    },
                                                    onRollback = { rollback = it },
                                                )
                                                if (!isActive) return@launch
                                                pasteBusy = false
                                                pasteJob = null
                                                pasteStatus = null
                                                pasteVerificationCode = null
                                                res.onSuccess { paired ->
                                                    pairedSuccessHost = paired
                                                }.onFailure { err ->
                                                    if (err is CancellationException) return@onFailure
                                                    pasteFailure = err
                                                    pasteError = describePairingError(err, rollback)
                                                }
                                            }
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // SSH / 自建中继使用指引卡片
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Over SSH / Self-hosted relay"))
                Spacer(Modifier.height(6.dp))
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(34.dp)
                                    .clip(RoundedCornerShape(9.dp))
                                    .background(colors.subtle),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Terminal, size = 18.dp, tint = colors.ink2)
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = YuyuStrings.t("Pair a server over SSH or self-hosted relay"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.t("Works without a Kettu account over LAN, Tailscale, or your own kettu-relay."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }

                        fun copyCommand(command: String) {
                            clipboard.setText(AnnotatedString(command))
                            app.showToast(YuyuStrings.t("Copied"))
                        }

                        GuideCommandRow(
                            step = "1",
                            title = YuyuStrings.t("On the desktop app"),
                            detail = YuyuStrings.t("Open Settings › Remote access › Add device to show the QR code."),
                            command = null,
                            onCopy = ::copyCommand,
                        )
                        GuideCommandRow(
                            step = "2",
                            title = YuyuStrings.t("On a Linux / SSH server"),
                            detail = YuyuStrings.t("Run the pair command in your SSH terminal and scan or paste the link."),
                            command = "${YuyuBrand.CLI} pair",
                            onCopy = ::copyCommand,
                        )
                        GuideCommandRow(
                            step = "3",
                            title = YuyuStrings.t("Self-hosted relay (kettu-relay)"),
                            detail = YuyuStrings.t("Configure your own relay on the computer, then scan the code — no Kettu account required."),
                            command = "${YuyuBrand.CLI} relay use '<link>'",
                            onCopy = ::copyCommand,
                        )

                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = YuyuStrings.t("Need Kettu on another computer?"),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuButton(
                                text = YuyuBrand.sitePage("/download", YuyuStrings.isChinese()),
                                icon = YuyuIcon.External,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { confirmUrl = "https://" + YuyuBrand.sitePage("/download", YuyuStrings.isChinese()) },
                            )
                        }
                    }
                }
            }
        }
    }

    // Same-account / own-relay 6-digit verification code pairing sheet.
    activeAccountPair?.let { targetHost ->
        val consent = rememberDiscoveryConsent(app, listOf(targetHost)) { activeAccountPair = null } ?: return@let
        ModalBottomSheet(
            onDismissRequest = {
                app.externalPairing.close(consent)
                activeAccountPair = null
                scope.launch {
                    if (isSignedIn) loadAccountComputers()
                    if (ui.ownRelayDiscoveries.isNotEmpty()) loadOwnRelayHosts()
                }
            },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            AccountPairingModalContent(
                consent = consent,
                app = app,
                target = targetHost,
                accountId = if (targetHost.ownRelay != null) null else currentAccountId,
                onPaired = { known ->
                    activeAccountPair = null
                    pairedSuccessHost = known
                    scope.launch {
                        if (isSignedIn) loadAccountComputers()
                        if (ui.ownRelayDiscoveries.isNotEmpty()) loadOwnRelayHosts()
                    }
                },
                onFailed = { failure ->
                    activeAccountPair = null
                    if (failure != null) {
                        val message = describeAccountPairFailure(targetHost.name, failure, targetHost.ownRelay)
                        if (targetHost.ownRelay != null) {
                            ownRelayPairError = message
                        } else {
                            accountPairError = message
                        }
                    }
                    scope.launch {
                        if (isSignedIn) loadAccountComputers()
                        if (ui.ownRelayDiscoveries.isNotEmpty()) loadOwnRelayHosts()
                    }
                },
            )
        }
    }

    activeGroupPair?.let { targets ->
        val consent = rememberDiscoveryConsent(app, targets) { activeGroupPair = null } ?: return@let
        ModalBottomSheet(
            onDismissRequest = {
                app.externalPairing.close(consent)
                activeGroupPair = null
                scope.launch {
                    if (isSignedIn) loadAccountComputers()
                    if (ui.ownRelayDiscoveries.isNotEmpty()) loadOwnRelayHosts()
                }
            },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            GroupAccountPairingModalContent(
                consent = consent,
                app = app,
                targets = targets,
                accountId = if (targets.any { it.ownRelay != null }) null else currentAccountId,
                onDismiss = {
                    activeGroupPair = null
                    scope.launch {
                        if (isSignedIn) loadAccountComputers()
                        if (ui.ownRelayDiscoveries.isNotEmpty()) loadOwnRelayHosts()
                    }
                },
            )
        }
    }

    if (showOwnRelaySetupSheet) {
        val editing = editingOwnRelaySummary
        OwnRelayDiscoverySetupSheet(
            summary = editing,
            initialLink = ownRelaySetupPrefill,
            guideUrl = app.account.page("/docs/relay/"),
            onSave = { link -> app.addOwnRelayDiscovery(link) },
            onClear = {
                if (editing != null) {
                    app.removeOwnRelayDiscovery(editing.id)
                } else {
                    app.clearOwnRelayDiscovery()
                }
                ownRelayResult = null
                ownRelayPairError = null
            },
            onSaved = {
                showOwnRelaySetupSheet = false
                editingOwnRelaySummary = null
                ownRelaySetupPrefill = null
                ownRelayPairError = null
                scope.launch { loadOwnRelayHosts() }
            },
            onDismiss = {
                showOwnRelaySetupSheet = false
                editingOwnRelaySummary = null
                ownRelaySetupPrefill = null
            },
        )
    }

    pairedSuccessHost?.let { paired ->
        PairedHostSuccessSheet(
            host = paired,
            hostModel = app.hostById(paired.id),
            regionSnapshot = regionSnapshot,
            relayMain = app.regions.main,
            onDone = {
                pairedSuccessHost = null
                onNavigate(AppRoute.Host(paired.id))
            },
            onDismiss = { pairedSuccessHost = null },
        )
    }

    confirmUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                confirmUrl = null
                openExternalUrl(context, url)
            },
            onDismiss = { confirmUrl = null },
        )
    }
}

/** One of the account's computers: its mark, name and state, with Pair while the relay lists it. */
@Composable
private fun AccountComputerRow(
    computer: AccountComputer,
    onPair: (AccountHost) -> Unit,
) {
    val colors = Palette.colors
    val state = computer.state
    val away = state == AccountComputer.State.RemoteOff || state is AccountComputer.State.Offline
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = if (state == AccountComputer.State.RemoteOff) Alignment.Top else Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle)
                .alpha(if (away) 0.6f else 1f),
            contentAlignment = Alignment.Center,
        ) {
            HostSystemIcon(system = computer.platform ?: computer.client?.os, size = 19.dp, tint = colors.ink)
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = computer.name,
                style = YuyuType.rowTitle,
                color = if (away) colors.ink2 else colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                if (state is AccountComputer.State.Added) {
                    YuyuIconView(icon = YuyuIcon.Check, size = 13.dp, tint = colors.success)
                }
                Text(
                    text = when (state) {
                        is AccountComputer.State.Connect ->
                            "${platformDisplayName(computer.platform)} · ${YuyuStrings.t("Online")}"
                        is AccountComputer.State.Added -> YuyuStrings.t("Added")
                        AccountComputer.State.RemoteOff -> YuyuStrings.t("Remote access is off")
                        is AccountComputer.State.Offline -> offlineStatus(state)
                    },
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (state == AccountComputer.State.RemoteOff) {
                Spacer(Modifier.height(2.dp))
                Text(
                    text = remoteOffNote(),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
        }
        val host = computer.host
        if (host != null) {
            YuyuButton(
                text = YuyuStrings.t("Connect"),
                compact = true,
                onClick = { onPair(host) },
            )
        }
    }
}

@Composable
private fun GuideCommandRow(
    step: String,
    title: String,
    detail: String,
    command: String?,
    onCopy: (String) -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            modifier = Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = step,
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink2,
            )
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(text = title, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium), color = colors.ink)
            Text(text = detail, style = YuyuType.facts, color = colors.ink3)
            if (command != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.codeBlock)
                        .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
                        .clickable { onCopy(command) }
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = command,
                        style = YuyuType.code,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    YuyuIconView(icon = YuyuIcon.Copy, size = 14.dp, tint = colors.ink3)
                }
            }
        }
    }
}

private fun isLinuxServerPlatform(platform: String): Boolean =
    platform.lowercase(Locale.ROOT).contains("linux")

/** Same-account passwordless pairing modal with a 6-digit MITM verification code. */
/** Do not compose a connecting sheet until the exact targets have been accepted. */
@Composable
internal fun rememberDiscoveryConsent(
    app: AppModel,
    targets: List<AccountHost>,
    onCancel: () -> Unit,
): ExternalPairing.Discovery? {
    val pairing = app.externalPairing
    val request = remember(targets) { pairing.discoveryRequest(targets) }
    val decision by request.accepted.collectAsState()
    DisposableEffect(request) {
        pairing.discover(request)
        onDispose { pairing.close(request) }
    }
    LaunchedEffect(request, decision) {
        if (decision == false) onCancel()
    }
    return request.takeIf { decision == true && pairing.isCurrent(request) }
}

@Composable
internal fun AccountPairingModalContent(
    consent: ExternalPairing.Discovery,
    app: AppModel,
    target: AccountHost,
    accountId: String?,
    onPaired: (KnownHost) -> Unit,
    onFailed: (AccountPairingFailure?) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val ui by app.state.collectAsState()
    var step by remember { mutableStateOf<AccountPairing.Step>(AccountPairing.Step.Connecting) }
    var session by remember { mutableStateOf<AccountPairing?>(null) }

    val ownRelay = target.ownRelay

    LaunchedEffect(consent) {
        if (!app.externalPairing.isCurrent(consent)) return@LaunchedEffect
        val deviceName = ui.chosenDeviceName ?: (Build.MODEL ?: "Android")
        val pairing = if (ownRelay != null) {
            val access = app.buildRelayAccess()
            AccountPairing.viaOwnRelay(
                host = target,
                device = PairingDevice(name = deviceName, model = Build.MODEL ?: "Android"),
                client = app.clientInfo,
                deviceKey = { app.deviceKeyStore.key() },
                allowsOwnRelay = access.allowsOwnRelay,
                companyRelay = access.companyOwner() != null,
                open = access.open,
            )
        } else {
            AccountPairing.viaRelay(
                host = target,
                device = PairingDevice(name = deviceName, model = Build.MODEL ?: "Android"),
                client = app.clientInfo,
                deviceKey = { app.deviceKeyStore.key() },
                accountId = accountId,
                relayAccess = app.buildRelayAccess(),
            )
        }
        session = pairing
        consent.track(pairing)
        pairing.steps().collect { next ->
            if (!app.externalPairing.isCurrent(consent)) return@collect
            step = next
            when (next) {
                is AccountPairing.Step.Added -> {
                    if (app.saveDiscovered(consent, next.host)) onPaired(next.host)
                    else onFailed(AccountPairingFailure.VOID)
                }
                is AccountPairing.Step.Failed -> onFailed(next.failure)
                else -> Unit
            }
        }
    }

    DisposableEffect(Unit) {
        onDispose { session?.cancel() }
    }

    val compareStep = step as? AccountPairing.Step.Compare
    val digits = compareStep?.code ?: "------"
    val matched = compareStep?.matched == true
    val comparing = compareStep != null && !matched

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 20.dp, vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(52.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            HostSystemIcon(system = target.platform, size = 26.dp, tint = colors.ink2)
        }
        Text(
            text = YuyuStrings.tf("Connect to %@", target.name),
            style = YuyuType.navTitle.copy(fontSize = 19.sp),
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        val viaRelayText = ownRelay?.let { YuyuStrings.tf("through %@", OwnRelay.name(it.url)) }
            ?: YuyuStrings.t("through the Kettu relay")
        Text(
            text = "${platformDisplayName(target.platform)} · $viaRelayText",
            style = YuyuType.facts,
            color = colors.ink3,
        )

        // 6-digit out-of-band verification code formatted as XXX XXX
        VerificationCodeBox(code = digits, muted = !comparing)

        val deviceNoun = if (YuyuStrings.isChinese()) "设备" else "device"
        when {
            matched || step is AccountPairing.Step.Added -> {
                DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
                Text(
                    text = YuyuStrings.tf(
                        "Codes match.\nAdd this %@ on %@ or on another of your devices.",
                        deviceNoun,
                        target.name,
                    ),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = YuyuStrings.tf("This %@ connects as soon as it is added there.", deviceNoun),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                )
                if (isLinuxServerPlatform(target.platform)) {
                    Text(
                        text = YuyuStrings.t(
                            "Headless server? Approve on a paired Kettu desktop or phone, or run kettu requests and kettu requests add in its terminal.",
                        ),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        textAlign = TextAlign.Center,
                    )
                }
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        app.externalPairing.close(consent)
                        onFailed(null)
                    },
                )
            }
            comparing -> {
                Text(
                    text = YuyuStrings.tf(
                        "Check that %@, or another of your devices, shows the same code.",
                        target.name,
                    ),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = YuyuStrings.t("If it differs, cancel: another computer may be answering."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                )
                if (isLinuxServerPlatform(target.platform)) {
                    Text(
                        text = YuyuStrings.t(
                            "Headless server? Approve on a paired Kettu desktop or phone, or run kettu requests and kettu requests add in its terminal.",
                        ),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        textAlign = TextAlign.Center,
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    YuyuButton(
                        text = YuyuStrings.t("Cancel"),
                        style = YuyuButtonStyle.Subtle,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            app.externalPairing.close(consent)
                            onFailed(null)
                        },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Codes match"),
                        icon = YuyuIcon.Check,
                        modifier = Modifier.weight(1.4f),
                        onClick = { scope.launch { if (app.externalPairing.isCurrent(consent)) session?.match(true) } },
                    )
                }
            }
            else -> {
                DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
                Text(
                    text = YuyuStrings.tf("A code shows here and on %@ in a moment.", target.name),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                )
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        app.externalPairing.close(consent)
                        onFailed(null)
                    },
                )
            }
        }
        Spacer(Modifier.height(8.dp))
    }
}

/** Displays a 6-digit pairing verification code formatted as `XXX XXX`, matching discovery confirmation styling. */
@Composable
internal fun VerificationCodeBox(
    code: String,
    muted: Boolean = false,
    modifier: Modifier = Modifier,
    background: Color = Palette.colors.subtle,
) {
    val spoken = if (code.length == 6 && code.all(Char::isDigit)) {
        YuyuStrings.tf("Verification code: %@", code.toCharArray().joinToString(" "))
    } else {
        YuyuStrings.t("Verification code")
    }
    CodeGroupsBox(listOf(code.take(3), code.takeLast(3)), spoken, muted, modifier, background)
}

/** Two groups of a code in large type, one under the other where they do not fit side by side. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CodeGroupsBox(
    groups: List<String>,
    spoken: String,
    muted: Boolean = false,
    modifier: Modifier = Modifier,
    background: Color = Palette.colors.subtle,
    fontSize: TextUnit = 38.sp,
) {
    val colors = Palette.colors
    FlowRow(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(background)
            .semantics(mergeDescendants = true) { contentDescription = spoken }
            .padding(vertical = 20.dp, horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(18.dp, Alignment.CenterHorizontally),
    ) {
        for (group in groups) {
            Text(
                text = group,
                style = YuyuType.mono.copy(
                    fontSize = fontSize,
                    lineHeight = fontSize * 1.16f,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 2.sp,
                ),
                color = if (muted) colors.faint else colors.ink,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

/** What to do on a computer of the account that is on but not listed by the relay. */
internal fun remoteOffNote(): String =
    YuyuStrings.t("Remote access is off on it, or it is hidden from this account's devices. Turn it on in its Settings › Remote access.")

/** "Offline · last seen 2d ago", or "Offline" for a computer never seen. */
internal fun offlineStatus(state: AccountComputer.State.Offline): String =
    state.lastSeenMs?.let { YuyuStrings.tf("Offline · last seen %@", formatRelativeMs(it.toDouble())) }
        ?: YuyuStrings.t("Offline")

internal fun describeAccountPairFailure(
    name: String,
    failure: AccountPairingFailure,
    ownRelay: OwnRelayEndpoint? = null,
): String = when (failure) {
    AccountPairingFailure.REJECTED -> YuyuStrings.tf("%@ declined this device.", name)
    AccountPairingFailure.VOID -> YuyuStrings.tf("The request ended before %@ added this device.", name)
    AccountPairingFailure.STORAGE -> pairingNotStoredWords()
    AccountPairingFailure.COMPANY_RELAY_DENIED -> YuyuStrings.t("Your company hasn't allowed this relay.")
    AccountPairingFailure.SIGNED_OUT -> YuyuStrings.tf("Sign in to your Kettu account to pair with %@.", name)
    AccountPairingFailure.BUSY, AccountPairingFailure.COOLING_DOWN ->
        YuyuStrings.tf("%@ is answering another request. Try again in a moment.", name)
    AccountPairingFailure.UPDATE_CLIENT -> YuyuStrings.tf("Update Kettu on this device to pair with %@.", name)
    AccountPairingFailure.UPDATE_HOST -> YuyuStrings.tf("Update Kettu on %@ to pair with this device.", name)
    AccountPairingFailure.WRONG_ACCOUNT -> YuyuStrings.t("This computer belongs to a different Kettu account.")
    AccountPairingFailure.HOST_OFFLINE, AccountPairingFailure.UNREACHABLE -> if (ownRelay != null) {
        YuyuStrings.tf("Couldn't reach %@ through %@.", name, OwnRelay.name(ownRelay.url))
    } else {
        YuyuStrings.tf("Couldn't reach %@ through the Kettu relay.", name)
    }
}

/** 将自建中继发现链接输入错误映射为双语提示文案。 */
internal fun describeOwnRelayDiscoveryInputError(error: OwnRelayDiscoveryInputError): String = when (error) {
    OwnRelayDiscoveryInputError.INVALID_LINK -> YuyuStrings.t(
        "Not a valid self-hosted relay link. Paste the full link printed by kettu-relay (including #key=...).",
    )
    OwnRelayDiscoveryInputError.MISSING_KEY -> YuyuStrings.t(
        "This relay link is missing #key=.... Copy the full link printed by kettu-relay.",
    )
    OwnRelayDiscoveryInputError.KETTU_DOMAIN -> YuyuStrings.t(
        "That address belongs to Kettu's official relay. Enter your own kettu-relay address instead.",
    )
    OwnRelayDiscoveryInputError.INSECURE_HTTP -> YuyuStrings.t(
        "Self-hosted relay discovery requires https:// (plain http:// is only allowed for localhost).",
    )
    OwnRelayDiscoveryInputError.INVALID_PIN -> YuyuStrings.t(
        "Certificate pin is only valid with an https:// relay address.",
    )
    OwnRelayDiscoveryInputError.LIMIT_REACHED -> YuyuStrings.t(
        "You can save up to 8 self-hosted discovery relays. Remove one before adding another.",
    )
    OwnRelayDiscoveryInputError.STORAGE_FAILED -> YuyuStrings.t(
        "Couldn't save the relay link securely on this device.",
    )
}

/** 将自建中继发现请求错误状态映射为双语提示文案，正常返回列表时为 null。 */
internal fun describeOwnRelayHostsProblem(result: OwnRelayHosts?): String? = when (result) {
    OwnRelayHosts.KeyRefused -> YuyuStrings.t(
        "Relay access key was rejected or reset. Update your relay link.",
    )
    OwnRelayHosts.Unsupported -> YuyuStrings.t(
        "This kettu-relay version doesn't support computer discovery. Update kettu-relay and try again.",
    )
    OwnRelayHosts.CompanyRelayDenied -> YuyuStrings.t("Your company hasn't allowed this relay.")
    OwnRelayHosts.Unreachable -> YuyuStrings.t(
        "Couldn't reach your own relay. Check the address, certificate pin, and network.",
    )
    is OwnRelayHosts.Listed, null -> null
}

/** 格式化已保存自建中继发现配置的脱敏副标题（仅含密钥尾号与证书 Pin 状态）。 */
internal fun formatOwnRelayDiscoverySummary(summary: OwnRelayDiscoverySummary): String {
    val maskedKey = "••••${summary.keyEnd}"
    return if (summary.pinned) {
        "$maskedKey · ${YuyuStrings.t("Certificate pinned")}"
    } else {
        maskedKey
    }
}

/** Describes the pairing code's route summary (LAN, cloud relay, own relay, or multi-relay combination). */
internal fun describePairingCodeRoute(code: PairingCode, main: String = Relay.MAIN): String {
    val hostRelay = code.relay
    if (hostRelay == null) {
        return YuyuStrings.t("LAN")
    }
    val ownList = hostRelay.ownEndpoints(main)
    val hasCloud = hostRelay.hasCloudRelays(main)
    if (ownList.isNotEmpty()) {
        val primaryName = OwnRelay.name(ownList.first().url)
        val ownSummary = if (ownList.size == 1) {
            primaryName
        } else {
            "$primaryName +${ownList.size - 1}"
        }
        if (!hasCloud) {
            return if (code.addresses.isEmpty()) {
                YuyuStrings.tf("Its own relay, %@", ownSummary)
            } else {
                YuyuStrings.tf("This network or %@", ownSummary)
            }
        }
        return if (code.addresses.isEmpty()) {
            YuyuStrings.tf("Kettu relay and %@", ownSummary)
        } else {
            "${YuyuStrings.t("This network")} · ${YuyuStrings.tf("Kettu relay and %@", ownSummary)}"
        }
    }
    return if (code.addresses.isEmpty()) {
        YuyuStrings.t("Kettu relay")
    } else {
        YuyuStrings.t("This network or Kettu relay")
    }
}

/** 用户将 kettu-relay 打印的中继分享链接（含 `#key=`）粘贴到配对框时的引导文案。 */
internal fun ownRelayLinkInPairingHint(): String = YuyuStrings.t(
    "This is a self-hosted relay link, not a pairing code. You can save it for self-hosted relay discovery on this device, or configure it on your computer under Remote access › Your own relay.",
)

internal fun describePairingError(error: Throwable?, rollback: PairingRollbackOutcome?): String {
    val reason = describePairingError(error)
    if (rollback != PairingRollbackOutcome.UNCONFIRMED) return reason
    val checkDevices = YuyuStrings.t("We couldn’t confirm whether this device still has access. Check the paired devices on your computer.")
    return "$reason $checkDevices"
}

internal fun describeHandoff(problem: Problem): String {
    fun localized(en: String, zh: String) = if (YuyuStrings.isChinese()) zh else en
    return when (problem) {
        Problem.CONFLICT -> localized("Device conflict. Check your account devices before trying again.", "设备冲突。请先核对账号下的设备，再重试。")
        Problem.REVOKED -> localized("This request was revoked. Confirm the computer again to issue a new request.", "申请已撤销。请再次核对电脑，再发起新申请。")
        Problem.EXPIRED -> localized("This request expired. Confirm the computer again to issue a new request.", "申请已过期。请再次核对电脑，再发起新申请。")
        Problem.SERVICE_OUTDATED -> localized("The account service needs an update before pairing.", "账号服务需要更新才能配对。")
        Problem.LOGIN_REQUIRED -> localized("Sign in again, then confirm the computer.", "请重新登录，再核对电脑。")
        Problem.DELIVERY_UNKNOWN -> localized("Delivery is uncertain. Check your account devices.", "无法确认凭证是否交付。请核对账号下的设备。")
        Problem.ATTACH_UNKNOWN -> localized("Check the signed-in account on the computer before retrying.", "未确认电脑登录结果。请核对电脑上的账号后再试。")
        Problem.UNSUPPORTED -> localized("Update the computer app to support account sign-in.", "请更新电脑端应用以支持账号登录。")
    }
}

internal fun describePairingError(error: Throwable?): String = when (error) {
    is PairingException.Handoff -> describeHandoff(error.problem)
    is PairingException.CodeNotValid -> YuyuStrings.t("This pairing code expired or was replaced. Show a new code on the computer.")
    is PairingException.Unreachable -> YuyuStrings.t("Couldn't reach the computer. Check that both devices are on the same network or relay is on.")
    is PairingException.SignedOut -> YuyuStrings.t("Sign in to your Kettu account to pair over the Kettu relay.")
    is PairingException.Storage -> pairingNotStoredWords()
    is PairingException.WrongAccount -> YuyuStrings.t("This computer belongs to a different Kettu account.")
    is PairingException.DeviceLimit ->
        YuyuServiceText.deviceLimit(YuyuStrings.isChinese(), error.devices, error.maxDevices)
    is PairingException.Dropped -> YuyuStrings.t("Connection dropped while waiting for confirmation.")
    is PairingException.Closing -> YuyuStrings.tf("Computer declined pairing (%@).", localizedClosingReason(error.reason))
    is PairingException.NotAllowed -> YuyuInstanceStrings.t("Connecting to computers is paused. Open Servers to see why.")
    is PairingException.CompanyRelayDenied -> YuyuStrings.t("Your company hasn't allowed this relay.")
    is IllegalArgumentException -> YuyuStrings.t("Not a valid Kettu pairing code")
    else -> YuyuStrings.t("Pairing failed")
}

/** 将主机关闭配对通道的原因枚举映射为双语文案。 */
private fun localizedClosingReason(reason: ClosingReason): String = when (reason) {
    ClosingReason.UPDATE_CLIENT -> YuyuStrings.t("Update Kettu on this device to connect")
    ClosingReason.UPDATE_HOST -> YuyuStrings.t("Update Kettu on this computer to connect")
    ClosingReason.INVALID -> YuyuStrings.t("invalid request")
    ClosingReason.REMOVED -> YuyuStrings.t("device removed")
    ClosingReason.REJECTED -> YuyuStrings.t("rejected")
    ClosingReason.REMOTE_OFF -> YuyuStrings.t("remote access is off")
    ClosingReason.STOPPING -> YuyuStrings.t("host is stopping")
    ClosingReason.UNAVAILABLE -> YuyuStrings.t("host unavailable")
    ClosingReason.OTHER_ACCOUNT -> YuyuStrings.t("Signed in to another Kettu account")
}

// ============================================================================
// 3. PairingScreen：CameraX + ZXing 离线二维码扫描器 + 粘贴配对链接双模式
// ============================================================================

/**
 * Pure decision gate for [PairingScreen] auto-start: external links wait for
 * explicit confirmation, whereas in-app QR scans and manual paste start immediately once unlocked.
 */
internal fun shouldAutoStartPairingLink(
    initialLink: String?,
    locked: Boolean,
    confirmExternalLink: Boolean,
    confirmed: Boolean,
): Boolean = !initialLink.isNullOrBlank() && !locked && (!confirmExternalLink || confirmed)

private enum class PairingTabMode { Scan, Paste }

@Composable
fun PairingScreen(
    app: AppModel,
    activity: Activity,
    submittedCode: String? = null,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onPaired: ((KnownHost) -> Unit)? = null,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val regionSnapshot by app.regionSnapshot.collectAsState()
    val locked = LocalAppLocked.current
    val colors = Palette.colors
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val clipboard = LocalClipboardManager.current

    var mode by remember(submittedCode) {
        mutableStateOf(if (submittedCode.isNullOrBlank()) PairingTabMode.Scan else PairingTabMode.Paste)
    }
    var rawCode by remember(submittedCode) { mutableStateOf(submittedCode.orEmpty()) }
    var deviceName by remember(ui.chosenDeviceName) {
        mutableStateOf(ui.chosenDeviceName ?: (Build.MODEL ?: "Android"))
    }
    var pairing by remember { mutableStateOf(false) }
    var pairingJob by remember { mutableStateOf<Job?>(null) }
    var statusText by remember { mutableStateOf<String?>(null) }
    var verificationCode by remember { mutableStateOf<String?>(null) }
    var errorText by remember { mutableStateOf<String?>(null) }
    var pairedSuccessHost by remember { mutableStateOf<KnownHost?>(null) }
    // Why the last try failed, for the step that fixes it: signing in, or in with another account.
    var failure by remember { mutableStateOf<Throwable?>(null) }
    var loginJob by remember { mutableStateOf<Job?>(null) }
    var torchOn by remember { mutableStateOf(false) }
    var scanPaused by remember { mutableStateOf(false) }

    var hasCameraPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED,
        )
    }
    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        hasCameraPermission = granted
    }

    // 从系统设置页返回前台时自动重新检测相机权限，避免授权后仍停留在权限引导页
    DisposableEffect(lifecycleOwner, context) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                hasCameraPermission =
                    ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // 进入扫码模式时自动申请相机权限
    LaunchedEffect(mode) {
        if (mode == PairingTabMode.Scan && !hasCameraPermission) {
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    fun showFailure(error: Throwable?, text: String) {
        failure = error
        errorText = text
        scanPaused = true
    }

    fun editInput(value: String) {
        loginJob?.cancel()
        loginJob = null
        rawCode = value
        errorText = null
        failure = null
    }

    fun startPairing(codeToPair: String) {
        if (pairing) return
        val trimmed = codeToPair.trim()
        val parsed = PairingCode.parseLink(trimmed) ?: PairingCode.parseFragment(trimmed)
        val shortCode = if (parsed == null) ShortPairingCode.normalize(trimmed) else null
        if (parsed == null && shortCode == null) {
            showFailure(
                null,
                if (OwnRelay.parse(trimmed)?.key != null) {
                    ownRelayLinkInPairingHint()
                } else {
                    YuyuStrings.t("Not a valid Kettu pairing code")
                },
            )
            return
        }
        val cleanName = deviceName.trim().takeIf { it.isNotEmpty() }
        pairing = true
        scanPaused = true
        errorText = null
        failure = null
        verificationCode = null
        statusText = YuyuStrings.t("Connecting…")
        pairingJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var rollback: PairingRollbackOutcome? = null
            val res = app.pairWithCode(
                trimmed,
                deviceName = cleanName,
                onConfirming = { code ->
                    verificationCode = code
                    statusText = YuyuStrings.t("Confirm on your computer")
                },
                onRollback = { rollback = it },
            )
            if (!isActive) return@launch
            pairing = false
            pairingJob = null
            statusText = null
            verificationCode = null
            res.onSuccess { paired ->
                if (onPaired != null) {
                    app.showToast(YuyuStrings.tf("%@ is added", paired.name))
                    onPaired(paired)
                } else {
                    pairedSuccessHost = paired
                }
            }.onFailure { err ->
                if (err !is CancellationException) showFailure(err, describePairingError(err, rollback))
            }
        }
    }

    /** Stops a pairing under way, which frees its code on the computer for another try. */
    fun cancelPairing() {
        pairingJob?.cancel()
        pairingJob = null
        pairing = false
        statusText = null
        verificationCode = null
        errorText = null
        failure = null
        scanPaused = true
    }

    DisposableEffect(app, submittedCode) {
        onDispose {
            pairingJob?.cancel()
            loginJob?.cancel()
        }
    }

    // Login never submits input. A new submission always starts from the visible field.
    fun signIn(switching: Boolean) {
        if (failure == null || loginJob?.isActive == true) return
        loginJob = scope.launch {
            if (switching) app.account.signOut()
            val result = app.signInWithBrowser(activity)
            if (!isActive) return@launch
            when (result) {
                is AccountStatus.SignedIn -> {
                    failure = null
                    errorText = null
                }
                is AccountStatus.SignedOut -> result.failure?.let {
                    val state = app.state.value
                    showFailure(failure, signInFailureText(it, state.activeInstance, state.instancePolicy))
                }
                AccountStatus.SigningIn -> Unit
            }
        }
    }

    // Only the onboarding form can submit a manually entered code here.
    var startedSubmission by remember(submittedCode) { mutableStateOf(false) }
    LaunchedEffect(submittedCode, locked) {
        if (startedSubmission || submittedCode == null) return@LaunchedEffect
        if (!shouldAutoStartPairingLink(submittedCode, locked, confirmExternalLink = false, confirmed = false)) {
            return@LaunchedEffect
        }
        startedSubmission = true
        startPairing(submittedCode)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Pair a computer"),
            onBack = { cancelPairing(); onBack() },
        )

        // 双模式分段切换：Scan QR / Paste link
        YuyuSegmentedControl(
            options = listOf(
                PairingTabMode.Scan to YuyuStrings.t("Scan QR"),
                PairingTabMode.Paste to YuyuStrings.t("Paste link"),
            ),
            selected = mode,
            onSelect = {
                if (pairing) cancelPairing()
                editInput(rawCode)
                mode = it
                scanPaused = false
            },
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
        )

        if (mode == PairingTabMode.Scan) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(Color.Black),
            ) {
                if (hasCameraPermission) {
                    CameraQrScannerPreview(
                        torchOn = torchOn,
                        paused = scanPaused || pairing,
                        onCodeDetected = { raw ->
                            if (!scanPaused && !pairing) {
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                vibrateConfirm(context)
                                if (app.openApprovalCode(raw)) {
                                    scanPaused = true
                                    onBack()
                                } else {
                                    startPairing(raw)
                                }
                            }
                        },
                        accepts = { isPairingCode(it) || app.isApprovalCode(it) },
                        onCameraError = { msg ->
                            if (errorText.isNullOrBlank()) {
                                errorText = msg
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                    )

                    // 扫描框与上下激光动画遮罩
                    ScannerReticleOverlay(
                        active = !pairing && !scanPaused,
                        modifier = Modifier.fillMaxSize(),
                    )

                    // 顶部提示语
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .padding(top = 18.dp, start = 20.dp, end = 20.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(Color.Black.copy(alpha = 0.56f))
                            .padding(horizontal = 14.dp, vertical = 7.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Point at the QR code on your computer"),
                            style = YuyuType.facts,
                            color = Color.White,
                        )
                    }

                    // 底部手电筒开关与进度遮罩
                    Row(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .padding(16.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(
                                    if (torchOn) colors.control else Color.Black.copy(alpha = 0.6f),
                                )
                                .clickable { torchOn = !torchOn }
                                .padding(horizontal = 14.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Bolt, size = 16.dp, tint = if (torchOn) colors.onFill else Color.White)
                            Text(
                                text = if (torchOn) YuyuStrings.t("Flashlight on") else YuyuStrings.t("Flashlight"),
                                style = YuyuType.buttonSmall,
                                color = if (torchOn) colors.onFill else Color.White,
                            )
                        }

                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(Color.Black.copy(alpha = 0.6f))
                                .clickable { mode = PairingTabMode.Paste }
                                .padding(horizontal = 14.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Link, size = 16.dp, tint = Color.White)
                            Text(
                                text = YuyuStrings.t("Paste link"),
                                style = YuyuType.buttonSmall,
                                color = Color.White,
                            )
                        }
                    }
                } else {
                    // 未获得相机权限引导界面
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(colors.card)
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(56.dp)
                                .clip(RoundedCornerShape(16.dp))
                                .background(colors.subtle),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Camera, size = 28.dp, tint = colors.ink2)
                        }
                        Spacer(Modifier.height(14.dp))
                        Text(
                            text = YuyuStrings.t("Camera access is needed to scan"),
                            style = YuyuType.navTitle,
                            color = colors.ink,
                            textAlign = TextAlign.Center,
                        )
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = YuyuStrings.t("Scanning runs completely offline on this device. You can also switch to Paste link."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            textAlign = TextAlign.Center,
                        )
                        Spacer(Modifier.height(18.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Grant camera"),
                                icon = YuyuIcon.Camera,
                                onClick = { permissionLauncher.launch(Manifest.permission.CAMERA) },
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Settings"),
                                style = YuyuButtonStyle.Subtle,
                                onClick = {
                                    val intent = Intent(
                                        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                        Uri.fromParts("package", context.packageName, null),
                                    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    context.startActivity(intent)
                                },
                            )
                        }
                    }
                }

                // Post-scan handshake and host confirmation overlay
                if (pairing) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(Color.Black.copy(alpha = 0.72f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuCard(modifier = Modifier.padding(24.dp)) {
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                val code = verificationCode
                                if (code != null) {
                                    VerificationCodeBox(code = code)
                                }
                                DotMatrix(
                                    size = 24.dp,
                                    color = colors.ink3,
                                    animated = true,
                                )
                                Text(
                                    text = statusText ?: YuyuStrings.t("Pairing…"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    textAlign = TextAlign.Center,
                                )
                                Text(
                                    text = if (code != null) {
                                        YuyuStrings.t("Check that your computer shows this same 6-digit code before approving.")
                                    } else {
                                        YuyuStrings.t("Approve this device on your computer when prompted.")
                                    },
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    textAlign = TextAlign.Center,
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Cancel"),
                                    style = YuyuButtonStyle.Subtle,
                                    onClick = { cancelPairing() },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        }
                    }
                }
            }

            if (scanPaused && !pairing && !locked && errorText.isNullOrBlank()) {
                YuyuButton(
                    text = YuyuStrings.t("Scan QR"),
                    onClick = { scanPaused = false },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                )
            }
            if (!locked && !errorText.isNullOrBlank()) {
                val fix = pairingFix(failure)
                HostBanner(
                    text = errorText!!,
                    tone = "danger",
                    actionLabel = fix?.label() ?: YuyuStrings.t("Retry"),
                    onAction = when (fix) {
                        PairingFix.ManageDevices -> {
                            {
                                openExternalUrl(activity, app.account.page("/account/devices/"), inAppTab = true)
                            }
                        }
                        PairingFix.SignIn, PairingFix.SwitchAccount -> {
                            { if (accountStatus !is AccountStatus.SigningIn) signIn(fix == PairingFix.SwitchAccount) }
                        }
                        null -> {
                            {
                                errorText = null
                                failure = null
                                scanPaused = false
                            }
                        }
                    },
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                )
            } else {
                Spacer(Modifier.height(12.dp))
            }
        } else {
            // Paste link 模式：粘贴完整链接或裸配对片段 + 自定义本机名称
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.t("Pairing link or code"),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = YuyuStrings.t("Open Settings › Remote access › Add device on your computer, or run kettu pair on a server."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        Spacer(Modifier.height(12.dp))
                        HostTextField(
                            value = rawCode,
                            onValueChange = ::editInput,
                            placeholder = "K7M9-P4X2 / ${PairingCode.PAGE}#...",
                            mono = true,
                            singleLine = false,
                            minLines = 3,
                            maxLines = 5,
                            enabled = !pairing,
                        )
                        Spacer(Modifier.height(8.dp))
                        val parsed = remember(rawCode) {
                            val t = rawCode.trim()
                            if (t.isEmpty()) null else PairingCode.parseLink(t) ?: PairingCode.parseFragment(t)
                        }
                        val shortCode = remember(rawCode, parsed) {
                            val t = rawCode.trim()
                            if (parsed != null || t.isEmpty()) null else ShortPairingCode.normalize(t)
                        }
                        val isOwnRelayLink = remember(rawCode, parsed, shortCode) {
                            val t = rawCode.trim()
                            parsed == null && shortCode == null && t.isNotEmpty() && OwnRelay.parse(t)?.key != null
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            if (parsed != null) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    modifier = Modifier.weight(1f),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.CheckCircle, size = 15.dp, tint = colors.ok)
                                    Text(
                                        text = describePairingCodeRoute(parsed, app.regions.main),
                                        style = YuyuType.facts,
                                        color = colors.success,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            } else if (shortCode != null) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    modifier = Modifier.weight(1f),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.CheckCircle, size = 15.dp, tint = colors.ok)
                                    Text(
                                        text = YuyuStrings.t("8-character pairing code · Ready to connect"),
                                        style = YuyuType.facts,
                                        color = colors.success,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            } else if (isOwnRelayLink) {
                                SelectionContainer(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (YuyuStrings.isChinese()) "这是自建中继链接，非配对码" else "Relay setup link, not pairing code",
                                        style = YuyuType.facts,
                                        color = colors.warning,
                                    )
                                }
                            } else if (rawCode.isNotBlank()) {
                                SelectionContainer(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = YuyuStrings.t("Unrecognized format"),
                                        style = YuyuType.facts,
                                        color = colors.dangerStrong,
                                    )
                                }
                            } else {
                                Spacer(Modifier.width(1.dp))
                            }
                            Spacer(Modifier.width(8.dp))
                            YuyuButton(
                                text = YuyuStrings.t("Paste from clipboard"),
                                icon = YuyuIcon.Copy,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = !pairing,
                                onClick = {
                                    val clip = clipboard.getText()?.text?.trim().orEmpty()
                                    if (clip.isNotEmpty()) {
                                        editInput(clip)
                                    }
                                },
                            )
                        }
                        if (isOwnRelayLink) {
                            Spacer(Modifier.height(8.dp))
                            HostBanner(
                                text = ownRelayLinkInPairingHint(),
                                tone = "warn",
                                actionLabel = YuyuStrings.t("Use for discovery"),
                                onAction = {
                                    when (val res = app.saveOwnRelayDiscovery(rawCode.trim())) {
                                        is SaveOwnRelayDiscoveryResult.Saved -> {
                                            app.showToast(YuyuStrings.t("Self-hosted relay saved"))
                                            onNavigate(AppRoute.AddComputer)
                                        }
                                        is SaveOwnRelayDiscoveryResult.Failed -> {
                                            errorText = describeOwnRelayDiscoveryInputError(res.error)
                                        }
                                    }
                                },
                            )
                        }
                    }
                }

                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.t("Name for this device"),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = YuyuStrings.t("Shown on the computer when it asks you to confirm."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        Spacer(Modifier.height(10.dp))
                        HostTextField(
                            value = deviceName,
                            onValueChange = { deviceName = it },
                            placeholder = Build.MODEL ?: "Android",
                            enabled = !pairing,
                        )
                    }
                }

                if (!verificationCode.isNullOrBlank() || !statusText.isNullOrBlank()) {
                    item {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                val code = verificationCode
                                if (code != null) {
                                    VerificationCodeBox(code = code)
                                }
                                Row(
                                    verticalAlignment = if (code != null) Alignment.Top else Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    DotMatrix(
                                        size = 16.dp,
                                        color = colors.ink3,
                                        animated = true,
                                        modifier = Modifier.padding(top = if (code != null) 2.dp else 0.dp),
                                    )
                                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = statusText ?: YuyuStrings.t("Pairing…"),
                                            style = if (code != null) YuyuType.rowTitle else YuyuType.facts,
                                            color = colors.ink,
                                        )
                                        if (code != null) {
                                            Text(
                                                text = YuyuStrings.t("Check that your computer shows this same 6-digit code before approving."),
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (!locked && !errorText.isNullOrBlank()) {
                    item {
                        HostBanner(text = errorText!!, tone = "danger")
                    }
                }

                val fix = pairingFix(failure)
                if (fix != null && !pairing) {
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            YuyuButton(
                                text = fix.label(),
                                icon = YuyuIcon.User,
                                enabled = fix == PairingFix.ManageDevices || accountStatus !is AccountStatus.SigningIn,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    if (fix == PairingFix.ManageDevices) {
                                        openExternalUrl(activity, app.account.page("/account/devices/"), inAppTab = true)
                                    } else {
                                        signIn(fix == PairingFix.SwitchAccount)
                                    }
                                },
                            )
                            val email = (accountStatus as? AccountStatus.SignedIn)?.account?.profile?.email
                            if (fix == PairingFix.SwitchAccount) {
                                Text(
                                    text = if (email.isNullOrBlank()) {
                                        YuyuStrings.t("Sign in with that account to use it.")
                                    } else {
                                        YuyuStrings.tf(
                                            "Sign in with that account to use it. This %@ is signed in to %@; switching signs it out first.",
                                            if (YuyuStrings.isChinese()) "设备" else "device",
                                            email,
                                        )
                                    },
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }

                item {
                    YuyuButton(
                        text = if (pairing) YuyuStrings.t("Pairing…") else YuyuStrings.t("Pair computer"),
                        icon = YuyuIcon.Scan,
                        style = if (fix != null && !pairing) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                        enabled = !pairing && rawCode.isNotBlank(),
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { startPairing(rawCode) },
                    )
                    if (pairing) {
                        Spacer(Modifier.height(8.dp))
                        YuyuButton(
                            text = YuyuStrings.t("Cancel"),
                            style = YuyuButtonStyle.Subtle,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = { cancelPairing() },
                        )
                    }
                }
            }
        }
    }

    pairedSuccessHost?.let { paired ->
        PairedHostSuccessSheet(
            host = paired,
            hostModel = app.hostById(paired.id),
            regionSnapshot = regionSnapshot,
            relayMain = app.regions.main,
            onDone = {
                pairedSuccessHost = null
                onNavigate(AppRoute.Host(paired.id))
            },
            onDismiss = {
                pairedSuccessHost = null
                onNavigate(AppRoute.Host(paired.id))
            },
        )
    }
}

/**
 * Post-pairing success confirmation sheet displaying the newly paired computer, privacy-safe
 * route summary, and the D4 strictly pure one-way connection disclosure (no reverse-pair shortcut).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PairedHostSuccessSheet(
    host: KnownHost,
    hostModel: HostModel?,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
    onDone: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val liveHostState = hostModel?.state?.collectAsState()?.value
    val deviceWord = if (YuyuStrings.isChinese()) "设备" else "device"

    val langVersion = LocalLanguageVersion.current
    val routeSummary = remember(host, liveHostState, regionSnapshot, relayMain, langVersion) {
        val parts = mutableListOf<String>()
        (liveHostState?.platform ?: host.platform)?.takeIf { it.isNotBlank() }?.let {
            parts.add(platformDisplayName(it))
        }
        (liveHostState?.effectiveVersion ?: host.version)?.takeIf { it.isNotBlank() }?.let {
            parts.add("${YuyuBrand.shownName(YuyuStrings.isChinese())} $it")
        }
        val isOfficial: (String) -> Boolean = { origin ->
            Relay.isTrusted(origin, relayMain) || regionSnapshot.isKnownOrigin(origin)
        }
        if (liveHostState != null && liveHostState.linkVisual == HostLinkVisual.Online) {
            parts.add(
                RelayDisplay.formatHostDetailCurrentRoute(
                    hostUi = liveHostState,
                    snapshot = regionSnapshot,
                    main = relayMain,
                ),
            )
        } else if (host.relay?.ownEndpoint(relayMain, isOfficial) != null &&
            host.relay?.officialUrls(relayMain, isOfficial).orEmpty().isNotEmpty()
        ) {
            parts.add(YuyuStrings.t("Dual relay"))
        } else if (host.relay?.ownEndpoint(relayMain, isOfficial) != null) {
            parts.add(YuyuStrings.t("Own relay"))
        } else if (host.relay != null) {
            parts.add(YuyuStrings.t("Official relay"))
        } else {
            parts.add(YuyuStrings.t("Direct"))
        }
        parts.joinToString(" · ")
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(54.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.successTint),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.CheckCircle, size = 28.dp, tint = colors.success)
            }

            Text(
                text = YuyuStrings.tf("%@ is added", host.effectiveName),
                style = YuyuType.navTitle.copy(fontSize = 19.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                textAlign = TextAlign.Center,
            )

            YuyuCard(
                modifier = Modifier.fillMaxWidth(),
                backgroundColor = colors.subtle,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(RoundedCornerShape(11.dp))
                            .background(colors.card),
                        contentAlignment = Alignment.Center,
                    ) {
                        HostSystemIcon(system = host.platform, size = 20.dp, tint = colors.ink)
                    }
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = host.effectiveName,
                                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            YuyuTag(
                                text = YuyuStrings.t("Connected"),
                                color = colors.success,
                                background = colors.successTint,
                            )
                        }
                        if (routeSummary.isNotBlank()) {
                            Text(
                                text = routeSummary,
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }

            // D4 strictly pure one-way connection disclosure (never offers a reverse-pair shortcut).
            HostBanner(
                text = YuyuStrings.tf(
                    "%@ This %@ can access %@. %@ does not gain access to this %@.",
                    YuyuStrings.t("One-way connection:"),
                    deviceWord,
                    host.effectiveName,
                    host.effectiveName,
                    deviceWord,
                ),
                icon = YuyuIcon.ShieldCheck,
                tone = "neutral",
            )

            // Name-after-adding flow: let the user name this phone on the newly paired computer.
            val sheetScope = rememberCoroutineScope()
            val initialDeviceLabel = remember(liveHostState?.deviceName) {
                liveHostState?.deviceName?.takeIf { it.isNotBlank() }
                    ?: android.os.Build.MODEL?.trim()?.takeIf { it.isNotEmpty() }
                    ?: "Android"
            }
            var deviceNameDraft by remember(host.id) { mutableStateOf(initialDeviceLabel) }
            var savingName by remember { mutableStateOf(false) }

            YuyuCard(
                modifier = Modifier.fillMaxWidth(),
                backgroundColor = colors.subtle,
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = YuyuStrings.tf("How %@ sees this %@", host.effectiveName, deviceWord),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                    HostTextField(
                        value = deviceNameDraft,
                        onValueChange = { deviceNameDraft = it.take(64) },
                        placeholder = initialDeviceLabel,
                    )
                }
            }

            Spacer(Modifier.height(4.dp))

            YuyuButton(
                text = if (savingName) YuyuStrings.t("Saving…") else YuyuStrings.t("Done"),
                enabled = !savingName,
                onClick = {
                    val trimmed = deviceNameDraft.trim()
                    val deviceId = hostModel?.ownDeviceId
                    if (trimmed.isNotEmpty() && trimmed != initialDeviceLabel && hostModel != null && deviceId != null) {
                        savingName = true
                        sheetScope.launch {
                            runCatching { hostModel.client.renameDevice(deviceId, trimmed) }
                                .onSuccess { hostModel.adoptLocalDeviceNameIfUnset(trimmed) }
                            savingName = false
                            onDone()
                        }
                    } else {
                        onDone()
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(8.dp))
        }
    }
}

private data class GroupPairingMemberState(
    val host: AccountHost,
    val pairing: AccountPairing,
    val step: AccountPairing.Step = AccountPairing.Step.Connecting,
    val transcript: DiscoveryTranscript? = null,
) {
    val code: String?
        get() = (step as? AccountPairing.Step.Compare)?.code
    val matched: Boolean
        get() = (step as? AccountPairing.Step.Compare)?.matched == true || step is AccountPairing.Step.Added
    val ended: Boolean
        get() = step is AccountPairing.Step.Added || step is AccountPairing.Step.Failed
}

/**
 * Multi-computer same-account pairing sheet deriving a single combined 6-digit verification code
 * across all selected hosts while retaining individual per-host fallback confirmation.
 */
@Composable
internal fun GroupAccountPairingModalContent(
    consent: ExternalPairing.Discovery,
    app: AppModel,
    targets: List<AccountHost>,
    accountId: String?,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val ui by app.state.collectAsState()
    val deviceWord = if (YuyuStrings.isChinese()) "设备" else "device"

    val group = remember(targets) { PairGroup.create(targets.map { it.relayId }) }
    var members by remember(targets, group) {
        val deviceName = ui.chosenDeviceName ?: (Build.MODEL ?: "Android")
        val orderedHosts = group?.hosts?.mapNotNull { id -> targets.firstOrNull { it.relayId == id } } ?: targets
        mutableStateOf(
            orderedHosts.map { target ->
                GroupPairingMemberState(
                    host = target,
                    pairing = if (target.ownRelay != null) {
                        val access = app.buildRelayAccess()
                        AccountPairing.viaOwnRelay(
                            host = target,
                            device = PairingDevice(name = deviceName, model = Build.MODEL ?: "Android"),
                            client = app.clientInfo,
                            deviceKey = { app.deviceKeyStore.key() },
                            group = group,
                            allowsOwnRelay = access.allowsOwnRelay,
                            companyRelay = access.companyOwner() != null,
                            open = access.open,
                        )
                    } else {
                        AccountPairing.viaRelay(
                            host = target,
                            device = PairingDevice(name = deviceName, model = Build.MODEL ?: "Android"),
                            client = app.clientInfo,
                            deviceKey = { app.deviceKeyStore.key() },
                            accountId = accountId,
                            group = group,
                            relayAccess = app.buildRelayAccess(),
                        )
                    },
                )
            },
        )
    }

    LaunchedEffect(consent) {
        if (!app.externalPairing.isCurrent(consent)) return@LaunchedEffect
        val initial = members
        initial.forEach { member ->
            consent.track(member.pairing)
            launch {
                if (!app.externalPairing.isCurrent(consent)) return@launch
                member.pairing.steps().collect { received ->
                    if (!app.externalPairing.isCurrent(consent)) return@collect
                    val nextStep = if (received is AccountPairing.Step.Added && !app.saveDiscovered(consent, received.host)) {
                        AccountPairing.Step.Failed(AccountPairingFailure.VOID)
                    } else received
                    val latestTranscript = member.pairing.transcript
                    members = members.map { current ->
                        if (current.host.relayId == member.host.relayId) {
                            current.copy(
                                step = nextStep,
                                transcript = latestTranscript ?: current.transcript,
                            )
                        } else {
                            current
                        }
                    }
                    if (nextStep is AccountPairing.Step.Added) {
                        app.showToast(YuyuStrings.tf("%@ is added", nextStep.host.name))
                    }
                }
            }
        }
    }

    DisposableEffect(group?.id) {
        onDispose {
            members.forEach { member ->
                if (!member.ended) member.pairing.cancel()
            }
        }
    }

    val groupCode = remember(members) {
        val parts = members.mapNotNull { member ->
            member.transcript?.let { member.host.relayId to it }
        }
        if (parts.size == members.size && parts.isNotEmpty()) {
            Discovery.groupCode(parts)
        } else {
            null
        }
    }
    val canMatchAll = groupCode != null && members.any { !it.matched && !it.ended }
    val allEnded = members.all { it.ended }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 20.dp, vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = YuyuStrings.tf("Connect ^[%lld computer](inflect: true)", members.size),
            style = YuyuType.navTitle.copy(fontSize = 18.sp),
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        val groupOwnRelayUrl = remember(members) {
            val urls = members.mapNotNull { it.host.ownRelay?.url }.distinct()
            if (urls.size == 1 && members.all { it.host.ownRelay != null }) urls.first() else null
        }
        if (groupOwnRelayUrl != null) {
            Text(
                text = YuyuStrings.tf("through %@", OwnRelay.name(groupOwnRelayUrl)),
                style = YuyuType.facts,
                color = colors.ink3,
                textAlign = TextAlign.Center,
            )
        }

        VerificationCodeBox(
            code = groupCode ?: "------",
            muted = !canMatchAll,
        )

        Text(
            text = YuyuStrings.t(
                "Check that the computers, or another of your devices, show this code. One Codes match confirms them all.",
            ),
            style = YuyuType.facts,
            color = colors.ink2,
            textAlign = TextAlign.Center,
        )

        if (members.any { isLinuxServerPlatform(it.host.platform) }) {
            Text(
                text = YuyuStrings.t(
                    "Headless server? Approve on a paired Kettu desktop or phone, or run kettu requests and kettu requests add in its terminal.",
                ),
                style = YuyuType.facts,
                color = colors.ink3,
                textAlign = TextAlign.Center,
            )
        }

        if (canMatchAll) {
            YuyuButton(
                text = YuyuStrings.t("Codes match"),
                icon = YuyuIcon.Check,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    members.filter { !it.matched && !it.ended }.forEach { member ->
                        scope.launch { if (app.externalPairing.isCurrent(consent)) member.pairing.match(true) }
                    }
                },
            )
        }

        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
            members.forEachIndexed { idx, member ->
                if (idx > 0) HostCardDivider()
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    HostSystemIcon(system = member.host.platform, size = 18.dp, tint = colors.ink2)
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = member.host.name,
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        val memberCode = member.code
                        if (memberCode != null && !member.matched) {
                            Text(
                                text = "${memberCode.take(3)} ${memberCode.takeLast(3)}",
                                style = YuyuType.code.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink2,
                            )
                        } else {
                            val statusLabel = when (val st = member.step) {
                                AccountPairing.Step.Connecting -> YuyuStrings.t("Connecting…")
                                is AccountPairing.Step.Compare ->
                                    YuyuStrings.t("Waiting to be added there or on another of your devices")
                                is AccountPairing.Step.Added -> YuyuStrings.t("Added")
                                is AccountPairing.Step.Failed ->
                                    describeAccountPairFailure(member.host.name, st.failure, member.host.ownRelay)
                            }
                            val statusColor = when (member.step) {
                                is AccountPairing.Step.Added -> colors.success
                                is AccountPairing.Step.Failed -> colors.dangerStrong
                                else -> colors.ink3
                            }
                            Text(
                                text = statusLabel,
                                style = YuyuType.facts,
                                color = statusColor,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    when {
                        member.code != null && !member.matched -> {
                            YuyuButton(
                                text = YuyuStrings.t("Codes match"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { scope.launch { if (app.externalPairing.isCurrent(consent)) member.pairing.match(true) } },
                            )
                        }
                        !member.ended -> {
                            DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                        }
                        member.step is AccountPairing.Step.Added -> {
                            YuyuIconView(icon = YuyuIcon.CheckCircle, size = 18.dp, tint = colors.success)
                        }
                    }
                }
            }
        }

        Text(
            text = YuyuStrings.tf(
                "One-way connection: this %@ can access %@, not the other way around.",
                deviceWord,
                members.joinToString(if (YuyuStrings.isChinese()) "、" else ", ") { it.host.name },
            ),
            style = YuyuType.facts,
            color = colors.ink3,
            textAlign = TextAlign.Center,
        )

        YuyuButton(
            text = if (allEnded) YuyuStrings.t("Done") else YuyuStrings.t("Cancel"),
            style = if (allEnded) YuyuButtonStyle.Primary else YuyuButtonStyle.Subtle,
            modifier = Modifier.fillMaxWidth(),
            onClick = {
                app.externalPairing.close(consent)
                onDismiss()
            },
        )
        Spacer(Modifier.height(6.dp))
    }
}

/** What fixes a pairing that failed over the account: signing in, switching accounts, or managing device quota. */
private enum class PairingFix { SignIn, SwitchAccount, ManageDevices }

private fun pairingFix(error: Throwable?): PairingFix? = when {
    error is PairingException.Handoff && error.problem == Problem.LOGIN_REQUIRED -> PairingFix.SwitchAccount
    error is PairingException.SignedOut -> PairingFix.SignIn
    error is PairingException.WrongAccount -> PairingFix.SwitchAccount
    error is PairingException.DeviceLimit -> PairingFix.ManageDevices
    error is PairingException.Closing && error.reason == ClosingReason.OTHER_ACCOUNT -> PairingFix.SwitchAccount
    else -> null
}

private fun PairingFix.label(): String = when (this) {
    PairingFix.SignIn -> YuyuStrings.t("Sign in to Kettu")
    PairingFix.SwitchAccount -> YuyuStrings.t("Sign in with that account")
    PairingFix.ManageDevices -> YuyuStrings.t("Manage devices on kettu.sh")
}

/**
 * 基于 CameraX (`PreviewView` + `ImageAnalysis`) 与 ZXing (`MultiFormatReader` + `PlanarYUVLuminanceSource`)
 * 的完全离线二维码扫描组件。
 */
@Composable
internal fun CameraQrScannerPreview(
    torchOn: Boolean,
    paused: Boolean,
    onCodeDetected: (String) -> Unit,
    onCameraError: (String) -> Unit,
    modifier: Modifier = Modifier,
    /** Which codes to report at all; the others are looked past. */
    accepts: (String) -> Boolean = ::isPairingCode,
) {
    val latestAccepts by rememberUpdatedState(accepts)
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val mainExecutor = remember(context) { ContextCompat.getMainExecutor(context) }
    val analysisExecutor = remember { Executors.newSingleThreadExecutor() }
    val pausedFlag = remember { AtomicBoolean(paused) }
    pausedFlag.set(paused)

    var boundCamera by remember { mutableStateOf<Camera?>(null) }

    // 同步控制闪光灯手电筒开关
    LaunchedEffect(boundCamera, torchOn) {
        boundCamera?.cameraControl?.enableTorch(torchOn)
    }

    val previewView = remember {
        PreviewView(context).apply {
            scaleType = PreviewView.ScaleType.FILL_CENTER
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        }
    }

    // 支持轻触取景框手动对焦，提升高密度配对二维码在显示器上的对焦速度
    LaunchedEffect(boundCamera, previewView) {
        previewView.setOnTouchListener { view, event ->
            if (event.action == MotionEvent.ACTION_UP) {
                val camera = boundCamera ?: return@setOnTouchListener false
                val point = previewView.meteringPointFactory.createPoint(event.x, event.y)
                val action = FocusMeteringAction.Builder(point).build()
                runCatching { camera.cameraControl.startFocusAndMetering(action) }
                view.performClick()
            }
            true
        }
    }

    DisposableEffect(lifecycleOwner) {
        val providerFuture = ProcessCameraProvider.getInstance(context)
        val reader = MultiFormatReader().apply {
            setHints(
                mapOf(
                    DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                    DecodeHintType.TRY_HARDER to true,
                ),
            )
        }
        val listener = Runnable {
            runCatching {
                val cameraProvider = providerFuture.get()
                val resolutionSelector = ResolutionSelector.Builder()
                    .setResolutionStrategy(
                        ResolutionStrategy(
                            AndroidSize(1280, 720),
                            ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                        ),
                    )
                    .build()
                val preview = Preview.Builder().build().also {
                    it.surfaceProvider = previewView.surfaceProvider
                }
                val analysis = ImageAnalysis.Builder()
                    .setResolutionSelector(resolutionSelector)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
                    .build()
                    .also { useCase ->
                        useCase.setAnalyzer(analysisExecutor) { proxy ->
                            analyzeQrFrame(
                                imageProxy = proxy,
                                reader = reader,
                                pausedFlag = pausedFlag,
                                accepts = { latestAccepts(it) },
                                onValidCode = { text ->
                                    mainExecutor.execute { onCodeDetected(text) }
                                },
                            )
                        }
                    }
                val selector = if (cameraProvider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) {
                    CameraSelector.DEFAULT_BACK_CAMERA
                } else {
                    CameraSelector.DEFAULT_FRONT_CAMERA
                }
                cameraProvider.unbindAll()
                val camera = cameraProvider.bindToLifecycle(
                    lifecycleOwner,
                    selector,
                    preview,
                    analysis,
                )
                boundCamera = camera
                camera.cameraControl.enableTorch(torchOn)
            }.onFailure { err ->
                onCameraError(err.message ?: YuyuStrings.t("Unable to start camera. Switch to Paste link instead."))
            }
        }
        providerFuture.addListener(listener, mainExecutor)

        onDispose {
            runCatching {
                if (providerFuture.isDone) {
                    providerFuture.get().unbindAll()
                }
            }
            analysisExecutor.shutdown()
        }
    }

    AndroidView(
        factory = { previewView },
        modifier = modifier,
    )
}

private fun isPairingCode(text: String): Boolean =
    PairingCode.parseLink(text) != null || PairingCode.parseFragment(text) != null

/** 从 CameraX YUV_420_888 帧中安全提取亮度平面并用 ZXing 离线解码有效配对码（含全局二值化与反色回退兼容显示器与暗色屏幕）。 */
private fun analyzeQrFrame(
    imageProxy: ImageProxy,
    reader: MultiFormatReader,
    pausedFlag: AtomicBoolean,
    accepts: (String) -> Boolean,
    onValidCode: (String) -> Unit,
) {
    try {
        if (pausedFlag.get()) return
        val yPlane = imageProxy.planes.firstOrNull() ?: return
        val width = imageProxy.width
        val height = imageProxy.height
        val rowStride = yPlane.rowStride
        val pixelStride = yPlane.pixelStride
        val buffer = yPlane.buffer
        buffer.rewind()

        val yBytes = ByteArray(width * height)
        if (pixelStride == 1 && rowStride == width) {
            buffer.get(yBytes, 0, yBytes.size)
        } else {
            val rowBuffer = ByteArray(rowStride)
            for (row in 0 until height) {
                val remaining = buffer.remaining()
                val toRead = minOf(rowStride, remaining)
                if (toRead <= 0) break
                buffer.get(rowBuffer, 0, toRead)
                val destOffset = row * width
                for (col in 0 until width) {
                    val srcIdx = col * pixelStride
                    if (srcIdx < toRead) {
                        yBytes[destOffset + col] = rowBuffer[srcIdx]
                    }
                }
            }
        }

        val source = PlanarYUVLuminanceSource(
            yBytes,
            width,
            height,
            0,
            0,
            width,
            height,
            false,
        )
        val decodedText = runCatching {
            reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
        }.recoverCatching {
            reader.reset()
            // 针对电脑显示器反光与摩尔纹使用全局直方图二值化回退
            reader.decodeWithState(BinaryBitmap(GlobalHistogramBinarizer(source))).text
        }.recoverCatching {
            reader.reset()
            // 兼容深色主题屏幕上的浅色二维码
            reader.decodeWithState(BinaryBitmap(HybridBinarizer(source.invert()))).text
        }.getOrNull()

        if (!decodedText.isNullOrBlank()) {
            val trimmed = decodedText.trim()
            if (accepts(trimmed)) {
                if (pausedFlag.compareAndSet(false, true)) {
                    onValidCode(trimmed)
                }
            }
        }
    } finally {
        reader.reset()
        imageProxy.close()
    }
}

/** 扫描框高亮四角与平滑扫描线动画遮罩。 */
@Composable
internal fun ScannerReticleOverlay(
    active: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val scanProgress = if (active) {
        val transition = rememberInfiniteTransition(label = "qrScanLine")
        transition.animateFloat(
            initialValue = 0.08f,
            targetValue = 0.92f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 2000, easing = LinearEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "qrScanProgress",
        ).value
    } else {
        0.5f
    }

    Canvas(modifier = modifier) {
        val frameSize = (size.minDimension * 0.66f).coerceIn(180.dp.toPx(), 280.dp.toPx())
        val left = (size.width - frameSize) / 2f
        val top = (size.height - frameSize) / 2f
        val right = left + frameSize
        val bottom = top + frameSize
        val scrimColor = Color.Black.copy(alpha = 0.45f)

        // 四周暗角遮罩
        drawRect(color = scrimColor, topLeft = Offset.Zero, size = Size(size.width, top))
        drawRect(color = scrimColor, topLeft = Offset(0f, bottom), size = Size(size.width, size.height - bottom))
        drawRect(color = scrimColor, topLeft = Offset(0f, top), size = Size(left, frameSize))
        drawRect(color = scrimColor, topLeft = Offset(right, top), size = Size(size.width - right, frameSize))

        // 细边框
        drawRoundRect(
            color = Color.White.copy(alpha = 0.35f),
            topLeft = Offset(left, top),
            size = Size(frameSize, frameSize),
            cornerRadius = CornerRadius(20.dp.toPx(), 20.dp.toPx()),
            style = Stroke(width = 1.dp.toPx()),
        )

        // 四角高亮折线
        val cornerLen = 26.dp.toPx()
        val strokeW = 3.5.dp.toPx()
        val accent = colors.control
        // 左上
        drawLine(accent, Offset(left, top + cornerLen), Offset(left, top), strokeW, StrokeCap.Round)
        drawLine(accent, Offset(left, top), Offset(left + cornerLen, top), strokeW, StrokeCap.Round)
        // 右上
        drawLine(accent, Offset(right - cornerLen, top), Offset(right, top), strokeW, StrokeCap.Round)
        drawLine(accent, Offset(right, top), Offset(right, top + cornerLen), strokeW, StrokeCap.Round)
        // 左下
        drawLine(accent, Offset(left, bottom - cornerLen), Offset(left, bottom), strokeW, StrokeCap.Round)
        drawLine(accent, Offset(left, bottom), Offset(left + cornerLen, bottom), strokeW, StrokeCap.Round)
        // 右下
        drawLine(accent, Offset(right - cornerLen, bottom), Offset(right, bottom), strokeW, StrokeCap.Round)
        drawLine(accent, Offset(right, bottom), Offset(right, bottom - cornerLen), strokeW, StrokeCap.Round)

        // 动态扫描线
        if (active) {
            val lineY = top + frameSize * scanProgress
            drawRect(
                brush = Brush.horizontalGradient(
                    colors = listOf(Color.Transparent, colors.control, Color.Transparent),
                    startX = left + 12.dp.toPx(),
                    endX = right - 12.dp.toPx(),
                ),
                topLeft = Offset(left + 12.dp.toPx(), lineY),
                size = Size(frameSize - 24.dp.toPx(), 2.5.dp.toPx()),
            )
        }
    }
}

// ============================================================================
// 自建中继免账号发现区块、在线电脑行与安全链接配置弹窗
// ============================================================================

/**
 * 自建中继免账号发现区：展示已加密保存的 1..N 个自建中继摘要（域名、密钥尾号、Pin 状态）、
 * 刷新/新增/更新/删除操作、分错误态提示（KeyRefused / Unsupported / Unreachable）以及去重后的在线未配对电脑列表。
 */
@Composable
internal fun OwnRelayDiscoveryCardSection(
    summaries: List<OwnRelayDiscoverySummary>,
    result: OwnRelayHosts?,
    hosts: List<AccountHost>,
    loading: Boolean,
    pairError: String?,
    onDismissPairError: () -> Unit,
    onRefresh: () -> Unit,
    onAddRelay: () -> Unit,
    onEditRelay: (OwnRelayDiscoverySummary) -> Unit,
    onRemoveRelay: (OwnRelayDiscoverySummary) -> Unit,
    onClearAllRelays: () -> Unit,
    onPair: (AccountHost) -> Unit,
    onPairAll: (List<AccountHost>) -> Unit,
    horizontalPadding: Dp = 0.dp,
) {
    val colors = Palette.colors
    val problemText = describeOwnRelayHostsProblem(result)

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        YuyuSectionHeader(
            title = YuyuStrings.t("On your own relay"),
            count = if (result is OwnRelayHosts.Listed) hosts.size else null,
            trailing = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (summaries.size < OwnRelayDiscoveryStore.MAX_SAVED_RELAYS) {
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable(onClick = onAddRelay)
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Plus, size = 13.dp, tint = colors.control)
                            Text(
                                text = YuyuStrings.t("Add"),
                                style = YuyuType.facts,
                                color = colors.control,
                            )
                        }
                    }
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(enabled = !loading, onClick = onRefresh)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        if (loading) {
                            DotMatrix(size = 12.dp, color = colors.ink3, animated = true)
                        } else {
                            YuyuIconView(icon = YuyuIcon.Refresh, size = 13.dp, tint = colors.ink3)
                        }
                        Text(
                            text = YuyuStrings.t("Refresh"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            },
        )

        if (!pairError.isNullOrBlank()) {
            HostBanner(
                text = pairError,
                tone = "danger",
                onDismiss = onDismissPairError,
                modifier = Modifier.padding(horizontal = horizontalPadding),
            )
        }

        YuyuCard(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = horizontalPadding),
            padding = PaddingValues(0.dp),
        ) {
            // 顶部摘要栏：列出每个已保存的自建中继（域名、密钥尾号、证书 Pin 状态）及快捷更新/移除按钮
            summaries.forEachIndexed { idx, summary ->
                if (idx > 0) HostCardDivider()
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(RoundedCornerShape(9.dp))
                            .background(colors.subtle),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Relay, size = 17.dp, tint = colors.iconInk)
                    }
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = summary.displayName,
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = formatOwnRelayDiscoverySummary(summary),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    YuyuButton(
                        text = YuyuStrings.t("Update"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = { onEditRelay(summary) },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Remove"),
                        style = YuyuButtonStyle.Ghost,
                        compact = true,
                        onClick = {
                            if (summaries.size == 1) onClearAllRelays() else onRemoveRelay(summary)
                        },
                    )
                }
            }

            HostCardDivider(startIndent = 0.dp)

            when {
                loading && result == null -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                        Text(
                            text = YuyuStrings.t("Looking for computers on your own relay…"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
                problemText != null -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(
                            icon = YuyuIcon.AlertCircle,
                            size = 18.dp,
                            tint = if (result == OwnRelayHosts.KeyRefused) colors.dangerStrong else colors.warning,
                        )
                        SelectionContainer(modifier = Modifier.weight(1f)) {
                            Text(
                                text = problemText,
                                style = YuyuType.facts,
                                color = if (result == OwnRelayHosts.KeyRefused) colors.dangerStrong else colors.ink2,
                            )
                        }
                        if (result == OwnRelayHosts.KeyRefused && summaries.isNotEmpty()) {
                            YuyuButton(
                                text = YuyuStrings.t("Update link"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { onEditRelay(summaries.first()) },
                            )
                        } else {
                            YuyuButton(
                                text = YuyuStrings.t("Try again"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = !loading,
                                onClick = onRefresh,
                            )
                        }
                    }
                }
                hosts.isEmpty() -> {
                    Text(
                        text = YuyuStrings.t(
                            "No unpaired online computers on this relay yet. Make sure your computer uses this relay and allows discovery.",
                        ),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(14.dp),
                    )
                }
                else -> {
                    hosts.forEachIndexed { idx, host ->
                        if (idx > 0) HostCardDivider()
                        OwnRelayDiscoveredHostRow(
                            host = host,
                            onPair = { onPair(host) },
                        )
                    }
                    if (hosts.size >= 2) {
                        HostCardDivider()
                        HostNavRow(
                            title = YuyuStrings.tf("Connect all %lld with one code", hosts.size),
                            icon = YuyuIcon.Link,
                            iconTint = colors.primaryInk,
                            titleColor = colors.primaryInk,
                            onClick = { onPairAll(hosts) },
                        )
                    }
                }
            }
        }

        Text(
            text = YuyuStrings.t(
                "Connecting shows a 6-digit code on both devices. Confirm it on that computer or on another paired device.",
            ),
            style = YuyuType.facts,
            color = colors.ink3,
            modifier = Modifier.padding(horizontal = horizontalPadding + 4.dp),
        )
    }
}

/** 自建中继发现列表中的单台在线电脑条目。 */
@Composable
private fun OwnRelayDiscoveredHostRow(
    host: AccountHost,
    onPair: () -> Unit,
) {
    val colors = Palette.colors
    val relayLabel = host.ownRelay?.let { OwnRelay.name(it.url) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            HostSystemIcon(system = host.platform, size = 19.dp, tint = colors.ink)
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = host.name,
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val subtitle = if (!relayLabel.isNullOrBlank()) {
                "${platformDisplayName(host.platform)} · $relayLabel"
            } else {
                "${platformDisplayName(host.platform)} · ${YuyuStrings.t("Online")}"
            }
            Text(
                text = subtitle,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        YuyuButton(
            text = YuyuStrings.t("Connect"),
            compact = true,
            onClick = onPair,
        )
    }
}

/**
 * 自建中继免账号发现链接的配置/更换/清除底部弹窗（绝不回显已保存的明文 accessKey）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun OwnRelayDiscoverySetupSheet(
    summary: OwnRelayDiscoverySummary?,
    initialLink: String? = null,
    guideUrl: String? = null,
    onSave: (String) -> SaveOwnRelayDiscoveryResult,
    onClear: () -> Unit,
    onSaved: (OwnRelayDiscoverySummary) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    var confirmUrl by remember { mutableStateOf<String?>(null) }
    var linkText by remember(initialLink) { mutableStateOf(initialLink.orEmpty()) }
    var inputError by remember(initialLink) { mutableStateOf<String?>(null) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .clip(RoundedCornerShape(11.dp))
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Relay, size = 20.dp, tint = colors.iconInk)
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (summary != null) {
                            YuyuStrings.t("Update self-hosted relay")
                        } else {
                            YuyuStrings.t("Find on your own relay")
                        },
                        style = YuyuType.navTitle.copy(fontSize = 18.sp),
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.t("No Kettu account needed."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }

            Text(
                text = YuyuStrings.t(
                    "Paste the sharing link printed by kettu-relay (https://...#key=...). The access key is stored encrypted on this device and never sent to Kettu.",
                ),
                style = YuyuType.facts,
                color = colors.ink2,
            )

            if (summary == null && guideUrl != null) {
                YuyuButton(
                    text = YuyuStrings.t("How to set up your own relay"),
                    icon = YuyuIcon.Book,
                    style = YuyuButtonStyle.Ghost,
                    compact = true,
                    onClick = { confirmUrl = guideUrl },
                )
            }

            if (summary != null) {
                YuyuCard(
                    modifier = Modifier.fillMaxWidth(),
                    backgroundColor = colors.subtle,
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.ShieldCheck, size = 18.dp, tint = colors.success)
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = summary.displayName,
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = formatOwnRelayDiscoverySummary(summary),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                }
            }

            HostTextField(
                value = linkText,
                onValueChange = {
                    linkText = it
                    inputError = null
                },
                placeholder = "https://relay.example.com#key=krk_...",
                mono = true,
                singleLine = false,
                minLines = 2,
                maxLines = 4,
            )

            if (!inputError.isNullOrBlank()) {
                HostBanner(
                    text = inputError!!,
                    tone = "danger",
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuButton(
                    text = YuyuStrings.t("Paste"),
                    icon = YuyuIcon.Copy,
                    style = YuyuButtonStyle.Subtle,
                    onClick = {
                        val clip = clipboard.getText()?.text?.trim().orEmpty()
                        if (clip.isNotEmpty()) {
                            linkText = clip
                            inputError = null
                        }
                    },
                )
                YuyuButton(
                    text = if (summary != null) YuyuStrings.t("Save") else YuyuStrings.t("Save & find"),
                    icon = YuyuIcon.Check,
                    enabled = linkText.trim().isNotEmpty(),
                    modifier = Modifier.weight(1f),
                    onClick = {
                        when (val res = onSave(linkText)) {
                            is SaveOwnRelayDiscoveryResult.Saved -> {
                                inputError = null
                                onSaved(res.summary)
                            }
                            is SaveOwnRelayDiscoveryResult.Failed -> {
                                inputError = describeOwnRelayDiscoveryInputError(res.error)
                            }
                        }
                    },
                )
            }

            if (summary != null) {
                YuyuButton(
                    text = YuyuStrings.t("Remove saved relay"),
                    icon = YuyuIcon.Trash,
                    style = YuyuButtonStyle.Danger,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        onClear()
                        onDismiss()
                    },
                )
            }

            YuyuButton(
                text = YuyuStrings.t("Cancel"),
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.fillMaxWidth(),
                onClick = onDismiss,
            )
            Spacer(Modifier.height(6.dp))
        }
    }

    confirmUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                confirmUrl = null
                openExternalUrl(context, url)
            },
            onDismiss = { confirmUrl = null },
        )
    }
}
