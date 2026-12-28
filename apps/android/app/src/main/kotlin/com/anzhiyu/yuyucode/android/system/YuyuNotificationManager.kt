package com.anzhiyu.yuyucode.android.system

import com.anzhiyu.yuyucode.android.ui.session.McpCall
import android.Manifest
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.app.YuyuApplication
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.MainActivity
import com.anzhiyu.yuyucode.android.theme.ThemeSoundManager
import com.anzhiyu.yuyucode.kit.model.PushPrimaryDeliverable
import com.anzhiyu.yuyucode.kit.model.YuyuNotificationSoundScenario
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWork
import com.anzhiyu.yuyucode.kit.model.work
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.push.PushPresentation
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.util.concurrent.ConcurrentHashMap
import com.anzhiyu.yuyucode.android.ui.requests.saysRequestWhole
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestLine
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestText

/** Resolved body text and permission actions for a standard approval notification. */
internal data class ApprovalNotificationContent(
    val shownSummary: String,
    val body: String,
    val gatedAllowOnce: HostAttention.AllowOnce?,
    val actions: PermissionNotificationActionsSpec,
)

/**
 * Resolves the text and action buttons of a standard approval notification.
 * Uses [kept]'s loaded request summary over the raw push [summary], and only offers Allow once
 * when the request is loaded and [shownSummary] shows the whole request without truncation or
 * hidden characters; otherwise falls back to Open.
 */
/**
 * How a broadcast notification action should be handled:
 * - [SEND]: dispatch immediately (never used when App Lock or approval verification blocks it).
 * - [OPEN_APP]: open the session activity directly (allowed from broadcasts below Android 12).
 * - [NOTIFY_OPEN_IN_APP]: Android 12+ forbids activity trampolines from notification broadcasts;
 *   do not send and do not call `startActivity`, instead post the "open app to answer" prompt.
 */
internal enum class NotificationActionDisposition {
    SEND,
    OPEN_APP,
    NOTIFY_OPEN_IN_APP,
}

/**
 * Receiver-side gate re-checked when the user taps an action on an already-posted notification
 * or widget: turning on App Lock (or approval verification for Allow once) blocks stale external
 * allow/question actions while Deny always goes through. On Android 12+ (API 31+), broadcasts
 * cannot launch activities so blocked actions post the open-in-app prompt instead.
 */
internal fun resolveNotificationActionDisposition(
    action: String?,
    appLockEnabled: Boolean,
    requireBiometricForAllow: Boolean,
    sdkInt: Int = Build.VERSION.SDK_INT,
): NotificationActionDisposition {
    val blocked = when (action) {
        YuyuNotificationManager.ACTION_ALLOW_ONCE ->
            NotificationReplySupport.blocksExternalAllow(appLockEnabled, requireBiometricForAllow)
        YuyuNotificationManager.ACTION_QUESTION_REPLY,
        YuyuNotificationManager.ACTION_QUESTION_CHOICE,
        ->
            NotificationReplySupport.blocksExternalQuestionReply(appLockEnabled)
        else -> false
    }
    if (!blocked) return NotificationActionDisposition.SEND
    return if (sdkInt >= Build.VERSION_CODES.S) {
        NotificationActionDisposition.NOTIFY_OPEN_IN_APP
    } else {
        NotificationActionDisposition.OPEN_APP
    }
}

internal fun blockedNotificationPrompt(action: String?): String = when (action) {
    YuyuNotificationManager.ACTION_QUESTION_REPLY,
    YuyuNotificationManager.ACTION_QUESTION_CHOICE,
    -> YuyuStrings.t("Open Yuyu Code to answer this question.")
    else -> YuyuStrings.t("Open Kettu to allow this request.")
}

internal fun resolveApprovalNotificationContent(
    summary: String,
    allowOnce: HostAttention.AllowOnce?,
    denyRequestId: String?,
    showsDetails: Boolean,
    isDestructive: Boolean,
    requireBiometricForAllow: Boolean,
    kept: LivePendingApproval = LivePendingApproval(allowOnce, summary),
    requestLoaded: Boolean = false,
    appLockEnabled: Boolean = false,
): ApprovalNotificationContent {
    val shownSummary = McpCall.permissionBody(kept.shownSummary?.takeIf { it.isNotBlank() } ?: summary)
    val gatedAllowOnce = kept.allowOnce?.takeIf { requestLoaded && saysRequestWhole(shownSummary) }
    val waiting = YuyuStrings.t("Waiting for your answer")
    val body = if (showsDetails) visibleRequestText(shownSummary) else waiting
    val actions = NotificationReplySupport.resolvePermissionActions(
        allowOnce = gatedAllowOnce,
        denyRequestId = denyRequestId?.takeIf { it.isNotBlank() } ?: allowOnce?.requestId,
        showsDetails = showsDetails,
        isDestructive = isDestructive,
        requireBiometricForAllow = requireBiometricForAllow,
        opensWithoutAllow = (allowOnce != null || kept.allowOnce != null) && gatedAllowOnce == null,
        appLockEnabled = appLockEnabled,
    )
    return ApprovalNotificationContent(
        shownSummary = shownSummary,
        body = body,
        gatedAllowOnce = gatedAllowOnce,
        actions = actions,
    )
}

/**
 * Android 原生通知与 Live Updates 管理器（对应 iOS Notifications + Live Activity）。
 * - 每个会话保留一条最新通知，新的覆盖旧的，已在其他设备回答的自动撤回
 * - 授权请求通知带「允许一次」与「拒绝」锁屏快捷按钮
 * - 当存在待处理请求时展示持续性的 Live Updates 进度通知
 */
