package com.anzhiyu.yuyucode.android.ui.settings
import com.anzhiyu.yuyucode.android.ui.common.rememberTopSafeInsetDp
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.InstanceExternalLinkPolicy
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuNodes
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.OwnRelayDiscoveryStore
import com.anzhiyu.yuyucode.android.app.OwnRelayDiscoverySummary
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.app.YouSubPage
import com.anzhiyu.yuyucode.android.system.BiometricHelper
import com.anzhiyu.yuyucode.android.system.YuyuAppIcon
import com.anzhiyu.yuyucode.android.system.OemLiveUpdates
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.theme.AppearanceMode
import com.anzhiyu.yuyucode.android.theme.YuyuBrandIcon
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.previewDrawableRes
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.TextSizeStep
import com.anzhiyu.yuyucode.android.theme.ThemeFontPreference
import com.anzhiyu.yuyucode.android.theme.ThemePreviewColors
import com.anzhiyu.yuyucode.android.theme.rememberThemeStore
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.marketplace.BrokenThemeRecoveryCard
import com.anzhiyu.yuyucode.android.ui.marketplace.ThemeCardSwatch
import com.anzhiyu.yuyucode.android.ui.marketplace.ThemePresentation
import com.anzhiyu.yuyucode.kit.model.YuyuThemeMode
import com.anzhiyu.yuyucode.android.ui.common.AccountAvatar
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.ConcentricLimitRings
import com.anzhiyu.yuyucode.android.ui.common.ConnectionStatusDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuStepSlider
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PHONE_TOP_BAR_HEIGHT_DP
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.rememberLazyListScrolledState
import com.anzhiyu.yuyucode.android.ui.hosts.HostBanner
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletDetailHasBack
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarDocked
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarOpen
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarToggle
import com.anzhiyu.yuyucode.android.ui.main.TabletSidebarToggleButton
import com.anzhiyu.yuyucode.android.ui.hosts.OwnRelayDiscoverySetupSheet
import com.anzhiyu.yuyucode.android.ui.hosts.formatOwnRelayDiscoverySummary
import com.anzhiyu.yuyucode.android.ui.hosts.routePillColors
import com.anzhiyu.yuyucode.android.ui.instances.ServerAlertBanner
import com.anzhiyu.yuyucode.android.ui.instances.describePolicyBlock
import com.anzhiyu.yuyucode.kit.account.AccountClient
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignInFailure
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.instance.EffectiveInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.FingerprintFormat
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.model.HostPlanSnapshot
import com.anzhiyu.yuyucode.kit.model.InstalledTheme
import com.anzhiyu.yuyucode.kit.model.YuyuThemeConstants
import com.anzhiyu.yuyucode.kit.model.PlanLimitDisplayMode
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RunningSendMode
import com.anzhiyu.yuyucode.kit.model.pickFullestPlanLimit as pickKitFullestPlanLimit
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.OwnRelayStatus
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayGroup
import com.anzhiyu.yuyucode.kit.remote.RelayHostSnapshot
import com.anzhiyu.yuyucode.kit.remote.RelayPreference
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RelayRegions
import com.anzhiyu.yuyucode.kit.remote.RelayUse
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.text.DateFormat
import java.text.DecimalFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

// ============================================================================
// 共享常量与设置持久化辅助
// ============================================================================

internal const val KETTU_GITHUB_URL = YuyuBrand.REPOSITORY_URL
internal const val KETTU_WEBSITE_URL = YuyuBrand.SITE

/** 获取当前设备向主机展示的默认设备名。 */
internal fun effectiveDeviceName(chosen: String?): String =
    com.anzhiyu.yuyucode.android.app.effectiveDeviceName(chosen)

/** 按当前界面语言返回语言名称（供 You 与 Appearance 行尾展示）。 */
internal fun shownLanguageLabel(localeCode: String): String = when (localeCode) {
    "en" -> "English"
    "zh-CN", "zh-Hans", "zh" -> "简体中文"
    else -> if (Locale.getDefault().language.startsWith("zh")) "简体中文" else "English"
}

/** 将字节数格式化为易读体积字符串（B / KB / MB / GB）。 */
internal fun formatByteSize(bytes: Long): String {
    val safe = bytes.coerceAtLeast(0L)
    if (safe < 1024L) return "$safe B"
    val df = DecimalFormat("0.#")
    val kb = safe / 1024.0
    if (kb < 1024.0) return "${df.format(kb)} KB"
    val mb = kb / 1024.0
    if (mb < 1024.0) return "${df.format(mb)} MB"
    val gb = mb / 1024.0
    return "${df.format(gb)} GB"
}

/**
 * 将套餐云存储配额按易读单位格式化（修复 android#89）：
 * - 已用 0 字节展示 `"0 / 1 GB"`（中文）或 `"0 of 1 GB"`（英文）；
 * - 非零但在套餐单位下会四舍五入为 0 时，保留自身较小单位（如 `"15.2 MB / 1 GB"`）；
 * - 其余展示 `"0.2 / 1 GB"` / `"0.2 of 1 GB"`。
 */
internal fun formatPlanStorage(usedBytes: Long, limitBytes: Long): String {
    val safeUsed = usedBytes.coerceAtLeast(0L)
    val safeLimit = limitBytes.coerceAtLeast(1L)
    val (unit, scale) = when {
        safeLimit >= (1L shl 40) -> "TB" to (1L shl 40).toDouble()
        safeLimit >= (1L shl 30) -> "GB" to (1L shl 30).toDouble()
        else -> "MB" to (1L shl 20).toDouble()
    }
    val df = DecimalFormat("0.#")
    val limitStr = df.format(safeLimit / scale)
    val sep = if (YuyuStrings.isChinese()) " / " else " of "
    if (safeUsed == 0L) {
        return "0$sep$limitStr $unit"
    }
    val usedStr = df.format(safeUsed / scale)
    if (usedStr == "0") {
        return "${formatByteSize(safeUsed)}$sep$limitStr $unit"
    }
    return "$usedStr$sep$limitStr $unit"
}

/** 将账号设备最后活跃时间戳格式化为 Now / 当天时间 / Yesterday / 月日。 */
internal fun formatClientLastSeen(epochMs: Long?): String? {
    if (epochMs == null || epochMs <= 0L) return null
    val nowMs = System.currentTimeMillis()
    if (nowMs - epochMs < 5 * 60_000L) return YuyuStrings.t("Now")
    val target = Calendar.getInstance().apply { timeInMillis = epochMs }
    val today = Calendar.getInstance()
    val isZh = YuyuStrings.isChinese()
    val locale = if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.US
    val sameDay = target.get(Calendar.YEAR) == today.get(Calendar.YEAR) &&
        target.get(Calendar.DAY_OF_YEAR) == today.get(Calendar.DAY_OF_YEAR)
    if (sameDay) {
        return DateFormat.getTimeInstance(DateFormat.SHORT, locale).format(Date(epochMs))
    }
    val yesterday = Calendar.getInstance().apply { add(Calendar.DAY_OF_YEAR, -1) }
    val isYesterday = target.get(Calendar.YEAR) == yesterday.get(Calendar.YEAR) &&
        target.get(Calendar.DAY_OF_YEAR) == yesterday.get(Calendar.DAY_OF_YEAR)
    if (isYesterday) return YuyuStrings.t("Yesterday")
    val pattern = if (isZh) "M月d日" else "MMM d"
    return SimpleDateFormat(pattern, locale).format(Date(epochMs))
}

/** 在外部浏览器中安全打开确认后的链接。 */
internal fun openExternalUrl(context: Context, url: String) {
    if (!InstanceExternalLinkPolicy.canOpen(url)) return
    runCatching {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }
}

/** Opens Android's per-app notification settings screen. */
internal fun openAppNotificationSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    runCatching { context.startActivity(intent) }.onFailure {
        val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.fromParts("package", context.packageName, null)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(fallback) }
    }
}

/** 打开 Android 16+ 实时更新 / ColorOS 流体云系统授权页，不支持或跳转失败时安全兜底至通知设置。 */
internal fun openPromotedNotificationSettings(context: Context) {
    OemLiveUpdates.openFluidCloudSettings(context)
}

/** Localized display names for all selectable app icons. */
internal fun YuyuAppIcon.localizedLabel(): String = if (YuyuStrings.isChinese()) {
    when (this) {
        YuyuAppIcon.Default -> YuyuBrand.CHINESE_NAME
        YuyuAppIcon.Ink -> "墨黑"
        YuyuAppIcon.Paper -> "素纸"
        YuyuAppIcon.OrangeFlat -> "扁平橙"
        YuyuAppIcon.InkSheets -> "叠纸黑"
        YuyuAppIcon.PaperSheets -> "叠纸白"
        YuyuAppIcon.OrigamiYuyu -> "折纸橙"
        YuyuAppIcon.OrigamiWarm -> "折纸暖杏"
        YuyuAppIcon.OrigamiOrange -> "折纸白鱼"
        YuyuAppIcon.OrigamiInk -> "折纸墨黑"
        YuyuAppIcon.OrigamiPaper -> "折纸素纸"
        YuyuAppIcon.OrigamiNight -> "折纸雪夜"
        YuyuAppIcon.OrigamiSage -> "折纸松青"
        YuyuAppIcon.OrigamiIndigo -> "折纸靛蓝"
        YuyuAppIcon.OrigamiRose -> "折纸玫红"
    }
} else {
    label
}

/** 外观模式双语显示名。 */
internal fun AppearanceMode.localizedName(): String = when (this) {
    AppearanceMode.System -> YuyuStrings.t("System")
    AppearanceMode.Light -> YuyuStrings.t("Light")
    AppearanceMode.Dark -> YuyuStrings.t("Dark")
}

/** 7 档字号双语显示名。 */
internal fun TextSizeStep.localizedName(): String = if (YuyuStrings.isChinese()) {
    when (this) {
        TextSizeStep.XSmall -> "特小"
        TextSizeStep.Small -> "小"
        TextSizeStep.Medium -> "适中"
        TextSizeStep.Large -> "标准"
        TextSizeStep.XLarge -> "偏大"
        TextSizeStep.XXLarge -> "大号"
        TextSizeStep.XXXLarge -> "特大"
    }
} else {
    label
}

/** 将登录失败枚举映射为清晰可读的提示说明。 */
internal fun SignInFailure.localizedNotice(): String = when (this) {
    SignInFailure.NETWORK -> if (YuyuStrings.isChinese()) {
        "无法连接到鱼鱼 Code 账号服务，请检查网络后重试。"
    } else {
        "Could not reach Yuyu Code right now. Check your network and try again."
    }
    SignInFailure.DEVICE_LIMIT -> if (YuyuStrings.isChinese()) {
        "账号已达到套餐设备上限，请前往 code.anzhiyu.com 下线闲置设备后再试。"
    } else {
        "All device slots on your plan are in use. Sign out an old device on code.anzhiyu.com and try again."
    }
    SignInFailure.DISABLED -> if (YuyuStrings.isChinese()) {
        "此鱼鱼 Code 账号已被停用。"
    } else {
        "This Yuyu Code account has been disabled."
    }
    SignInFailure.SERVICE -> if (YuyuStrings.isChinese()) {
        "账号服务暂时返回异常，请稍后再试。"
    } else {
        "The Yuyu Code account service returned an error. Please try again."
    }
    SignInFailure.LOCAL -> if (YuyuStrings.isChinese()) {
        "未能启动系统浏览器完成登录，请稍后重试。"
    } else {
        "Could not open the browser sign-in flow on this device."
    }
    SignInFailure.UPGRADE_REQUIRED -> YuyuInstanceStrings.t("Update Yuyu Code first")
    SignInFailure.CERTIFICATE_CHANGED -> YuyuInstanceStrings.t("Certificate changed · Check again")
    SignInFailure.POLICY_BLOCKED -> YuyuInstanceStrings.t("Company settings need an update")
    SignInFailure.NOT_ALLOWED -> YuyuInstanceStrings.t("Your company account isn’t set up for Yuyu Code")
}

/** 映射账号自动登出原因说明。 */
internal fun SignedOutReason.localizedNotice(): String = if (YuyuStrings.isChinese()) {
    when (this) {
        SignedOutReason.ACCOUNT_PAGE -> "这台设备已在账号网页端被下线。"
        SignedOutReason.ADMIN -> "管理员已结束这台设备的登录状态。"
        SignedOutReason.DISABLED -> "该账号当前已被停用。"
        SignedOutReason.REUSED -> "检测到刷新令牌异常，为保护安全已自动退出，请重新登录。"
        SignedOutReason.EXPIRED -> "登录已过期，请重新登录。"
        SignedOutReason.INVALID -> "登录态已失效，请重新登录。"
    }
} else {
    when (this) {
        SignedOutReason.ACCOUNT_PAGE -> "This device was signed out from code.anzhiyu.com."
        SignedOutReason.ADMIN -> "This session was ended by an administrator."
        SignedOutReason.DISABLED -> "This account has been disabled."
        SignedOutReason.REUSED -> "Signed out automatically to protect your account. Please sign in again."
        SignedOutReason.EXPIRED -> "Your sign-in expired. Please sign in again."
        SignedOutReason.INVALID -> "Your sign-in is no longer valid. Please sign in again."
    }
}

// ============================================================================
// 共享设置表单基础组件（1:1 对齐 iOS Form 卡片语言）
// ============================================================================

/**
 * Unified settings top bar: `48.dp` hit target around a `38.dp` Liquid Glass back button,
 * mathematically centered title/subtitle with symmetrical `48.dp` trailing slot, blending seamlessly
 * into `colors.desk` at rest and cross-fading a `YuyuGlassStyle.Bar` veil + `0.5.dp` hairline once
 * scrolled.
 */
@Composable
internal fun SettingsTopBar(
    title: String,
    subtitle: String? = null,
    onBack: () -> Unit,
    trailing: (@Composable () -> Unit)? = null,
    scrolled: Boolean = false,
    overlaid: Boolean = false,
    surfaceColor: Color = Palette.colors.desk,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val veilAlpha by animateFloatAsState(
        targetValue = if (scrolled) 1f else 0f,
        animationSpec = tween(durationMillis = 160),
        label = "settingsTopBarVeil",
    )

    Box(
        modifier = modifier
            .fillMaxWidth()
            .then(if (!overlaid) Modifier.background(surfaceColor) else Modifier),
    ) {
        if (veilAlpha > 0.001f) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .yuyuGlass(
                        shape = RectangleShape,
                        style = YuyuGlassStyle.Bar,
                        alpha = veilAlpha,
                    ),
            )
        }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .topSafeInsetPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(PHONE_TOP_BAR_HEIGHT_DP.dp)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val tabletSidebarToggle = LocalTabletSidebarToggle.current
                val tabletSidebarOpen = LocalTabletSidebarOpen.current
                val tabletSidebarDocked = LocalTabletSidebarDocked.current
                val tabletDetailHasBack = LocalTabletDetailHasBack.current
                if (tabletSidebarToggle != null) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        TabletSidebarToggleButton(
                            isOpen = tabletSidebarOpen,
                            onClick = tabletSidebarToggle,
                        )
                        if (!tabletSidebarDocked || tabletDetailHasBack) {
                            YuyuGlassIconButton(
                                icon = YuyuIcon.Back,
                                contentDescription = YuyuStrings.t("Back"),
                                onClick = onBack,
                                badgeCutoutColor = surfaceColor,
                            )
                        }
                    }
                } else {
                    YuyuGlassIconButton(
                        icon = YuyuIcon.Back,
                        contentDescription = YuyuStrings.t("Back"),
                        onClick = onBack,
                        badgeCutoutColor = surfaceColor,
                    )
                }
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .padding(horizontal = 8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = title,
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!subtitle.isNullOrBlank()) {
                        Text(
                            text = subtitle,
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (trailing != null) {
                    Box(
                        modifier = Modifier.widthIn(min = 48.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        trailing()
                    }
                } else {
                    Spacer(Modifier.size(48.dp))
                }
            }
            if (veilAlpha > 0.001f) {
                HorizontalDivider(
                    thickness = 0.5.dp,
                    color = colors.lineSubtle.copy(alpha = colors.lineSubtle.alpha * veilAlpha),
                )
            }
        }
    }
}

/**
 * Shared scroll-glass settings scaffold: pairs a live Haze-sourced [LazyColumn] on `colors.desk`
 * with an overlaid [SettingsTopBar] whose glass veil and `0.5.dp` hairline cross-fade in on scroll.
 */
@Composable
internal fun SettingsLazyPage(
    title: String,
    onBack: () -> Unit,
    subtitle: String? = null,
    trailing: (@Composable () -> Unit)? = null,
    horizontalPadding: Dp = 16.dp,
    topPadding: Dp = 14.dp,
    bottomPadding: Dp = 36.dp,
    itemSpacing: Dp = 20.dp,
    content: LazyListScope.() -> Unit,
) {
    val colors = Palette.colors
    val hazeState = rememberYuyuHazeState()
    val listState = rememberLazyListState()
    val scrolled by rememberLazyListScrolledState(listState)
    val statusTop = rememberTopSafeInsetDp()
    val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

    CompositionLocalProvider(LocalYuyuHazeState provides hazeState) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.desk),
        ) {
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .yuyuHazeSource(hazeState),
                contentPadding = PaddingValues(
                    start = horizontalPadding,
                    end = horizontalPadding,
                    top = statusTop + PHONE_TOP_BAR_HEIGHT_DP.dp + topPadding,
                    bottom = navBottom + bottomPadding,
                ),
                verticalArrangement = Arrangement.spacedBy(itemSpacing),
                content = content,
            )

            SettingsTopBar(
                title = title,
                subtitle = subtitle,
                onBack = onBack,
                trailing = trailing,
                scrolled = scrolled,
                overlaid = true,
                surfaceColor = colors.desk,
                modifier = Modifier.align(Alignment.TopCenter),
            )
        }
    }
}

