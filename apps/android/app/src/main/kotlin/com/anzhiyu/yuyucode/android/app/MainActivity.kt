package com.anzhiyu.yuyucode.android.app

import android.content.Intent
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.MotionEvent
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.fragment.app.FragmentActivity
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.system.AppIconSwitcher
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.android.system.AppShortcutsController
import com.anzhiyu.yuyucode.android.system.AppUpdateDownloadService
import com.anzhiyu.yuyucode.android.system.BiometricHelper
import com.anzhiyu.yuyucode.android.system.InternalIntentAuth
import com.anzhiyu.yuyucode.android.system.YuyuLockCoverScreen
import com.anzhiyu.yuyucode.android.system.YuyuNotificationManager
import com.anzhiyu.yuyucode.android.system.LiveUpdatesController
import com.anzhiyu.yuyucode.android.system.RecentsPrivacyBlurOverlay
import com.anzhiyu.yuyucode.android.system.SplashThemeSync
import com.anzhiyu.yuyucode.android.system.Traces
import com.anzhiyu.yuyucode.android.system.openDeviceSecuritySettings
import com.anzhiyu.yuyucode.android.theme.YuyuTheme
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.SystemBarsFollowTheme
import com.anzhiyu.yuyucode.android.ui.common.AppOrientationLock
import com.anzhiyu.yuyucode.android.ui.common.LocalAppLocked
import com.anzhiyu.yuyucode.android.ui.main.BootClock
import com.anzhiyu.yuyucode.android.ui.remotedesktop.DesktopMouseSurface
import com.anzhiyu.yuyucode.android.ui.remotedesktop.isDesktopMouseBack
import com.anzhiyu.yuyucode.android.ui.settings.createSecureScreenObserver
import com.anzhiyu.yuyucode.android.voice.LocalDesktopPlayback
import com.anzhiyu.yuyucode.kit.model.ExternalShortcutDestination
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVoicePlayback
import com.anzhiyu.yuyucode.kit.push.PushNotice
import com.anzhiyu.yuyucode.kit.yuyu.BootGate
import java.util.Locale

internal fun AppModel.keepSessionNoticeSplash(elapsedMs: Long): Boolean =
    elapsedMs < BootGate.LIMIT_MS && !lock.locked.value &&
        (waitingForSessionNotice || pendingExternalNav.value != null)

internal data class BenchDemoLaunch(
    val bench: Boolean,
    val benchLists: Boolean,
    val benchBots: Boolean,
)

/** Gates offline demo and benchmark intent extras behind Debug or bench build types. */
internal fun resolveBenchDemoLaunch(
    allowBenchExtras: Boolean,
    demo: Boolean,
    bench: Boolean,
    benchLists: Boolean,
    benchBots: Boolean,
): BenchDemoLaunch? {
    if (!allowBenchExtras || !demo) return null
    return BenchDemoLaunch(
        bench = bench,
        benchLists = bench && benchLists,
        benchBots = bench && benchBots,
    )
}

internal fun shouldPlayBenchStream(allowBenchExtras: Boolean, benchStream: Boolean): Boolean =
    allowBenchExtras && benchStream

/**
 * Kettu Android 主 Activity。
 * 支持 Edge-to-Edge 全屏绘制、预测性返回、OAuth/AppLinks 深度链接、生物识别锁屏遮罩与 0.2s 后台模糊保护。
 */
class MainActivity : AppCompatActivity() {

    companion object {
        /** The saved instance state's key for the tab in front. */
        private const val SECTION = "section"

        /** Deep-link extras used by Glance widgets and shortcuts. */
        const val EXTRA_TASK_ID = "task_id"
        const val EXTRA_USAGE_QUOTA = "usage_quota"
        const val EXTRA_OPEN_LIMIT_SESSION = "open_limit_session"
        const val EXTRA_OPEN_USAGE_HOST_ID = "open_usage_host_id"
        const val EXTRA_OPEN_ROUTINES_HOST_ID = "open_routines_host_id"
        const val EXTRA_OPEN_NEW_SESSION = "open_new_session"
    }