class YuyuNotificationManager(
    private val context: Context,
    private val soundManager: ThemeSoundManager? = null,
) {

    companion object {
        const val CHANNEL_ATTENTION = "kettu_attention"
        const val CHANNEL_UPDATES = "kettu_updates"
        const val CHANNEL_LIVE = "kettu_live_updates"

        const val ACTION_ALLOW_ONCE = "${YuyuBrand.APPLICATION_ID}.action.ALLOW_ONCE"
        const val ACTION_DENY = "${YuyuBrand.APPLICATION_ID}.action.DENY"
        const val ACTION_QUESTION_REPLY = "${YuyuBrand.APPLICATION_ID}.action.QUESTION_REPLY"
        const val ACTION_QUESTION_CHOICE = "${YuyuBrand.APPLICATION_ID}.action.QUESTION_CHOICE"
        const val KEY_QUESTION_REPLY_TEXT = "kettu_question_reply_text"
        const val EXTRA_HOST_ID = "host_id"
        const val EXTRA_SESSION_ID = "session_id"
        const val EXTRA_REQUEST_ID = "request_id"
        const val EXTRA_BOT_ID = "bot_id"
        const val EXTRA_DELIVERABLE_ARTIFACT_ID = "deliverable_artifact_id"
        const val EXTRA_DELIVERABLE_HOST_ID = "deliverable_host_id"
        const val EXTRA_OPEN_DELIVERABLE_ARTIFACT = "open_deliverable_artifact"
        const val EXTRA_OPTION_ID = "option_id"
        const val EXTRA_CHOICE_INDEX = "choice_index"
        const val EXTRA_NOTIFICATION_ID = "notification_id"
        const val EXTRA_DISCOVERY_HOST_ID = "discovery_host_id"
        const val EXTRA_DISCOVERY_REQUEST_ID = "discovery_request_id"

        private const val LIVE_NOTIFICATION_ID = 90001

        /** Returns the localized (name, description) pair for themed variants of known channels. */
        internal fun localizedThemedChannelCopy(channelId: String): Pair<String, String>? = when {
            channelId.startsWith("${CHANNEL_ATTENTION}_") ->
                YuyuStrings.t("Needs your answer") to YuyuStrings.t("Permission approvals, questions, and plan reviews")
            channelId.startsWith("${CHANNEL_UPDATES}_") ->
                YuyuStrings.t("Session updates") to YuyuStrings.t("Finished turns and errors")
            else -> null
        }

        /** 计算指定会话独立通知的稳定 ID，便于快捷操作后精准撤回。 */
        fun sessionNotificationId(hostId: String, sessionId: String): Int =
            "$hostId:$sessionId".hashCode()

        /** 构造通知栏 / 流体云展开卡上的「允许一次 / 拒绝」广播 PendingIntent。 */
        fun quickActionPendingIntent(
            context: Context,
            action: String,
            hostId: String,
            sessionId: String,
            requestId: String,
            optionId: String?,
            notifId: Int,
            requestCode: Int,
        ): PendingIntent {
            val intent = Intent(context, NotificationActionReceiver::class.java).apply {
                this.action = action
                putExtra(EXTRA_HOST_ID, hostId)
                putExtra(EXTRA_SESSION_ID, sessionId)
                putExtra(EXTRA_REQUEST_ID, requestId)
                if (optionId != null) putExtra(EXTRA_OPTION_ID, optionId)
                putExtra(EXTRA_NOTIFICATION_ID, notifId)
            }
            return PendingIntent.getBroadcast(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        /** Opens a session of a computer in Kettu. */
        fun sessionIntent(context: Context, hostId: String, sessionId: String): Intent =
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_HOST_ID, hostId)
                putExtra(EXTRA_SESSION_ID, sessionId)
            }

        /** Opens a Personal Agent delivery card (or directly its primary artifact when requested). */
        fun botDeliveryIntent(
            context: Context,
            hostId: String,
            sessionId: String?,
            botId: String?,
            requestId: String?,
            artifactId: String? = null,
            deliverableHostId: String? = null,
            openArtifactDirectly: Boolean = false,
        ): Intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_HOST_ID, hostId)
            if (!sessionId.isNullOrBlank()) putExtra(EXTRA_SESSION_ID, sessionId)
            if (!botId.isNullOrBlank()) putExtra(EXTRA_BOT_ID, botId)
            if (!requestId.isNullOrBlank()) putExtra(EXTRA_REQUEST_ID, requestId)
            if (!artifactId.isNullOrBlank()) putExtra(EXTRA_DELIVERABLE_ARTIFACT_ID, artifactId)
            if (!deliverableHostId.isNullOrBlank()) putExtra(EXTRA_DELIVERABLE_HOST_ID, deliverableHostId)
            if (openArtifactDirectly) putExtra(EXTRA_OPEN_DELIVERABLE_ARTIFACT, true)
        }

        /** Formats human-friendly delivery completion notification copy without exposing internal jargon. */
        internal fun formatBotDeliveryNotificationCopy(
            botName: String?,
            hostName: String,
            title: String,
            body: String,
            deliverableCount: Int?,
            primaryDeliverable: PushPrimaryDeliverable?,
        ): Pair<String, String> {
            val cleanBot = botName?.trim()?.takeIf { it.isNotEmpty() }
            val resolvedTitle = title.trim().takeIf { it.isNotEmpty() }
                ?: if (cleanBot != null) {
                    YuyuStrings.tf("%@ delivered", cleanBot)
                } else {
                    hostName
                }
            val cleanBody = body.trim()
            if (cleanBody.isNotEmpty()) return resolvedTitle to cleanBody
            val count = deliverableCount?.takeIf { it > 0 } ?: if (primaryDeliverable != null) 1 else 0
            val synthesizedBody = when {
                primaryDeliverable != null && count > 1 -> YuyuStrings.tf(
                    "%@ and %lld more deliverables · Tap to view",
                    primaryDeliverable.title,
                    (count - 1).toLong(),
                )
                primaryDeliverable != null -> YuyuStrings.tf(
                    "%@ · Tap to view",
                    primaryDeliverable.title,
                )
                count > 0 -> YuyuStrings.tf(
                    "%lld deliverables ready · Tap to view",
                    count.toLong(),
                )
                else -> YuyuStrings.t("Tap to view the result")
            }
            return resolvedTitle to synthesizedBody
        }

        /** Opens Kettu and prioritizes the pending discovery pairing sheet for [hostId]. */
        fun discoveryIntent(context: Context, hostId: String, requestId: Int? = null): Intent =
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_DISCOVERY_HOST_ID, hostId)
                if (requestId != null) putExtra(EXTRA_DISCOVERY_REQUEST_ID, requestId)
            }
    }

    private class Shown(
        val kind: HostAttention.Kind,
        var applied: Boolean = false,
        /** The request it shows, for one that waits. */
        val requestId: String? = null,
    ) {
        /** Shows it again without its background tasks, once the last one ended. */
        @Volatile var settle: (() -> Unit)? = null
    }

    private val prefs = context.getSharedPreferences("kettu_notify_prefs", Context.MODE_PRIVATE)
    private val shown = ConcurrentHashMap<String, Shown>()
    private var waitingSince = 0L

    /** Optional hook invoked when notifications or Live Updates are disabled. */
    @Volatile
    var onCancelLiveUpdates: (() -> Unit)? = null

    /** Optional hook invoked when background keep-alive preference changes. */
    @Volatile
    var onKeepAlivePreferenceChanged: (() -> Unit)? = null

    /** Settings > Allow notifications, which every notification of Kettu's follows. */
    var enabled: Boolean
        get() = prefs.getBoolean("notificationsEnabled", true)
        set(value) {
            prefs.edit().putBoolean("notificationsEnabled", value).apply()
            if (!value) {
                onCancelLiveUpdates?.invoke()
                YuyuKeepAliveService.stop(context)
                shown.clear()
                NotificationManagerCompat.from(context).cancelAll()
            }
        }

    var showLockScreenDetails: Boolean
        get() = prefs.getBoolean("showLockScreenDetails", true)
        set(value) = prefs.edit().putBoolean("showLockScreenDetails", value).apply()

    var liveUpdatesEnabled: Boolean
        get() = prefs.getBoolean("liveUpdatesEnabled", true)
        set(value) {
            prefs.edit().putBoolean("liveUpdatesEnabled", value).apply()
            if (!value) {
                cancelLegacyLiveWaiting()
                onCancelLiveUpdates?.invoke()
            }
        }

    /** 是否在有运行中会话或待处理请求且退入后台时按需保持加密长连接。 */
    var keepAliveInBackgroundEnabled: Boolean
        get() = prefs.getBoolean("keepAliveInBackgroundEnabled", true)
        set(value) {
            prefs.edit().putBoolean("keepAliveInBackgroundEnabled", value).apply()
            if (!value) {
                YuyuKeepAliveService.stop(context)
            }
            onKeepAlivePreferenceChanged?.invoke()
        }

    /** Registers notification channels, isolating the API 36+ promoted channel from the legacy channel. */
    fun ensureChannels() {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val attention = NotificationChannel(
            CHANNEL_ATTENTION,
            YuyuStrings.t("Needs your answer"),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = YuyuStrings.t("Permission approvals, questions, and plan reviews")
            enableVibration(true)
        }
        val updates = NotificationChannel(
            CHANNEL_UPDATES,
            YuyuStrings.t("Session updates"),
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = YuyuStrings.t("Finished turns and errors")
        }
        val channels = ArrayList<NotificationChannel>(3).apply {
            add(attention)
            add(updates)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.BAKLAVA) {
                add(
                    NotificationChannel(
                        CHANNEL_LIVE,
                        YuyuStrings.t("Live updates"),
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply {
                        description = YuyuStrings.t("Ongoing requests waiting for your answer")
                        setShowBadge(false)
                    },
                )
            }
        }
        nm.createNotificationChannels(channels)
        // Re-localize any already-created themed sound channels in place without touching custom audio.
        runCatching {
            nm.notificationChannels.forEach { existing ->
                val copy = localizedThemedChannelCopy(existing.id) ?: return@forEach
                if (existing.name?.toString() != copy.first || existing.description != copy.second) {
                    existing.name = copy.first
                    existing.description = copy.second
                    nm.createNotificationChannel(existing)
                }
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) {
            LiveUpdatesController.ensureChannel(context)
        }
        YuyuKeepAliveService.ensureChannel(context)
        AppUpdateDownloadService.ensureChannel(context)
    }

    /**
     * Resolves the notification channel ID for [scenario], creating a themed sound channel when
     * the active theme supplies a custom audio cue and falling back to [defaultChannelId] otherwise.
     */
    private fun resolveChannelForScenario(
        defaultChannelId: String,
        channelTitle: String,
        channelDescription: String,
        importance: Int,
        scenario: YuyuNotificationSoundScenario,
    ): String {
        val soundInfo = soundManager?.notificationSoundFor(scenario) ?: return defaultChannelId
        val (soundUri, tag) = soundInfo
        val nm = context.getSystemService(NotificationManager::class.java) ?: return defaultChannelId
        val themedChannelId = "${defaultChannelId}_$tag"
        val existing = nm.getNotificationChannel(themedChannelId)
        if (existing == null) {
            // Prune outdated themed channels for this base channel + scenario without disturbing sibling scenarios.
            val prefix = "${defaultChannelId}_kettu-theme-${scenario.wireValue}-"
            runCatching {
                nm.notificationChannels
                    .filter { it.id.startsWith(prefix) && it.id != themedChannelId }
                    .forEach { nm.deleteNotificationChannel(it.id) }
            }
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            val channel = NotificationChannel(themedChannelId, channelTitle, importance).apply {
                description = channelDescription
                setSound(soundUri, attrs)
                if (importance >= NotificationManager.IMPORTANCE_HIGH) {
                    enableVibration(true)
                }
            }
            runCatching { nm.createNotificationChannel(channel) }.onFailure {
                return defaultChannelId
            }
        } else if (existing.name?.toString() != channelTitle || existing.description != channelDescription) {
            existing.name = channelTitle
            existing.description = channelDescription
            runCatching { nm.createNotificationChannel(existing) }
        }
        return themedChannelId
    }

    /** Returns true on Android 16 (API 36) and later where Promoted Live Updates are supported. */
    fun supportsPromotedLiveUpdates(): Boolean = LiveUpdatesController.supportsPromotedLiveUpdates()

    /** 检测当前设备的 ColorOS / OxygenOS / realme UI 流体云环境。 */
    fun oemLiveEnvironment(): OemLiveEnvironment = OemLiveUpdates.detect()

    /** Checks whether Android currently allows promoted live update notifications for Kettu. */
    fun canPostPromotedNotifications(): Boolean = LiveUpdatesController.canPostPromotedNotifications(context)

    /** Cancels any legacy (API <= 35) waiting Live Update banner. */
    fun cancelLegacyLiveWaiting() {
        waitingSince = 0L
        runCatching { NotificationManagerCompat.from(context).cancel(LIVE_NOTIFICATION_ID) }
    }

    fun hasPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    /**
     * A request that waits for the user. The computer decides which answers it offers, so what they
     * go by is [sentText], the text as the computer sent it, and not [summary], its words in the
     * app's language. [kept] is what the widgets and the live notification go by.
     * - For permission approvals, buttons follow Android system order: **Deny** first, then
     *   **Allow once** (requiring unlock). Destructive or biometric-gated approvals withhold Allow
     *   once and offer **Deny** + **Open**.
     * - For single non-multi-select questions (either via [questionSpec] or inferred from an
     *   `Asks:` summary when no permission allow-once is present), exposes concise option names as
     *   action buttons plus an inline `RemoteInput` text reply that works without unlocking.
     */
    fun showApprovalNotification(
        hostId: String,
        hostName: String,
        sessionId: String,
        sessionTitle: String,
        summary: String,
        allowOnce: HostAttention.AllowOnce?,
        details: Boolean = true,
        requireBiometricForAllow: Boolean = false,
        isDestructive: Boolean = false,
        denyRequestId: String? = allowOnce?.requestId,
        agentName: String? = null,
        questionSpec: QuestionNotificationSpec? = null,
        soundScenario: YuyuNotificationSoundScenario = YuyuNotificationSoundScenario.APPROVAL,
        silent: Boolean = false,
        kept: LivePendingApproval = LivePendingApproval(allowOnce, summary),
        sentText: String = summary,
        requestLoaded: Boolean = false,
        appLockEnabled: Boolean = false,
    ) {
        val showsDetails = details && showLockScreenDetails
        val content = resolveApprovalNotificationContent(
            summary = summary,
            allowOnce = allowOnce,
            denyRequestId = denyRequestId,
            showsDetails = showsDetails,
            isDestructive = isDestructive,
            requireBiometricForAllow = requireBiometricForAllow,
            kept = kept,
            requestLoaded = requestLoaded,
            appLockEnabled = appLockEnabled,
        )
        val resolvedDenyId = content.actions.denyRequestId
        if (resolvedDenyId != null) {
            PendingWidgetApprovalCache.put(
                CachedPendingApproval(
                    hostId = hostId,
                    sessionId = sessionId,
                    requestId = resolvedDenyId,
                    allowOptionId = if (isDestructive) null else content.gatedAllowOnce?.optionId,
                    summary = content.shownSummary.trim(),
                    isDestructive = isDestructive,
                    requireBiometricForAllow = requireBiometricForAllow,
                    appLockEnabled = appLockEnabled,
                ),
            )
        }
        if (!enabled || !hasPermission()) return
        ensureChannels()
        val notifId = notificationId(hostId, sessionId)
        val contentPi = openAppPendingIntent(context, notifId, sessionIntent(context, hostId, sessionId))

        val waiting = YuyuStrings.t("Waiting for your answer")
        val title = if (showsDetails) sessionTitle.ifBlank { hostName } else hostName
        val body = content.body
        val subText = if (showsDetails) buildHeaderSubText(agentName, hostName) else null

        val attentionChannelId = resolveChannelForScenario(
            defaultChannelId = CHANNEL_ATTENTION,
            channelTitle = YuyuStrings.t("Needs your answer"),
            channelDescription = YuyuStrings.t("Permission approvals, questions, and plan reviews"),
            importance = NotificationManager.IMPORTANCE_HIGH,
            scenario = soundScenario,
        )
        val builder = NotificationCompat.Builder(context, attentionChannelId)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenVersion(attentionChannelId, hostName, waiting, contentPi))
            .setSilent(silent)
            .apply { if (!subText.isNullOrBlank()) setSubText(subText) }

        val effectiveQuestion = questionSpec ?: if (!isDestructive && allowOnce == null) {
            NotificationReplySupport.inferQuestionFromAttentionBody(resolvedDenyId, sentText)
        } else {
            null
        }

        if (effectiveQuestion != null) {
            applyQuestionActions(
                builder = builder,
                hostId = hostId,
                sessionId = sessionId,
                spec = effectiveQuestion,
                showsDetails = showsDetails,
                isDestructive = isDestructive,
                appLockEnabled = appLockEnabled,
                notifId = notifId,
                contentPi = contentPi,
            )
        } else {
            val permSpec = content.actions
            for (actionKind in permSpec.orderedActions) {
                when (actionKind) {
                    PermissionActionKind.DENY -> {
                        val reqId = permSpec.denyRequestId ?: continue
                        val denyPi = actionPendingIntent(ACTION_DENY, hostId, sessionId, reqId, null, notifId, 2)
                        builder.addAction(
                            NotificationCompat.Action.Builder(0, YuyuStrings.t("Deny"), denyPi)
                                .setAuthenticationRequired(false)
                                .build(),
                        )
                    }
                    PermissionActionKind.ALLOW_ONCE -> {
                        val allow = permSpec.allowOnce ?: continue
                        val allowPi = actionPendingIntent(
                            ACTION_ALLOW_ONCE, hostId, sessionId, allow.requestId, allow.optionId, notifId, 1,
                        )
                        builder.addAction(
                            NotificationCompat.Action.Builder(0, YuyuStrings.t("Allow once"), allowPi)
                                .setAuthenticationRequired(true)
                                .build(),
                        )
                    }
                    PermissionActionKind.OPEN -> {
                        builder.addAction(0, YuyuStrings.t("Open"), contentPi)
                    }
                }
            }
        }

        post(hostId, sessionId, HostAttention.Kind.PERMISSION, builder.build(), resolvedDenyId)
    }

    /** The request a session's posted notification shows; null when there is none, or it was put away. */
    fun shownRequestId(hostId: String, sessionId: String): String? =
        shown[key(hostId, sessionId)]?.requestId?.takeIf { isPosted(notificationId(hostId, sessionId)) }

    /**
     * Posts a question notification with concise option-name buttons and an inline `RemoteInput`
     * text reply action so the user can answer directly from the lock screen or shade without unlocking.
     */
    fun showQuestionNotification(
        hostId: String,
        hostName: String,
        sessionId: String,
        sessionTitle: String,
        summary: String,
        spec: QuestionNotificationSpec,
        details: Boolean = true,
        agentName: String? = null,
        appLockEnabled: Boolean = false,
    ) {
        showApprovalNotification(
            hostId = hostId,
            hostName = hostName,
            sessionId = sessionId,
            sessionTitle = sessionTitle,
            summary = summary,
            allowOnce = null,
            details = details,
            requireBiometricForAllow = false,
            isDestructive = false,
            denyRequestId = spec.requestId,
            agentName = agentName,
            questionSpec = spec,
            appLockEnabled = appLockEnabled,
        )
    }

    private fun applyQuestionActions(
        builder: NotificationCompat.Builder,
        hostId: String,
        sessionId: String,
        spec: QuestionNotificationSpec,
        showsDetails: Boolean,
        isDestructive: Boolean,
        appLockEnabled: Boolean,
        notifId: Int,
        contentPi: PendingIntent,
    ) {
        val actionsSpec = NotificationReplySupport.resolveQuestionActions(
            spec = spec,
            showsDetails = showsDetails,
            isDestructive = isDestructive,
            appLockEnabled = appLockEnabled,
        )
        actionsSpec.optionActions.forEachIndexed { idx, option ->
            val choicePi = questionChoicePendingIntent(
                hostId = hostId,
                sessionId = sessionId,
                requestId = spec.requestId,
                choiceIndex = option.index,
                notifId = notifId,
                salt = 10 + idx,
            )
            builder.addAction(
                NotificationCompat.Action.Builder(0, option.label, choicePi)
                    .setAuthenticationRequired(false)
                    .setShowsUserInterface(false)
                    .build(),
            )
        }
        if (actionsSpec.showTextReply) {
            val remoteInput = RemoteInput.Builder(KEY_QUESTION_REPLY_TEXT)
                .setLabel(YuyuStrings.t("Type an answer…"))
                .setAllowFreeFormInput(true)
                .build()
            val replyPi = questionReplyPendingIntent(
                hostId = hostId,
                sessionId = sessionId,
                requestId = spec.requestId,
                notifId = notifId,
                salt = 20,
            )
            builder.addAction(
                NotificationCompat.Action.Builder(0, YuyuStrings.t("Reply"), replyPi)
                    .addRemoteInput(remoteInput)
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                    .setAllowGeneratedReplies(false)
                    .setAuthenticationRequired(false)
                    .setShowsUserInterface(false)
                    .build(),
            )
        }
        if (actionsSpec.showOpenAction) {
            builder.addAction(0, YuyuStrings.t("Open"), contentPi)
        }
    }

    /** An answer from a notification that did not get through: it opens the request and offers no answers. */
    fun showAnswerNotSent(hostId: String, sessionId: String, text: String) {
        if (!enabled || !hasPermission()) return
        ensureChannels()
        val notifId = notificationId(hostId, sessionId)
        val contentPi = openAppPendingIntent(context, notifId, sessionIntent(context, hostId, sessionId))
        val notification = NotificationCompat.Builder(context, CHANNEL_ATTENTION)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(YuyuStrings.t("Your answer wasn't sent"))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build()
        post(hostId, sessionId, HostAttention.Kind.PERMISSION, notification)
    }

    /** A session's turn that finished or failed. */
    fun showSessionNotification(
        hostId: String,
        hostName: String,
        sessionId: String,
        title: String,
        body: String,
        kind: HostAttention.Kind,
        details: Boolean = true,
        agentName: String? = null,
        soundScenario: YuyuNotificationSoundScenario = ThemeSoundManager.scenarioFor(kind),
        backgroundTasks: Int = 0,
        silent: Boolean = false,
    ) {
        if (!enabled || !hasPermission()) return
        ensureChannels()
        val notifId = notificationId(hostId, sessionId)
        val pi = openAppPendingIntent(context, notifId, sessionIntent(context, hostId, sessionId))
        val showsDetails = details && showLockScreenDetails
        val activity = YuyuStrings.t("Activity on your computer")
        val finalTitle = if (showsDetails) title.ifBlank { hostName } else hostName
        val finalBody = if (showsDetails) BackgroundWords.notification(backgroundTasks, body) else activity
        val subText = if (showsDetails) buildHeaderSubText(agentName, hostName) else null
        val updatesChannelId = resolveChannelForScenario(
            defaultChannelId = CHANNEL_UPDATES,
            channelTitle = YuyuStrings.t("Session updates"),
            channelDescription = YuyuStrings.t("Finished turns and errors"),
            importance = NotificationManager.IMPORTANCE_DEFAULT,
            scenario = soundScenario,
        )
        val notif = NotificationCompat.Builder(context, updatesChannelId)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(finalTitle)
            .setContentText(finalBody)
            .setStyle(NotificationCompat.BigTextStyle().bigText(finalBody))
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenVersion(updatesChannelId, hostName, activity, pi))
            .setSilent(silent)
            .apply { if (!subText.isNullOrBlank()) setSubText(subText) }
            .build()
        post(hostId, sessionId, kind, notif)
        if (backgroundTasks > 0) {
            shown[key(hostId, sessionId)]?.settle = {
                showSessionNotification(
                    hostId, hostName, sessionId, title, body, kind, details, agentName, soundScenario, silent = true,
                )
            }
        }
    }

    /**
     * Posts a Bot / Personal Agent delivery completion notification that deep-links directly to
     * the delivery card (with an optional quick action to open its primary artifact).
     * Lock-screen privacy rules strip Bot names, titles, and quick actions when details are hidden.
     */
    fun showBotDeliveryNotification(
        hostId: String,
        hostName: String,
        sessionId: String,
        title: String,
        body: String,
        botId: String?,
        botName: String?,
        requestId: String?,
        deliverableCount: Int?,
        primaryDeliverable: PushPrimaryDeliverable?,
        details: Boolean = true,
        agentName: String? = null,
        soundScenario: YuyuNotificationSoundScenario = YuyuNotificationSoundScenario.BOT,
    ) {
        if (!enabled || !hasPermission()) return
        ensureChannels()
        val notifId = notificationId(hostId, sessionId)
        val openCardIntent = botDeliveryIntent(
            context = context,
            hostId = hostId,
            sessionId = sessionId,
            botId = botId,
            requestId = requestId,
            artifactId = primaryDeliverable?.artifactId,
            deliverableHostId = primaryDeliverable?.hostId,
            openArtifactDirectly = false,
        )
        val contentPi = PendingIntent.getActivity(
            context,
            notifId,
            openCardIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val showsDetails = details && showLockScreenDetails
        val activity = YuyuStrings.t("Activity on your computer")
        val (resolvedTitle, resolvedBody) = formatBotDeliveryNotificationCopy(
            botName = botName,
            hostName = hostName,
            title = title,
            body = body,
            deliverableCount = deliverableCount,
            primaryDeliverable = primaryDeliverable,
        )
        val finalTitle = if (showsDetails) resolvedTitle else hostName
        val finalBody = if (showsDetails) resolvedBody else activity
        val subText = if (showsDetails) buildHeaderSubText(botName ?: agentName, hostName) else null
        val updatesChannelId = resolveChannelForScenario(
            defaultChannelId = CHANNEL_UPDATES,
            channelTitle = YuyuStrings.t("Session updates"),
            channelDescription = YuyuStrings.t("Finished turns and errors"),
            importance = NotificationManager.IMPORTANCE_DEFAULT,
            scenario = soundScenario,
        )
        val builder = NotificationCompat.Builder(context, updatesChannelId)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(finalTitle)
            .setContentText(finalBody)
            .setStyle(NotificationCompat.BigTextStyle().bigText(finalBody))
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenVersion(updatesChannelId, hostName, activity, contentPi))
            .apply { if (!subText.isNullOrBlank()) setSubText(subText) }

        val artifactId = primaryDeliverable?.takeIf { it.isArtifact }?.artifactId
        if (showsDetails && artifactId != null) {
            val viewArtifactPi = PendingIntent.getActivity(
                context,
                notifId * 31 + 7,
                botDeliveryIntent(
                    context = context,
                    hostId = hostId,
                    sessionId = sessionId,
                    botId = botId,
                    requestId = requestId,
                    artifactId = artifactId,
                    deliverableHostId = primaryDeliverable.hostId,
                    openArtifactDirectly = true,
                ),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            builder.addAction(0, YuyuStrings.t("View deliverable"), viewArtifactPi)
        }
        post(hostId, sessionId, HostAttention.Kind.TURN_ENDED, builder.build())
    }

    /**
     * Withdraws a session's notification once the session leaves the state it was shown for: its
     * requests answered, or its turn seen, elsewhere. Archiving the session withdraws any.
     */
    fun sessionChanged(hostId: String, summary: SessionSummary) {
        val notice = shown[key(hostId, summary.id)]
        when (noticeStep(notice?.kind, notice?.applied == true, summary)) {
            NoticeStep.WITHDRAW -> cancelForSession(hostId, summary.id)
            NoticeStep.WAIT -> Unit
            NoticeStep.KEEP -> {
                notice ?: return
                notice.applied = true
                val settle = notice.settle
                if (settle != null && summary.work == SessionWork.Ended) {
                    notice.settle = null
                    // One the user put away does not come back.
                    if (isPosted(notificationId(hostId, summary.id))) settle()
                }
            }
        }
    }

    /** Withdraws what is still shown for sessions archived while the app was not connected. */
    fun sessionsArchived(hostId: String, sessionIds: Collection<String>) {
        if (sessionIds.isEmpty()) return
        val posted = runCatching {
            NotificationManagerCompat.from(context).activeNotifications.mapTo(HashSet()) { it.id }
        }.getOrDefault(emptySet())
        if (posted.isEmpty()) return
        sessionIds.filter { notificationId(hostId, it) in posted }.forEach { cancelForSession(hostId, it) }
    }

    private fun isPosted(id: Int): Boolean = runCatching {
        NotificationManagerCompat.from(context).activeNotifications.any { it.id == id }
    }.getOrDefault(false)

    /** 撤回指定会话已处理的通知。 */
    fun cancelForSession(hostId: String, sessionId: String) {
        shown.remove(key(hostId, sessionId))
        PendingWidgetApprovalCache.remove(hostId, sessionId)
        NotificationManagerCompat.from(context).cancel(notificationId(hostId, sessionId))
    }

    /** A tagged notification cannot replace or withdraw a session's untagged notification. */
    internal fun updateSubscription(hostId: String, alert: PushPresentation?): Boolean {
        val tag = "subscription-expiry:$hostId"
        val manager = NotificationManagerCompat.from(context)
        if (alert == null) return runCatching { manager.cancel(tag, 0) }.isSuccess
        if (!enabled || !hasPermission() || !manager.areNotificationsEnabled()) return false
        ensureChannels()
        val intent = Intent(context, MainActivity::class.java).apply {
            // PendingIntent ignores extras when matching. Never update an old tap to a new login.
            action = alert.notice.tag
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            alert.notice.toUserInfo().forEach { (key, value) -> putExtra(key, value) }
        }
        val tap = openAppPendingIntent(context, 0, intent)
        val channel = if (alert.immediate) CHANNEL_ATTENTION else CHANNEL_UPDATES
        val title = YuyuStrings.t("Subscription expiry")
        val body = YuyuStrings.t("A subscription needs your attention.")
        val details = showLockScreenDetails
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(if (details) alert.title else title)
            .setSubText(if (details) alert.subtitle else alert.notice.hostName)
            .setContentText(if (details) alert.body else body)
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenVersion(channel, title, body, tap))
            .build()
        return runCatching { manager.notify(tag, 0, notification) }.isSuccess
    }

    /** Posts a high-priority notification for a same-account discovery pairing request. */
    fun showDiscoveryRequestNotification(
        hostId: String,
        hostName: String,
        requestId: Int,
        deviceName: String,
    ) {
        if (!enabled || !hasPermission()) return
        ensureChannels()
        val notifId = discoveryNotificationId(hostId, requestId)
        val contentPi = openAppPendingIntent(context, notifId, discoveryIntent(context, hostId, requestId))
        val genericTitle = hostName
        val genericBody = YuyuStrings.t("A new device wants to connect")
        val title = if (showLockScreenDetails) {
            YuyuStrings.tf("%@ wants to connect to %@", deviceName, hostName)
        } else {
            genericTitle
        }
        val body = if (showLockScreenDetails) {
            YuyuStrings.t("Open Kettu to check the code and approve")
        } else {
            genericBody
        }
        val notif = NotificationCompat.Builder(context, CHANNEL_ATTENTION)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenVersion(CHANNEL_ATTENTION, genericTitle, genericBody, contentPi))
            .build()
        runCatching { NotificationManagerCompat.from(context).notify(notifId, notif) }
    }

    /** Withdraws the notification for a resolved or expired discovery request. */
    fun cancelDiscoveryRequest(hostId: String, requestId: Int) {
        NotificationManagerCompat.from(context).cancel(discoveryNotificationId(hostId, requestId))
    }

    private fun discoveryNotificationId(hostId: String, requestId: Int): Int =
        "discovery:$hostId:$requestId".hashCode()

    /** Updates or cancels the legacy (API <= 35) ongoing waiting notification aligned with Home counts. */
    fun updateLiveWaiting(
        waitingCount: Int,
        latestHostId: String? = null,
        latestHostName: String? = null,
        latestSessionId: String? = null,
        latestSessionTitle: String? = null,
        latestSummary: String? = null,
        details: Boolean = true,
        requireBiometricForAllow: Boolean = false,
        appLockEnabled: Boolean = false,
    ) {
        val nm = NotificationManagerCompat.from(context)
        if (!enabled || !liveUpdatesEnabled || waitingCount <= 0 || !hasPermission()) {
            waitingSince = 0L
            nm.cancel(LIVE_NOTIFICATION_ID)
            return
        }
        ensureChannels()
        // The timer counts from when requests started waiting, not from each update.
        if (waitingSince == 0L) waitingSince = System.currentTimeMillis()
        val openIntent = if (waitingCount > 1) {
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(LiveUpdatesController.EXTRA_OPEN_OVERVIEW, true)
            }
        } else {
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                if (latestHostId != null) putExtra(EXTRA_HOST_ID, latestHostId)
                if (latestSessionId != null) putExtra(EXTRA_SESSION_ID, latestSessionId)
            }
        }
        val pi = openAppPendingIntent(context, LIVE_NOTIFICATION_ID, openIntent)
        val title = NotificationReplySupport.formatWaitingCountHeadline(
            count = waitingCount,
            singleText = YuyuStrings.t("1 needs you"),
            pluralFormatter = { YuyuStrings.tf("%lld need you", it) },
        )
        val tapToAnswer = YuyuStrings.t("Tap to answer in Kettu")
        val showsDetails = details && showLockScreenDetails
        val cached = if (latestHostId != null && latestSessionId != null) {
            PendingWidgetApprovalCache.get(latestHostId, latestSessionId)
        } else {
            null
        }
        val detailSummary = cached?.summary?.takeIf { it.isNotBlank() } ?: latestSummary?.takeIf { it.isNotBlank() }
        val body = if (showsDetails && detailSummary != null) {
            listOfNotNull(latestSessionTitle?.takeIf { it.isNotBlank() }, visibleRequestLine(detailSummary))
                .joinToString(" · ")
        } else {
            tapToAnswer
        }
        val builder = NotificationCompat.Builder(context, CHANNEL_LIVE)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setWhen(waitingSince)
            .setShowWhen(true)
            .setUsesChronometer(true)
            .setContentIntent(pi)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenVersion(CHANNEL_LIVE, title, tapToAnswer, pi, since = waitingSince))
            .apply {
                if (showsDetails && !latestHostName.isNullOrBlank()) {
                    setSubText(latestHostName)
                }
            }

        if (showsDetails && cached != null && latestHostId != null && latestSessionId != null) {
            val allowOnce = cached.allowOptionId
                ?.takeIf { saysRequestWhole(cached.summary) }
                ?.let { HostAttention.AllowOnce(cached.requestId, it) }
            val effectiveBiometric = requireBiometricForAllow || cached.requireBiometricForAllow
            val effectiveAppLock = appLockEnabled || cached.appLockEnabled
            val permSpec = NotificationReplySupport.resolvePermissionActions(
                allowOnce = allowOnce,
                denyRequestId = cached.requestId,
                showsDetails = true,
                isDestructive = cached.isDestructive,
                requireBiometricForAllow = effectiveBiometric,
                opensWithoutAllow = true,
                appLockEnabled = effectiveAppLock,
            )
            for (kind in permSpec.orderedActions) {
                when (kind) {
                    PermissionActionKind.DENY -> {
                        val reqId = permSpec.denyRequestId ?: continue
                        val denyPi = actionPendingIntent(ACTION_DENY, latestHostId, latestSessionId, reqId, null, LIVE_NOTIFICATION_ID, 2)
                        builder.addAction(
                            NotificationCompat.Action.Builder(0, YuyuStrings.t("Deny"), denyPi)
                                .setAuthenticationRequired(false)
                                .build(),
                        )
                    }
                    PermissionActionKind.ALLOW_ONCE -> {
                        val allow = permSpec.allowOnce ?: continue
                        val allowPi = actionPendingIntent(
                            ACTION_ALLOW_ONCE, latestHostId, latestSessionId, allow.requestId, allow.optionId, LIVE_NOTIFICATION_ID, 1,
                        )
                        builder.addAction(
                            NotificationCompat.Action.Builder(0, YuyuStrings.t("Allow once"), allowPi)
                                .setAuthenticationRequired(true)
                                .build(),
                        )
                    }
                    PermissionActionKind.OPEN -> {
                        builder.addAction(0, YuyuStrings.t("Open"), pi)
                    }
                }
            }
        }
        runCatching { nm.notify(LIVE_NOTIFICATION_ID, builder.build()) }
    }

    private fun key(hostId: String, sessionId: String) = "$hostId:$sessionId"

    private fun notificationId(hostId: String, sessionId: String) = sessionNotificationId(hostId, sessionId)

    private fun post(
        hostId: String,
        sessionId: String,
        kind: HostAttention.Kind,
        notification: Notification,
        requestId: String? = null,
    ) {
        shown[key(hostId, sessionId)] = Shown(kind, requestId = requestId)
        runCatching { NotificationManagerCompat.from(context).notify(notificationId(hostId, sessionId), notification) }
    }

    /** What a secure Lock Screen shows in place of a notification: no session, request or reply. */
    private fun lockScreenVersion(
        channel: String,
        title: String,
        body: String,
        contentIntent: PendingIntent,
        since: Long? = null,
    ): Notification =
        NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(title)
            .setContentText(body)
            .setContentIntent(contentIntent)
            .apply { if (since != null) setWhen(since).setShowWhen(true).setUsesChronometer(true) }
            .build()

    private fun buildHeaderSubText(agentName: String?, hostName: String): String? =
        listOfNotNull(
            agentName?.trim()?.takeIf { it.isNotEmpty() },
            hostName.trim().takeIf { it.isNotEmpty() },
        ).joinToString(" · ").ifBlank { null }

    private fun actionPendingIntent(
        action: String,
        hostId: String,
        sessionId: String,
        requestId: String,
        optionId: String?,
        notifId: Int,
        salt: Int,
    ): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java).apply {
            this.action = action
            putExtra(EXTRA_HOST_ID, hostId)
            putExtra(EXTRA_SESSION_ID, sessionId)
            putExtra(EXTRA_REQUEST_ID, requestId)
            if (optionId != null) putExtra(EXTRA_OPTION_ID, optionId)
            putExtra(EXTRA_NOTIFICATION_ID, notifId)
        }
        return PendingIntent.getBroadcast(
            context,
            notifId * 31 + salt,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun questionChoicePendingIntent(
        hostId: String,
        sessionId: String,
        requestId: String,
        choiceIndex: Int,
        notifId: Int,
        salt: Int,
    ): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java).apply {
            action = ACTION_QUESTION_CHOICE
            putExtra(EXTRA_HOST_ID, hostId)
            putExtra(EXTRA_SESSION_ID, sessionId)
            putExtra(EXTRA_REQUEST_ID, requestId)
            putExtra(EXTRA_CHOICE_INDEX, choiceIndex)
            putExtra(EXTRA_NOTIFICATION_ID, notifId)
        }
        return PendingIntent.getBroadcast(
            context,
            notifId * 31 + salt,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * Explicit broadcast PendingIntent using [PendingIntent.FLAG_MUTABLE] on API 31+ so Android
     * attaches the user's [RemoteInput] inline reply text to the delivered intent.
     */
    private fun questionReplyPendingIntent(
        hostId: String,
        sessionId: String,
        requestId: String,
        notifId: Int,
        salt: Int,
    ): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java).apply {
            action = ACTION_QUESTION_REPLY
            putExtra(EXTRA_HOST_ID, hostId)
            putExtra(EXTRA_SESSION_ID, sessionId)
            putExtra(EXTRA_REQUEST_ID, requestId)
            putExtra(EXTRA_NOTIFICATION_ID, notifId)
        }
        val mutability = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE
        } else {
            0
        }
        return PendingIntent.getBroadcast(
            context,
            notifId * 31 + salt,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or mutability,
        )
    }
}