/** 分组表单容器：支持标题行（含右侧附加控件）、白色圆角发丝描边卡片与底部脚注。 */
@Composable
internal fun SettingsGroupSection(
    header: String? = null,
    headerTrailing: (@Composable () -> Unit)? = null,
    footer: String? = null,
    footerColor: Color = Palette.colors.ink3,
    contentPadding: PaddingValues = PaddingValues(0.dp),
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = Palette.colors
    Column(modifier = Modifier.fillMaxWidth()) {
        if (!header.isNullOrBlank() || headerTrailing != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 6.dp, end = 6.dp, bottom = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (!header.isNullOrBlank()) {
                    Text(
                        text = header,
                        style = YuyuType.section,
                        color = colors.ink3,
                        modifier = Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                headerTrailing?.invoke()
            }
        }
        YuyuCard(
            modifier = Modifier.fillMaxWidth(),
            cornerRadius = 15.dp,
            padding = contentPadding,
            content = content,
        )
        if (!footer.isNullOrBlank()) {
            Text(
                text = footer,
                style = YuyuType.facts,
                color = footerColor,
                modifier = Modifier.padding(start = 8.dp, end = 8.dp, top = 7.dp),
            )
        }
    }
}

/** 设置分组内部缩进发丝分割线。 */
@Composable
internal fun SettingsRowDivider(startIndent: Dp = 48.dp) {
    HorizontalDivider(
        modifier = Modifier.padding(start = startIndent),
        thickness = 0.5.dp,
        color = Palette.colors.lineSubtle,
    )
}

internal data class SettingsRowDualSlotBudgets(
    val leftMaxWidth: Int,
    val rightMaxWidth: Int,
    val gapPx: Int,
)

internal const val SETTINGS_ROW_SHORTER_SLOT_MAX_FRACTION = 0.55f

/**
 * Allocates horizontal width budgets for a two-slot settings row (title/subtitle on the left,
 * value/trailing on the right):
 * - When both fit within `availableWidth - gapPx`, both receive at least their intrinsic widths
 *   so neither truncates and they sit flush at opposite ends with zero waste.
 * - When they conflict, the shorter side is preserved in full up to `shorterMaxFraction` (55%) of
 *   the usable width and the longer side receives the entire remainder to ellipsize cleanly.
 */
internal fun computeSettingsRowDualSlotBudgets(
    availableWidth: Int,
    gapPx: Int,
    leftIntrinsicWidth: Int,
    rightIntrinsicWidth: Int,
    shorterMaxFraction: Float = SETTINGS_ROW_SHORTER_SLOT_MAX_FRACTION,
): SettingsRowDualSlotBudgets {
    val total = availableWidth.coerceAtLeast(0)
    if (total == 0) return SettingsRowDualSlotBudgets(0, 0, 0)
    val left = leftIntrinsicWidth.coerceAtLeast(0)
    val right = rightIntrinsicWidth.coerceAtLeast(0)
    if (right == 0) return SettingsRowDualSlotBudgets(leftMaxWidth = total, rightMaxWidth = 0, gapPx = 0)
    if (left == 0) return SettingsRowDualSlotBudgets(leftMaxWidth = 0, rightMaxWidth = total, gapPx = 0)

    val effectiveGap = gapPx.coerceIn(0, total)
    val usable = (total - effectiveGap).coerceAtLeast(0)
    if (left + right <= usable) {
        val slack = usable - left - right
        val leftSlack = slack / 2
        return SettingsRowDualSlotBudgets(
            leftMaxWidth = left + leftSlack,
            rightMaxWidth = right + (slack - leftSlack),
            gapPx = effectiveGap,
        )
    }

    val cap = (usable * shorterMaxFraction.coerceIn(0f, 1f)).toInt().coerceIn(0, usable)
    return if (left <= right) {
        val leftMax = left.coerceAtMost(cap)
        SettingsRowDualSlotBudgets(
            leftMaxWidth = leftMax,
            rightMaxWidth = (usable - leftMax).coerceAtLeast(0),
            gapPx = effectiveGap,
        )
    } else {
        val rightMax = right.coerceAtMost(cap)
        SettingsRowDualSlotBudgets(
            leftMaxWidth = (usable - rightMax).coerceAtLeast(0),
            rightMaxWidth = rightMax,
            gapPx = effectiveGap,
        )
    }
}

@Composable
private fun SettingsRowDualSlotLayout(
    gap: Dp,
    modifier: Modifier = Modifier,
    left: @Composable () -> Unit,
    right: @Composable () -> Unit,
) {
    Layout(
        content = {
            left()
            Box(contentAlignment = Alignment.CenterEnd) {
                right()
            }
        },
        modifier = modifier,
    ) { measurables, constraints ->
        val leftMeasurable = measurables[0]
        val rightMeasurable = measurables[1]
        val gapPx = gap.roundToPx().coerceAtLeast(0)
        val maxH = constraints.maxHeight

        if (!constraints.hasBoundedWidth) {
            val childConstraints = constraints.copy(minWidth = 0, minHeight = 0)
            val leftPlaceable = leftMeasurable.measure(childConstraints)
            val rightPlaceable = rightMeasurable.measure(childConstraints)
            val effectiveGap = if (leftPlaceable.width > 0 && rightPlaceable.width > 0) gapPx else 0
            val width = (leftPlaceable.width + effectiveGap + rightPlaceable.width)
                .coerceAtLeast(constraints.minWidth)
            val height = maxOf(leftPlaceable.height, rightPlaceable.height)
                .coerceIn(constraints.minHeight, maxH)
            return@Layout layout(width, height) {
                leftPlaceable.placeRelative(0, (height - leftPlaceable.height) / 2)
                rightPlaceable.placeRelative(
                    (width - rightPlaceable.width).coerceAtLeast(0),
                    (height - rightPlaceable.height) / 2,
                )
            }
        }

        val totalWidth = constraints.maxWidth
        val budgets = computeSettingsRowDualSlotBudgets(
            availableWidth = totalWidth,
            gapPx = gapPx,
            leftIntrinsicWidth = leftMeasurable.maxIntrinsicWidth(maxH),
            rightIntrinsicWidth = rightMeasurable.maxIntrinsicWidth(maxH),
        )
        val leftPlaceable = leftMeasurable.measure(
            Constraints(minWidth = 0, maxWidth = budgets.leftMaxWidth, minHeight = 0, maxHeight = maxH),
        )
        val rightPlaceable = rightMeasurable.measure(
            Constraints(minWidth = 0, maxWidth = budgets.rightMaxWidth, minHeight = 0, maxHeight = maxH),
        )
        val height = maxOf(leftPlaceable.height, rightPlaceable.height)
            .coerceIn(constraints.minHeight, maxH)
        layout(totalWidth, height) {
            leftPlaceable.placeRelative(0, (height - leftPlaceable.height) / 2)
            rightPlaceable.placeRelative(
                (totalWidth - rightPlaceable.width).coerceAtLeast(0),
                (height - rightPlaceable.height) / 2,
            )
        }
    }
}

/** Standard settings row (leading icon/badge + title/subtitle + trailing value/widget + chevron/external). */
@Composable
internal fun SettingsItemRow(
    title: String,
    subtitle: String? = null,
    icon: YuyuIcon? = null,
    iconTint: Color = Palette.colors.iconInk,
    leading: (@Composable () -> Unit)? = null,
    value: String? = null,
    valueColor: Color = Palette.colors.ink2,
    trailing: (@Composable () -> Unit)? = null,
    showChevron: Boolean = false,
    showExternal: Boolean = false,
    titleColor: Color = Palette.colors.ink,
    enabled: Boolean = true,
    onClick: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val hasRightSlot = trailing != null || !value.isNullOrBlank()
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
            Box(modifier = Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                leading()
            }
        } else if (icon != null) {
            Box(modifier = Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                YuyuIconView(icon = icon, size = 20.dp, tint = iconTint)
            }
        }
        val titleSlot: @Composable (Modifier) -> Unit = { slotModifier ->
            Column(modifier = slotModifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = title,
                    style = YuyuType.rowTitle,
                    color = titleColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        text = subtitle,
                        style = YuyuType.facts,
                        color = colors.ink3,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        if (hasRightSlot) {
            SettingsRowDualSlotLayout(
                gap = 12.dp,
                modifier = Modifier.weight(1f),
                left = { titleSlot(Modifier) },
                right = {
                    if (trailing != null) {
                        trailing()
                    } else if (!value.isNullOrBlank()) {
                        Text(
                            text = value,
                            style = YuyuType.facts.copy(fontSize = 14.sp).tabular,
                            color = valueColor,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                },
            )
        } else {
            titleSlot(Modifier.weight(1f))
        }
        if (showExternal) {
            YuyuIconView(icon = YuyuIcon.External, size = 15.dp, tint = colors.faint)
        } else if (showChevron) {
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
        }
    }
}

/** 带 Kettu 蓝色方形开关的设置行（支持点击整行切换）。 */
@Composable
internal fun SettingsToggleRow(
    title: String,
    subtitle: String? = null,
    icon: YuyuIcon? = null,
    iconTint: Color = Palette.colors.iconInk,
    checked: Boolean,
    enabled: Boolean = true,
    onCheckedChange: (Boolean) -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(enabled = enabled) { onCheckedChange(!checked) }
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (icon != null) {
            Box(modifier = Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                YuyuIconView(icon = icon, size = 20.dp, tint = iconTint)
            }
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = title,
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
        }
        YuyuSwitch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = enabled,
        )
    }
}

/** Circular account avatar backed by Kettu's unified slate-gradient fallback. */
@Composable
internal fun AccountAvatarView(
    name: String,
    avatarUrl: String?,
    size: Dp,
    accountId: String? = null,
) {
    AccountAvatar(
        name = name,
        avatarUrl = avatarUrl,
        size = size,
        accountId = accountId,
    )
}

/** 账号套餐配额条（设备数 / 云存储），1:1 复刻 iOS AccountLimitBar。 */
@Composable
internal fun AccountLimitBarView(
    title: String,
    value: String,
    fraction: Float,
    modifier: Modifier = Modifier,
    large: Boolean = false,
) {
    val colors = Palette.colors
    val clamped = fraction.coerceIn(0f, 1f)
    val barColor = when {
        clamped >= 1f -> colors.limitBad
        clamped >= 0.9f -> colors.limitWarn
        else -> colors.limitOk
    }
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = title,
                style = if (large) YuyuType.facts.copy(fontSize = 14.sp) else YuyuType.tag.copy(fontSize = 12.5.sp),
                color = if (large) colors.ink else colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = value,
                style = if (large) {
                    YuyuType.facts.copy(fontSize = 14.sp).tabular
                } else {
                    YuyuType.tag.copy(fontSize = 12.5.sp, fontWeight = FontWeight.Medium).tabular
                },
                color = if (large) colors.ink2 else colors.ink,
                maxLines = 1,
            )
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp)
                .clip(CircleShape)
                .background(colors.ringTrack),
        ) {
            if (clamped > 0f) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(clamped.coerceAtLeast(0.03f))
                        .fillMaxHeight()
                        .clip(CircleShape)
                        .background(barColor),
                )
            }
        }
    }
}

/** 品牌应用图标圆角缩略预览（暗黑模式自动描边，确保 Ink 图标边界清晰）。 */
@Composable
internal fun AppIconPreviewBadge(
    icon: YuyuAppIcon,
    size: Dp = 22.dp,
    cornerRadius: Dp = 6.dp,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(cornerRadius)
    val borderColor = if (colors.isDark) Color.White.copy(alpha = 0.16f) else Color.Black.copy(alpha = 0.10f)
    Image(
        painter = painterResource(id = icon.previewDrawableRes()),
        contentDescription = icon.localizedLabel(),
        contentScale = ContentScale.Crop,
        modifier = Modifier
            .size(size)
            .clip(shape)
            .border(0.5.dp, borderColor, shape),
    )
}

// ============================================================================
// 1. YouScreen：个人头像主设置页（1:1 复刻 iOS YouView.swift）
// ============================================================================