    internal var desktopMouse: DesktopMouseSurface? = null

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if (desktopMouse?.buttonEvent(event) == true) return true
        return super.dispatchGenericMotionEvent(event)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (desktopMouse != null && isDesktopMouseBack(event)) return true
        return super.dispatchKeyEvent(event)
    }

    private val appModel: AppModel
        get() = (application as YuyuApplication).appModel

    private val secureScreen by lazy { createSecureScreenObserver(this) }

    override fun onCreate(savedInstanceState: Bundle?) {
        Traces.section(Traces.START_ACTIVITY) {
            BootClock.begin()
            val splash = installSplashScreen()
            // The boot screen draws the same icon at the same place: no exit animation between them.
            // The platform's own listener, since the compat one puts the system bars' icons back to
            // the theme's white; before Android 12 there is no animation to leave out.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                splashScreen.setOnExitAnimationListener { it.remove() }
            }
            super.onCreate(savedInstanceState)
            // 手机默认锁定竖屏，仅在查看器内动态放开横屏；平板自由旋转（对齐 iOS OrientationLock）
            AppOrientationLock.apply(this)
            AppIconSwitcher.onStart(applicationContext, launchedFrom = intent.component)
            enableEdgeToEdge()
            secureScreen.sync()
            loadDemoHost(intent)
            if (savedInstanceState == null) {
                handleIntent(intent)
            } else {
                // Recreated, as after a font size change or a process death: its intent was handled
                // before, and the pages come back from the saved state, the tab in front from here.
                savedInstanceState.getString(SECTION)
                    ?.let { name -> AppSection.entries.firstOrNull { it.name == name } }
                    ?.takeIf { it != appModel.state.value.section }
                    ?.let(appModel::setSection)
            }
            if (!BootClock.done && appModel.waitingForSessionNotice) {
                splash.setKeepOnScreenCondition {
                    appModel.keepSessionNoticeSplash(BootClock.elapsedMs)
                }
            }
        }

        setContent {
            val ui by appModel.state.collectAsState()
            LaunchedEffect(ui.appIcon) { SplashThemeSync.sync(this@MainActivity, ui.appIcon) }

            YuyuTheme(
                appearance = ui.appearance,
                textSizeStep = ui.textSizeStep,
                languageVersion = ui.languageVersion,
                appIcon = ui.appIcon,
                themeStore = appModel.themeStore,
            ) {
                SystemBarsFollowTheme(this@MainActivity)
                // The benches find views by their test tags.
                AppLockGate(
                    lock = appModel.lock,
                    activity = this@MainActivity,
                    modifier = Modifier.semantics { testTagsAsResourceId = true },
                ) {
                    YuyuRootEntry(app = appModel, activity = this@MainActivity)
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        secureScreen.start()
        appModel.lock.attach(this)
        appModel.onActivityStarted()
    }

    override fun onResume() {
        super.onResume()
        secureScreen.sync()
        appModel.onActivityResumed()
    }

    override fun onPause() {
        appModel.pausePairing()
        super.onPause()
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        appModel.onActivityLeavingForeground()
    }

    override fun onStop() {
        secureScreen.stop()
        appModel.lock.detach(this)
        if (!isChangingConfigurations) {
            appModel.onActivityLeavingForeground()
        }
        super.onStop()
    }

    override fun onDestroy() {
        if (isFinishing) {
            appModel.externalPairing.clear()
            if (appModel.waitingForSessionNotice) appModel.cancelIncomingLink()
        }
        super.onDestroy()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(SECTION, appModel.state.value.section.name)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // Re-evaluate portrait lock when unfolding/folding a foldable or resizing into tablet width.
        AppOrientationLock.apply(this)
        val systemLocale = newConfig.locales[0] ?: Locale.getDefault()
        appModel.onSystemLocaleChanged(systemLocale)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        loadDemoHost(intent)
        handleIntent(intent)
    }

    /** The demo computer of Debug and bench builds, which a recreated activity's pages need too. */
    private fun loadDemoHost(intent: Intent?) {
        val launch = resolveBenchDemoLaunch(
            allowBenchExtras = BuildConfig.DEBUG || BuildConfig.BENCH,
            demo = intent?.getBooleanExtra("kettu_demo", false) == true,
            bench = intent?.getBooleanExtra("kettu_bench", false) == true,
            benchLists = intent?.getBooleanExtra("kettu_bench_lists", false) == true,
            benchBots = intent?.getBooleanExtra("kettu_bench_bots", false) == true,
        ) ?: return
        appModel.loadDemoHostIfEmpty(
            bench = launch.bench,
            benchLists = launch.benchLists,
            benchBots = launch.benchBots,
        )
    }

    private fun handleIntent(intent: Intent?) {
        appModel.externalPairing.clear()
        if (intent == null) return
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
        // What is opened last wins over a link that still waits for its computer. The launcher opens nothing.
        if (intent.action != Intent.ACTION_MAIN) appModel.cancelIncomingLink()
        if (shouldPlayBenchStream(
                allowBenchExtras = BuildConfig.DEBUG || BuildConfig.BENCH,
                benchStream = intent.getBooleanExtra("kettu_bench_stream", false),
            )
        ) {
            appModel.playBenchTurn()
        }
        intent.data?.let { uri ->
            if (appModel.handleShortcutUri(uri.toString())) return
            appModel.handleIncomingUri(
                uri,
                fromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0,
            )
            return
        }
        // Only honor extra-driven actions when signed by Kettu's own notifications or widgets.
        if (!InternalIntentAuth.verify(this, intent)) return
        val shortcutId = intent.getStringExtra(AppShortcutsController.EXTRA_SHORTCUT_ID)
        if (!shortcutId.isNullOrBlank() && appModel.handleShortcutUri(shortcutId)) {
            return
        }
        val discoveryHostId = intent.getStringExtra(YuyuNotificationManager.EXTRA_DISCOVERY_HOST_ID)
        if (!discoveryHostId.isNullOrBlank()) {
            appModel.openDiscoveryRequest(discoveryHostId)
            return
        }
        val pushRaw = intent.getStringExtra(PushNotice.USER_INFO_KEY)
        if (!pushRaw.isNullOrBlank()) {
            val notice = PushNotice.fromUserInfo(mapOf(PushNotice.USER_INFO_KEY to pushRaw))
            if (notice?.kind == PushNotice.Kind.SUBSCRIPTION_EXPIRY) {
                if (intent.action == notice.tag) appModel.openSubscriptionNotice(notice)
                return
            }
            if (notice?.kind == PushNotice.Kind.PLAN_LIMIT) {
                appModel.openLimitNotice(notice.host)
                return
            }
            if (notice?.kind == PushNotice.Kind.DISCOVERY_REQUEST) {
                appModel.openDiscoveryRequest(notice.host)
                return
            }
            if (notice?.kind == PushNotice.Kind.PERMISSION) {
                val request = notice.requestId
                val session = notice.sessionId
                val target = when {
                    !request.isNullOrBlank() -> "request:$request"
                    !session.isNullOrBlank() -> "session:$session"
                    else -> ""
                }
                appModel.openInbox(notice.host, target, session)
                return
            }
            if (notice?.kind == PushNotice.Kind.TURN_ENDED &&
                (notice.botId != null || notice.requestId != null || notice.primaryDeliverable != null)
            ) {
                appModel.openExternalBotDelivery(
                    hostId = notice.host,
                    botId = notice.botId,
                    sessionId = notice.sessionId,
                    requestId = notice.requestId,
                    artifactId = notice.primaryDeliverable?.artifactId,
                    deliverableHostId = notice.primaryDeliverable?.hostId,
                    openArtifactDirectly = false,
                )
                return
            }
        }
        if (intent.getBooleanExtra(AppShortcutsController.EXTRA_OPEN_SEARCH, false)) {
            appModel.openExternalShortcut(ExternalShortcutDestination.Search())
            return
        }
        if (intent.getBooleanExtra(AppShortcutsController.EXTRA_OPEN_PAIRING, false)) {
            appModel.openExternalShortcut(ExternalShortcutDestination.ScanPairingCode)
            return
        }
        if (intent.getBooleanExtra(LiveUpdatesController.EXTRA_OPEN_OVERVIEW, false)) {
            val host = intent.getStringExtra(YuyuNotificationManager.EXTRA_HOST_ID).orEmpty()
            val session = intent.getStringExtra(YuyuNotificationManager.EXTRA_SESSION_ID)
            val request = intent.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID)
            val task = intent.getStringExtra(EXTRA_TASK_ID)
            val target = when {
                host.isBlank() -> ""
                !task.isNullOrBlank() -> "task:$task"
                !request.isNullOrBlank() -> "request:$request"
                !session.isNullOrBlank() -> "session:$session"
                else -> ""
            }
            appModel.openInbox(host, target, session)
            return
        }
        if (intent.getBooleanExtra(AppUpdateDownloadService.EXTRA_OPEN_APP_UPDATE, false)) {
            val autoInstall = intent.getBooleanExtra(AppUpdateDownloadService.EXTRA_AUTO_INSTALL_UPDATE, false)
            appModel.openAppUpdateFromNotification(autoLaunchInstaller = autoInstall)
            return
        }
        if (intent.getBooleanExtra(EXTRA_OPEN_NEW_SESSION, false)) {
            val preferredHost = intent.getStringExtra(YuyuNotificationManager.EXTRA_HOST_ID)?.takeIf { it.isNotBlank() }
            appModel.navigateTo(AppRoute.NewSession(NewSessionTarget(hostId = preferredHost)))
            return
        }
        if (intent.hasExtra(EXTRA_OPEN_USAGE_HOST_ID)) {
            val usageHostId = intent.getStringExtra(EXTRA_OPEN_USAGE_HOST_ID)?.takeIf { it.isNotBlank() }
            appModel.openExternalUsage(usageHostId, intent.getBooleanExtra(EXTRA_USAGE_QUOTA, false).takeIf { intent.hasExtra(EXTRA_USAGE_QUOTA) })
            return
        }
        if (intent.hasExtra(EXTRA_OPEN_ROUTINES_HOST_ID)) {
            val routinesHostId = intent.getStringExtra(EXTRA_OPEN_ROUTINES_HOST_ID)?.takeIf { it.isNotBlank() }
            appModel.openExternalRoutines(routinesHostId)
            return
        }
        val hostId = intent.getStringExtra(YuyuNotificationManager.EXTRA_HOST_ID)
        val taskId = intent.getStringExtra(EXTRA_TASK_ID)
        if (!hostId.isNullOrBlank() && !taskId.isNullOrBlank()) {
            appModel.openExternalTask(hostId, taskId)
            return
        }
        val sessionId = intent.getStringExtra(YuyuNotificationManager.EXTRA_SESSION_ID)
        val botId = intent.getStringExtra(YuyuNotificationManager.EXTRA_BOT_ID)
        val requestId = intent.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID)
        val deliverableArtifactId = intent.getStringExtra(YuyuNotificationManager.EXTRA_DELIVERABLE_ARTIFACT_ID)
        val deliverableHostId = intent.getStringExtra(YuyuNotificationManager.EXTRA_DELIVERABLE_HOST_ID)
        val openArtifactDirectly = intent.getBooleanExtra(YuyuNotificationManager.EXTRA_OPEN_DELIVERABLE_ARTIFACT, false)
        if (intent.hasExtra(YuyuNotificationManager.EXTRA_TYPED_ANSWER)) return
        if (intent.hasExtra(YuyuNotificationManager.EXTRA_TYPED_ANSWER_TOKEN)) {
            val token = intent.getStringExtra(YuyuNotificationManager.EXTRA_TYPED_ANSWER_TOKEN) ?: return
            if (!hostId.isNullOrBlank() && !sessionId.isNullOrBlank() && !requestId.isNullOrBlank()) {
                appModel.openTypedAnswer(hostId, sessionId, requestId, token)
            }
            return
        }
        if (!hostId.isNullOrBlank() && (!botId.isNullOrBlank() || !requestId.isNullOrBlank() || openArtifactDirectly)) {
            appModel.openExternalBotDelivery(
                hostId = hostId,
                botId = botId,
                sessionId = sessionId,
                requestId = requestId,
                artifactId = deliverableArtifactId,
                deliverableHostId = deliverableHostId,
                openArtifactDirectly = openArtifactDirectly,
            )
            return
        }
        if (!hostId.isNullOrBlank() && !sessionId.isNullOrBlank()) {
            if (intent.getBooleanExtra(EXTRA_OPEN_LIMIT_SESSION, false)) {
                appModel.openLimitSession(hostId, sessionId)
            } else {
                appModel.openSessionNotice(hostId, sessionId)
            }
        }
    }
}