/** Handles notification quick actions (Deny, Allow once, question choice, inline RemoteInput reply, and dismiss). */
class NotificationActionReceiver : BroadcastReceiver() {
    companion object {
        @Volatile
        var onQuickAnswer: (
            (
                hostId: String,
                sessionId: String,
                requestId: String,
                optionId: String?,
                allow: Boolean,
                onAccepted: () -> Unit,
            ) -> Unit
        )? = null

        @Volatile
        var onQuestionAnswer: (
            (
                hostId: String,
                sessionId: String,
                requestId: String,
                answer: QuestionAnswer,
                onAccepted: () -> Unit,
            ) -> Unit
        )? = null

        @Volatile
        var onLiveUpdateDismissed: ((key: String?) -> Unit)? = null

        @Volatile
        var onCancelUpdateDownload: (() -> Unit)? = null

        @Volatile
        var onRetryUpdateDownload: (() -> Unit)? = null

        @Volatile
        var onKeepAliveStoppedByUser: (() -> Unit)? = null
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == LiveUpdatesController.ACTION_LIVE_UPDATE_DISMISSED) {
            // Detach keep-alive and cancel the card immediately so "Got it" always clears the card.
            YuyuKeepAliveService.detachIfUsing(LiveUpdatesController.LIVE_PROMOTED_NOTIFICATION_ID)
            runCatching {
                NotificationManagerCompat.from(context).cancel(LiveUpdatesController.LIVE_PROMOTED_NOTIFICATION_ID)
            }
            onLiveUpdateDismissed?.invoke(intent.getStringExtra(LiveUpdatesController.EXTRA_DISMISSED_KEY))
            return
        }
        if (intent.action == YuyuKeepAliveService.ACTION_STOP_BROADCAST) {
            YuyuKeepAliveService.stop(context)
            runCatching { NotificationManagerCompat.from(context).cancel(YuyuKeepAliveService.NOTIFICATION_ID) }
            val hook = onKeepAliveStoppedByUser
            if (hook != null) {
                hook.invoke()
            } else {
                (context.applicationContext as? YuyuApplication)?.appModel?.onKeepAliveStoppedByUser()
            }
            return
        }
        if (intent.action == AppUpdateDownloadService.ACTION_CANCEL_BROADCAST) {
            val hook = onCancelUpdateDownload
            if (hook != null) {
                hook.invoke()
            } else {
                val app = (context.applicationContext as? YuyuApplication)?.appModel
                if (app != null) {
                    app.updater.cancelDownload()
                } else {
                    AppUpdateDownloadService.stopDownload(context)
                    AppUpdateDownloadService.cancelResultNotification(context)
                }
            }
            return
        }
        if (intent.action == AppUpdateDownloadService.ACTION_RETRY_BROADCAST) {
            AppUpdateDownloadService.cancelResultNotification(context)
            val hook = onRetryUpdateDownload
            if (hook != null) {
                hook.invoke()
            } else {
                val app = (context.applicationContext as? YuyuApplication)?.appModel
                app?.updater?.retryDownloadFromNotification()
            }
            return
        }
        val hostId = intent.getStringExtra(YuyuNotificationManager.EXTRA_HOST_ID) ?: return
        val sessionId = intent.getStringExtra(YuyuNotificationManager.EXTRA_SESSION_ID) ?: return
        val requestId = intent.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID) ?: return
        val notifId = intent.getIntExtra(YuyuNotificationManager.EXTRA_NOTIFICATION_ID, 0)

        val appContext = context.applicationContext
        val app = (appContext as? YuyuApplication)?.appModel
        val appLockOn = app?.lock?.lockApp?.value ?: AppLockController.isAppLockEnabled(appContext)
        val confirmApprovalsOn = app?.lock?.confirmApprovals?.value ?: AppLockController.isConfirmApprovalsEnabled(appContext)
        when (resolveNotificationActionDisposition(intent.action, appLockOn, confirmApprovalsOn)) {
            NotificationActionDisposition.OPEN_APP -> {
                context.startActivity(
                    YuyuNotificationManager.sessionIntent(context, hostId, sessionId)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
                return
            }
            NotificationActionDisposition.NOTIFY_OPEN_IN_APP -> {
                val notifier = app?.notifications ?: YuyuNotificationManager(appContext)
                notifier.showAnswerNotSent(hostId, sessionId, blockedNotificationPrompt(intent.action))
                return
            }
            NotificationActionDisposition.SEND -> Unit
        }

        val dismiss = { dismissNotificationAfterAction(appContext, hostId, sessionId, notifId) }

        when (intent.action) {
            YuyuNotificationManager.ACTION_QUESTION_REPLY -> {
                val results = RemoteInput.getResultsFromIntent(intent)
                val rawText = results?.getCharSequence(YuyuNotificationManager.KEY_QUESTION_REPLY_TEXT)
                val answer = NotificationReplySupport.parseQuestionTextReply(rawText) ?: return
                dispatchQuestionAnswer(appContext, hostId, sessionId, requestId, answer, onAccepted = dismiss)
                return
            }
            YuyuNotificationManager.ACTION_QUESTION_CHOICE -> {
                val choiceIndex = intent.getIntExtra(YuyuNotificationManager.EXTRA_CHOICE_INDEX, -1)
                val answer = NotificationReplySupport.parseQuestionChoiceReply(choiceIndex) ?: return
                dispatchQuestionAnswer(appContext, hostId, sessionId, requestId, answer, onAccepted = dismiss)
                return
            }
        }

        val allow = intent.action == YuyuNotificationManager.ACTION_ALLOW_ONCE
        // Android 12 and later unlock the phone before an allow is sent; earlier versions open the session.
        if (allow && Build.VERSION.SDK_INT < Build.VERSION_CODES.S &&
            context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true
        ) {
            context.startActivity(
                YuyuNotificationManager.sessionIntent(context, hostId, sessionId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            return
        }
        val callback = onQuickAnswer
        if (callback != null) {
            callback.invoke(
                hostId,
                sessionId,
                requestId,
                intent.getStringExtra(YuyuNotificationManager.EXTRA_OPTION_ID),
                allow,
                dismiss,
            )
        } else {
            val app = (appContext as? YuyuApplication)?.appModel
            app?.hostById(hostId)?.answerFromNotification(
                sessionId = sessionId,
                requestId = requestId,
                allowOptionId = intent.getStringExtra(YuyuNotificationManager.EXTRA_OPTION_ID),
                allow = allow,
                onAccepted = dismiss,
            )
        }
    }

    private fun dismissNotificationAfterAction(
        context: Context,
        hostId: String,
        sessionId: String,
        notifId: Int,
    ) {
        PendingWidgetApprovalCache.remove(hostId, sessionId)
        // Avoid cancelling the promoted Live Update card directly so single-island keep-alive stays intact.
        if (notifId == LiveUpdatesController.LIVE_PROMOTED_NOTIFICATION_ID || notifId == 0) {
            NotificationManagerCompat.from(context).cancel(
                YuyuNotificationManager.sessionNotificationId(hostId, sessionId),
            )
        } else {
            NotificationManagerCompat.from(context).cancel(notifId)
        }
    }

    private fun dispatchQuestionAnswer(
        context: Context,
        hostId: String,
        sessionId: String,
        requestId: String,
        answer: QuestionAnswer,
        onAccepted: () -> Unit,
    ) {
        val hook = onQuestionAnswer
        if (hook != null) {
            hook.invoke(hostId, sessionId, requestId, answer, onAccepted)
            return
        }
        val app = (context.applicationContext as? YuyuApplication)?.appModel ?: return
        val host = app.hostById(hostId) ?: return
        host.answerQuestionFromNotification(
            sessionId = sessionId,
            requestId = requestId,
            answer = answer,
            onAccepted = onAccepted,
        )
    }
}

internal enum class NoticeStep { KEEP, WITHDRAW, WAIT }

/**
 * What a change of its session means for a notification of [kind], null when this run of the app
 * showed none. One whose session has not reached its state yet ([applied]) waits for it.
 */
internal fun noticeStep(kind: HostAttention.Kind?, applied: Boolean, summary: SessionSummary): NoticeStep {
    // An archived session keeps its attention. One shown before the app was last started goes too.
    if (summary.archivedAt != null) return NoticeStep.WITHDRAW
    val applies = when (kind) {
        null -> return NoticeStep.WAIT
        HostAttention.Kind.PERMISSION -> summary.permissionCount > 0
        HostAttention.Kind.TURN_ENDED, HostAttention.Kind.ROUTINE_ENDED -> summary.attention == SessionAttention.UNREAD
        HostAttention.Kind.ERROR -> summary.attention == SessionAttention.ERROR
    }
    return when {
        applies -> NoticeStep.KEEP
        applied -> NoticeStep.WITHDRAW
        else -> NoticeStep.WAIT
    }
}