@Composable
fun YouScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recompose = langVersion
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val lockEnabled by app.lock.lockApp.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val hostPairs: List<Pair<HostModel, HostUiState>> = ui.hosts.map { it to it.state.collectAsState().value }
    val onlineKey = remember(hostPairs) { hostPairs.filter { it.second.linkVisual == HostLinkVisual.Online }.map { it.first.id } }

    var signInFailure by remember { mutableStateOf<SignInFailure?>(null) }
    var confirmingSignOut by remember { mutableStateOf(false) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }
    var starThanked by remember { mutableStateOf(false) }

    var activeRoutinesCount by remember { mutableStateOf<Int?>(null) }
    var totalStorageBytes by remember { mutableStateOf<Long?>(null) }
    val relaySnapshot by app.regionSnapshot.collectAsState()
    var notificationsAllowed by remember {
        mutableStateOf(app.notifications.hasPermission() && app.notifications.enabled)
    }
    // 定期刷新当前时间，确保套餐限额窗口到达重置时间后立即与用量页同步归零
    var nowMs by remember { mutableStateOf(System.currentTimeMillis().toDouble()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(60_000L)
            nowMs = System.currentTimeMillis().toDouble()
        }
    }

    // 切回页面时刷新系统通知权限、本地开关状态与限额判断基准时间
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                notificationsAllowed = app.notifications.hasPermission() && app.notifications.enabled
                nowMs = System.currentTimeMillis().toDouble()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Refresh account profile and cache totals whenever the active server instance changes.
    LaunchedEffect(ui.activeInstance.key) {
        launch {
            app.account.check()
            app.refreshAccountAvatar(force = false, resetRetry = true)
        }
        launch {
            totalStorageBytes = withContext(Dispatchers.IO) {
                app.cacheSizeBytes("sessions") + app.cacheSizeBytes("artifacts") + app.cacheSizeBytes("favicons")
            }
        }
    }

    // 在线主机变化时汇总各主机已开启的定时任务数量
    LaunchedEffect(onlineKey) {
        var total = 0
        var anyRead = false
        for ((host, st) in hostPairs) {
            if (st.linkVisual != HostLinkVisual.Online) continue
            runCatching { host.client.routines() }.onSuccess { list ->
                anyRead = true
                total += list.routines.count { it.state is Routine.State.On }
            }
        }
        activeRoutinesCount = if (anyRead) total else null
    }

    // 快捷跳转的目标主机：优先顶栏筛选主机，其次首台在线主机，再次首台主机
    val targetHostPair = remember(hostPairs, ui.hostFilter) {
        ui.hostFilter?.let { id -> hostPairs.firstOrNull { it.first.id == id } }
            ?: hostPairs.firstOrNull { it.second.linkVisual == HostLinkVisual.Online }
            ?: hostPairs.firstOrNull()
    }

    // 按与用量页一致的筛选与归并口径统计最满的套餐限额窗口（用于 Usage 行尾预览）
    val fullestLimit = remember(hostPairs, ui.hostFilter, ui.planLimitDisplayMode, nowMs, langVersion) {
        pickFullestPlanLimit(
            hosts = hostPairs.map { (host, st) -> HostPlanSnapshot(hostId = host.id, agents = st.agents) },
            displayMode = ui.planLimitDisplayMode,
            nowMs = nowMs,
            hostFilter = ui.hostFilter,
        )
    }

    val signedInAccount = accountStatus.accountOrNull
    val isSigningIn = accountStatus is AccountStatus.SigningIn
    val availableUpdate by app.updater.availableRelease.collectAsState()
    val updateState by app.updater.state.collectAsState()
    val themeStore = rememberThemeStore()
    val themeState by themeStore.state.collectAsState()

    LaunchedEffect(onlineKey) {
        themeStore.refresh(themeStore.targetHost(app))
    }

    val relayUse = remember(ui.localMode, ui.relayEnabled, signedInAccount, hostPairs, relaySnapshot, app.regions.main) {
        RelayUse.summarize(
            isSignedIn = signedInAccount != null,
            kettuRelayOn = ui.relayEnabled && !ui.localMode,
            hosts = hostPairs.map { (host, st) ->
                RelayHostSnapshot(
                    state = if (st.linkVisual == HostLinkVisual.Online) {
                        com.anzhiyu.yuyucode.kit.remote.ConnectionState.Online
                    } else {
                        com.anzhiyu.yuyucode.kit.remote.ConnectionState.Offline()
                    },
                    reach = st.reach ?: host.remote?.reachState?.value,
                    ownRelay = st.ownRelay ?: host.ownRelayEndpoint?.url,
                    ownRelays = st.ownRelays.map { it.url },
                    usesKettuRelay = st.usesKettuRelay,
                )
            },
            main = app.regions.main,
            isOfficialOrigin = { relaySnapshot.isKnownOrigin(it) },
        )
    }

    // Connection row trailing summary using dual-relay aware RelayUse and localized RelayDisplay names.
    val relaySummaryText = remember(relayUse, relaySnapshot, hostPairs, langVersion, app.regions.main) {
        fun matchingReachFor(origin: String): HostReach.Relay? {
            val normalizedTarget = Relay.origin(origin) ?: origin
            return hostPairs.firstNotNullOfOrNull { (host, st) ->
                if (st.linkVisual != HostLinkVisual.Online) return@firstNotNullOfOrNull null
                val r = (st.reach ?: host.remote?.reachState?.value) as? HostReach.Relay ?: return@firstNotNullOfOrNull null
                val norm = Relay.origin(r.origin) ?: r.origin
                r.takeIf { norm == normalizedTarget }
            }
        }
        when (val s = relayUse.summary) {
            RelayUse.Summary.SignedOut -> YuyuStrings.t("Needs an account")
            RelayUse.Summary.Off -> YuyuStrings.t("Off")
            is RelayUse.Summary.Yuyu -> {
                val origin = s.origins.firstOrNull()
                if (origin == null) {
                    YuyuStrings.t("Connected")
                } else {
                    val matched = matchingReachFor(origin)
                    val regionName = RelayDisplay.resolveOfficialRelayRegionName(
                        origin = origin,
                        snapshot = relaySnapshot,
                        main = app.regions.main,
                        regionHint = matched?.region,
                        regionNames = matched?.regionNames ?: emptyMap(),
                    )
                    val rtt = relaySnapshot.roundTripFor(origin)
                    if (rtt != null) "$regionName · $rtt ms" else regionName
                }
            }
            is RelayUse.Summary.Own -> {
                val origin = s.origins.firstOrNull()
                if (origin == null) {
                    YuyuStrings.t("Connected")
                } else {
                    val name = OwnRelay.name(origin)
                    val rtt = relaySnapshot.ownRoundTripFor(origin)
                    when {
                        s.origins.size > 1 -> "$name +${s.origins.size - 1}"
                        rtt != null -> "$name · $rtt ms"
                        else -> name
                    }
                }
            }
            is RelayUse.Summary.Both -> {
                val kOrigin = s.kettu.firstOrNull()
                val oOrigin = s.own.firstOrNull()
                if (kOrigin != null && oOrigin != null) {
                    val matched = matchingReachFor(kOrigin)
                    val kName = RelayDisplay.resolveOfficialRelayRegionName(
                        origin = kOrigin,
                        snapshot = relaySnapshot,
                        main = app.regions.main,
                        regionHint = matched?.region,
                        regionNames = matched?.regionNames ?: emptyMap(),
                    )
                    "$kName + ${OwnRelay.name(oOrigin)}"
                } else {
                    YuyuStrings.t("Connected")
                }
            }
            RelayUse.Summary.Unreachable -> YuyuStrings.t("Can't reach")
            RelayUse.Summary.Standby -> YuyuStrings.t("Not in use")
        }
    }

    SettingsLazyPage(
        title = YuyuStrings.t("You"),
        onBack = onBack,
    ) {
            // 0. Certificate change or company settings alerts (gated behind TEAM_INSTANCES)
            if (YuyuBrand.TEAM_INSTANCES) {
                ui.pendingCertificateChange?.let { change ->
                    item(key = "you_cert_changed") {
                        ServerAlertBanner(
                            title = YuyuInstanceStrings.tf("%@’s certificate changed", change.serverName),
                            body = YuyuInstanceStrings.t(
                                "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.",
                            ),
                            actionLabel = YuyuInstanceStrings.t("Review certificate"),
                            danger = true,
                            onAction = { onNavigate(AppRoute.VerifyServerCertificate(change.instanceKey)) },
                        )
                    }
                }
                if (ui.instancePolicy.blocks.isNotEmpty()) {
                    item(key = "you_policy_blocked") {
                        ServerAlertBanner(
                            title = if (ui.instancePolicy.upgradeRequired != null) {
                                YuyuInstanceStrings.t("Update Yuyu Code first")
                            } else {
                                YuyuInstanceStrings.tf("%@’s settings need an update", ui.activeInstance.name)
                            },
                            body = ui.instancePolicy.blocks.joinToString("\n") {
                                describePolicyBlock(it, ui.activeInstance.name)
                            },
                            actionLabel = YuyuInstanceStrings.t("Servers"),
                            danger = false,
                            onAction = { onNavigate(AppRoute.Servers) },
                        )
                    }
                }
            }

            // 1. Top account card + GitHub Star card (hidden on private company servers)
            item(key = "you_account_and_star") {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (signedInAccount != null) {
                        YouSignedInAccountCard(
                            account = signedInAccount,
                            instance = ui.activeInstance,
                            onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Account)) },
                        )
                    } else {
                        YouSignInPromptCard(
                            localMode = ui.localMode,
                            signingIn = isSigningIn,
                            signedOutReason = (accountStatus as? AccountStatus.SignedOut)?.reason,
                            instance = ui.activeInstance,
                            policy = ui.instancePolicy,
                            onSignIn = {
                                scope.launch {
                                    val result = app.signInWithBrowser(activity)
                                    val failed = (result as? AccountStatus.SignedOut)?.failure
                                    if (failed != null) signInFailure = failed
                                }
                            },
                            onCancelSignIn = {
                                app.cancelPendingOAuth()
                                scope.launch { app.account.cancelSignIn() }
                            },
                        )
                    }

                    AnimatedVisibility(
                        visible = !ui.starDismissed && ui.instancePolicy.allowOfficialWebLinks,
                        enter = fadeIn() + expandVertically(),
                        exit = fadeOut() + shrinkVertically(),
                    ) {
                        YouGitHubStarCard(
                            thanked = starThanked,
                            onStarClick = { pendingExternalUrl = KETTU_GITHUB_URL },
                            onDismiss = { app.dismissStar() },
                        )
                    }
                }
            }

            // 1.5 Active Server selector (gated behind default-off TEAM_INSTANCES flag)
            if (YuyuBrand.TEAM_INSTANCES) {
                item(key = "you_server") {
                    val activeInst = ui.activeInstance
                    SettingsGroupSection(
                        header = YuyuInstanceStrings.t("Server"),
                    ) {
                        SettingsItemRow(
                            title = if (activeInst.isOfficial) {
                                YuyuInstanceStrings.t("Yuyu Code official service")
                            } else {
                                activeInst.name
                            },
                            subtitle = if (ui.pendingCertificateChange != null) {
                                YuyuInstanceStrings.t("Certificate changed · Check again")
                            } else if (activeInst.isInternalOnly) {
                                "${activeInst.hostLabel} · ${YuyuInstanceStrings.t("Internet off")}"
                            } else {
                                activeInst.hostLabel
                            },
                            icon = if (activeInst.isOfficial) YuyuIcon.Globe else YuyuIcon.ServerStack,
                            value = YuyuInstanceStrings.t("Switch"),
                            showChevron = true,
                            onClick = { onNavigate(AppRoute.Servers) },
                        )
                    }
                }
            }

            // 2. Computers 电脑分区
            item(key = "you_computers") {
                val otherFootnote = if (ui.otherAccountHostCount > 0) {
                    if (YuyuStrings.isChinese()) {
                        "另有 ${ui.otherAccountHostCount} 台其他账号下的电脑已隐藏。"
                    } else {
                        "${ui.otherAccountHostCount} computer(s) under another account are hidden."
                    }
                } else {
                    null
                }
                SettingsGroupSection(
                    header = YuyuStrings.t("Computers"),
                    footer = otherFootnote,
                ) {
                    hostPairs.forEachIndexed { idx, (host, hostUi) ->
                        if (idx > 0) SettingsRowDivider()
                        val visualLink = hostUi.effectiveLinkVisual()
                        val badge = hostUi.updateBadge()
                        SettingsItemRow(
                            title = hostUi.name,
                            leading = {
                                HostSystemIcon(
                                    system = hostUi.platform,
                                    size = 20.dp,
                                    tint = if (visualLink == HostLinkVisual.Offline) colors.ink3 else colors.ink,
                                )
                            },
                            trailing = {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    if (badge != null) {
                                        val isFox = badge.tone == com.anzhiyu.yuyucode.android.app.HostUpdateBadge.Tone.Fox
                                        YuyuTag(
                                            text = badge.label,
                                            color = if (isFox) colors.att else colors.primaryInk,
                                            background = if (isFox) colors.attTint else colors.primaryBg,
                                        )
                                    }
                                    ConnectionStatusDot(state = visualLink, size = 7.dp)
                                    Text(
                                        text = formatHostReachShort(hostUi, relaySnapshot, app.regions.main),
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                        maxLines = 1,
                                        softWrap = false,
                                    )
                                }
                            },
                            showChevron = true,
                            onClick = { onNavigate(AppRoute.Host(host.id)) },
                        )
                    }
                    if (hostPairs.isNotEmpty()) {
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = YuyuStrings.t("All computers"),
                            icon = YuyuIcon.Computer,
                            value = hostPairs.size.toString(),
                            showChevron = true,
                            onClick = { onNavigate(AppRoute.Hosts) },
                        )
                        SettingsRowDivider()
                    }
                    SettingsItemRow(
                        title = YuyuStrings.t("Add a computer…"),
                        icon = YuyuIcon.Plus,
                        iconTint = colors.control,
                        titleColor = colors.control,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.AddComputer) },
                    )
                }
            }

            // 3. On your computer(s) shortcuts
            if (targetHostPair != null) {
                val (targetHost, targetHostUi) = targetHostPair
                item(key = "you_on_computers") {
                    val totalBots = remember(hostPairs) { hostPairs.sumOf { it.second.bots.size } }
                    val totalBotWaiting = remember(hostPairs) {
                        hostPairs.sumOf { pair -> pair.second.bots.sumOf { it.needsYouCount } }
                    }
                    SettingsGroupSection(
                        header = if (hostPairs.size == 1) {
                            if (YuyuStrings.isChinese()) "在你的电脑上" else "On your computer"
                        } else {
                            YuyuStrings.t("On your computers")
                        },
                    ) {
                        SettingsItemRow(
                            title = YuyuStrings.t("Bots"),
                            subtitle = if (totalBotWaiting > 0) {
                                YuyuStrings.tf("%lld waiting for approval", totalBotWaiting)
                            } else {
                                null
                            },
                            icon = YuyuIcon.Bot,
                            value = if (totalBots > 0) totalBots.toString() else null,
                            valueColor = if (totalBotWaiting > 0) colors.att else colors.ink2,
                            showChevron = true,
                            onClick = { onNavigate(AppRoute.Bots) },
                        )
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = YuyuStrings.t("Marketplace"),
                            subtitle = if (!ui.instancePolicy.allowPublicMarketplace) {
                                YuyuInstanceStrings.t("Unavailable on company server")
                            } else {
                                null
                            },
                            icon = YuyuIcon.Marketplace,
                            showChevron = true,
                            onClick = { onNavigate(AppRoute.Marketplace(targetHost.id)) },
                        )
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = YuyuStrings.t("Routines"),
                            icon = YuyuIcon.Routines,
                            value = activeRoutinesCount?.let { count ->
                                if (YuyuStrings.isChinese()) "$count 个开启" else "$count on"
                            },
                            showChevron = true,
                            onClick = { onNavigate(AppRoute.Routines(null)) },
                        )
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = YuyuStrings.t("Usage"),
                            icon = YuyuIcon.Usage,
                            trailing = fullestLimit?.let { info ->
                                {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        ConcentricLimitRings(
                                            ratios = listOf(info.ratio),
                                            size = 16.dp,
                                            strokeWidth = 2.4.dp,
                                            showRemaining = info.showRemaining,
                                        )
                                        Text(
                                            text = info.label,
                                            style = YuyuType.facts,
                                            color = colors.ink2,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f, fill = false),
                                        )
                                    }
                                }
                            },
                            showChevron = true,
                            onClick = { onNavigate(AppRoute.Usage(null)) },
                        )
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = if (YuyuStrings.isChinese()) "电脑设置" else "Host settings",
                            icon = YuyuIcon.Settings,
                            trailing = {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    HostSystemIcon(system = targetHostUi.platform, size = 14.dp, tint = colors.ink2)
                                    Text(
                                        text = targetHostUi.name,
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                }
                            },
                            showChevron = true,
                            onClick = { onNavigate(AppRoute.HostSettings(targetHost.id)) },
                        )
                    }
                }
            }

            // 4. This device（这台设备）
            item(key = "you_this_device") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "这台设备" else "This device",
                ) {
                    SettingsItemRow(
                        title = YuyuStrings.t("Name"),
                        icon = YuyuIcon.Phone,
                        value = effectiveDeviceName(ui.chosenDeviceName),
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Name)) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Input"),
                        icon = YuyuIcon.Keyboard,
                        value = ui.runningSendMode.localizedLabel(),
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Input)) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = if (YuyuStrings.isChinese()) "语音输入" else "Voice input",
                        icon = YuyuIcon.Mic,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.VoiceInput)) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Notifications"),
                        icon = YuyuIcon.Bell,
                        value = if (notificationsAllowed) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Notifications)) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Appearance"),
                        icon = YuyuIcon.Appearance,
                        value = if (themeState.isBuiltin) {
                            ui.appearance.localizedName()
                        } else {
                            "${themeState.activeThemeName} · ${ui.appearance.localizedName()}"
                        },
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Appearance)) },
                    )
                    // Kettu's other icons are its fox, so the row shows only when YuyuBrand offers them.
                    if (YuyuBrand.PICKS_APP_ICON) SettingsRowDivider()
                    if (YuyuBrand.PICKS_APP_ICON) SettingsItemRow(
                        title = YuyuStrings.t("App icon"),
                        icon = YuyuIcon.Apps,
                        trailing = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(7.dp),
                            ) {
                                AppIconPreviewBadge(icon = ui.appIcon, size = 22.dp, cornerRadius = 6.dp)
                                Text(
                                    text = ui.appIcon.localizedLabel(),
                                    style = YuyuType.facts.copy(fontSize = 14.sp),
                                    color = colors.ink2,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                            }
                        },
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.AppIcon)) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Language"),
                        icon = YuyuIcon.Language,
                        value = shownLanguageLabel(ui.language),
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.Language) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = if (YuyuStrings.isChinese()) "安全与生物锁" else "Security",
                        icon = YuyuIcon.Lock,
                        value = if (lockEnabled) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Security)) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Storage"),
                        icon = YuyuIcon.Database,
                        value = totalStorageBytes?.let { formatByteSize(it) } ?: "…",
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Storage)) },
                    )
                }
            }

            // 5. Connection relay & routing
            item(key = "you_connection") {
                val deviceWord = if (YuyuStrings.isChinese()) "设备" else "device"
                val connFooter = if (signedInAccount == null) {
                    if (relayUse.hasOwnRelay) {
                        YuyuStrings.tf(
                            "Without an account this %@ uses your computers' own relays or your own network, and gets no notifications.",
                            deviceWord,
                        )
                    } else {
                        YuyuStrings.tf(
                            "Without an account this %@ reaches your computers on your own network or VPN only, and gets no notifications.",
                            deviceWord,
                        )
                    }
                } else {
                    null
                }
                SettingsGroupSection(
                    header = YuyuStrings.t("Connection"),
                    footer = connFooter,
                ) {
                    SettingsItemRow(
                        title = YuyuStrings.t("Relay"),
                        icon = YuyuIcon.Relay,
                        value = relaySummaryText,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Connection)) },
                    )
                }
            }

            // 6. About & Support 关于与支持
            item(key = "you_about_support") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "支持与关于" else "About & Support",
                ) {
                    SettingsItemRow(
                        title = YuyuStrings.t("Report a problem"),
                        icon = YuyuIcon.Bug,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.PhoneReport(includeCrash = false)) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Help"),
                        icon = YuyuIcon.Help,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Help)) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("What's new"),
                        icon = YuyuIcon.Sparkles,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.WhatsNew)) },
                    )
                    if (ui.instancePolicy.allowUpdateChecks) {
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = if (YuyuStrings.isChinese()) "检查更新" else "Check for updates",
                            subtitle = when {
                                availableUpdate != null -> if (YuyuStrings.isChinese()) {
                                    "发现新版本 v${availableUpdate!!.version}"
                                } else {
                                    "v${availableUpdate!!.version} is ready"
                                }
                                updateState is com.anzhiyu.yuyucode.android.system.AppUpdateState.Checking ->
                                    if (YuyuStrings.isChinese()) "正在检查新版本…" else "Checking…"
                                updateState is com.anzhiyu.yuyucode.android.system.AppUpdateState.UpToDate ->
                                    if (YuyuStrings.isChinese()) "已是最新版本" else "Up to date"
                                else -> null
                            },
                            icon = YuyuIcon.Download,
                            iconTint = if (availableUpdate != null) colors.primaryInk else colors.iconInk,
                            trailing = if (availableUpdate != null) {
                                {
                                    YuyuTag(
                                        text = "v${availableUpdate!!.version}",
                                        color = colors.primaryInk,
                                        background = colors.primaryBg,
                                    )
                                }
                            } else null,
                            showChevron = true,
                            onClick = {
                                if (availableUpdate != null) {
                                    app.updater.openDialog()
                                } else {
                                    app.updater.checkForUpdates(manual = true)
                                }
                            },
                        )
                    }
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("About Kettu"),
                        icon = YuyuIcon.Info,
                        value = BuildConfig.VERSION_NAME,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.About)) },
                    )
                }
            }

            // 7. Bottom sign-out (company servers sign out directly without extra prompt)
            if (signedInAccount != null) {
                item(key = "you_sign_out") {
                    SettingsGroupSection {
                        SettingsItemRow(
                            title = if (ui.activeInstance.isSelfHosted) {
                                YuyuInstanceStrings.t("Sign out of company account")
                            } else {
                                YuyuStrings.t("Sign out")
                            },
                            icon = YuyuIcon.Logout,
                            iconTint = colors.dangerStrong,
                            titleColor = colors.dangerStrong,
                            onClick = {
                                if (ui.activeInstance.isSelfHosted) {
                                    scope.launch { app.account.signOut() }
                                } else {
                                    confirmingSignOut = true
                                }
                            },
                        )
                    }
                }
            }
    }

    // 退出登录二次确认弹窗
    if (confirmingSignOut) {
        SignOutConfirmDialog(
            onConfirm = {
                confirmingSignOut = false
                scope.launch {
                    app.account.signOut()
                    app.showToast(if (YuyuStrings.isChinese()) "已退出登录" else "Signed out")
                }
            },
            onDismiss = { confirmingSignOut = false },
        )
    }

    // 登录失败提示弹窗
    signInFailure?.let { failure ->
        AlertDialog(
            onDismissRequest = { signInFailure = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.t("Couldn't sign in"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = failure.localizedNotice(),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(onClick = { signInFailure = null }) {
                    Text(YuyuStrings.t("OK"), color = colors.control)
                }
            },
            dismissButton = if (failure == SignInFailure.DEVICE_LIMIT) {
                {
                    TextButton(
                        onClick = {
                            signInFailure = null
                            pendingExternalUrl = app.account.page("/account/devices/")
                        },
                    ) {
                        Text(YuyuStrings.t("Manage devices on kettu.sh"), color = colors.control)
                    }
                }
            } else {
                null
            },
        )
    }

    // 外链安全确认弹窗（SEC-6）
    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                if (url == KETTU_GITHUB_URL) starThanked = true
                openExternalUrl(activity, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

/** 已登录状态下的顶部账号卡片（头像、名称、套餐或公司角色胶囊、邮箱与设备/云存储进度条）。 */
@Composable
private fun YouSignedInAccountCard(
    account: SignedInAccount,
    instance: ServerInstance = ServerInstance.official(),
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        cornerRadius = 16.dp,
        padding = PaddingValues(14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val shownName = if (instance.isSelfHosted) {
                account.profile.name?.takeIf { it.isNotBlank() } ?: YuyuInstanceStrings.t("Company account")
            } else {
                account.profile.displayName
            }
            AccountAvatarView(
                name = shownName,
                avatarUrl = account.profile.avatarUrl,
                size = 54.dp,
                accountId = account.profile.id,
            )
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = shownName,
                        style = YuyuType.navTitle.copy(fontSize = 18.sp),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (instance.isSelfHosted && account.instanceAdmin) {
                        YuyuTag(
                            text = YuyuInstanceStrings.t("Admin"),
                            color = colors.primaryInk,
                            background = colors.primaryBg,
                        )
                    } else if (!instance.isSelfHosted) {
                        account.plan?.let { plan ->
                            YuyuTag(
                                text = plan.name,
                                color = colors.primaryInk,
                                background = colors.primaryBg,
                            )
                        }
                    }
                }
                if (instance.isSelfHosted) {
                    Text(
                        text = YuyuInstanceStrings.tf("Company account on %@", instance.name),
                        style = YuyuType.facts.copy(fontSize = 13.5.sp),
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else if (account.profile.name != null && account.profile.email.isNotBlank()) {
                    Text(
                        text = account.profile.email,
                        style = YuyuType.facts.copy(fontSize = 14.sp),
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
        }

        val plan = account.plan
        val usage = account.usage
        if (plan != null && usage != null) {
            Spacer(Modifier.height(14.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                val maxDevicesLabel = plan.maxDevices?.toString() ?: "∞"
                val devicesValue = if (YuyuStrings.isChinese()) {
                    "${usage.devices} / $maxDevicesLabel"
                } else {
                    "${usage.devices} of $maxDevicesLabel"
                }
                val devicesFraction = plan.maxDevices?.let {
                    usage.devices.toFloat() / it.coerceAtLeast(1).toFloat()
                } ?: if (usage.devices > 0) 0.12f else 0f
                AccountLimitBarView(
                    title = YuyuStrings.t("Devices"),
                    value = devicesValue,
                    fraction = devicesFraction,
                    modifier = Modifier.weight(1f),
                )
                if ((YuyuBrand.CLOUD_SYNC || YuyuBrand.CLOUD_SHARING) && plan.storageBytes > 0) {
                    AccountLimitBarView(
                        title = YuyuStrings.t("Cloud storage"),
                        value = formatPlanStorage(usage.storageBytes, plan.storageBytes),
                        fraction = usage.storageBytes.toFloat() / plan.storageBytes.coerceAtLeast(1L).toFloat(),
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

/** 未登录或本地模式下的顶部登录卡片（支持官方托管与公司自建服务器）。 */
@Composable
private fun YouSignInPromptCard(
    localMode: Boolean,
    signingIn: Boolean,
    signedOutReason: SignedOutReason?,
    instance: ServerInstance = ServerInstance.official(),
    policy: EffectiveInstancePolicy? = null,
    onSignIn: () -> Unit,
    onCancelSignIn: () -> Unit,
) {
    val colors = Palette.colors
    val signInAllowed = policy?.canOperate ?: true
    YuyuCard(
        modifier = Modifier.fillMaxWidth(),
        cornerRadius = 16.dp,
        padding = PaddingValues(14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (instance.isSelfHosted) {
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.ServerStack, size = 24.dp, tint = colors.ink)
                }
            } else {
                YuyuBrandIcon(size = 48.dp, elevated = false)
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = if (instance.isSelfHosted) {
                            when (signedOutReason) {
                                SignedOutReason.EXPIRED -> YuyuInstanceStrings.tf("Your %@ sign-in expired", instance.name)
                                SignedOutReason.DISABLED -> YuyuInstanceStrings.tf("Your %@ account is turned off", instance.name)
                                else -> YuyuInstanceStrings.tf("Sign in to %@", instance.name)
                            }
                        } else {
                            YuyuStrings.t("Sign in to Kettu")
                        },
                        style = YuyuType.navTitle.copy(fontSize = 18.sp),
                        color = colors.ink,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (!instance.isSelfHosted && localMode) {
                        YuyuTag(
                            text = if (YuyuStrings.isChinese()) "本地模式" else "Local",
                            color = colors.info,
                            background = colors.infoTint,
                        )
                    }
                }
                Text(
                    text = if (instance.isSelfHosted) {
                        when (signedOutReason) {
                            SignedOutReason.EXPIRED -> YuyuInstanceStrings.t(
                                "Your company asks you to sign in again from time to time. Choose Sign in and confirm in your browser.",
                            )
                            SignedOutReason.DISABLED -> YuyuInstanceStrings.t(
                                "Ask your company’s IT. Your own computers and sessions aren’t affected.",
                            )
                            else -> YuyuInstanceStrings.t("Use your company account, in your browser.")
                        }
                    } else if (YuyuStrings.isChinese()) {
                        "在任何网络下都能连回你的电脑，并在智能体等你时收到通知。"
                    } else {
                        "Reach your computers from any network, and hear from them when an agent needs you."
                    },
                    style = YuyuType.facts.copy(fontSize = 13.5.sp),
                    color = colors.ink3,
                )
            }
        }

        if (signedOutReason != null && (!instance.isSelfHosted || signedOutReason != SignedOutReason.EXPIRED)) {
            Spacer(Modifier.height(10.dp))
            Text(
                text = signedOutReason.localizedNotice(),
                style = YuyuType.facts,
                color = colors.att,
            )
        }

        Spacer(Modifier.height(12.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            YuyuButton(
                text = if (signingIn) {
                    if (YuyuStrings.isChinese()) "正在浏览器中登录…" else "Signing in…"
                } else if (instance.isSelfHosted) {
                    YuyuInstanceStrings.t("Sign in")
                } else {
                    if (YuyuStrings.isChinese()) "使用鱼鱼 Code 账号登录" else "Sign in with Yuyu Code"
                },
                icon = if (signingIn) null else YuyuIcon.User,
                enabled = !signingIn && signInAllowed,
                onClick = onSignIn,
                modifier = Modifier.weight(1f),
            )
            if (signingIn) {
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuButtonStyle.Subtle,
                    onClick = onCancelSignIn,
                )
            }
        }
    }
}

private fun formatSelfHostedRemaining(expiresAtMs: Long?): String? {
    if (expiresAtMs == null || expiresAtMs <= 0L) return null
    val remainMs = expiresAtMs - System.currentTimeMillis()
    if (remainMs <= 0L) return YuyuInstanceStrings.t("Sign in again")
    val mins = ((remainMs + 59_999L) / 60_000L).toInt()
    return if (mins <= 1) {
        YuyuInstanceStrings.t("Session expires soon")
    } else {
        YuyuInstanceStrings.tf("Session expires in %d min", mins)
    }
}

/** 温和 GitHub Star 卡片（带柔和狐狸橙底部径向辉光、关闭按钮与外链确认）。 */
@Composable
private fun YouGitHubStarCard(
    thanked: Boolean,
    onStarClick: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(16.dp)
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.card)
            .background(
                Brush.radialGradient(
                    colors = listOf(
                        colors.fox.copy(alpha = if (thanked) 0.22f else 0.14f),
                        Color.Transparent,
                    ),
                    center = Offset(500f, 360f),
                    radius = 520f,
                ),
            )
            .border(0.5.dp, colors.line, shape)
            .padding(14.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Github, size = 18.dp, tint = colors.ink)
                Text(
                    text = YuyuBrand.REPOSITORY,
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                Box(
                    modifier = Modifier
                        .size(26.dp)
                        .clip(CircleShape)
                        .background(colors.subtle)
                        .clickable(onClick = onDismiss),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Close, size = 13.dp, tint = colors.ink3)
                }
            }

            if (thanked) {
                Text(
                    text = YuyuStrings.t("Thanks for the star!"),
                    style = YuyuType.body.copy(fontWeight = FontWeight.Medium),
                    color = colors.fox,
                )
            } else {
                Text(
                    text = buildAnnotatedString {
                        if (YuyuStrings.isChinese()) {
                            append("如果你喜欢鱼鱼 Code，欢迎在 GitHub 上 ")
                            withStyle(SpanStyle(color = colors.fox, fontWeight = FontWeight.Medium)) {
                                append("点一颗 Star。")
                            }
                        } else {
                            append("If you like Yuyu Code, ")
                            withStyle(SpanStyle(color = colors.fox, fontWeight = FontWeight.Medium)) {
                                append("give it a star.")
                            }
                        }
                    },
                    style = YuyuType.body,
                    color = colors.ink,
                )
            }

            YuyuButton(
                text = if (thanked) YuyuStrings.t("Starred") else YuyuStrings.t("Star Kettu on GitHub"),
                icon = if (thanked) YuyuIcon.StarFill else YuyuIcon.Star,
                style = if (thanked) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                onClick = onStarClick,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

internal data class FullestLimitInfo(
    val ratio: Float,
    val label: String,
    val showRemaining: Boolean,
)

/**
 * 复用 `yuyu-kit` 共享的限额汇总函数计算设置页「用量」行尾预览：
 * 与用量详情页共用 `hostFilter`、`listedAgents()`、`PlanReadings`、供应商限额及 `cardWindows(nowMs)` 过期归零逻辑。
 */
internal fun pickFullestPlanLimit(
    hosts: List<HostPlanSnapshot>,
    displayMode: PlanLimitDisplayMode = PlanLimitDisplayMode.USED,
    nowMs: Double = System.currentTimeMillis().toDouble(),
    hostFilter: String? = null,
): FullestLimitInfo? {
    val fullest = pickKitFullestPlanLimit(
        hosts = hosts,
        nowMs = nowMs,
        hostFilter = hostFilter,
    ) ?: return null
    val window = fullest.window
    val effectiveUsed = if (window.reached) 100 else window.percent.coerceIn(0, 100)
    val shownInt = window.shownPercent(displayMode)
    val label = if (displayMode == PlanLimitDisplayMode.LEFT) {
        YuyuStrings.tf("%lld%% left · %@", shownInt, fullest.label)
    } else {
        "$shownInt% · ${fullest.label}"
    }
    return FullestLimitInfo(
        ratio = effectiveUsed / 100f,
        label = label,
        showRemaining = displayMode.showsRemaining,
    )
}

internal fun RunningSendMode.localizedLabel(): String = when (this) {
    RunningSendMode.QUEUE -> YuyuStrings.t("Queue")
    RunningSendMode.STEER -> YuyuStrings.t("Send now")
}

private fun formatHostReachShort(
    hostUi: HostUiState,
    snapshot: RelayRegionService.Snapshot,
    main: String = Relay.MAIN,
): String = hostUi.displayConnectionShort(snapshot, main)

// ============================================================================
// 2. YouSubPageScreen：全部 10 个设置子页面总分发入口
// ============================================================================

@Composable
fun YouSubPageScreen(
    app: AppModel,
    activity: AppCompatActivity,
    page: YouSubPage,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recompose = langVersion

    when (page) {
        YouSubPage.Account -> YuyuProtectedSurface {
            AccountSettingsSubScreen(app = app, activity = activity, onBack = onBack)
        }
        YouSubPage.Name -> DeviceNameSettingsSubScreen(app = app, onBack = onBack)
        YouSubPage.Connection -> ConnectionSettingsSubScreen(app = app, onBack = onBack, onNavigate = onNavigate)
        YouSubPage.Input -> InputSettingsSubScreen(app = app, onBack = onBack)
        YouSubPage.VoiceInput -> YuyuProtectedSurface {
            VoiceSettingsScreen(model = app, onBack = onBack)
        }
        YouSubPage.Notifications -> NotificationsSettingsSubScreen(
            app = app,
            activity = activity,
            onBack = onBack,
            onNavigate = onNavigate,
        )
        YouSubPage.Appearance -> AppearanceSettingsSubScreen(app = app, onBack = onBack, onNavigate = onNavigate)
        YouSubPage.AppIcon -> AppIconSettingsSubScreen(app = app, onBack = onBack)
        YouSubPage.Security -> YuyuProtectedSurface {
            SecuritySettingsSubScreen(app = app, activity = activity, onBack = onBack)
        }
        YouSubPage.Storage -> StorageSettingsSubScreen(app = app, onBack = onBack)
        YouSubPage.Help -> HelpSettingsSubScreen(app = app, activity = activity, onBack = onBack, onNavigate = onNavigate)
        YouSubPage.WhatsNew -> WhatsNewSettingsSubScreen(app = app, activity = activity, onBack = onBack)
        YouSubPage.About -> AboutSettingsSubScreen(app = app, activity = activity, onBack = onBack, onNavigate = onNavigate)
        YouSubPage.Acknowledgements -> AcknowledgementsSettingsSubScreen(app = app, activity = activity, onBack = onBack)
    }
}

// ============================================================================
// Device Name sub-screen (1:1 parity with iOS DeviceNameSettingView)
// ============================================================================

@Composable
private fun DeviceNameSettingsSubScreen(
    app: AppModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    val suggestedName = remember { Build.MODEL?.trim()?.takeIf { it.isNotEmpty() } ?: "Android" }
    val currentEffective = effectiveDeviceName(ui.chosenDeviceName)
    var draft by remember(ui.chosenDeviceName) { mutableStateOf(currentEffective) }
    val cleaned = remember(draft) { draft.trim().replace(Regex("\\s+"), " ").takeIf { it.isNotEmpty() } }
    val canSave = cleaned != null && cleaned != currentEffective
    val deviceWord = if (YuyuStrings.isChinese()) "设备" else "device"

    fun save() {
        val value = cleaned ?: return
        app.setChosenDeviceName(if (value == suggestedName) null else value)
        app.showToast(if (YuyuStrings.isChinese()) "设备名称已更新" else "Device name updated")
        onBack()
    }

    SettingsLazyPage(
        title = YuyuStrings.t("Name"),
        onBack = onBack,
        topPadding = 16.dp,
        itemSpacing = 16.dp,
        trailing = {
            TextButton(
                onClick = ::save,
                enabled = canSave,
            ) {
                Text(
                    text = YuyuStrings.t("Save"),
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = if (canSave) colors.control else colors.faint,
                )
            }
        },
    ) {
            item(key = "device_name_input") {
                SettingsGroupSection(
                    footer = YuyuStrings.tf(
                        "Computers you pair with from now on show this name. To change it on a computer this %@ already reaches, open that computer's page.",
                        deviceWord,
                    ),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(modifier = Modifier.weight(1f)) {
                            if (draft.isEmpty()) {
                                Text(
                                    text = suggestedName,
                                    style = YuyuType.body,
                                    color = colors.faint,
                                )
                            }
                            BasicTextField(
                                value = draft,
                                onValueChange = { draft = it.take(64) },
                                singleLine = true,
                                textStyle = YuyuType.body.copy(color = colors.ink),
                                cursorBrush = SolidColor(colors.control),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        if (draft.isNotEmpty()) {
                            Box(
                                modifier = Modifier
                                    .size(24.dp)
                                    .clip(CircleShape)
                                    .background(colors.subtle)
                                    .clickable { draft = "" },
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Close, size = 13.dp, tint = colors.ink3)
                            }
                        }
                    }
                }
            }

            if (ui.chosenDeviceName != null) {
                item(key = "device_name_reset") {
                    SettingsGroupSection {
                        SettingsItemRow(
                            title = if (YuyuStrings.isChinese()) "恢复默认名称" else "Reset to default",
                            value = suggestedName,
                            icon = YuyuIcon.Refresh,
                            onClick = {
                                app.setChosenDeviceName(null)
                                app.showToast(if (YuyuStrings.isChinese()) "已恢复默认名称" else "Reset to default name")
                                onBack()
                            },
                        )
                    }
                }
            }
    }
}

// ============================================================================
// Device-local Input & Send preferences (1:1 parity with iOS InputSettingsView)
// ============================================================================

@Composable
private fun InputSettingsSubScreen(
    app: AppModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    val deviceWord = if (YuyuStrings.isChinese()) "设备" else "device"

    SettingsLazyPage(
        title = YuyuStrings.t("Input"),
        onBack = onBack,
        horizontalPadding = 0.dp,
        topPadding = 12.dp,
    ) {
            item(key = "input_keyboard") {
                SettingsGroupSection(
                    header = YuyuStrings.t("Keyboard"),
                    footer = YuyuStrings.t(
                        "When on, the keyboard's Return key becomes Send and submits your message. With a hardware keyboard, press Return to send and Shift+Return for a new line. When off, Return inserts a new line.",
                    ),
                ) {
                    SettingsItemRow(
                        title = YuyuStrings.t("Send with Return"),
                        icon = YuyuIcon.Send,
                        trailing = {
                            YuyuSwitch(
                                checked = ui.returnToSend,
                                onCheckedChange = { app.setReturnToSend(it) },
                            )
                        },
                        onClick = { app.setReturnToSend(!ui.returnToSend) },
                    )
                }
            }

            item(key = "input_running_send") {
                SettingsGroupSection(
                    header = YuyuStrings.t("While a turn is running"),
                    footer = YuyuStrings.tf(
                        "Applies only on this %@. Hold the Send button to choose the other action for a single message. Agents that cannot steer still queue.",
                        deviceWord,
                    ),
                ) {
                    SettingsItemRow(
                        title = YuyuStrings.t("Queue"),
                        subtitle = YuyuStrings.t("Waits in the queue until this turn ends."),
                        trailing = {
                            if (ui.runningSendMode == RunningSendMode.QUEUE) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                            }
                        },
                        onClick = { app.setRunningSendMode(RunningSendMode.QUEUE) },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Send now"),
                        subtitle = YuyuStrings.t("Sends into this turn right away when the agent supports it."),
                        trailing = {
                            if (ui.runningSendMode == RunningSendMode.STEER) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                            }
                        },
                        onClick = { app.setRunningSendMode(RunningSendMode.STEER) },
                    )
                }
            }
    }
}

// ============================================================================
// 子页 1：Account（账号档案、设备管理、修改本机名、切换/退出、删除账号）
// ============================================================================

internal fun accountDeletionFooter(accountExport: Boolean = YuyuBrand.ACCOUNT_EXPORT): String? =
    if (accountExport) YuyuStrings.t("Opens kettu.sh, where you export your data or delete the account.") else null

@Composable
private fun AccountSettingsSubScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val regionSnapshot by app.regionSnapshot.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val signedIn = accountStatus.accountOrNull
    var clients by remember { mutableStateOf<List<AccountClient>?>(null) }
    var loadingClients by remember { mutableStateOf(false) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var signingOutClientId by remember { mutableStateOf<String?>(null) }
    var confirmKickClient by remember { mutableStateOf<AccountClient?>(null) }
    var confirmSignOut by remember { mutableStateOf(false) }
    var confirmSwitchAccount by remember { mutableStateOf(false) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }

    fun reloadClients() {
        if (app.account.status.value !is AccountStatus.SignedIn) return
        loadingClients = true
        loadError = null
        scope.launch {
            if (ui.activeInstance.isSelfHosted) {
                runCatching { app.account.check() }
                    .onFailure { err -> loadError = err.message }
                clients = emptyList()
            } else {
                runCatching {
                    app.account.check()
                    scope.launch { app.refreshAccountAvatar(force = true, resetRetry = true, cancelInFlight = true) }
                    app.account.clients()
                }.onSuccess { list ->
                    clients = list
                }.onFailure { err ->
                    loadError = err.message ?: YuyuStrings.t("Couldn't load the devices.")
                }
            }
            loadingClients = false
        }
    }

    LaunchedEffect(signedIn?.profile?.id) {
        if (signedIn != null) reloadClients() else clients = null
    }

    SettingsLazyPage(
        title = YuyuStrings.t("Account"),
        onBack = onBack,
        trailing = if (signedIn != null) {
            {
                if (loadingClients) {
                    Box(
                        modifier = Modifier.size(48.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .yuyuGlass(
                                    shape = CircleShape,
                                    style = YuyuGlassStyle.Surface,
                                    shadowElevation = 4.dp,
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            DotMatrix(size = 14.dp, color = colors.fox, animated = true)
                        }
                    }
                } else {
                    YuyuGlassIconButton(
                        icon = YuyuIcon.Refresh,
                        contentDescription = YuyuStrings.t("Refresh"),
                        onClick = { reloadClients() },
                        badgeCutoutColor = colors.desk,
                    )
                }
            }
        } else {
            null
        },
    ) {
            if (signedIn == null) {
                item(key = "acct_signed_out") {
                    YouSignInPromptCard(
                        localMode = ui.localMode,
                        signingIn = accountStatus is AccountStatus.SigningIn,
                        signedOutReason = (accountStatus as? AccountStatus.SignedOut)?.reason,
                        instance = ui.activeInstance,
                        policy = ui.instancePolicy,
                        onSignIn = {
                            scope.launch {
                                val res = app.signInWithBrowser(activity)
                                val failed = (res as? AccountStatus.SignedOut)?.failure
                                if (failed != null) actionError = failed.localizedNotice()
                            }
                        },
                        onCancelSignIn = {
                            app.cancelPendingOAuth()
                            scope.launch { app.account.cancelSignIn() }
                        },
                    )
                }
            } else if (ui.activeInstance.isSelfHosted) {
                val activeInst = ui.activeInstance
                val shownName = signedIn.profile.name?.takeIf { it.isNotBlank() }
                    ?: YuyuInstanceStrings.t("Company account")
                val remaining = formatSelfHostedRemaining(signedIn.accessExpiresAtMs)
                item(key = "acct_self_hosted_hero") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        AccountAvatarView(
                            name = shownName,
                            avatarUrl = signedIn.profile.avatarUrl,
                            size = 76.dp,
                        )
                        Spacer(Modifier.height(10.dp))
                        Text(
                            text = shownName,
                            style = YuyuType.pageTitle.copy(fontSize = 21.sp),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(
                            text = YuyuInstanceStrings.tf("Company account on %@", activeInst.name),
                            style = YuyuType.facts.copy(fontSize = 14.sp),
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(Modifier.height(6.dp))
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (signedIn.instanceAdmin) {
                                YuyuTag(
                                    text = YuyuInstanceStrings.t("Admin"),
                                    color = colors.primaryInk,
                                    background = colors.primaryBg,
                                )
                            }
                            if (remaining != null) {
                                YuyuTag(
                                    text = remaining,
                                    color = colors.ink2,
                                    background = colors.subtle,
                                )
                            }
                        }
                    }
                }
                item(key = "acct_self_hosted_details") {
                    SettingsGroupSection(
                        header = YuyuInstanceStrings.t("Company server"),
                        footer = YuyuInstanceStrings.t(
                            "Company sign-ins last up to 15 minutes. When it expires, sign in again in your browser.",
                        ),
                    ) {
                        SettingsItemRow(
                            title = activeInst.name,
                            subtitle = activeInst.origin,
                            icon = YuyuIcon.ServerStack,
                        )
                        activeInst.discovery?.oidcIssuerHost?.let { issuerHost ->
                            SettingsRowDivider()
                            SettingsItemRow(
                                title = YuyuInstanceStrings.t("Sign-in"),
                                icon = YuyuIcon.ShieldCheck,
                                value = issuerHost,
                            )
                        }
                    }
                }
                item(key = "acct_self_hosted_actions") {
                    SettingsGroupSection {
                        SettingsItemRow(
                            title = YuyuInstanceStrings.t("Sign in"),
                            icon = YuyuIcon.Swap,
                            iconTint = colors.control,
                            titleColor = colors.control,
                            onClick = {
                                scope.launch {
                                    val res = app.signInWithBrowser(activity)
                                    val failed = (res as? AccountStatus.SignedOut)?.failure
                                    if (failed != null) actionError = failed.localizedNotice()
                                }
                            },
                        )
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = YuyuInstanceStrings.t("Sign out of company account"),
                            icon = YuyuIcon.Logout,
                            iconTint = colors.dangerStrong,
                            titleColor = colors.dangerStrong,
                            onClick = { scope.launch { app.account.signOut() } },
                        )
                    }
                }
            } else {
                // 账号档案 Hero
                item(key = "acct_hero") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        AccountAvatarView(
                            name = signedIn.profile.displayName,
                            avatarUrl = signedIn.profile.avatarUrl,
                            size = 76.dp,
                            accountId = signedIn.profile.id,
                        )
                        Spacer(Modifier.height(10.dp))
                        Text(
                            text = signedIn.profile.displayName,
                            style = YuyuType.pageTitle.copy(fontSize = 21.sp),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (signedIn.profile.name != null) {
                            Spacer(Modifier.height(2.dp))
                            Text(
                                text = signedIn.profile.email,
                                style = YuyuType.facts.copy(fontSize = 14.5.sp),
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Spacer(Modifier.height(12.dp))
                        YuyuButton(
                            text = YuyuStrings.t("Change on kettu.sh"),
                            icon = YuyuIcon.External,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            onClick = { pendingExternalUrl = app.account.page("/account/") },
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = YuyuStrings.t("Your name, photo and email are changed on kettu.sh."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            textAlign = TextAlign.Center,
                        )
                    }
                }

                // 套餐配额卡片
                val plan = signedIn.plan
                val usage = signedIn.usage
                if (plan != null) {
                    item(key = "acct_plan") {
                        SettingsGroupSection(
                            header = if (YuyuStrings.isChinese()) "订阅方案" else "Plan",
                            headerTrailing = {
                                YuyuTag(
                                    text = plan.name,
                                    color = colors.primaryInk,
                                    background = colors.primaryBg,
                                )
                            },
                            footer = YuyuStrings.t("Every app signed in to your account counts as a device, your computers included."),
                            contentPadding = PaddingValues(14.dp),
                        ) {
                            if (usage != null) {
                                val maxDevicesLabel = plan.maxDevices?.toString() ?: "∞"
                                val devicesValue = if (YuyuStrings.isChinese()) {
                                    "${usage.devices} / $maxDevicesLabel"
                                } else {
                                    "${usage.devices} of $maxDevicesLabel"
                                }
                                val devicesFraction = plan.maxDevices?.let {
                                    usage.devices.toFloat() / it.coerceAtLeast(1).toFloat()
                                } ?: if (usage.devices > 0) 0.12f else 0f
                                AccountLimitBarView(
                                    title = YuyuStrings.t("Devices"),
                                    value = devicesValue,
                                    fraction = devicesFraction,
                                    large = true,
                                )
                                if ((YuyuBrand.CLOUD_SYNC || YuyuBrand.CLOUD_SHARING) && plan.storageBytes > 0) {
                                    Spacer(Modifier.height(14.dp))
                                    AccountLimitBarView(
                                        title = YuyuStrings.t("Cloud storage"),
                                        value = formatPlanStorage(usage.storageBytes, plan.storageBytes),
                                        fraction = usage.storageBytes.toFloat() / plan.storageBytes.coerceAtLeast(1L).toFloat(),
                                        large = true,
                                    )
                                }
                            } else {
                                Text(
                                    text = plan.name,
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                            }
                        }
                    }
                }
            }

            val plan = if (ui.activeInstance.isSelfHosted) null else signedIn?.plan
            val sponsorLink = !ui.activeInstance.isSelfHosted &&
                (YuyuNodes.shown(regionSnapshot, ui.officialNodesOnly) || plan?.source == "node")
            if (plan != null && (sponsorLink || YuyuNodes.source(plan) != null || plan.untilMs != null)) {
                item(key = "acct_plan_source") {
                    SettingsGroupSection {
                        val source = YuyuNodes.source(plan)
                        val until = YuyuNodes.until(plan)
                        source?.let { SettingsItemRow(title = YuyuNodes.sourceLabel(), value = it) }
                        until?.let {
                            if (source != null) SettingsRowDivider()
                            SettingsItemRow(title = YuyuNodes.untilLabel(), value = it)
                        }
                        if (sponsorLink) {
                            if (source != null || until != null) SettingsRowDivider()
                            SettingsItemRow(
                                title = YuyuNodes.shareNode(),
                                showExternal = true,
                                onClick = { pendingExternalUrl = app.account.page("/sponsor/") },
                            )
                        }
                    }
                }
            }

            // 已登录的客户端设备列表（仅官方托管）
            if (signedIn != null && !ui.activeInstance.isSelfHosted) {
                item(key = "acct_clients") {
                    SettingsGroupSection(
                        header = YuyuStrings.t("Signed in on"),
                        footer = if (YuyuStrings.isChinese()) {
                            "可将其他设备从此账号下线。下线后的电脑仍保留配对，可在同一局域网内直连。"
                        } else {
                            "Sign out any other device below. A computer you sign out stays paired and still works on your own network."
                        },
                    ) {
                        when {
                            loadingClients && clients == null -> {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(16.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    DotMatrix(
                                        size = 16.dp,
                                        color = colors.control,
                                    )
                                    Text(
                                        text = if (YuyuStrings.isChinese()) "正在读取设备列表…" else "Loading devices…",
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                            loadError != null && clients == null -> {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    SelectionContainer(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = loadError ?: YuyuStrings.t("Couldn't load the devices."),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                    YuyuButton(
                                        text = YuyuStrings.t("Try again"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = { reloadClients() },
                                    )
                                }
                            }
                            clients.isNullOrEmpty() -> {
                                Text(
                                    text = if (YuyuStrings.isChinese()) "暂无设备记录" else "No signed-in devices found",
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.padding(14.dp),
                                )
                            }
                            else -> {
                                val list = clients.orEmpty()
                                list.forEachIndexed { idx, client ->
                                    if (idx > 0) SettingsRowDivider()
                                    AccountClientRow(
                                        client = client,
                                        busy = signingOutClientId == client.id,
                                        onRequestSignOut = { confirmKickClient = client },
                                    )
                                }
                            }
                        }
                    }
                }

                // 切换账号与退出登录
                item(key = "acct_switch_signout") {
                    SettingsGroupSection {
                        SettingsItemRow(
                            title = if (YuyuStrings.isChinese()) "切换账号" else "Switch account",
                            icon = YuyuIcon.Swap,
                            iconTint = colors.control,
                            titleColor = colors.control,
                            onClick = { confirmSwitchAccount = true },
                        )
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = YuyuStrings.t("Sign out"),
                            icon = YuyuIcon.Logout,
                            iconTint = colors.dangerStrong,
                            titleColor = colors.dangerStrong,
                            onClick = { confirmSignOut = true },
                        )
                    }
                }

                // 删除账号外链确认
                item(key = "acct_delete") {
                    SettingsGroupSection(
                        footer = accountDeletionFooter(),
                    ) {
                        SettingsItemRow(
                            title = YuyuStrings.t("Delete account…"),
                            icon = YuyuIcon.Trash,
                            iconTint = colors.dangerStrong,
                            titleColor = colors.dangerStrong,
                            showExternal = true,
                            onClick = { pendingExternalUrl = app.account.page("/account/") },
                        )
                    }
                }
            }
    }

    // 单台设备确认下线弹窗
    confirmKickClient?.let { target ->
        AlertDialog(
            onDismissRequest = { confirmKickClient = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (YuyuStrings.isChinese()) "下线「${target.name}」？" else "Sign out ${target.name}?",
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = if (YuyuStrings.isChinese()) {
                        "该设备将退出你的鱼鱼 Code 账号，不再通过中继连接；若它是电脑，局域网内配对连接不受影响。"
                    } else {
                        "This device will be signed out of your Yuyu Code account. If it is a computer, it stays paired on your own network."
                    },
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val id = target.id
                        confirmKickClient = null
                        signingOutClientId = id
                        scope.launch {
                            runCatching {
                                app.account.signOutClient(id)
                            }.onSuccess {
                                clients = clients?.filterNot { it.id == id }
                                app.account.check()
                                app.showToast(
                                    if (YuyuStrings.isChinese()) "已下线 ${target.name}" else "Signed out ${target.name}",
                                )
                            }.onFailure { err ->
                                actionError = err.message ?: YuyuStrings.t("Couldn't sign out the device")
                            }
                            signingOutClientId = null
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Sign out"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmKickClient = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    // 切换账号确认
    if (confirmSwitchAccount) {
        AlertDialog(
            onDismissRequest = { confirmSwitchAccount = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (YuyuStrings.isChinese()) "切换鱼鱼 Code 账号？" else "Switch Yuyu Code account?",
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = if (YuyuStrings.isChinese()) {
                        "将先退出当前账号并打开浏览器登录其他账号。原账号下的电脑会在本地暂时收起，切回该账号时自动恢复。"
                    } else {
                        "You will sign out of the current account and open code.anzhiyu.com to sign in to another account."
                    },
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmSwitchAccount = false
                        scope.launch {
                            app.account.signOut()
                            val res = app.signInWithBrowser(activity)
                            val failed = (res as? AccountStatus.SignedOut)?.failure
                            if (failed != null) actionError = failed.localizedNotice()
                        }
                    },
                ) {
                    Text(if (YuyuStrings.isChinese()) "继续切换" else "Continue", color = colors.control)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmSwitchAccount = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    // 退出登录确认
    if (confirmSignOut) {
        SignOutConfirmDialog(
            onConfirm = {
                confirmSignOut = false
                scope.launch {
                    app.account.signOut()
                    app.showToast(if (YuyuStrings.isChinese()) "已退出登录" else "Signed out")
                }
            },
            onDismiss = { confirmSignOut = false },
        )
    }

    actionError?.let { msg ->
        AlertDialog(
            onDismissRequest = { actionError = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Couldn't sign out the device"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(msg, style = YuyuType.body, color = colors.ink2) },
            confirmButton = {
                TextButton(onClick = { actionError = null }) {
                    Text(YuyuStrings.t("OK"), color = colors.control)
                }
            },
        )
    }

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(activity, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

@Composable
private fun AccountClientRow(
    client: AccountClient,
    busy: Boolean,
    onRequestSignOut: () -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val kettuLine = remember(client, langVersion) {
        val appPart = when {
            client.kind == AccountClient.Kind.DAEMON && !client.version.isNullOrBlank() ->
                YuyuStrings.tf("Kettu daemon %@", client.version)
            client.kind == AccountClient.Kind.WEB -> YuyuStrings.t("Kettu on the web")
            !client.version.isNullOrBlank() -> "${YuyuBrand.shownName(YuyuStrings.isChinese())} ${client.version}"
            else -> YuyuBrand.shownName(YuyuStrings.isChinese())
        }
        val base = if (client.os.isNotBlank()) "$appPart · ${client.os}" else appPart
        val seen = if (!client.current) formatClientLastSeen(client.lastUsedAtMs) else null
        if (seen != null) "$base · $seen" else base
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(modifier = Modifier.width(24.dp), contentAlignment = Alignment.Center) {
            if (client.isComputer) {
                HostSystemIcon(system = client.os, size = 20.dp, tint = colors.ink)
            } else {
                val icon = when (client.kind) {
                    AccountClient.Kind.WEB -> YuyuIcon.Globe
                    else -> if (client.os.contains("iPad", ignoreCase = true) || client.name.contains("Tab", ignoreCase = true)) {
                        YuyuIcon.Tablet
                    } else {
                        YuyuIcon.Phone
                    }
                }
                YuyuIconView(icon = icon, size = 20.dp, tint = colors.iconInk)
            }
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = client.name,
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = kettuLine,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (client.current) {
            YuyuTag(
                text = if (YuyuStrings.isChinese()) "这台设备" else "This device",
                color = colors.primaryInk,
                background = colors.primaryBg,
            )
        } else if (busy) {
            DotMatrix(
                size = 16.dp,
                color = colors.dangerStrong,
            )
        } else {
            YuyuButton(
                text = YuyuStrings.t("Sign out"),
                style = YuyuButtonStyle.Danger,
                compact = true,
                onClick = onRequestSignOut,
            )
        }
    }
}

@Composable
private fun SignOutConfirmDialog(
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Text(
                text = YuyuStrings.t("Sign out of Kettu?"),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
        },
        text = {
            Text(
                text = if (YuyuStrings.isChinese()) {
                    "通过中继连接的电脑仍会留在这台设备上，重新登录后会自动恢复连接。"
                } else {
                    "Hosts reached through the relay stay on this device and connect again once you sign in."
                },
                style = YuyuType.body,
                color = colors.ink2,
            )
        },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text(YuyuStrings.t("Sign out"), color = colors.dangerStrong)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(YuyuStrings.t("Cancel"), color = colors.ink2)
            }
        },
    )
}

// ============================================================================
// 子页 2：Connection（本地优先、中继开关、实时中继测速表、端到端隐私对照表）
// ============================================================================

/** Pure-official relay region radio row used inside the Official relay region picker sheet. */
@Composable
private fun OfficialRegionPickerRow(
    title: String,
    subtitle: String? = null,
    selected: Boolean,
    inUse: Boolean = false,
    /** Whether someone else runs the node; null for a row that is no node. */
    sponsor: Boolean? = null,
    rdRelay: Boolean = false,
    enabled: Boolean = true,
    locked: Boolean = false,
    trailing: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val interactive = enabled && !locked
    val effectiveSelected = selected && !locked
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = interactive, onClick = onClick)
            .alpha(if (locked) OfficialRelayRegionEntitlement.LOCKED_ROW_ALPHA else 1f)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(20.dp)
                .clip(CircleShape)
                .background(if (effectiveSelected) colors.control else Color.Transparent)
                .then(
                    if (effectiveSelected) Modifier else Modifier.border(1.5.dp, colors.ink3.copy(alpha = 0.6f), CircleShape),
                ),
            contentAlignment = Alignment.Center,
        ) {
            if (effectiveSelected) {
                YuyuIconView(icon = YuyuIcon.Check, size = 13.dp, tint = colors.card)
            }
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = title,
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (sponsor != null && !rdRelay) {
                    YuyuTag(text = YuyuNodes.operator(sponsor), color = colors.ink2, background = colors.subtle)
                }
                if (inUse) {
                    ConnectionStatusDot(state = HostLinkVisual.Online, size = 7.dp)
                }
            }
            if (rdRelay) {
                Text(
                    text = YuyuStrings.t("Sponsored · Supports Remote Desktop"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.primaryInk,
                )
                Text(
                    text = YuyuStrings.t("Used when direct and P2P connections fail. Any signed-in account can use it."),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            }
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (trailing != null || locked) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                trailing?.invoke()
                if (locked) {
                    YuyuIconView(
                        icon = YuyuIcon.Lock,
                        size = 14.dp,
                        tint = colors.ink3,
                    )
                }
            }
        }
    }
}

/**
 * Pure-official Kettu relay region picker sheet (Frame 7).
 * Strictly lists Automatic (Recommended) plus verified localized official Kettu regions —
 * owner-hosted relays and raw official hostnames/IPs never appear here.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OfficialRelayRegionPickerSheet(
    preference: RelayPreference,
    regionRows: List<RelayDisplay.ConnectionRegionRow>,
    hasOfficialEntitlement: Boolean,
    measuring: Boolean,
    onTestSpeeds: () -> Unit,
    onSelect: (RelayPreference) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val normalizedPref = RelayDisplay.normalizeGlobalOfficialPreference(preference)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.desk,
    ) {
        val officialGroupRows = regionRows.filter { it.group == RelayGroup.OFFICIAL }
        val communityGroupRows = regionRows.filter { it.group == RelayGroup.COMMUNITY && !it.sponsor }
        val sponsorRows = regionRows.filter { it.sponsor }
        val otherRows = regionRows.filter { it.group == null }
        val hasGroupedRegions = officialGroupRows.isNotEmpty() || communityGroupRows.isNotEmpty() || sponsorRows.isNotEmpty()

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = YuyuStrings.t("Official relay regions"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(enabled = !measuring, onClick = onTestSpeeds)
                            .padding(horizontal = 8.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        if (measuring) {
                            DotMatrix(size = 13.dp, color = colors.control)
                        } else {
                            YuyuIconView(icon = YuyuIcon.Refresh, size = 14.dp, tint = colors.control)
                        }
                        Text(
                            text = if (measuring) YuyuStrings.t("Testing…") else YuyuStrings.t("Test speeds"),
                            style = YuyuType.buttonSmall.copy(fontSize = 13.sp),
                            color = colors.control,
                        )
                    }
                    TextButton(onClick = onDismiss) {
                        Text(
                            text = YuyuStrings.t("Done"),
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.control,
                        )
                    }
                }
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                YuyuCard(
                    modifier = Modifier.fillMaxWidth(),
                    cornerRadius = 15.dp,
                    padding = PaddingValues(0.dp),
                ) {
                    OfficialRegionPickerRow(
                        title = YuyuStrings.t("Automatic"),
                        subtitle = YuyuStrings.t("Picks the fastest official region"),
                        selected = normalizedPref == RelayPreference.Automatic,
                        trailing = {
                            YuyuTag(
                                text = YuyuStrings.t("Recommended"),
                                color = colors.primaryInk,
                                background = colors.primaryBg,
                            )
                        },
                        onClick = { onSelect(RelayPreference.Automatic) },
                    )

                    if (!hasGroupedRegions) {
                        regionRows.forEach { row ->
                            SettingsRowDivider()
                            val selected = normalizedPref == RelayPreference.Official(row.regionId)
                            OfficialRegionPickerRow(
                                title = row.name,
                                subtitle = if (row.inUse) YuyuStrings.t("In use") else null,
                                selected = selected,
                                inUse = row.inUse,
                                sponsor = row.sponsor.takeIf { sponsorRows.isNotEmpty() },
                                trailing = {
                                    val rtt = row.rtt
                                    if (rtt != null) {
                                        YuyuTag(
                                            text = "$rtt ms",
                                            color = if (rtt < 80) colors.success else colors.ink2,
                                            background = if (rtt < 80) colors.successTint else colors.subtle,
                                        )
                                    } else if (row.inUse) {
                                        YuyuTag(
                                            text = YuyuStrings.t("In use"),
                                            color = colors.success,
                                            background = colors.successTint,
                                        )
                                    }
                                },
                                onClick = { onSelect(RelayPreference.Official(row.regionId)) },
                            )
                        }
                    }
                }

                if (hasGroupedRegions) {
                    if (officialGroupRows.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(
                                modifier = Modifier.padding(horizontal = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.t("Official Relay"),
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.ink2,
                                )
                                YuyuTag(
                                    text = YuyuStrings.t("Pro"),
                                    color = colors.primaryInk,
                                    background = colors.primaryBg,
                                )
                            }
                            YuyuCard(
                                modifier = Modifier.fillMaxWidth(),
                                cornerRadius = 15.dp,
                                padding = PaddingValues(0.dp),
                            ) {
                                officialGroupRows.forEachIndexed { idx, row ->
                                    if (idx > 0) SettingsRowDivider()
                                    val locked = OfficialRelayRegionEntitlement.isRowLocked(row, hasOfficialEntitlement)
                                    val selected = OfficialRelayRegionEntitlement.isRowSelected(
                                        normalizedPreference = normalizedPref,
                                        row = row,
                                        hasOfficialEntitlement = hasOfficialEntitlement,
                                    )
                                    OfficialRegionPickerRow(
                                        title = row.name,
                                        subtitle = if (row.inUse) YuyuStrings.t("In use") else YuyuStrings.t("Low-latency · Supports Remote Desktop"),
                                        selected = selected,
                                        inUse = row.inUse,
                                        sponsor = row.sponsor.takeIf { sponsorRows.isNotEmpty() },
                                        enabled = !locked,
                                        locked = locked,
                                        trailing = {
                                            val rtt = row.rtt
                                            if (rtt != null) {
                                                YuyuTag(
                                                    text = "$rtt ms",
                                                    color = if (rtt < 80) colors.success else colors.ink2,
                                                    background = if (rtt < 80) colors.successTint else colors.subtle,
                                                )
                                            } else if (row.inUse) {
                                                YuyuTag(
                                                    text = YuyuStrings.t("In use"),
                                                    color = colors.success,
                                                    background = colors.successTint,
                                                )
                                            }
                                        },
                                        onClick = {
                                            OfficialRelayRegionEntitlement
                                                .nextPreferenceForTap(row, hasOfficialEntitlement)
                                                ?.let(onSelect)
                                        },
                                    )
                                }
                            }
                            if (!hasOfficialEntitlement) {
                                Text(
                                    text = YuyuStrings.t("Official Relay nodes require Official Relay access on your account. Community Sponsored Pool nodes below remain available."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.padding(horizontal = 4.dp),
                                )
                            }
                        }
                    }

                    if (communityGroupRows.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(
                                modifier = Modifier.padding(horizontal = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.t("Community Sponsored Pool"),
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.ink2,
                                )
                                YuyuTag(
                                    text = YuyuStrings.t("Free · Unlimited"),
                                    color = colors.success,
                                    background = colors.successTint,
                                )
                            }
                            YuyuCard(
                                modifier = Modifier.fillMaxWidth(),
                                cornerRadius = 15.dp,
                                padding = PaddingValues(0.dp),
                            ) {
                                communityGroupRows.forEachIndexed { idx, row ->
                                    if (idx > 0) SettingsRowDivider()
                                    val selected = normalizedPref == RelayPreference.Official(row.regionId)
                                    OfficialRegionPickerRow(
                                        title = row.name,
                                        subtitle = if (row.inUse) YuyuStrings.t("In use") else YuyuStrings.t("Sessions & messages · Excludes Remote Desktop"),
                                        selected = selected,
                                        inUse = row.inUse,
                                        sponsor = row.sponsor.takeIf { sponsorRows.isNotEmpty() },
                                        trailing = {
                                            val rtt = row.rtt
                                            if (rtt != null) {
                                                YuyuTag(
                                                    text = "$rtt ms",
                                                    color = if (rtt < 80) colors.success else colors.ink2,
                                                    background = if (rtt < 80) colors.successTint else colors.subtle,
                                                )
                                            } else if (row.inUse) {
                                                YuyuTag(
                                                    text = YuyuStrings.t("In use"),
                                                    color = colors.success,
                                                    background = colors.successTint,
                                                )
                                            }
                                        },
                                        onClick = { onSelect(RelayPreference.Official(row.regionId)) },
                                    )
                                }
                            }
                        }
                    }

                    if (otherRows.isNotEmpty()) {
                        YuyuCard(
                            modifier = Modifier.fillMaxWidth(),
                            cornerRadius = 15.dp,
                            padding = PaddingValues(0.dp),
                        ) {
                            otherRows.forEachIndexed { idx, row ->
                                if (idx > 0) SettingsRowDivider()
                                val selected = normalizedPref == RelayPreference.Official(row.regionId)
                                OfficialRegionPickerRow(
                                    title = row.name,
                                    subtitle = if (row.inUse) YuyuStrings.t("In use") else null,
                                    selected = selected,
                                    inUse = row.inUse,
                                    sponsor = row.sponsor.takeIf { sponsorRows.isNotEmpty() },
                                    trailing = {
                                        val rtt = row.rtt
                                        if (rtt != null) {
                                            YuyuTag(
                                                text = "$rtt ms",
                                                color = if (rtt < 80) colors.success else colors.ink2,
                                                background = if (rtt < 80) colors.successTint else colors.subtle,
                                            )
                                        } else if (row.inUse) {
                                            YuyuTag(
                                                text = YuyuStrings.t("In use"),
                                                color = colors.success,
                                                background = colors.successTint,
                                            )
                                        }
                                    },
                                    onClick = { onSelect(RelayPreference.Official(row.regionId)) },
                                )
                            }
                        }
                    }

                    if (sponsorRows.isNotEmpty()) {
                        Text(
                            text = YuyuNodes.sponsoredNodes(),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink2,
                            modifier = Modifier.padding(horizontal = 4.dp),
                        )
                        YuyuCard(
                            modifier = Modifier.fillMaxWidth(),
                            cornerRadius = 15.dp,
                            padding = PaddingValues(0.dp),
                        ) {
                            sponsorRows.forEachIndexed { idx, row ->
                                if (idx > 0) SettingsRowDivider()
                                OfficialRegionPickerRow(
                                    title = row.name,
                                    subtitle = if (row.inUse) YuyuStrings.t("In use") else null,
                                    selected = normalizedPref == RelayPreference.Official(row.regionId),
                                    inUse = row.inUse,
                                    sponsor = true,
                                    rdRelay = row.rdRelay,
                                    trailing = row.rtt?.let { rtt ->
                                        {
                                            YuyuTag(
                                                text = "$rtt ms",
                                                color = if (rtt < 80) colors.success else colors.ink2,
                                                background = if (rtt < 80) colors.successTint else colors.subtle,
                                            )
                                        }
                                    },
                                    onClick = { onSelect(RelayPreference.Official(row.regionId)) },
                                )
                            }
                        }
                    }
                }

                Text(
                    text = YuyuStrings.t("Set up self-hosted relays separately for each computer."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            }
        }
    }
}

@Composable
private fun ConnectionSettingsSubScreen(
    app: AppModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val signedIn = accountStatus is AccountStatus.SignedIn
    val hostPairs = ui.hosts.map { it to it.state.collectAsState().value }
    val deviceWord = if (YuyuStrings.isChinese()) "设备" else "device"

    val snapshot by app.regionSnapshot.collectAsState()
    var measuring by remember { mutableStateOf(false) }
    var showRegionPicker by remember { mutableStateOf(false) }
    var showOwnRelayDiscoverySheet by remember { mutableStateOf(false) }
    var editingOwnRelayDiscovery by remember { mutableStateOf<OwnRelayDiscoverySummary?>(null) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }
    val context = LocalContext.current

    // Normalize any legacy global Own relay preference back to Automatic on entry.
    LaunchedEffect(ui.preferredRelay) {
        if (ui.preferredRelay is RelayPreference.Own) {
            app.setPreferredRelay(RelayPreference.Automatic)
        }
    }

    LaunchedEffect(signedIn, ui.localMode, ui.relayEnabled, ui.instancePolicy.allowOfficialRelay, hostPairs) {
        app.syncOwnRelays()
        app.regions.setActive(ui.instancePolicy.allowOfficialRelay && signedIn && !ui.localMode && ui.relayEnabled)
        app.regions.setForeground(ui.instancePolicy.allowOfficialRelay)
    }

    val relayUse = remember(signedIn, ui.localMode, ui.relayEnabled, hostPairs, snapshot, app.regions.main) {
        RelayUse.summarize(
            isSignedIn = signedIn,
            kettuRelayOn = ui.relayEnabled && !ui.localMode,
            hosts = hostPairs.map { (host, st) ->
                RelayHostSnapshot(
                    state = if (st.linkVisual == HostLinkVisual.Online) {
                        com.anzhiyu.yuyucode.kit.remote.ConnectionState.Online
                    } else {
                        com.anzhiyu.yuyucode.kit.remote.ConnectionState.Offline()
                    },
                    reach = st.reach ?: host.remote?.reachState?.value,
                    ownRelay = st.ownRelay ?: host.ownRelayEndpoint?.url,
                    ownRelays = st.ownRelays.map { it.url },
                    usesKettuRelay = st.usesKettuRelay,
                )
            },
            main = app.regions.main,
            isOfficialOrigin = { snapshot.isKnownOrigin(it) },
        )
    }

    val officialInUseOrigins = remember(hostPairs, snapshot, app.regions.main) {
        RelayDisplay.activeOfficialRelayOrigins(
            hosts = hostPairs.map { (host, st) ->
                RelayDisplay.HostConnectionEntry(
                    linkVisual = st.linkVisual,
                    reach = st.reach ?: host.remote?.reachState?.value,
                    ownRelay = st.ownRelay,
                    isOwnRelay = host.isOwnRelay,
                    usesKettuRelay = st.usesKettuRelay,
                )
            },
            snapshot = snapshot,
            main = app.regions.main,
        )
    }

    val officialOn = ui.relayEnabled && !ui.localMode
    val preference = RelayDisplay.normalizeGlobalOfficialPreference(ui.preferredRelay).takeUnless {
        !YuyuBrand.PRO_RELAY && it is RelayPreference.Official && snapshot.findRegionById(it.id)?.effectiveGroup == RelayGroup.OFFICIAL
    } ?: RelayPreference.Automatic

    // Sorted pure-official region rows: active in-use official regions first, then by lowest RTT.
    val regionRows = remember(snapshot, officialInUseOrigins, langVersion, app.regions.main) {
        RelayDisplay.buildConnectionRegionRows(
            snapshot = snapshot,
            inUseOrigins = officialInUseOrigins,
            main = app.regions.main,
        ).filter { YuyuBrand.PRO_RELAY || it.group != RelayGroup.OFFICIAL }
    }
    val canChooseRegion = YuyuBrand.PRO_RELAY || regionRows.size > 1 || regionRows.any { it.rdRelay }

    val officialPreferenceSummary = remember(preference, snapshot, officialInUseOrigins, langVersion, app.regions.main) {
        RelayDisplay.formatOfficialPreferenceSummary(
            preference = preference,
            snapshot = snapshot,
            inUseOrigins = officialInUseOrigins,
            main = app.regions.main,
        )
    }

    fun triggerPingRefresh() {
        if (measuring) return
        measuring = true
        scope.launch {
            runCatching {
                app.refreshRelaySpeeds()
            }
            measuring = false
        }
    }

    SettingsLazyPage(
        title = YuyuStrings.t("Connection"),
        onBack = onBack,
    ) {
            // 1. Official Kettu relay toggle + collapsed pure-official region summary row (disabled on private company servers)
            if (!ui.instancePolicy.allowOfficialRelay) {
                item(key = "conn_official_disabled_policy") {
                    HostBanner(
                        title = YuyuInstanceStrings.t("Internet off"),
                        text = YuyuInstanceStrings.tf(
                            "Official relays aren’t used on %@.",
                            ui.activeInstance.name,
                        ),
                        icon = YuyuIcon.ShieldCheck,
                        tone = "info",
                    )
                }
            } else {
            item(key = "conn_official_relay") {
                val footerText = when {
                    !signedIn -> if (relayUse.hasOwnRelay) {
                        YuyuStrings.t("The official Kettu relay needs a Kettu account. Computers on your own relay still connect without one.")
                    } else {
                        YuyuStrings.tf(
                            "The official Kettu relay needs a Kettu account. Without one this %@ reaches your computers on your local network or VPN only.",
                            deviceWord,
                        )
                    }
                    officialOn && relayUse.kettuUnreachable && relayUse.kettuOrigins.isEmpty() ->
                        YuyuStrings.t("Kettu keeps trying. On your local network, computers are still reached directly.")
                    else -> null
                }
                SettingsGroupSection(
                    header = YuyuStrings.t("Official Kettu relay"),
                    footer = footerText,
                ) {
                    if (signedIn) {
                        val toggleSubtitle = when {
                            officialOn -> YuyuStrings.t("Reach computers without your own relay and enable one-tap discovery")
                            relayUse.hasOwnRelay -> YuyuStrings.t("Off: only local network, VPN, or your own relay")
                            else -> YuyuStrings.t("Off: only local network or VPN")
                        }
                        SettingsToggleRow(
                            title = YuyuStrings.t("Use official Kettu relay"),
                            subtitle = toggleSubtitle,
                            icon = YuyuIcon.Relay,
                            checked = officialOn,
                            onCheckedChange = { on ->
                                if (on && ui.localMode) {
                                    app.setLocalMode(false)
                                }
                                app.setRelayEnabled(on)
                            },
                        )
                        if (canChooseRegion) {
                            SettingsRowDivider()
                            SettingsItemRow(
                                title = YuyuStrings.t("Official relay region"),
                                subtitle = officialPreferenceSummary,
                                icon = YuyuIcon.Globe,
                                value = YuyuStrings.t("Choose"),
                                valueColor = if (officialOn) colors.control else colors.ink3,
                                showChevron = true,
                                enabled = officialOn,
                                onClick = { showRegionPicker = true },
                            )
                        }
                        if (YuyuNodes.shown(snapshot, ui.officialNodesOnly)) {
                            SettingsRowDivider()
                            SettingsToggleRow(
                                title = YuyuNodes.officialOnly(),
                                subtitle = YuyuNodes.officialOnlyNote(),
                                icon = YuyuIcon.ShieldCheck,
                                checked = ui.officialNodesOnly,
                                onCheckedChange = app::setOfficialNodesOnly,
                            )
                        }
                    } else {
                        SettingsItemRow(
                            title = YuyuStrings.t("Official Kettu relay"),
                            subtitle = YuyuStrings.t("Used when not on your local network"),
                            icon = YuyuIcon.Relay,
                            value = YuyuStrings.t("Needs an account"),
                        )
                    }
                }
            }
            }

            // 2. Isolation callout when official Kettu relay is switched off
            if (ui.instancePolicy.allowOfficialRelay && signedIn && !officialOn) {
                item(key = "conn_official_off_callout") {
                    val ownHostNames = hostPairs.filter { it.second.ownRelay != null || it.second.ownRelays.isNotEmpty() }.map { it.second.name }
                    val calloutTitle = if (ownHostNames.isNotEmpty()) {
                        YuyuStrings.t("Own relay stays connected")
                    } else {
                        YuyuStrings.t("Local network & VPN unaffected")
                    }
                    val calloutBody = if (ownHostNames.isNotEmpty()) {
                        YuyuStrings.tf(
                            "Turning off the official Kettu relay only stops Kettu-operated servers. Computers using your own relay (%@) and local network / VPN connections remain unaffected.",
                            ownHostNames.joinToString(", "),
                        )
                    } else {
                        YuyuStrings.t("Turning off the official Kettu relay only stops Kettu-operated servers. Direct LAN, VPN, and owner-hosted relays remain active and unaffected.")
                    }
                    HostBanner(
                        title = calloutTitle,
                        text = calloutBody,
                        icon = YuyuIcon.ShieldCheck,
                        tone = "info",
                    )
                }
            }

            // 2.5 自建中继免账号发现管理区（支持 0..8 个独立密钥，未登录官方账号同样可用）
            item(key = "conn_own_relay_discovery") {
                val savedDiscoveries = ui.ownRelayDiscoveries
                SettingsGroupSection(
                    header = YuyuStrings.t("Self-hosted relay discovery"),
                    footer = YuyuStrings.t(
                        "Each access key is stored encrypted on this device and only sent to its matching self-hosted relay when listing computers.",
                    ),
                ) {
                    if (savedDiscoveries.isEmpty()) {
                        SettingsItemRow(
                            title = YuyuStrings.t("Find on your own relay"),
                            subtitle = YuyuStrings.t(
                                "Save your kettu-relay link to discover online computers without a Kettu account.",
                            ),
                            icon = YuyuIcon.Relay,
                            value = YuyuStrings.t("Set up (action)"),
                            valueColor = colors.control,
                            showChevron = true,
                            onClick = {
                                editingOwnRelayDiscovery = null
                                showOwnRelayDiscoverySheet = true
                            },
                        )
                        if (ui.instancePolicy.allowOfficialWebLinks) {
                            SettingsRowDivider()
                            SettingsItemRow(
                                title = YuyuStrings.t("How to set up your own relay"),
                                icon = YuyuIcon.Book,
                                showExternal = true,
                                onClick = { pendingExternalUrl = app.account.page("/docs/relay/") },
                            )
                        }
                    } else {
                        savedDiscoveries.forEachIndexed { idx, item ->
                            if (idx > 0) SettingsRowDivider()
                            SettingsItemRow(
                                title = item.displayName,
                                subtitle = formatOwnRelayDiscoverySummary(item),
                                icon = YuyuIcon.Relay,
                                value = YuyuStrings.t("Update"),
                                valueColor = colors.control,
                                showChevron = true,
                                onClick = {
                                    editingOwnRelayDiscovery = item
                                    showOwnRelayDiscoverySheet = true
                                },
                            )
                        }
                        if (savedDiscoveries.size < OwnRelayDiscoveryStore.MAX_SAVED_RELAYS) {
                            SettingsRowDivider()
                            SettingsItemRow(
                                title = YuyuStrings.t("Add self-hosted relay"),
                                icon = YuyuIcon.Plus,
                                iconTint = colors.control,
                                titleColor = colors.control,
                                onClick = {
                                    editingOwnRelayDiscovery = null
                                    showOwnRelayDiscoverySheet = true
                                },
                            )
                        }
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = if (savedDiscoveries.size > 1) {
                                YuyuStrings.t("Remove all saved relays")
                            } else {
                                YuyuStrings.t("Remove saved relay")
                            },
                            icon = YuyuIcon.Trash,
                            iconTint = colors.dangerStrong,
                            titleColor = colors.dangerStrong,
                            onClick = {
                                app.clearOwnRelayDiscovery()
                                app.showToast(YuyuStrings.t("Cleared"))
                            },
                        )
                    }
                }
            }

            // 3. Connected computers route status summary list (tapping navigates to computer detail)
            if (hostPairs.isNotEmpty()) {
                item(key = "conn_hosts_now") {
                    SettingsGroupSection(
                        header = YuyuStrings.t("Each computer now"),
                        footer = YuyuStrings.t("Owner-hosted relays are configured per computer. Open any computer's page to adjust its relay route preference."),
                    ) {
                        hostPairs.forEachIndexed { idx, (host, hostUi) ->
                            if (idx > 0) SettingsRowDivider()
                            val routeSummary = RelayDisplay.formatConnectionHostRoute(
                                hostUi = hostUi,
                                officialRelayOn = officialOn,
                                signedIn = signedIn,
                                snapshot = snapshot,
                                main = app.regions.main,
                            )
                            val (pillColor, pillBg) = routePillColors(routeSummary.pill.tone)
                            val dimmed = hostUi.linkVisual != HostLinkVisual.Online &&
                                signedIn && !officialOn && hostUi.usesKettuRelay && hostUi.ownRelay == null && hostUi.ownRelays.isEmpty()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onNavigate(AppRoute.Host(host.id)) }
                                    .alpha(if (dimmed) 0.65f else 1f)
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Box(modifier = Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                                    HostSystemIcon(
                                        system = hostUi.platform,
                                        size = 19.dp,
                                        tint = if (hostUi.linkVisual == HostLinkVisual.Online) colors.ink else colors.ink3,
                                    )
                                }
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Text(
                                        text = hostUi.name,
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = routeSummary.detail,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                YuyuTag(
                                    text = routeSummary.pill.label,
                                    color = pillColor,
                                    background = pillBg,
                                )
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
                            }
                        }
                    }
                }
            }

            // 4. What Kettu relay can / cannot see 端到端加密隐私对照表卡片
            item(key = "conn_privacy_table") {
                val seesItems = if (YuyuStrings.isChinese()) {
                    listOf("你的账号", "连接哪台电脑", "连接时间", "流量大小")
                } else {
                    listOf("Your account", "Which computer", "When you connect", "How much data")
                }
                val neverSeesItems = if (YuyuStrings.isChinese()) {
                    listOf("会话与提示词", "代码与文件", "登录态与密钥", "任何你发送的内容")
                } else {
                    listOf("Sessions and prompts", "Code and files", "Sign-ins and keys", "Anything you send")
                }
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "端到端加密与中继可见性" else "End-to-end privacy",
                    footer = if (YuyuStrings.isChinese()) {
                        "右侧内容在这台设备与每台电脑之间采用 Noise 协议全程端到端加密，中继服务器仅透传密文。"
                    } else {
                        "Those are end-to-end encrypted with Noise between this device and each computer."
                    },
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 13.dp),
                    ) {
                        PrivacyComparisonColumn(
                            title = YuyuStrings.t("The relay sees"),
                            icon = YuyuIcon.Eye,
                            iconTint = colors.ink2,
                            items = seesItems,
                            modifier = Modifier.weight(1f),
                        )
                        Box(
                            modifier = Modifier
                                .width(0.5.dp)
                                .height(126.dp)
                                .background(colors.line),
                        )
                        PrivacyComparisonColumn(
                            title = YuyuStrings.t("It never sees"),
                            icon = YuyuIcon.EyeOff,
                            iconTint = colors.ok,
                            items = neverSeesItems,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
    }

    if (canChooseRegion && showRegionPicker && signedIn && officialOn) {
        val hasOfficialEntitlement = (accountStatus as? AccountStatus.SignedIn)
            ?.account?.hasOfficialRelayEntitlement == true
        OfficialRelayRegionPickerSheet(
            preference = preference,
            regionRows = regionRows,
            hasOfficialEntitlement = hasOfficialEntitlement,
            measuring = measuring,
            onTestSpeeds = ::triggerPingRefresh,
            onSelect = { next ->
                app.setPreferredRelay(next)
            },
            onDismiss = { showRegionPicker = false },
        )
    }

    if (showOwnRelayDiscoverySheet) {
        val editing = editingOwnRelayDiscovery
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
                app.showToast(YuyuStrings.t("Cleared"))
            },
            onSaved = {
                showOwnRelayDiscoverySheet = false
                editingOwnRelayDiscovery = null
                app.showToast(YuyuStrings.t("Self-hosted relay saved"))
            },
            onDismiss = {
                showOwnRelayDiscoverySheet = false
                editingOwnRelayDiscovery = null
            },
        )
    }

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(context, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

@Composable
private fun PrivacyComparisonColumn(
    title: String,
    icon: YuyuIcon,
    iconTint: Color,
    items: List<String>,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier.padding(horizontal = 14.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.padding(bottom = 3.dp),
        ) {
            YuyuIconView(icon = icon, size = 15.dp, tint = iconTint)
            Text(
                text = title,
                style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        items.forEach { text ->
            Text(
                text = text,
                style = YuyuType.facts,
                color = colors.ink2,
            )
        }
    }
}

// ============================================================================
// 子页 3：Notifications（系统权限检查、总开关、按电脑入口、Live Updates、锁屏隐私）
// ============================================================================

@Composable
private fun NotificationsSettingsSubScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    val hostPairs = ui.hosts.map { it to it.state.collectAsState().value }

    var systemGranted by remember { mutableStateOf(app.notifications.hasPermission()) }
    var promotedGranted by remember { mutableStateOf(app.notifications.canPostPromotedNotifications()) }
    val supportsPromoted = remember { app.notifications.supportsPromotedLiveUpdates() }
    val oemEnv = remember { app.notifications.oemLiveEnvironment() }
    val requireBiometricForAllow by app.lock.confirmApprovals.collectAsState()
    var masterEnabled by remember { mutableStateOf(app.notifications.enabled) }
    var liveUpdates by remember { mutableStateOf(app.notifications.liveUpdatesEnabled) }
    var keepAliveInBackground by remember { mutableStateOf(app.notifications.keepAliveInBackgroundEnabled) }
    // 锁屏隐私开关：开启表示隐藏敏感会话与命令内容（对应 showLockScreenDetails == false）
    var hideLockScreenContent by remember { mutableStateOf(!app.notifications.showLockScreenDetails) }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        systemGranted = granted || app.notifications.hasPermission()
        promotedGranted = app.notifications.canPostPromotedNotifications()
        if (systemGranted) {
            app.notifications.ensureChannels()
            app.syncWidgetsAndLiveNotifications()
        }
    }

    // Re-sync system notification & API 36+ promoted live update permissions when returning from Android settings.
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                val nextSystem = app.notifications.hasPermission()
                val nextPromoted = app.notifications.canPostPromotedNotifications()
                val changed = nextSystem != systemGranted || nextPromoted != promotedGranted
                systemGranted = nextSystem
                promotedGranted = nextPromoted
                if (changed) {
                    if (nextSystem) app.notifications.ensureChannels()
                    app.syncWidgetsAndLiveNotifications()
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val controlsActive = systemGranted && masterEnabled

    SettingsLazyPage(
        title = YuyuStrings.t("Notifications"),
        onBack = onBack,
    ) {
            // 1. 系统通知未授权时的顶部醒目提示横幅
            if (!systemGranted) {
                item(key = "notif_denied_banner") {
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        backgroundColor = colors.attTint,
                        borderColor = colors.attRing,
                        cornerRadius = 15.dp,
                        padding = PaddingValues(14.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(34.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(colors.fox.copy(alpha = 0.14f)),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.BellOff, size = 18.dp, tint = colors.fox)
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                SelectionContainer {
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(
                                            text = YuyuStrings.t("Notifications are off for Kettu"),
                                            style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = if (YuyuStrings.isChinese()) {
                                                "系统当前未授予通知权限，电脑无法在智能体等待你批准或完成任务时提醒这台设备。"
                                            } else {
                                                "Your computers can't alert this device when an agent needs your approval. Allow notifications in Android settings."
                                            },
                                            style = YuyuType.facts,
                                            color = colors.ink2,
                                        )
                                    }
                                }
                                Spacer(Modifier.height(6.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                        YuyuButton(
                                            text = if (YuyuStrings.isChinese()) "请求通知权限" else "Allow notifications",
                                            compact = true,
                                            onClick = { permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) },
                                        )
                                    }
                                    YuyuButton(
                                        text = if (YuyuStrings.isChinese()) "前往系统设置" else "Open settings",
                                        icon = YuyuIcon.External,
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = { openAppNotificationSettings(activity) },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 1.5 ColorOS 16+ 流体云权限未开启时的温和引导与三项自检清单
            if (oemEnv.supportsNativeFluidCloud && controlsActive && liveUpdates && !promotedGranted) {
                item(key = "notif_coloros_setup_banner") {
                    ColorOsFluidCloudSetupBanner(
                        onOpenFluidCloudSettings = { OemLiveUpdates.openFluidCloudSettings(activity, oemEnv) },
                        onOpenBatterySettings = { OemLiveUpdates.openBackgroundBatterySettings(activity) },
                    )
                }
                item(key = "notif_coloros_readiness") {
                    ColorOsReadinessChecklistSection(
                        systemGranted = systemGranted,
                        promotedGranted = promotedGranted,
                        keepAliveEnabled = keepAliveInBackground,
                        onOpenNotificationSettings = { openAppNotificationSettings(activity) },
                        onOpenFluidCloudSettings = { OemLiveUpdates.openFluidCloudSettings(activity, oemEnv) },
                        onOpenBatterySettings = { OemLiveUpdates.openBackgroundBatterySettings(activity) },
                    )
                }
            }

            // 2. 总开关与系统通知渠道入口
            item(key = "notif_master") {
                val localFooter = if (ui.localMode) {
                    if (YuyuStrings.isChinese()) {
                        "当前处于本地模式，电脑无法通过鱼鱼 Code 推送服务发送通知；在「你 › 账号」登录即可开启远程推送。"
                    } else {
                        "In Local mode, your computers can't send push notifications. Sign in under You › Account to receive them."
                    }
                } else {
                    null
                }
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "通知总控" else "General",
                    footer = localFooter,
                ) {
                    SettingsToggleRow(
                        title = if (YuyuStrings.isChinese()) "允许鱼鱼 Code 通知" else "Allow notifications",
                        subtitle = YuyuStrings.t("Requests, finished turns and errors while Kettu is open"),
                        icon = YuyuIcon.Bell,
                        checked = masterEnabled && systemGranted,
                        onCheckedChange = { wantOn ->
                            if (wantOn && !systemGranted) {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                    permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                } else {
                                    openAppNotificationSettings(activity)
                                }
                            }
                            masterEnabled = wantOn
                            app.notifications.enabled = wantOn
                            if (wantOn) {
                                app.notifications.ensureChannels()
                            }
                            app.syncWidgetsAndLiveNotifications()
                        },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = if (YuyuStrings.isChinese()) "系统通知横幅与铃声" else "Channels, banners and sounds",
                        icon = YuyuIcon.Settings,
                        trailing = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                ConnectionStatusDot(
                                    state = if (systemGranted) HostLinkVisual.Online else HostLinkVisual.Failed,
                                    size = 7.dp,
                                )
                                Text(
                                    text = if (systemGranted) {
                                        if (YuyuStrings.isChinese()) "已允许" else "Allowed"
                                    } else {
                                        YuyuStrings.t("Off")
                                    },
                                    style = YuyuType.facts,
                                    color = if (systemGranted) colors.ink2 else colors.danger,
                                )
                            }
                        },
                        showExternal = true,
                        onClick = { openAppNotificationSettings(activity) },
                    )
                }
            }

            // 3. 按电脑独立通知设置
            if (hostPairs.isNotEmpty()) {
                item(key = "notif_hosts") {
                    SettingsGroupSection(
                        header = YuyuStrings.t("From your computers"),
                        footer = if (!systemGranted) {
                            YuyuStrings.t("Your choices are kept. They apply once Android lets Kettu notify you.")
                        } else {
                            YuyuStrings.t("Each computer sends only the kinds you turn on for it.")
                        },
                    ) {
                        hostPairs.forEachIndexed { idx, (host, hostUi) ->
                            if (idx > 0) SettingsRowDivider()
                            SettingsItemRow(
                                title = hostUi.name,
                                subtitle = if (hostUi.linkVisual == HostLinkVisual.Online) {
                                    if (YuyuStrings.isChinese()) "点击管理这台电脑的通知类型" else "Choose which events notify this device"
                                } else {
                                    YuyuStrings.t("Offline")
                                },
                                leading = { HostSystemIcon(system = hostUi.platform, size = 20.dp, tint = colors.ink) },
                                trailing = if (hostUi.linkVisual != HostLinkVisual.Online) {
                                    {
                                        ConnectionStatusDot(state = hostUi.linkVisual, size = 7.dp)
                                    }
                                } else {
                                    null
                                },
                                showChevron = true,
                                onClick = { onNavigate(AppRoute.HostNotifications(host.id)) },
                            )
                        }
                    }
                }
            }

            // 4. 流体云 / 实时更新与锁屏隐私开关
            item(key = "notif_device_behavior") {
                val isZh = YuyuStrings.isChinese()
                val romBadge = oemEnv.romBadgeLabel()
                val headerBadgeText = when {
                    oemEnv.supportsNativeFluidCloud && romBadge != null -> if (promotedGranted) {
                        if (isZh) "$romBadge · 流体云已就绪" else "$romBadge · Ready"
                    } else {
                        if (isZh) "$romBadge · 待授权" else "$romBadge · Setup needed"
                    }
                    oemEnv.isLegacyOplus && romBadge != null -> romBadge
                    else -> null
                }
                val deviceFooter = if (oemEnv.supportsNativeFluidCloud) {
                    if (isZh) {
                        "提示：若已开启流体云但锁屏未出现底部「锁屏岛」，请在系统「设置 › 通知与控制中心 › 锁屏通知样式」中选择胶囊模式。"
                    } else {
                        "Tip: If Lock Screen capsules do not appear after enabling Fluid Cloud, choose Capsule style under Settings › Notifications › Lock Screen."
                    }
                } else {
                    null
                }
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (oemEnv.isLegacyOplus) {
                        ColorOsLegacyCompatibilityCard()
                    }
                    SettingsGroupSection(
                        header = if (isZh) "这台设备上的展示方式" else "On this device",
                        headerTrailing = headerBadgeText?.let { label ->
                            {
                                OemStatusBadge(
                                    text = label,
                                    warning = oemEnv.supportsNativeFluidCloud && !promotedGranted,
                                )
                            }
                        },
                        footer = deviceFooter,
                    ) {
                        SettingsToggleRow(
                            title = if (oemEnv.isLegacyOplus) {
                                if (isZh) "常驻实时提醒" else "Ongoing waiting banner"
                            } else {
                                oemEnv.featureTitle(isZh)
                            },
                            subtitle = when {
                                oemEnv.supportsNativeFluidCloud && isZh ->
                                    "在顶部流体云胶囊与锁屏实况卡片展示活跃会话与待审批请求"
                                oemEnv.supportsNativeFluidCloud ->
                                    "Show active sessions and pending requests in the Fluid Cloud capsule and Lock Screen"
                                oemEnv.isLegacyOplus && isZh ->
                                    "存在待审批请求时在通知栏持续计时提醒"
                                else ->
                                    YuyuStrings.t("Show active sessions and pending requests in the status bar and on the Lock Screen")
                            },
                            icon = if (oemEnv.supportsNativeFluidCloud) YuyuIcon.Cloud else YuyuIcon.Activity,
                            iconTint = if (oemEnv.supportsNativeFluidCloud) colors.control else colors.iconInk,
                            checked = liveUpdates,
                            enabled = controlsActive,
                            onCheckedChange = { on ->
                                liveUpdates = on
                                app.notifications.liveUpdatesEnabled = on
                                app.syncWidgetsAndLiveNotifications()
                            },
                        )
                        if (supportsPromoted) {
                            SettingsRowDivider()
                            SettingsItemRow(
                                title = oemEnv.permissionRowTitle(isZh),
                                subtitle = if (oemEnv.supportsNativeFluidCloud) {
                                    if (isZh) {
                                        "允许 ColorOS 将鱼鱼 Code 实时状态提升至顶部胶囊与锁屏岛"
                                    } else {
                                        "Allow ColorOS to promote active Yuyu Code sessions into Fluid Cloud and Lock Screen"
                                    }
                                } else {
                                    YuyuStrings.t("Allow Android to show active Kettu sessions in the status bar and on the Lock Screen")
                                },
                                icon = YuyuIcon.Settings,
                                trailing = {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        ConnectionStatusDot(
                                            state = if (promotedGranted) HostLinkVisual.Online else HostLinkVisual.Failed,
                                            size = 7.dp,
                                        )
                                        Text(
                                            text = if (promotedGranted) {
                                                YuyuStrings.t("Allowed")
                                            } else {
                                                YuyuStrings.t("Off")
                                            },
                                            style = YuyuType.facts,
                                            color = if (promotedGranted) colors.ink2 else colors.danger,
                                        )
                                    }
                                },
                                showExternal = true,
                                onClick = { OemLiveUpdates.openFluidCloudSettings(activity, oemEnv) },
                            )
                        }
                        SettingsRowDivider()
                        SettingsToggleRow(
                            title = if (isZh) "后台运行会话时保持连接" else "Keep connection active in background",
                            subtitle = if (oemEnv.supportsNativeFluidCloud) {
                                if (isZh) {
                                    "与流体云合一保活，避免 ColorOS 冻结后台导致状态中断"
                                } else {
                                    "Shares the Fluid Cloud notification to keep host links alive without duplicate banners"
                                }
                            } else if (isZh) {
                                "仅当有运行中会话或待审批请求且应用退入后台时短暂保活，空闲后自动停止"
                            } else {
                                "Briefly keep links alive only while turns run or requests wait in the background, stopping once idle"
                            },
                            icon = YuyuIcon.Network,
                            checked = keepAliveInBackground,
                            enabled = true,
                            onCheckedChange = { on ->
                                keepAliveInBackground = on
                                app.notifications.keepAliveInBackgroundEnabled = on
                                app.syncWidgetsAndLiveNotifications()
                            },
                        )
                        SettingsRowDivider()
                        SettingsToggleRow(
                            title = if (isZh) "锁屏隐藏敏感内容" else "Hide sensitive content on Lock Screen",
                            subtitle = if (oemEnv.supportsNativeFluidCloud) {
                                if (isZh) {
                                    "开启后在锁屏与流体云隐藏会话标题、命令详情与快捷允许按钮"
                                } else {
                                    "On: hide session titles, command text, and quick Allow buttons on the Lock Screen and Fluid Cloud"
                                }
                            } else if (isZh) {
                                "开启后在锁屏隐藏会话标题与命令详情，仅显示哪台电脑有新请求"
                            } else {
                                "On: hide session titles and command text on the Lock Screen, showing only that a computer needs you"
                            },
                            icon = YuyuIcon.EyeOff,
                            checked = hideLockScreenContent,
                            enabled = controlsActive,
                            onCheckedChange = { hide ->
                                hideLockScreenContent = hide
                                app.notifications.showLockScreenDetails = !hide
                                app.syncWidgetsAndLiveNotifications()
                            },
                        )
                    }
                }
            }

            // 5. 流体云双态实时预览（Android 16+ / ColorOS 16+）或旧版常驻降级预览
            item(key = "notif_lockscreen_preview") {
                if (supportsPromoted) {
                    FluidCloudInteractivePreviewCard(
                        oemEnv = oemEnv,
                        appIcon = ui.appIcon,
                        hideLockScreenContent = hideLockScreenContent,
                        requireBiometricForAllow = requireBiometricForAllow,
                    )
                } else {
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        backgroundColor = colors.card,
                        cornerRadius = 15.dp,
                        padding = PaddingValues(14.dp),
                    ) {
                        Text(
                            text = if (oemEnv.isLegacyOplus) {
                                if (YuyuStrings.isChinese()) {
                                    "当前系统通知栏常驻预览（${oemEnv.romBadgeLabel() ?: "ColorOS"} 降级态）"
                                } else {
                                    "Ongoing notification preview (${oemEnv.romBadgeLabel() ?: "ColorOS"} fallback)"
                                }
                            } else if (YuyuStrings.isChinese()) {
                                "锁屏提醒预览"
                            } else {
                                "Lock Screen preview"
                            },
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                        Spacer(Modifier.height(8.dp))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.subtle)
                                .padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            AppIconPreviewBadge(icon = ui.appIcon, size = 32.dp, cornerRadius = 8.dp)
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = if (hideLockScreenContent) {
                                        "MacBook Pro"
                                    } else if (YuyuStrings.isChinese()) {
                                        "修复登录回调 · MacBook Pro"
                                    } else {
                                        "Fix OAuth callback · MacBook Pro"
                                    },
                                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = if (hideLockScreenContent) {
                                        YuyuStrings.t("Waiting for your answer")
                                    } else if (YuyuStrings.isChinese()) {
                                        "Claude Code 请求运行 ./gradlew test"
                                    } else {
                                        "Claude Code wants to run ./gradlew test"
                                    },
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
    }
}

// ============================================================================
// Sub-screen 4: Appearance (Theme grid + Theme library, Color mode previews,
// 7-step text size slider, reading font preference, navigation & shortcuts)
// ============================================================================

@Composable
private fun AppearanceSettingsSubScreen(
    app: AppModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val themeStore = rememberThemeStore()
    val themeState by themeStore.state.collectAsState()

    val targetHost = remember(ui.hosts, ui.hostFilter) { themeStore.targetHost(app) }
    val themesHost = targetHost ?: ui.hosts.firstOrNull()
    var reinstallingBroken by remember { mutableStateOf(false) }

    LaunchedEffect(targetHost?.id) {
        themeStore.refresh(targetHost)
    }

    val pinnedMode = themeState.pinnedMode
    val activeOptionValues = remember(themeState.activeInstalledTheme, themeState.optionValuesByTheme) {
        themeState.activeInstalledTheme?.let { themeState.optionValuesFor(it.id) }.orEmpty()
    }
    val activeLightPreview = remember(themeState.activeInstalledTheme, pinnedMode, activeOptionValues) {
        if (pinnedMode == YuyuThemeMode.DARK) ThemePreviewColors.kettu(dark = false)
        else ThemePreviewColors.from(themeState.activeInstalledTheme, dark = false, optionValues = activeOptionValues)
    }
    val activeDarkPreview = remember(themeState.activeInstalledTheme, pinnedMode, activeOptionValues) {
        if (pinnedMode == YuyuThemeMode.LIGHT) ThemePreviewColors.kettu(dark = true)
        else ThemePreviewColors.from(themeState.activeInstalledTheme, dark = true, optionValues = activeOptionValues)
    }

    // 7-step text size slider index (defaults to standard Large = index 3 when following system).
    val effectiveStepIndex = ui.textSizeStep?.index ?: TextSizeStep.Large.index
    val previewStep = TextSizeStep.fromIndex(effectiveStepIndex) ?: TextSizeStep.Large

    SettingsLazyPage(
        title = YuyuStrings.t("Appearance"),
        onBack = onBack,
    ) {
            // 0. Broken active theme recovery banner (always styled in built-in Kettu trust surface)
            themeState.brokenActiveTheme?.let { broken ->
                item(key = "app_theme_broken") {
                    BrokenThemeRecoveryCard(
                        broken = broken,
                        canReinstall = targetHost != null && broken.marketplace != null,
                        reinstalling = reinstallingBroken,
                        onUseKettu = { themeStore.resetToDefault() },
                        onReinstall = {
                            val host = targetHost ?: return@BrokenThemeRecoveryCard
                            val listingId = broken.marketplace?.listingId ?: return@BrokenThemeRecoveryCard
                            reinstallingBroken = true
                            scope.launch {
                                runCatching {
                                    themeStore.installMarketplace(
                                        listingId = listingId,
                                        host = host,
                                        update = true,
                                        use = true,
                                    )
                                }
                                reinstallingBroken = false
                            }
                        },
                    )
                }
            }

            // 1. Single streamlined Theme row navigating directly to Marketplace > Installed > Themes
            item(key = "app_theme_row") {
                val themeFooter = if (pinnedMode != null) {
                    val modeLabel = if (pinnedMode == YuyuThemeMode.DARK) {
                        YuyuStrings.t("Dark")
                    } else {
                        YuyuStrings.t("Light")
                    }
                    YuyuStrings.tf(
                        "%@ is a %@ theme. Browse, switch, or remove themes in Marketplace.",
                        themeState.activeThemeName,
                        modeLabel,
                    )
                } else {
                    YuyuStrings.t(
                        "Browse, switch, or install theme packages in Marketplace. Your choice applies only to this device.",
                    )
                }
                SettingsGroupSection(footer = themeFooter) {
                    SettingsItemRow(
                        title = YuyuStrings.t("Theme"),
                        icon = YuyuIcon.Appearance,
                        trailing = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                if (themeState.brokenActiveTheme != null) {
                                    YuyuTag(
                                        text = YuyuStrings.t("Needs attention"),
                                        color = colors.warning,
                                        background = colors.warningTint,
                                    )
                                } else {
                                    ThemeCardSwatch(
                                        light = activeLightPreview,
                                        dark = activeDarkPreview,
                                        pinnedMode = pinnedMode,
                                        size = 24.dp,
                                        cornerRadius = 6.dp,
                                    )
                                }
                                Text(
                                    text = themeState.activeThemeName,
                                    style = YuyuType.facts.copy(fontSize = 14.sp),
                                    color = colors.ink2,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        },
                        showChevron = true,
                        onClick = {
                            if (themesHost != null) {
                                onNavigate(
                                    AppRoute.Marketplace(
                                        hostId = themesHost.id,
                                        tab = MarketTabKind.Installed,
                                        initialFilter = "themes",
                                    ),
                                )
                            } else {
                                onNavigate(AppRoute.ThemeLibrary)
                            }
                        },
                    )
                }
            }

            // 2. Color mode cards (with single-mode pinning label & preserved underlying user preference)
            item(key = "app_color_mode") {
                val colorModeFooter = pinnedMode?.let { pinned ->
                    val pinnedLabel = if (pinned == YuyuThemeMode.DARK) {
                        YuyuStrings.t("Dark")
                    } else {
                        YuyuStrings.t("Light")
                    }
                    YuyuStrings.tf(
                        "Pinned to %@ by %@. Your %@ choice returns when you switch to a theme with both modes.",
                        pinnedLabel,
                        themeState.activeThemeName,
                        ui.appearance.localizedName(),
                    )
                }
                SettingsGroupSection(
                    header = YuyuStrings.t("Color mode"),
                    headerTrailing = pinnedMode?.let { pinned ->
                        {
                            Text(
                                text = ThemePresentation.modeBadge(pinned),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    },
                    footer = colorModeFooter,
                    contentPadding = PaddingValues(14.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        AppearanceMode.entries.forEach { mode ->
                            val isPinnedTarget = when (pinnedMode) {
                                YuyuThemeMode.LIGHT -> mode == AppearanceMode.Light
                                YuyuThemeMode.DARK -> mode == AppearanceMode.Dark
                                null -> true
                            }
                            AppearancePreviewCard(
                                mode = mode,
                                lightColors = activeLightPreview,
                                darkColors = activeDarkPreview,
                                selected = if (pinnedMode != null) isPinnedTarget else ui.appearance == mode,
                                dimmed = pinnedMode != null && !isPinnedTarget,
                                enabled = pinnedMode == null,
                                onClick = { app.setAppearance(mode) },
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }

            // 2. 7 档实时文字大小滑块与实时预览气泡
            item(key = "app_text_size") {
                SettingsGroupSection(
                    header = YuyuStrings.t("Text size"),
                    headerTrailing = {
                        if (ui.textSizeStep == null) {
                            Text(
                                text = if (YuyuStrings.isChinese()) "跟随系统" else "Follows system",
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        } else {
                            Text(
                                text = if (YuyuStrings.isChinese()) "恢复系统默认" else "Use system size",
                                style = YuyuType.buttonSmall.copy(fontSize = 13.sp),
                                color = colors.control,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .clickable {
                                        app.setTextSizeStep(null)
                                    }
                                    .padding(horizontal = 4.dp, vertical = 2.dp),
                            )
                        }
                    },
                    footer = if (YuyuStrings.isChinese()) {
                        "拖动滑块即可立即按 7 档缩放回复、列表和菜单字号，也可随时恢复跟随系统默认。"
                    } else {
                        "Follows your system text size until you move the slider. Replies, lists and menus scale together."
                    },
                    contentPadding = PaddingValues(12.dp),
                ) {
                    // 实时预览气泡卡片（直观呈现当前滑块档位字号）
                    TextSizePreviewBubble(step = previewStep)

                    Spacer(Modifier.height(14.dp))

                    // Custom 7-step Kettu slider with raised thumb and tactile segment ticks
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = "A",
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            color = colors.ink3,
                        )
                        YuyuStepSlider(
                            value = effectiveStepIndex,
                            steps = TextSizeStep.entries.size,
                            onValueChange = { idx ->
                                val snapped = TextSizeStep.fromIndex(idx)
                                if (snapped != null && snapped != ui.textSizeStep) {
                                    app.setTextSizeStep(snapped)
                                }
                            },
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "A",
                            fontSize = 21.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.ink3,
                        )
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = previewStep.localizedName(),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                        )
                        Text(
                            text = "${(previewStep.scale * 100).roundToInt()}%",
                            style = YuyuType.mono.copy(fontSize = 12.5.sp).tabular,
                            color = colors.ink3,
                        )
                    }
                }
            }

            // 2.5 Reading font / typography preference (compatible with 7-step text size scaling)
            item(key = "app_reading_font") {
                SettingsGroupSection(
                    header = YuyuStrings.t("Reading font"),
                    footer = YuyuStrings.t("Applies across session replies, prose, and lists on this device."),
                    contentPadding = PaddingValues(12.dp),
                ) {
                    YuyuSegmentedControl(
                        options = listOf(
                            ThemeFontPreference.Default to YuyuStrings.t("Default"),
                            ThemeFontPreference.Serif to YuyuStrings.t("Serif"),
                            ThemeFontPreference.Monospace to YuyuStrings.t("Mono"),
                        ),
                        selected = themeState.fontPreference,
                        onSelect = { pref -> themeStore.setFontPreference(pref) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }

            // 3. 底部导航栏标签开关（默认纯图标，对齐 iOS）
            item(key = "tab_bar_labels") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "导航栏" else "Navigation",
                    footer = if (YuyuStrings.isChinese()) {
                        "默认仅显示图标，与 iOS 保持一致；开启后在图标下方显示文字名称。"
                    } else {
                        "Icons only by default to match iOS. Turn on to show text labels below tab icons."
                    },
                ) {
                    SettingsItemRow(
                        title = if (YuyuStrings.isChinese()) "底部导航栏显示文字" else "Show tab bar labels",
                        icon = YuyuIcon.Layers,
                        trailing = {
                            YuyuSwitch(
                                checked = ui.showTabBarLabels,
                                onCheckedChange = { app.setShowTabBarLabels(it) },
                            )
                        },
                        onClick = { app.setShowTabBarLabels(!ui.showTabBarLabels) },
                    )
                }
            }

            // 4. 快捷入口：App Icon & Language
            item(key = "app_shortcuts") {
                SettingsGroupSection {
                    if (YuyuBrand.PICKS_APP_ICON) SettingsItemRow(
                        title = YuyuStrings.t("App icon"),
                        icon = YuyuIcon.Apps,
                        trailing = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(7.dp),
                            ) {
                                AppIconPreviewBadge(icon = ui.appIcon, size = 22.dp, cornerRadius = 6.dp)
                                Text(
                                    text = ui.appIcon.localizedLabel(),
                                    style = YuyuType.facts.copy(fontSize = 14.sp),
                                    color = colors.ink2,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                            }
                        },
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.AppIcon)) },
                    )
                    if (YuyuBrand.PICKS_APP_ICON) SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Language"),
                        icon = YuyuIcon.Language,
                        value = shownLanguageLabel(ui.language),
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.Language) },
                    )
                }
            }
    }
}

/** Miniature Color Mode preview card reflecting the active theme's light & dark palettes. */
@Composable
private fun AppearancePreviewCard(
    mode: AppearanceMode,
    lightColors: ThemePreviewColors,
    darkColors: ThemePreviewColors,
    selected: Boolean,
    dimmed: Boolean = false,
    enabled: Boolean = true,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val cardShape = RoundedCornerShape(14.dp)

    Column(
        modifier = modifier
            .alpha(if (dimmed) 0.42f else 1f)
            .clip(RoundedCornerShape(16.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(2.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(134.dp)
                .then(
                    if (selected) {
                        Modifier
                            .border(2.dp, colors.control, cardShape)
                            .padding(3.dp)
                    } else {
                        Modifier
                    },
                )
                .clip(RoundedCornerShape(if (selected) 11.dp else 14.dp))
                .border(0.5.dp, colors.lineStrong, RoundedCornerShape(if (selected) 11.dp else 14.dp)),
        ) {
            when (mode) {
                AppearanceMode.System -> {
                    ThemeMiniPhonePreview(preview = lightColors)
                    Box(modifier = Modifier.fillMaxSize().clip(ThemeDiagonalBottomRightShape)) {
                        ThemeMiniPhonePreview(preview = darkColors)
                    }
                }
                AppearanceMode.Light -> ThemeMiniPhonePreview(preview = lightColors)
                AppearanceMode.Dark -> ThemeMiniPhonePreview(preview = darkColors)
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.height(20.dp),
        ) {
            if (selected) {
                YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control)
            }
            Text(
                text = mode.localizedName(),
                style = YuyuType.buttonSmall.copy(
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                ),
                color = if (selected) colors.ink else colors.ink2,
                maxLines = 1,
            )
        }
    }
}

/** 实时文字大小预览对话气泡卡片。 */
@Composable
private fun TextSizePreviewBubble(step: TextSizeStep) {
    val colors = Palette.colors
    // 按 16sp 基准并直接以当前字体缩放渲染（YuyuTheme 也会随 ui.textSizeStep 同步刷新 LocalDensity）
    val sampleBodySize = 15.5.sp
    val sampleCodeSize = 14.sp

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Box(
            modifier = Modifier.fillMaxWidth(),
            contentAlignment = Alignment.CenterEnd,
        ) {
            Text(
                text = buildAnnotatedString {
                    if (YuyuStrings.isChinese()) {
                        append("给报告命令加上 ")
                        withStyle(
                            SpanStyle(
                                fontFamily = YuyuMonoFont,
                                fontSize = sampleCodeSize,
                                color = colors.codeInline,
                                background = colors.codeInlineBg,
                            ),
                        ) { append(" --json ") }
                        append(" 参数。")
                    } else {
                        append("Add a ")
                        withStyle(
                            SpanStyle(
                                fontFamily = YuyuMonoFont,
                                fontSize = sampleCodeSize,
                                color = colors.codeInline,
                                background = colors.codeInlineBg,
                            ),
                        ) { append(" --json ") }
                        append(" flag to the report.")
                    }
                },
                style = YuyuType.body.copy(fontSize = sampleBodySize),
                color = colors.ink,
                modifier = Modifier
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.card)
                    .border(0.5.dp, colors.line, RoundedCornerShape(16.dp))
                    .padding(horizontal = 12.dp, vertical = 7.dp),
            )
        }
        Text(
            text = buildAnnotatedString {
                if (YuyuStrings.isChinese()) {
                    append("报告命令现在支持 ")
                    withStyle(
                        SpanStyle(
                            fontFamily = YuyuMonoFont,
                            fontSize = sampleCodeSize,
                            color = colors.codeInline,
                            background = colors.codeInlineBg,
                        ),
                    ) { append(" --json ") }
                    append("，输出与表格中一致的数据行。")
                } else {
                    append("The report command now takes ")
                    withStyle(
                        SpanStyle(
                            fontFamily = YuyuMonoFont,
                            fontSize = sampleCodeSize,
                            color = colors.codeInline,
                            background = colors.codeInlineBg,
                        ),
                    ) { append(" --json ") }
                    append(". It prints the same rows the table shows.")
                }
            },
            style = YuyuType.body.copy(fontSize = sampleBodySize),
            color = colors.prose,
        )
    }
}

// ============================================================================
// Sub-screen 5: AppIcon (Classic & Origami brand icon grids — all 15 icons)
// ============================================================================

/** Exported metadata descriptor for all 15 selectable Classic + Origami launcher icons. */
data class AppIconCatalogEntry(
    val icon: YuyuAppIcon,
    val group: Group,
    val aliasClassName: String,
) {
    enum class Group { Classic, Origami }
}

/** Exported catalog exposing all 15 app icons (6 Classic + 9 Origami) matching hi-fi & iOS PR #222. */
object YuyuAppIconCatalog {
    val classic: List<AppIconCatalogEntry> = YuyuAppIcon.classicEntries.map {
        AppIconCatalogEntry(icon = it, group = AppIconCatalogEntry.Group.Classic, aliasClassName = it.aliasName)
    }
    val origami: List<AppIconCatalogEntry> = YuyuAppIcon.origamiEntries.map {
        AppIconCatalogEntry(icon = it, group = AppIconCatalogEntry.Group.Origami, aliasClassName = it.aliasName)
    }
    val all: List<AppIconCatalogEntry> = classic + origami
}

@Composable
private fun AppIconSettingsSubScreen(
    app: AppModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors

    SettingsLazyPage(
        title = YuyuStrings.t("App icon"),
        onBack = onBack,
    ) {
            item(key = "icon_grid_classic") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "经典" else "Classic",
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 18.dp),
                ) {
                    AppIconGrid(
                        icons = YuyuAppIcon.classicEntries,
                        selectedIcon = ui.appIcon,
                        onSelect = { app.setAppIcon(it) },
                    )
                }
            }
            item(key = "icon_grid_origami") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "折纸" else "Origami",
                    footer = if (YuyuStrings.isChinese()) {
                        "选中后会立即切换主屏幕与应用切换器中的鱼鱼 Code 图标。部分启动器可能需要几秒刷新桌面缓存。"
                    } else {
                        "Changes the icon on your Home Screen and App Switcher right away. Some launchers may take a few seconds to refresh."
                    },
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 18.dp),
                ) {
                    AppIconGrid(
                        icons = YuyuAppIcon.origamiEntries,
                        selectedIcon = ui.appIcon,
                        onSelect = { app.setAppIcon(it) },
                    )
                }
            }
    }
}

@Composable
private fun AppIconGrid(
    icons: List<YuyuAppIcon>,
    selectedIcon: YuyuAppIcon,
    onSelect: (YuyuAppIcon) -> Unit,
) {
    val rows = icons.chunked(3)
    Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
        rows.forEach { rowIcons ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                rowIcons.forEach { icon ->
                    val chosen = selectedIcon == icon
                    AppIconGridCell(
                        icon = icon,
                        selected = chosen,
                        onClick = {
                            if (!chosen) onSelect(icon)
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
                repeat(3 - rowIcons.size) {
                    Spacer(modifier = Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
private fun AppIconGridCell(
    icon: YuyuAppIcon,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val outerShape = RoundedCornerShape(22.dp)

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
            .padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .then(
                    if (selected) {
                        Modifier
                            .border(2.dp, colors.control, outerShape)
                            .padding(4.dp)
                    } else {
                        Modifier.padding(4.dp)
                    },
                ),
            contentAlignment = Alignment.Center,
        ) {
            AppIconPreviewBadge(icon = icon, size = 72.dp, cornerRadius = 17.dp)
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.height(18.dp),
        ) {
            if (selected) {
                YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control)
            }
            Text(
                text = icon.localizedLabel(),
                style = YuyuType.facts.copy(
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                ),
                color = if (selected) colors.ink else colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

// ============================================================================
// 子页 6：Security（生物识别锁、验证后切换、锁定延迟、隐私防截屏、终端 5 分钟锁）
// ============================================================================

@Composable
private fun SecuritySettingsSubScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val lockApp by app.lock.lockApp.collectAsState()
    val lockDelay by app.lock.lockDelaySeconds.collectAsState()
    val confirmApprovals by app.lock.confirmApprovals.collectAsState()
    val confirmFullAccess by app.lock.confirmFullAccess.collectAsState()
    val colors = Palette.colors

    var biometricReady by remember { mutableStateOf(BiometricHelper.isAvailable(activity)) }
    var secureRecents by remember { mutableStateOf(readSecureScreenEnabled(activity)) }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                biometricReady = BiometricHelper.isAvailable(activity)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    /** 在修改敏感安全开关前强制通过系统生物识别/设备凭据核验。 */
    fun verifyAndRun(title: String, action: () -> Unit) {
        if (!biometricReady) {
            app.showToast(
                if (YuyuStrings.isChinese()) "请先在系统设置中录入指纹、人脸或锁屏密码"
                else "Set up biometrics or a screen lock in Android settings first",
            )
            return
        }
        BiometricHelper.authenticate(
            activity = activity,
            title = title,
            subtitle = if (YuyuStrings.isChinese()) "验证身份以更改安全设置" else "Verify your identity to change security settings",
        ) { verified ->
            if (verified) {
                action()
            } else {
                app.showToast(if (YuyuStrings.isChinese()) "身份验证未通过" else "Verification cancelled")
            }
        }
    }

    val delayChoices = listOf(
        0 to YuyuStrings.t("Immediately"),
        60 to YuyuStrings.t("1 minute"),
        300 to YuyuStrings.t("5 minutes"),
        900 to if (YuyuStrings.isChinese()) "15 分钟" else "15 minutes",
    )

    SettingsLazyPage(
        title = if (YuyuStrings.isChinese()) "安全与生物锁" else "Security",
        onBack = onBack,
    ) {
            // 生物识别硬件不可用时的提示横幅
            if (!biometricReady) {
                item(key = "sec_no_biometric") {
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        backgroundColor = colors.warningTint,
                        borderColor = colors.warning.copy(alpha = 0.25f),
                        cornerRadius = 15.dp,
                        padding = PaddingValues(14.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Alert, size = 20.dp, tint = colors.warning)
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                SelectionContainer {
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(
                                            text = if (YuyuStrings.isChinese()) "尚未设置系统生物识别或锁屏密码" else "No biometric or screen lock set up",
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = if (YuyuStrings.isChinese()) {
                                                "前往 Android 系统安全设置录入指纹、人脸或锁屏密码后，即可启用鱼鱼 Code 应用锁。"
                                            } else {
                                                "Enroll fingerprint, face unlock, or a device PIN in Android settings to enable Yuyu Code app lock."
                                            },
                                            style = YuyuType.facts,
                                            color = colors.ink2,
                                        )
                                    }
                                }
                                YuyuButton(
                                    text = if (YuyuStrings.isChinese()) "打开系统安全设置" else "Open security settings",
                                    icon = YuyuIcon.External,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = {
                                        runCatching {
                                            activity.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            }

            // 1. 总 App 生物识别锁开关
            item(key = "sec_app_lock") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "应用锁定" else "App lock",
                    footer = if (YuyuStrings.isChinese()) {
                        "锁定时，鱼鱼 Code 会隐藏会话、回复与产物，切换至后台和多任务界面时也会自动覆盖隐私模糊遮罩。电脑上的会话继续运行。"
                    } else {
                        "While locked, Yuyu Code hides your sessions, replies and artifacts, including in the recent apps switcher. Sessions keep running on your computers."
                    },
                ) {
                    SettingsToggleRow(
                        title = if (YuyuStrings.isChinese()) "打开鱼鱼 Code 时需要生物识别验证" else "Require biometrics to open Yuyu Code",
                        subtitle = if (YuyuStrings.isChinese()) {
                            "开启或关闭均需先验证指纹、人脸或设备锁屏密码"
                        } else {
                            "Verifies your identity before enabling or turning off"
                        },
                        icon = YuyuIcon.Fingerprint,
                        checked = lockApp,
                        enabled = biometricReady,
                        onCheckedChange = { next ->
                            val promptTitle = if (next) {
                                if (YuyuStrings.isChinese()) "启用鱼鱼 Code 应用锁" else "Enable Yuyu Code app lock"
                            } else {
                                if (YuyuStrings.isChinese()) "关闭鱼鱼 Code 应用锁" else "Turn off Yuyu Code app lock"
                            }
                            verifyAndRun(promptTitle) {
                                app.lock.setLockApp(next)
                            }
                        },
                    )
                }
            }

            // 2. 锁定延迟选项（开启应用锁后展示）
            if (lockApp) {
                item(key = "sec_delay") {
                    SettingsGroupSection(
                        header = YuyuStrings.t("Lock after"),
                        footer = YuyuStrings.t("How long Kettu may be out of sight before it asks again."),
                    ) {
                        delayChoices.forEachIndexed { idx, (sec, label) ->
                            if (idx > 0) SettingsRowDivider(startIndent = 16.dp)
                            val chosen = lockDelay == sec
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { app.lock.setLockDelaySeconds(sec) }
                                    .padding(horizontal = 16.dp, vertical = 13.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = label,
                                    style = YuyuType.body,
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                                if (chosen) {
                                    YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                                }
                            }
                        }
                    }
                }
            }

            // 3. 敏感操作二次验证开关
            item(key = "sec_sensitive_actions") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "敏感授权确认" else "Sensitive actions",
                    footer = YuyuStrings.t(
                        "Allowing asks for biometric verification each time, and notifications offer only Deny: to allow, open Kettu. Denying never asks.",
                    ),
                ) {
                    SettingsToggleRow(
                        title = if (YuyuStrings.isChinese()) "允许权限请求前需要验证" else "Require verification to allow a request",
                        icon = YuyuIcon.ShieldCheck,
                        checked = confirmApprovals,
                        enabled = biometricReady,
                        onCheckedChange = { next ->
                            verifyAndRun(
                                if (YuyuStrings.isChinese()) "确认安全设置变更" else "Confirm security change",
                            ) {
                                app.lock.setConfirmApprovals(next)
                            }
                        },
                    )
                    SettingsRowDivider()
                    SettingsToggleRow(
                        title = if (YuyuStrings.isChinese()) "切换至「完全访问」前需要验证" else "Require verification for Full access",
                        icon = YuyuIcon.Shield,
                        checked = confirmFullAccess,
                        enabled = biometricReady,
                        onCheckedChange = { next ->
                            verifyAndRun(
                                if (YuyuStrings.isChinese()) "确认安全设置变更" else "Confirm security change",
                            ) {
                                app.lock.setConfirmFullAccess(next)
                            }
                        },
                    )
                }
            }

            // 4. 后台隐私遮罩 / FLAG_SECURE 与 终端 5 分钟独立解锁说明
            item(key = "sec_privacy_and_terminal") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "隐私遮罩与终端保护" else "Privacy & terminal lock",
                ) {
                    SettingsToggleRow(
                        title = if (YuyuStrings.isChinese()) "后台任务视图防截屏保护" else "Hide content in recent apps",
                        subtitle = if (YuyuStrings.isChinese()) {
                            "开启应用锁时切后台自动模糊；启用此项还将阻止系统在多任务预览与截屏中记录画面"
                        } else {
                            "App lock blurs when backgrounded; turning this on also blocks system screenshots and recent-apps previews"
                        },
                        icon = YuyuIcon.EyeOff,
                        checked = secureRecents,
                        onCheckedChange = { on ->
                            secureRecents = on
                            saveSecureScreen(activity, on)
                        },
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = if (YuyuStrings.isChinese()) "终端 5 分钟独立解锁" else "Terminal 5-minute lock",
                        subtitle = if (YuyuStrings.isChinese()) {
                            "离开远程终端页面超过 5 分钟再返回时，无论是否开启应用锁都会要求重新生物识别解锁，防止他人误操作主机 Shell。"
                        } else {
                            "After leaving a remote terminal for more than 5 minutes, Yuyu Code requires biometric verification again before resuming shell input."
                        },
                        icon = YuyuIcon.Terminal,
                        trailing = {
                            YuyuTag(
                                text = if (YuyuStrings.isChinese()) "始终保护" else "Active",
                                color = colors.success,
                                background = colors.successTint,
                            )
                        },
                    )
                }
            }
    }
}

// ============================================================================
// 子页 7：Storage（顶部彩色分段占用比例条 + 三类缓存体积与单项清理）
// ============================================================================

private data class StorageBucket(
    val kind: String,
    val title: String,
    val subtitle: String,
    val color: Color,
)

@Composable
private fun StorageSettingsSubScreen(
    app: AppModel,
    onBack: () -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val buckets = remember(colors.isDark, langVersion) {
        listOf(
            StorageBucket(
                kind = "sessions",
                title = YuyuStrings.t("Session cache"),
                subtitle = YuyuStrings.t("Lists and recent threads"),
                color = colors.series[0],
            ),
            StorageBucket(
                kind = "artifacts",
                title = if (YuyuStrings.isChinese()) "产物缓存" else "Artifacts cache",
                subtitle = if (YuyuStrings.isChinese()) "已缓存的页面、文档与列表" else "Cached pages, documents and lists",
                color = colors.series[2],
            ),
            StorageBucket(
                kind = "favicons",
                title = if (YuyuStrings.isChinese()) "图片与图标缓存" else "Images & icons",
                subtitle = if (YuyuStrings.isChinese()) "会话中的图片缩略图与网站图标" else "Inline images and link favicons",
                color = colors.series[3],
            ),
        )
    }

    val sizes = remember { mutableStateMapOf<String, Long>() }
    var measured by remember { mutableStateOf(false) }
    var clearingKind by remember { mutableStateOf<String?>(null) }

    suspend fun refreshSizes() {
        val result = withContext(Dispatchers.IO) {
            mapOf(
                "sessions" to app.cacheSizeBytes("sessions"),
                "artifacts" to app.cacheSizeBytes("artifacts"),
                "favicons" to app.cacheSizeBytes("favicons"),
            )
        }
        sizes.putAll(result)
        measured = true
    }

    LaunchedEffect(Unit) { refreshSizes() }

    val totalBytes = buckets.sumOf { sizes[it.kind] ?: 0L }

    SettingsLazyPage(
        title = YuyuStrings.t("Storage"),
        onBack = onBack,
    ) {
            // 1. 顶部彩色分段占用比例条卡片
            item(key = "storage_bar") {
                SettingsGroupSection(contentPadding = PaddingValues(14.dp)) {
                    Row(
                        verticalAlignment = Alignment.Bottom,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = if (measured) formatByteSize(totalBytes) else "…",
                            style = YuyuType.pageTitle.copy(fontSize = 24.sp),
                            color = colors.ink,
                        )
                        Text(
                            text = if (YuyuStrings.isChinese()) "保存在这台设备上" else "kept on this device",
                            style = YuyuType.facts.copy(fontSize = 14.sp),
                            color = colors.ink3,
                            modifier = Modifier.padding(bottom = 3.dp),
                        )
                    }

                    Spacer(Modifier.height(12.dp))

                    // 彩色分段比例条
                    val nonZeroBuckets = buckets.filter { (sizes[it.kind] ?: 0L) > 0L }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(10.dp)
                            .clip(RoundedCornerShape(5.dp))
                            .background(colors.ringTrack),
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        nonZeroBuckets.forEach { bucket ->
                            val bytes = sizes[bucket.kind] ?: 0L
                            val weight = (bytes.toFloat() / totalBytes.coerceAtLeast(1L).toFloat()).coerceAtLeast(0.04f)
                            Box(
                                modifier = Modifier
                                    .weight(weight)
                                    .fillMaxHeight()
                                    .background(bucket.color),
                            )
                        }
                    }

                    Spacer(Modifier.height(12.dp))

                    // 三色图例
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        buckets.forEach { bucket ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(8.dp)
                                        .clip(RoundedCornerShape(2.5.dp))
                                        .background(bucket.color),
                                )
                                Text(
                                    text = bucket.title,
                                    style = YuyuType.tag.copy(fontSize = 12.sp),
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }

            // 2. 分项体积与单项清理按钮
            item(key = "storage_items") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "缓存明细" else "Cached data",
                    footer = if (YuyuStrings.isChinese()) {
                        "清理本机缓存只会删除这台设备上的临时副本，绝不会影响电脑上的真实会话、文件和设置。"
                    } else {
                        "Clearing removes only this device's local copy. Everything on your computers stays untouched."
                    },
                ) {
                    buckets.forEachIndexed { idx, bucket ->
                        if (idx > 0) SettingsRowDivider()
                        val bytes = sizes[bucket.kind] ?: 0L
                        val isClearing = clearingKind == bucket.kind
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier.width(20.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(9.dp)
                                        .clip(RoundedCornerShape(2.5.dp))
                                        .background(bucket.color),
                                )
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = bucket.title,
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = bucket.subtitle,
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Text(
                                text = if (measured) formatByteSize(bytes) else "…",
                                style = YuyuType.mono.copy(fontSize = 13.5.sp),
                                color = colors.ink2,
                            )
                            YuyuButton(
                                text = if (isClearing) "…" else YuyuStrings.t("Clear"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = measured && clearingKind == null && bytes > 0L,
                                onClick = {
                                    clearingKind = bucket.kind
                                    scope.launch {
                                        withContext(Dispatchers.IO) {
                                            app.clearCache(bucket.kind)
                                        }
                                        refreshSizes()
                                        clearingKind = null
                                    }
                                },
                            )
                        }
                    }
                }
            }

            // 3. 全部清理快捷按钮
            if (measured && totalBytes > 0L) {
                item(key = "storage_clear_all") {
                    YuyuButton(
                        text = if (YuyuStrings.isChinese()) "清理全部本机缓存" else "Clear all cached data",
                        icon = YuyuIcon.Trash,
                        style = YuyuButtonStyle.Subtle,
                        enabled = clearingKind == null,
                        onClick = {
                            clearingKind = "all"
                            scope.launch {
                                withContext(Dispatchers.IO) {
                                    app.clearCache("sessions")
                                    app.clearCache("artifacts")
                                    app.clearCache("favicons")
                                }
                                refreshSizes()
                                clearingKind = null
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
    }
}