/**
 * Kettu's screens behind the app lock: blurred while Kettu is out of sight or locked, under the
 * lock cover while locked, asking to unlock as soon as it locks.
 */
@Composable
internal fun AppLockGate(
    lock: AppLockController,
    activity: FragmentActivity,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val locked by lock.locked.collectAsState()
    val obscured by lock.obscured.collectAsState()
    val lockFailure by lock.lockFailure.collectAsState()
    val focusManager = LocalFocusManager.current
    val lifecycleOwner = LocalLifecycleOwner.current

    // When returning from Android security settings after setting up a screen lock, clear the
    // unavailability notice and immediately prompt to unlock.
    DisposableEffect(lifecycleOwner, activity, lock) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME &&
                lock.locked.value &&
                lock.lockFailure.value?.needsDeviceSetup == true &&
                BiometricHelper.isAvailable(activity)
            ) {
                lock.clearLockFailure()
                lock.unlock(activity, YuyuStrings.t("Unlock Kettu"))
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    Box(modifier = modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .then(if (obscured || locked) Modifier.blur(20.dp) else Modifier)
                .then(if (locked) Modifier.clearAndSetSemantics { } else Modifier),
        ) {
            CompositionLocalProvider(
                LocalAppLocked provides locked,
                LocalDesktopPlayback provides remember { RemoteDesktopVoicePlayback() },
            ) {
                content()
            }
        }

        // Modifier.blur draws nothing before Android 12, so the content is hidden outright there.
        if ((obscured || locked) && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            Box(modifier = Modifier.fillMaxSize().background(Palette.colors.app))
        }

        RecentsPrivacyBlurOverlay(lock = lock)

        AnimatedVisibility(
            visible = locked,
            enter = fadeIn(),
            exit = fadeOut(),
        ) {
            YuyuLockCoverScreen(
                onUnlock = { lock.unlock(activity, YuyuStrings.t("Unlock Kettu")) },
                failure = lockFailure,
                onOpenSecuritySettings = { openDeviceSecuritySettings(activity) },
            )
        }

        LaunchedEffect(locked) {
            if (locked) {
                // A field under the cover would keep the keyboard and take what is typed.
                focusManager.clearFocus(force = true)
                lock.unlock(activity, YuyuStrings.t("Unlock Kettu"))
            }
        }
    }
}

/**
 * 根界面入口委托，由 `ui/main/MainScreen.kt` 替换实现。
 */
@Composable
internal fun YuyuRootEntry(app: AppModel, activity: AppCompatActivity) {
    com.anzhiyu.yuyucode.android.ui.artifacts.ShareGalleryOrApp {
        com.anzhiyu.yuyucode.android.ui.main.YuyuAppRoot(app = app, activity = activity)
    }
}
