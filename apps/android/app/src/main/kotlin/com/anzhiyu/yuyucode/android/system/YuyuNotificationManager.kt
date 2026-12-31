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
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.app.YuyuApplication
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SavedAnswer
import com.anzhiyu.yuyucode.android.app.MainActivity
import com.anzhiyu.yuyucode.android.theme.ThemeSoundManager
import com.anzhiyu.yuyucode.kit.model.PushPrimaryDeliverable
import com.anzhiyu.yuyucode.kit.model.YuyuNotificationSoundScenario
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWork
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.work
import com.anzhiyu.yuyucode.kit.push.AgentAttention
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.PushPresentation
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.util.concurrent.ConcurrentHashMap
import com.anzhiyu.yuyucode.android.ui.requests.saysRequestWhole
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestLine
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestText

// Android reuses PendingIntents without comparing extras. Keep a visible button bound to
// its original request even if another notification takes the same slot before delivery.
internal fun Intent.identifyWaitingRequest(
    hostId: String,
    sessionId: String,
    requestId: String?,
    optionId: String? = null,
) {
    addCategory(listOf(hostId, sessionId, requestId, optionId).joinToString("/", "request/") { Uri.encode(it.orEmpty()) })
}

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
    openWhilePending: Boolean = false,
): ApprovalNotificationContent {
    val alreadyFormatted = requestLoaded || kept.fromLoadedRequest
    val rawSummary = kept.summaryTemplate?.text ?: kept.summary?.takeIf { it.isNotBlank() } ?: summary
    val shownSummary = if (alreadyFormatted) rawSummary else McpCall.permissionBody(rawSummary)
    val gatedAllowOnce = kept.allowOnce?.takeIf {
        requestLoaded && saysRequestWhole(rawSummary) && saysRequestWhole(shownSummary)
    }
    val waiting = YuyuStrings.t("Waiting for your answer")
    val body = if (showsDetails) visibleRequestText(shownSummary) else waiting
    val actions = NotificationReplySupport.resolvePermissionActions(
        allowOnce = gatedAllowOnce,
        denyRequestId = denyRequestId?.takeIf { it.isNotBlank() } ?: allowOnce?.requestId,
        showsDetails = showsDetails,
        isDestructive = isDestructive,
        requireBiometricForAllow = requireBiometricForAllow,
        opensWithoutAllow = (openWhilePending || allowOnce != null || kept.allowOnce != null) && gatedAllowOnce == null,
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
        const val EXTRA_TYPED_ANSWER = "typed_answer"
        const val EXTRA_TYPED_ANSWER_TOKEN = "typed_answer_token"
        const val ACTION_DISMISS_ANSWER = "${YuyuBrand.APPLICATION_ID}.action.DISMISS_ANSWER"
        const val EXTRA_DISCOVERY_HOST_ID = "discovery_host_id"
        const val EXTRA_DISCOVERY_REQUEST_ID = "discovery_request_id"

        internal const val PREFS_NAME = "kettu_notify_prefs"
        internal const val KEY_SHOW_LOCK_SCREEN_DETAILS = "showLockScreenDetails"
        internal const val KEY_THEMED_CHANNEL_GEN = "themedChannelGen"

        private const val LIVE_NOTIFICATION_ID = 90001

        /** Returns the localized (name, description) pair for themed variants of known channels. */
        internal fun localizedThemedChannelCopy(channelId: String): Pair<String, String>? = when {
            channelId.startsWith("${CHANNEL_ATTENTION}_") ->
                YuyuStrings.t("Needs your answer") to YuyuStrings.t("Permission approvals, questions, and plan reviews")
            channelId.startsWith("${CHANNEL_UPDATES}_") ->
                YuyuStrings.t("Session updates") to YuyuStrings.t("Finished turns and errors")
            else -> null
        }

        /** Reads the lock-screen detail visibility setting from the live manager or persisted preferences. */
        fun readsLockScreenDetails(context: Context): Boolean {
            val live = (context.applicationContext as? YuyuApplication)?.appModel?.notifications
            if (live != null) return live.showLockScreenDetails
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_SHOW_LOCK_SCREEN_DETAILS, true)
        }

        /** 计算指定会话独立通知的稳定 ID，便于快捷操作后精准撤回。 */
        fun sessionNotificationId(hostId: String, sessionId: String): Int =
            "$hostId:$sessionId".hashCode()

        /** Stable notification ID for the per-host summary grouping caught-up Bot replies. */
        fun botRepliesSummaryNotificationId(hostId: String): Int =
            "bot_replies_summary:$hostId".hashCode()

        /**
         * The id of the notification that keeps an answer typed for a request. It is not the
         * session's own, so nothing that shows or withdraws that one takes the text away.
         */
        fun typedAnswerNotificationId(hostId: String, sessionId: String, requestId: String): Int =
            "typed:$hostId:$sessionId:$requestId".hashCode()

        // PendingIntent matches data, not extras. A tap awaiting unlock must keep its original target.
        private fun answerTarget(hostId: String, sessionId: String, requestId: String, option: String? = null): Uri =
            Uri.Builder().scheme("app").authority(YuyuBrand.APPLICATION_ID)
                .appendPath("answer").appendPath(hostId).appendPath(sessionId).appendPath(requestId)
                .apply { if (option != null) appendPath(option) }
                .build()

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
                data = answerTarget(hostId, sessionId, requestId, optionId)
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

        fun requestIntent(context: Context, hostId: String, sessionId: String, requestId: String?): Intent =
            sessionIntent(context, hostId, sessionId).apply {
                identifyWaitingRequest(hostId, sessionId, requestId)
                putExtra(LiveUpdatesController.EXTRA_OPEN_OVERVIEW, true)
                if (requestId != null) putExtra(EXTRA_REQUEST_ID, requestId)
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

    /**
     * Metadata for a posted question notification whose request ID was not yet cached when the
     * host `attention` event arrived, so it can be re-posted silently with choices and Reply once
     * `sessions.requests` finishes reading.
     */
    data class PendingQuestionNotice(
        val attention: HostAttention,
        val hostName: String,
        val sessionTitle: String,
        val summary: String,
        val details: Boolean,
        val agentName: String?,
        val soundScenario: YuyuNotificationSoundScenario,
    ) {
        // A later read with one duplicate left cannot tell which one triggered this notice.
        private var ambiguous = false

        internal fun match(waiting: List<ThreadRequest>): ThreadRequest.Questions? =
            if (ambiguous) null else NotificationReplySupport.matchAttentionQuestion(attention, waiting) { ambiguous = true }
    }

    private class Shown(
        val kind: HostAttention.Kind,
        var applied: Boolean = false,
        /** The request it shows, for one that waits. */
        val requestId: String? = null,
        /** Unresolved question notice waiting for its request ID and structured options. */
        val pendingQuestion: PendingQuestionNotice? = null,
    ) {
        /** Shows it again without its background tasks, once the last one ended. */
        @Volatile var settle: (() -> Unit)? = null
    }

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    internal val tasks = TaskNotifications(context, this)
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
                tasks.clear()
                NotificationManagerCompat.from(context).cancelAll()
            }
        }

    var showLockScreenDetails: Boolean
        get() = prefs.getBoolean(KEY_SHOW_LOCK_SCREEN_DETAILS, true)
        set(value) = prefs.edit().putBoolean(KEY_SHOW_LOCK_SCREEN_DETAILS, value).apply()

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

    private fun attentionChannel(scenario: YuyuNotificationSoundScenario) =
        resolveChannelForScenario(
            defaultChannelId = CHANNEL_ATTENTION,
            channelTitle = YuyuStrings.t("Needs your answer"),
            channelDescription = YuyuStrings.t("Permission approvals, questions, and plan reviews"),
            importance = NotificationManager.IMPORTANCE_HIGH,
            scenario = scenario,
        )

    private fun updatesChannel(scenario: YuyuNotificationSoundScenario) =
        resolveChannelForScenario(
            defaultChannelId = CHANNEL_UPDATES,
            channelTitle = YuyuStrings.t("Session updates"),
            channelDescription = YuyuStrings.t("Finished turns and errors"),
            importance = NotificationManager.IMPORTANCE_DEFAULT,
            scenario = scenario,
        )

    /**
     * Resolves the notification channel ID for [scenario], creating a themed sound channel when
     * the active theme supplies a custom audio cue and falling back to [defaultChannelId] otherwise.
     * Preserves user-configured mute, custom sound, importance, vibration, and badge settings from
     * both the base channel and any previous themed channel for this scenario, and cleans up stale
     * themed channels when rotating or returning to default sounds.
     */
    private fun resolveChannelForScenario(
        defaultChannelId: String,
        channelTitle: String,
        channelDescription: String,
        importance: Int,
        scenario: YuyuNotificationSoundScenario,
    ): String {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return defaultChannelId
        val prefix = "${defaultChannelId}_kettu-theme-${scenario.wireValue}-"
        val defaultSystemSoundUri = runCatching { Settings.System.DEFAULT_NOTIFICATION_URI?.toString() }
            .getOrNull() ?: DEFAULT_SYSTEM_NOTIFICATION_SOUND_URI
        val allScenarioChannels = runCatching {
            nm.notificationChannels.filter { it.id.startsWith(prefix) }
        }.getOrDefault(emptyList())
        val baseChannelObj = runCatching { nm.getNotificationChannel(defaultChannelId) }.getOrNull()
        val baseSnapshot = baseChannelObj?.toSettingsSnapshot(
            isThemedChannel = false,
            defaultSystemSoundUri = defaultSystemSoundUri,
        )

        val soundInfo = soundManager?.notificationSoundFor(scenario)
        if (soundInfo == null) {
            if (allScenarioChannels.isEmpty()) return defaultChannelId
            val outdatedSnapshots = allScenarioChannels.map {
                it.toSettingsSnapshot(isThemedChannel = true, defaultSystemSoundUri = defaultSystemSoundUri)
            }
            val noThemePlan = resolveNoThemedSoundPlan(
                defaultChannelId = defaultChannelId,
                baseChannel = baseSnapshot,
                outdatedThemedChannels = outdatedSnapshots,
            )
            if (noThemePlan.deleteChannelIds.isNotEmpty()) {
                runCatching { noThemePlan.deleteChannelIds.forEach { nm.deleteNotificationChannel(it) } }
            }
            return noThemePlan.channelId
        }

        val (soundUri, tag) = soundInfo
        val (matchingCurrent, outdatedRaw) = allScenarioChannels.partition {
            matchesThemedChannelTag(it.id, defaultChannelId, tag)
        }
        val existingObj = matchingCurrent.maxByOrNull { themedChannelGeneration(it.id) }
        val extraCurrentDuplicates = matchingCurrent.filter { it.id != existingObj?.id }
        val outdatedChannels = outdatedRaw + extraCurrentDuplicates

        val existingSnapshot = existingObj?.toSettingsSnapshot(
            isThemedChannel = true,
            defaultSystemSoundUri = defaultSystemSoundUri,
        )
        val outdatedSnapshots = outdatedChannels.map {
            it.toSettingsSnapshot(isThemedChannel = true, defaultSystemSoundUri = defaultSystemSoundUri)
        }

        val nextGen = prefs.getInt(KEY_THEMED_CHANNEL_GEN, 0) + 1
        val candidateChannelId = "${defaultChannelId}_${tag}_g$nextGen"

        val plan = resolveThemedChannelPlan(
            defaultChannelId = defaultChannelId,
            themedChannelId = candidateChannelId,
            defaultImportance = importance,
            defaultVibrate = importance >= NotificationManager.IMPORTANCE_HIGH,
            baseChannel = baseSnapshot,
            existingThemedChannel = existingSnapshot,
            outdatedThemedChannels = outdatedSnapshots,
        )

        return when (plan) {
            is ThemedChannelPlan.UseExisting -> {
                if (existingObj != null && existingObj.id == plan.channelId &&
                    (existingObj.name?.toString() != channelTitle || existingObj.description != channelDescription)
                ) {
                    existingObj.name = channelTitle
                    existingObj.description = channelDescription
                    runCatching { nm.createNotificationChannel(existingObj) }
                }
                if (plan.deleteChannelIds.isNotEmpty()) {
                    runCatching { plan.deleteChannelIds.forEach { nm.deleteNotificationChannel(it) } }
                }
                plan.channelId
            }
            is ThemedChannelPlan.Create -> {
                val defaultAttrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                val channel = NotificationChannel(plan.channelId, channelTitle, plan.importance).apply {
                    description = channelDescription
                    when (val soundPlan = plan.sound) {
                        ThemedChannelSound.ThemeCue -> setSound(soundUri, defaultAttrs)
                        ThemedChannelSound.Muted -> setSound(null, null)
                        is ThemedChannelSound.UserCustom -> {
                            val sourceChannel = (outdatedChannels + listOfNotNull(existingObj, baseChannelObj))
                                .firstOrNull { it.sound?.toString() == soundPlan.soundUri }
                            val preservedUri = sourceChannel?.sound
                                ?: runCatching { Uri.parse(soundPlan.soundUri) }.getOrNull()
                            if (preservedUri != null) {
                                setSound(preservedUri, sourceChannel?.audioAttributes ?: defaultAttrs)
                            } else {
                                setSound(soundUri, defaultAttrs)
                            }
                        }
                    }
                    enableVibration(plan.shouldVibrate)
                    if (plan.shouldVibrate && plan.vibrationPattern != null) {
                        vibrationPattern = plan.vibrationPattern
                    }
                    setShowBadge(plan.canShowBadge)
                    if (plan.lockscreenVisibility != CHANNEL_VISIBILITY_UNSET) {
                        lockscreenVisibility = plan.lockscreenVisibility
                    }
                    enableLights(plan.shouldShowLights)
                    if (plan.shouldShowLights && plan.lightColor != 0) {
                        lightColor = plan.lightColor
                    }
                }
                val created = runCatching { nm.createNotificationChannel(channel) }.isSuccess
                if (!created) return defaultChannelId
                prefs.edit().putInt(KEY_THEMED_CHANNEL_GEN, nextGen).apply()
                if (plan.deleteChannelIds.isNotEmpty()) {
                    runCatching { plan.deleteChannelIds.forEach { nm.deleteNotificationChannel(it) } }
                }
                plan.channelId
            }
        }
    }

    private fun NotificationChannel.toSettingsSnapshot(
        isThemedChannel: Boolean,
        defaultSystemSoundUri: String?,
    ): ChannelSettingsSnapshot {
        val userSetSound = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            hasUserSetSound()
        } else {
            null
        }
        val soundState = classifyChannelSound(
            isThemedChannel = isThemedChannel,
            soundUri = sound?.toString(),
            hasUserSetSound = userSetSound,
            defaultSystemSoundUri = defaultSystemSoundUri,
        )
        return ChannelSettingsSnapshot(
            id = id,
            importance = importance,
            soundMuted = soundState.soundMuted,
            shouldVibrate = shouldVibrate(),
            canShowBadge = canShowBadge(),
            userCustomSoundUri = soundState.userCustomSoundUri,
            lockscreenVisibility = lockscreenVisibility,
            shouldShowLights = shouldShowLights(),
            lightColor = lightColor,
            vibrationPattern = vibrationPattern,
        )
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
        pendingQuestion: PendingQuestionNotice? = null,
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
            openWhilePending = pendingQuestion != null && !requestLoaded,
        )
        val resolvedDenyId = questionSpec?.requestId ?: content.actions.denyRequestId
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
        val contentPi = openAppPendingIntent(context, notifId, requestIntent(context, hostId, sessionId, resolvedDenyId))

        val waiting = YuyuStrings.t("Waiting for your answer")
        val title = if (showsDetails) sessionTitle.ifBlank { hostName } else hostName
        val body = content.body
        val subText = if (showsDetails) buildHeaderSubText(agentName, hostName) else null

        val attentionChannelId = attentionChannel(soundScenario)
        val alertConfig = resolveNotificationAlertConfig(silent)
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
            .setSilent(alertConfig.silent)
            .setOnlyAlertOnce(alertConfig.onlyAlertOnce)
            .apply { if (!subText.isNullOrBlank()) setSubText(subText) }

        val effectiveQuestion = questionSpec ?: if (!requestLoaded && !isDestructive && allowOnce == null) {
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

        post(
            hostId = hostId,
            sessionId = sessionId,
            kind = HostAttention.Kind.PERMISSION,
            notification = builder.build(),
            requestId = resolvedDenyId,
            pendingQuestion = if (questionSpec == null) pendingQuestion else null,
            preserveApplied = alertConfig.preserveApplied,
        )
    }

    /** The request a session's posted notification shows; null when there is none, or it was put away. */
    fun shownRequestId(hostId: String, sessionId: String): String? =
        shown[key(hostId, sessionId)]?.requestId?.takeIf { isPosted(notificationId(hostId, sessionId)) }

    /** The unresolved question notice still posted for a session; null once updated, withdrawn, or dismissed. */
    internal fun pendingQuestionNotice(hostId: String, sessionId: String): PendingQuestionNotice? =
        shown[key(hostId, sessionId)]?.pendingQuestion?.takeIf { isPosted(notificationId(hostId, sessionId)) }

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
    fun showAnswerNotSent(hostId: String, sessionId: String, text: String, requestId: String? = null) {
        if (!enabled || !hasPermission()) return
        ensureChannels()
        val notifId = notificationId(hostId, sessionId)
        val contentPi = openAppPendingIntent(context, notifId, requestIntent(context, hostId, sessionId, requestId))
        val display = resolveAnswerNoticeDisplay(
            title = YuyuStrings.t("Your answer wasn't sent"),
            detailBody = text,
            showLockScreenDetails = showLockScreenDetails,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ATTENTION)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(display.title)
            .setContentText(display.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(display.body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .setVisibility(display.visibility)
            .setPublicVersion(lockScreenVersion(CHANNEL_ATTENTION, display.publicTitle, display.publicBody, contentPi))
            .build()
        if (requestId != null) notification.extras.putString(EXTRA_REQUEST_ID, requestId)
        runCatching { NotificationManagerCompat.from(context).notify("answer:$hostId:$sessionId", notifId, notification) }
    }

    internal fun showTypedAnswerUnused(saved: SavedAnswer) {
        val (token, hostId, sessionId, requestId, answer) = saved
        if (answer.owner == null) return
        if (!enabled || !hasPermission()) return
        ensureChannels()
        val notifId = typedAnswerNotificationId(hostId, sessionId, requestId)
        val contentPi = openAppPendingIntent(
            context,
            notifId,
            sessionIntent(context, hostId, sessionId)
                .putExtra(EXTRA_REQUEST_ID, requestId)
                .setAction("typed-answer:$token")
                .putExtra(EXTRA_TYPED_ANSWER_TOKEN, token),
        )
        val dismiss = PendingIntent.getBroadcast(
            context, token.hashCode(),
            Intent(context, NotificationActionReceiver::class.java)
                .setAction(ACTION_DISMISS_ANSWER)
                .putExtra(EXTRA_TYPED_ANSWER_TOKEN, token),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val display = resolveAnswerNoticeDisplay(
            title = answer.title,
            detailBody = answer.body,
            showLockScreenDetails = showLockScreenDetails,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ATTENTION)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(display.title)
            .setContentText(display.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(display.body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDeleteIntent(dismiss)
            .addExtras(android.os.Bundle().apply { putString(EXTRA_TYPED_ANSWER_TOKEN, token) })
            // Opening it withdraws it only once the text is in the composer.
            .setAutoCancel(false)
            .setContentIntent(contentPi)
            .setVisibility(display.visibility)
            .setPublicVersion(
                lockScreenVersion(CHANNEL_ATTENTION, display.publicTitle, display.publicBody, contentPi),
            )
            .build()
        runCatching { NotificationManagerCompat.from(context).notify(notifId, notification) }
    }

    /** Older inline failures had no token and were the only persistent, actionless attention text. */
    internal fun retainTypedAnswers(allowed: Set<String>): Set<String> {
        val manager = NotificationManagerCompat.from(context)
        val kept = mutableSetOf<String>()
        val active = runCatching { manager.activeNotifications }.getOrElse { return kept }
        for (posted in active) {
            val notice = posted.notification
            if (notice.channelId != CHANNEL_ATTENTION) continue
            val token = notice.extras.getString(EXTRA_TYPED_ANSWER_TOKEN)
            val legacy = notice.flags and (Notification.FLAG_AUTO_CANCEL or Notification.FLAG_ONGOING_EVENT) == 0 &&
                notice.actions.isNullOrEmpty() && notice.extras.containsKey(Notification.EXTRA_BIG_TEXT)
            when {
                token != null && token in allowed -> kept.add(token)
                token != null || legacy -> manager.cancel(posted.id)
            }
        }
        return kept
    }

    internal fun keepsTypedAnswer(saved: SavedAnswer): Boolean = runCatching {
        val id = typedAnswerNotificationId(saved.hostId, saved.sessionId, saved.requestId)
        NotificationManagerCompat.from(context).activeNotifications.any {
            it.id == id && it.notification.extras.getString(EXTRA_TYPED_ANSWER_TOKEN) == saved.token
        }
    }.getOrDefault(false)

    fun cancelTypedAnswer(hostId: String, sessionId: String, requestId: String) =
        NotificationManagerCompat.from(context).cancel(typedAnswerNotificationId(hostId, sessionId, requestId))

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
        groupKey: String? = null,
        groupAlertBehavior: Int? = null,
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
        val updatesChannelId = updatesChannel(soundScenario)
        val alertConfig = resolveNotificationAlertConfig(silent)
        val notif = NotificationCompat.Builder(context, updatesChannelId)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(finalTitle)
            .setContentText(finalBody)
            .setStyle(NotificationCompat.BigTextStyle().bigText(finalBody))
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenVersion(updatesChannelId, hostName, activity, pi))
            .setSilent(alertConfig.silent)
            .setOnlyAlertOnce(alertConfig.onlyAlertOnce)
            .apply {
                if (!subText.isNullOrBlank()) setSubText(subText)
                if (!groupKey.isNullOrBlank()) {
                    setGroup(groupKey)
                    if (groupAlertBehavior != null) {
                        setGroupAlertBehavior(groupAlertBehavior)
                    }
                }
            }
            .build()
        post(hostId, sessionId, kind, notif, preserveApplied = alertConfig.preserveApplied)
        if (backgroundTasks > 0) {
            shown[key(hostId, sessionId)]?.settle = {
                showSessionNotification(
                    hostId = hostId,
                    hostName = hostName,
                    sessionId = sessionId,
                    title = title,
                    body = body,
                    kind = kind,
                    details = details,
                    agentName = agentName,
                    soundScenario = soundScenario,
                    silent = true,
                    groupKey = groupKey,
                    groupAlertBehavior = groupAlertBehavior,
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
        val contentPi = openAppPendingIntent(
            context,
            notifId,
            openCardIntent,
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
        val updatesChannelId = updatesChannel(soundScenario)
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
            val viewArtifactPi = openAppPendingIntent(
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
            )
            builder.addAction(0, YuyuStrings.t("View deliverable"), viewArtifactPi)
        }
        post(hostId, sessionId, HostAttention.Kind.TURN_ENDED, builder.build())
    }

    /**
     * Posts one or grouped catch-up notifications for unseen Bot replies that arrived while
     * disconnected. Multiple replies alert once via a per-host group summary with silent children,
     * and every notification opens its exact Bot conversation and respects lock-screen privacy.
     */
    internal fun showCaughtUpBotReplies(
        hostId: String,
        hostName: String,
        plan: BotReplyNotificationPlan,
        details: Boolean = true,
        agentNamesBySession: Map<String, String> = emptyMap(),
    ) {
        if (!enabled || !hasPermission()) return
        ensureChannels()
        when (plan) {
            is BotReplyNotificationPlan.Single -> {
                val item = plan.item
                showSessionNotification(
                    hostId = hostId,
                    hostName = hostName,
                    sessionId = item.sessionId,
                    title = item.title,
                    body = item.body,
                    kind = HostAttention.Kind.TURN_ENDED,
                    details = details,
                    agentName = agentNamesBySession[item.sessionId],
                    soundScenario = YuyuNotificationSoundScenario.BOT,
                    backgroundTasks = item.backgroundTasks,
                    silent = false,
                )
            }
            is BotReplyNotificationPlan.Grouped -> {
                for (child in plan.children) {
                    showSessionNotification(
                        hostId = hostId,
                        hostName = hostName,
                        sessionId = child.sessionId,
                        title = child.title,
                        body = child.body,
                        kind = HostAttention.Kind.TURN_ENDED,
                        details = details,
                        agentName = agentNamesBySession[child.sessionId],
                        soundScenario = YuyuNotificationSoundScenario.BOT,
                        backgroundTasks = child.backgroundTasks,
                        silent = true,
                        groupKey = plan.groupKey,
                        groupAlertBehavior = NotificationCompat.GROUP_ALERT_SUMMARY,
                    )
                }
                val showsDetails = details && showLockScreenDetails
                val summaryId = botRepliesSummaryNotificationId(hostId)
                val latestChild = plan.children.last()
                val summaryPi = openAppPendingIntent(
                    context,
                    summaryId,
                    sessionIntent(context, hostId, latestChild.sessionId),
                )
                val updatesChannelId = updatesChannel(YuyuNotificationSoundScenario.BOT)
                val title = if (showsDetails) plan.summaryTitle else plan.redactedTitle
                val body = if (showsDetails) plan.summaryBody else plan.redactedBody
                val style: NotificationCompat.Style = if (showsDetails && plan.summaryLines.isNotEmpty()) {
                    NotificationCompat.InboxStyle()
                        .setBigContentTitle(title)
                        .also { inbox -> plan.summaryLines.forEach { line -> inbox.addLine(line) } }
                } else {
                    NotificationCompat.BigTextStyle().bigText(body)
                }
                val summaryNotification = NotificationCompat.Builder(context, updatesChannelId)
                    .setSmallIcon(R.drawable.ic_notification_icon)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(style)
                    .setAutoCancel(true)
                    .setContentIntent(summaryPi)
                    .setGroup(plan.groupKey)
                    .setGroupSummary(true)
                    .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY)
                    .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                    .setPublicVersion(
                        lockScreenVersion(
                            channel = updatesChannelId,
                            title = plan.redactedTitle,
                            body = plan.redactedBody,
                            contentIntent = summaryPi,
                        ),
                    )
                    .apply {
                        if (showsDetails && hostName.isNotBlank()) setSubText(hostName)
                    }
                    .build()
                runCatching { NotificationManagerCompat.from(context).notify(summaryId, summaryNotification) }
            }
        }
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
        NotificationManagerCompat.from(context).activeNotifications.any { it.id == id && it.tag == null }
    }.getOrDefault(false)

    /** Live Updates represent all outstanding requests and are refreshed from the session list. */
    internal fun cancelAnswered(hostId: String, sessionId: String, requestId: String) {
        PendingWidgetApprovalCache.remove(hostId, sessionId, requestId)
        val entryKey = key(hostId, sessionId)
        val current = shown[entryKey]
        val id = notificationId(hostId, sessionId)
        val manager = NotificationManagerCompat.from(context)
        // A second tap may have posted a failure while the first answer was still in flight.
        val answerTag = "answer:$hostId:$sessionId"
        val postedNotices = runCatching { manager.activeNotifications }.getOrNull().orEmpty()
        val failure = postedNotices.firstOrNull { it.id == id && it.tag == answerTag }
        if (failure?.notification?.extras?.getString(EXTRA_REQUEST_ID) == requestId) manager.cancel(answerTag, id)
        if (current != null) {
            if (current.requestId != requestId || !shown.remove(entryKey, current)) return
        } else {
            // On cold start, use the identity saved on the posted notification.
            val matches = runCatching {
                postedNotices.any { posted ->
                    posted.id == id && posted.tag == null && posted.notification.extras.run {
                        getString(EXTRA_HOST_ID) == hostId && getString(EXTRA_SESSION_ID) == sessionId &&
                            getString(EXTRA_REQUEST_ID) == requestId
                    }
                }
            }.getOrDefault(false)
            if (!matches) return
        }
        manager.cancel(id)
    }

    /** 撤回指定会话已处理的通知。 */
    fun cancelForSession(hostId: String, sessionId: String) {
        shown.remove(key(hostId, sessionId))
        PendingWidgetApprovalCache.remove(hostId, sessionId)
        val nm = NotificationManagerCompat.from(context)
        val childId = notificationId(hostId, sessionId)
        nm.cancel(childId)
        nm.cancel("answer:$hostId:$sessionId", childId)
        // Withdraw the per-host Bot replies group summary once no child notifications remain in that group.
        val groupKey = BotReplyCatchUpTracker.groupKeyForHost(hostId)
        val summaryId = botRepliesSummaryNotificationId(hostId)
        runCatching {
            val active = nm.activeNotifications
            val hasSummary = active.any { it.id == summaryId }
            if (hasSummary) {
                val hasRemainingChildren = active.any { sbn ->
                    sbn.id != summaryId &&
                        sbn.id != childId &&
                        sbn.notification.group == groupKey
                }
                if (!hasRemainingChildren) {
                    nm.cancel(summaryId)
                }
            }
        }
    }

    internal fun removeHost(hostId: String) {
        tasks.removeHost(hostId)
        val manager = NotificationManagerCompat.from(context)
        for (posted in runCatching { manager.activeNotifications }.getOrNull().orEmpty()) {
            val tag = posted.tag ?: continue
            if (posted.id == 0 && (tag.startsWith("limit:$hostId:") || tag.startsWith("routine-paused:$hostId:"))) {
                manager.cancel(tag, 0)
            }
        }
    }

    internal fun showAgentNotification(
        hostId: String,
        hostName: String,
        attention: AgentAttention,
        choices: NotificationChoices,
    ) {
        when (attention) {
            is AgentAttention.PlanLimit -> {
                val sessionId = attention.sessionId
                if (choices.planLimits != true || (sessionId != null && sessionId in choices.muted)) return
                postTaggedNotification(
                    tag = "limit:$hostId:${attention.key}",
                    hostName = hostName,
                    title = attention.title,
                    body = attention.body,
                    details = choices.details,
                    kind = if (attention.level == "reached") HostAttention.Kind.ERROR else HostAttention.Kind.TURN_ENDED,
                ) {
                    if (sessionId != null) {
                        // One window can switch between usage and different affected sessions.
                        addCategory("limit-session/${Uri.encode(sessionId)}")
                        putExtra(EXTRA_HOST_ID, hostId)
                        putExtra(EXTRA_SESSION_ID, sessionId)
                        putExtra(MainActivity.EXTRA_OPEN_LIMIT_SESSION, true)
                    } else {
                        putExtra(MainActivity.EXTRA_OPEN_USAGE_HOST_ID, hostId)
                        putExtra(MainActivity.EXTRA_USAGE_QUOTA, true)
                    }
                }
            }
            is AgentAttention.RoutinePaused -> {
                if (!choices.routines) return
                postTaggedNotification(
                    tag = "routine-paused:$hostId:${attention.agentId}",
                    hostName = hostName,
                    title = attention.title,
                    body = attention.body,
                    details = choices.details,
                    kind = HostAttention.Kind.ERROR,
                ) {
                    putExtra(MainActivity.EXTRA_OPEN_ROUTINES_HOST_ID, hostId)
                }
            }
        }
    }

    /** The tag also identifies the tap because Android ignores extras when matching intents. */
    internal fun postTaggedNotification(
        tag: String,
        hostName: String,
        title: String,
        body: String,
        details: Boolean,
        kind: HostAttention.Kind,
        extras: Bundle? = null,
        target: Intent.() -> Unit,
    ): Boolean {
        if (!enabled || !hasPermission()) return false
        ensureChannels()
        val scenario = ThemeSoundManager.scenarioFor(kind)
        val channel = if (kind == HostAttention.Kind.PERMISSION) attentionChannel(scenario) else updatesChannel(scenario)
        val intent = Intent(context, MainActivity::class.java).apply {
            action = tag
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            target()
        }
        val tap = openAppPendingIntent(context, 0, intent)
        val activity = YuyuStrings.t("Activity on your computer")
        val visible = details && showLockScreenDetails
        val text = if (visible) body else activity
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle(if (visible) title.ifBlank { hostName } else hostName)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenVersion(channel, hostName, activity, tap))
            .build()
        if (extras != null) notification.extras.putAll(extras)
        return runCatching { NotificationManagerCompat.from(context).notify(tag, 0, notification) }.isSuccess
    }

    /** A tagged notification cannot replace or withdraw a session's untagged notification. */
    internal fun updateSubscription(hostId: String, alert: PushPresentation?): Boolean {
        val tag = "subscription-expiry:$hostId"
        val manager = NotificationManagerCompat.from(context)
        if (alert == null) return runCatching { manager.cancel(tag, 0) }.isSuccess
        if (!enabled || !hasPermission() || !manager.areNotificationsEnabled()) return false
        val channel = if (alert.immediate) CHANNEL_ATTENTION else CHANNEL_UPDATES
        // notify() can succeed even when Android discards the notification.
        val canPost = runCatching {
            ensureChannels()
            val settings = manager.getNotificationChannel(channel) ?: return false
            val group = settings.group
            settings.importance != NotificationManager.IMPORTANCE_NONE &&
                (group == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.P ||
                    manager.getNotificationChannelGroup(group)?.isBlocked != true)
        }.getOrDefault(false)
        if (!canPost) return false
        val intent = Intent(context, MainActivity::class.java).apply {
            // PendingIntent ignores extras when matching. Never update an old tap to a new login.
            action = alert.notice.tag
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            alert.notice.toUserInfo().forEach { (key, value) -> putExtra(key, value) }
        }
        val tap = openAppPendingIntent(context, 0, intent)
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
        val cached = if (latestHostId != null && latestSessionId != null) {
            PendingWidgetApprovalCache.get(latestHostId, latestSessionId)
        } else {
            null
        }
        val openIntent = if (waitingCount == 1 && latestHostId != null && latestSessionId != null) {
            requestIntent(context, latestHostId, latestSessionId, cached?.requestId)
        } else {
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(LiveUpdatesController.EXTRA_OPEN_OVERVIEW, true)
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
        pendingQuestion: PendingQuestionNotice? = null,
        preserveApplied: Boolean = false,
    ) {
        val entryKey = key(hostId, sessionId)
        val keptApplied = preserveApplied && shown[entryKey]?.let { it.kind == kind && it.applied } == true
        shown[entryKey] = Shown(
            kind = kind,
            applied = keptApplied,
            requestId = requestId,
            pendingQuestion = pendingQuestion,
        )
        if (requestId != null) {
            notification.extras.putString(EXTRA_HOST_ID, hostId)
            notification.extras.putString(EXTRA_SESSION_ID, sessionId)
            notification.extras.putString(EXTRA_REQUEST_ID, requestId)
        }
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
    ): PendingIntent = quickActionPendingIntent(
        context, action, hostId, sessionId, requestId, optionId, notifId, notifId * 31 + salt,
    )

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
            data = answerTarget(hostId, sessionId, requestId, choiceIndex.toString())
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
            data = answerTarget(hostId, sessionId, requestId)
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
        if (intent.action == YuyuNotificationManager.ACTION_DISMISS_ANSWER) {
            val token = intent.getStringExtra(YuyuNotificationManager.EXTRA_TYPED_ANSWER_TOKEN) ?: return
            (context.applicationContext as? YuyuApplication)?.appModel?.typedAnswers?.dismiss(token)
            return
        }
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

        val appContext = context.applicationContext
        val app = (appContext as? YuyuApplication)?.appModel
        val appLockOn = app?.lock?.lockApp?.value ?: AppLockController.isAppLockEnabled(appContext)
        val confirmApprovalsOn = app?.lock?.confirmApprovals?.value ?: AppLockController.isConfirmApprovalsEnabled(appContext)
        when (resolveNotificationActionDisposition(intent.action, appLockOn, confirmApprovalsOn)) {
            NotificationActionDisposition.OPEN_APP -> {
                context.startActivity(
                    InternalIntentAuth.sign(
                        context,
                        YuyuNotificationManager.requestIntent(context, hostId, sessionId, requestId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    ),
                )
                return
            }
            NotificationActionDisposition.NOTIFY_OPEN_IN_APP -> {
                val notifier = app?.notifications ?: YuyuNotificationManager(appContext)
                notifier.showAnswerNotSent(hostId, sessionId, blockedNotificationPrompt(intent.action), requestId)
                return
            }
            NotificationActionDisposition.SEND -> Unit
        }

        val dismiss = {
            (app?.notifications ?: YuyuNotificationManager(appContext)).cancelAnswered(hostId, sessionId, requestId)
        }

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
        if (shouldBlockExternalAllow(allow, AppLockController.requiresUnlockToAllowExternally(appContext))) {
            val notifier = (appContext as? YuyuApplication)?.appModel?.notifications
                ?: YuyuNotificationManager(appContext)
            notifier.showAnswerNotSent(hostId, sessionId, YuyuStrings.t("Open Kettu to allow this request."), requestId)
            return
        }
        // Android 12 and later unlock the phone before an allow is sent; earlier versions open the session.
        if (allow && Build.VERSION.SDK_INT < Build.VERSION_CODES.S &&
            context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true
        ) {
            context.startActivity(
                InternalIntentAuth.sign(
                    context,
                    YuyuNotificationManager.requestIntent(context, hostId, sessionId, requestId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                ),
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

/** Resolved visibility and text for answer-delivery notifications so lock-screen privacy always applies. */
internal data class AnswerNoticeDisplay(
    val title: String,
    val body: String,
    val publicTitle: String,
    val publicBody: String,
    val visibility: Int,
)

internal fun resolveAnswerNoticeDisplay(
    title: String,
    detailBody: String,
    showLockScreenDetails: Boolean,
    redactedBody: String = YuyuStrings.t("Activity on your computer"),
): AnswerNoticeDisplay = AnswerNoticeDisplay(
    title = title,
    body = if (showLockScreenDetails) detailBody else redactedBody,
    publicTitle = title,
    publicBody = redactedBody,
    visibility = NotificationCompat.VISIBILITY_PRIVATE,
)

/** Returns true when an external allow broadcast must be held back because app lock or approval verification is on. */
internal fun shouldBlockExternalAllow(
    allow: Boolean,
    requiresUnlockToAllowExternally: Boolean,
): Boolean = allow && requiresUnlockToAllowExternally

/** Alert and state-preservation flags applied when posting or silently updating a notification. */
internal data class NotificationAlertConfig(
    val silent: Boolean,
    val onlyAlertOnce: Boolean,
    val preserveApplied: Boolean,
)

internal fun resolveNotificationAlertConfig(silent: Boolean): NotificationAlertConfig =
    NotificationAlertConfig(
        silent = silent,
        onlyAlertOnce = silent,
        preserveApplied = silent,
    )

/** Sentinel matching Android's default unset `NotificationChannel.lockscreenVisibility`. */
internal const val CHANNEL_VISIBILITY_UNSET = -1000

/** Default Android notification sound URI string used when classifying channels on API 26-29. */
internal const val DEFAULT_SYSTEM_NOTIFICATION_SOUND_URI = "content://settings/system/notification_sound"

/** User-visible sound state read from an existing Android notification channel. */
internal data class ChannelSoundState(
    val soundMuted: Boolean,
    val userCustomSoundUri: String? = null,
)

/**
 * Classifies an Android notification channel's sound setting so user mutes and custom system
 * ringtones are never overwritten when rotating themed sound channels.
 */
internal fun classifyChannelSound(
    isThemedChannel: Boolean,
    soundUri: String?,
    hasUserSetSound: Boolean? = null,
    defaultSystemSoundUri: String? = DEFAULT_SYSTEM_NOTIFICATION_SOUND_URI,
): ChannelSoundState {
    val trimmed = soundUri?.trim().orEmpty()
    if (trimmed.isEmpty()) {
        return ChannelSoundState(soundMuted = true, userCustomSoundUri = null)
    }
    val userSelected = if (isThemedChannel) {
        hasUserSetSound == true || !isKettuThemedSoundUri(trimmed)
    } else {
        when (hasUserSetSound) {
            true -> true
            false -> false
            null -> !defaultSystemSoundUri.isNullOrBlank() && trimmed != defaultSystemSoundUri
        }
    }
    return ChannelSoundState(
        soundMuted = false,
        userCustomSoundUri = if (userSelected) trimmed else null,
    )
}

/** Returns true when [soundUri] points to a staged Kettu theme audio file. */
internal fun isKettuThemedSoundUri(soundUri: String): Boolean {
    val lastSegment = soundUri.substringBefore('?').substringBefore('#').substringAfterLast('/')
    return lastSegment.startsWith("kettu-theme-")
}

/**
 * Returns true when [channelId] belongs to [defaultChannelId] + [tag], matching both legacy
 * IDs (`base_tag`) and generation-suffixed IDs (`base_tag_gN`).
 */
internal fun matchesThemedChannelTag(
    channelId: String,
    defaultChannelId: String,
    tag: String,
): Boolean {
    val exact = "${defaultChannelId}_$tag"
    return channelId == exact || channelId.startsWith("${exact}_g")
}

internal fun themedChannelGeneration(channelId: String): Int =
    channelId.substringAfterLast("_g", missingDelimiterValue = "").toIntOrNull() ?: 0

/** Snapshot of user-editable Android notification channel settings used when rotating themed sound channels. */
internal data class ChannelSettingsSnapshot(
    val id: String,
    val importance: Int,
    val soundMuted: Boolean,
    val shouldVibrate: Boolean,
    val canShowBadge: Boolean,
    val userCustomSoundUri: String? = null,
    val lockscreenVisibility: Int = CHANNEL_VISIBILITY_UNSET,
    val shouldShowLights: Boolean = false,
    val lightColor: Int = 0,
    val vibrationPattern: LongArray? = null,
) {
    val isSilenced: Boolean
        get() = importance <= NotificationManager.IMPORTANCE_LOW || soundMuted

    val hasUserCustomSound: Boolean
        get() = !soundMuted && !userCustomSoundUri.isNullOrBlank()
}

/** Sound configuration to apply when creating a new themed notification channel. */
internal sealed interface ThemedChannelSound {
    /** Use the active theme's custom audio cue. */
    data object ThemeCue : ThemedChannelSound
    /** Keep the channel silent (sound disabled). */
    data object Muted : ThemedChannelSound
    /** Preserve a user-chosen ringtone/sound URI from an existing channel. */
    data class UserCustom(val soundUri: String) : ThemedChannelSound
}

/** Resolution plan for selecting or creating a themed notification sound channel without overriding user settings. */
internal sealed interface ThemedChannelPlan {
    data class UseExisting(
        val channelId: String,
        val deleteChannelIds: List<String> = emptyList(),
    ) : ThemedChannelPlan

    data class Create(
        val channelId: String,
        val importance: Int,
        val sound: ThemedChannelSound,
        val shouldVibrate: Boolean,
        val canShowBadge: Boolean,
        val lockscreenVisibility: Int = CHANNEL_VISIBILITY_UNSET,
        val shouldShowLights: Boolean = false,
        val lightColor: Int = 0,
        val vibrationPattern: LongArray? = null,
        val deleteChannelIds: List<String> = emptyList(),
    ) : ThemedChannelPlan {
        val useCustomSound: Boolean
            get() = sound == ThemedChannelSound.ThemeCue
    }
}

/**
 * Computes which notification channel to use when the active theme provides no custom sound for a
 * scenario. Cleans up stale themed channels unless an outdated themed channel holds a stricter
 * user mute/block or user-chosen ringtone that the base channel does not already enforce.
 */
internal fun resolveNoThemedSoundPlan(
    defaultChannelId: String,
    baseChannel: ChannelSettingsSnapshot?,
    outdatedThemedChannels: List<ChannelSettingsSnapshot>,
): ThemedChannelPlan.UseExisting {
    if (outdatedThemedChannels.isEmpty()) {
        return ThemedChannelPlan.UseExisting(channelId = defaultChannelId)
    }
    val outdatedIds = outdatedThemedChannels.map { it.id }

    if (baseChannel != null && baseChannel.importance == NotificationManager.IMPORTANCE_NONE) {
        return ThemedChannelPlan.UseExisting(
            channelId = defaultChannelId,
            deleteChannelIds = outdatedIds,
        )
    }

    val strictestMutedOrBlocked = outdatedThemedChannels
        .filter { it.importance == NotificationManager.IMPORTANCE_NONE || it.isSilenced }
        .minWithOrNull(compareBy<ChannelSettingsSnapshot> { it.importance }.thenBy { !it.soundMuted })

    if (strictestMutedOrBlocked != null) {
        val baseAlreadyAtLeastAsStrict = baseChannel != null &&
            baseChannel.isSilenced &&
            baseChannel.importance <= strictestMutedOrBlocked.importance
        if (!baseAlreadyAtLeastAsStrict) {
            return ThemedChannelPlan.UseExisting(
                channelId = strictestMutedOrBlocked.id,
                deleteChannelIds = outdatedIds.filter { it != strictestMutedOrBlocked.id },
            )
        }
    }

    val customSoundOutdated = outdatedThemedChannels.firstOrNull { it.hasUserCustomSound }
    if (customSoundOutdated != null &&
        (baseChannel == null || (!baseChannel.isSilenced && !baseChannel.hasUserCustomSound && customSoundOutdated.importance <= baseChannel.importance))
    ) {
        return ThemedChannelPlan.UseExisting(
            channelId = customSoundOutdated.id,
            deleteChannelIds = outdatedIds.filter { it != customSoundOutdated.id },
        )
    }

    return ThemedChannelPlan.UseExisting(
        channelId = defaultChannelId,
        deleteChannelIds = outdatedIds,
    )
}

/**
 * Computes which notification channel to post to for a themed sound cue while preserving any
 * mute, custom sound, importance, vibration, or badge changes the user made on the base channel
 * or on an outdated themed channel for the same scenario.
 */
internal fun resolveThemedChannelPlan(
    defaultChannelId: String,
    themedChannelId: String,
    defaultImportance: Int,
    defaultVibrate: Boolean,
    baseChannel: ChannelSettingsSnapshot?,
    existingThemedChannel: ChannelSettingsSnapshot?,
    outdatedThemedChannels: List<ChannelSettingsSnapshot>,
): ThemedChannelPlan {
    val outdatedIds = outdatedThemedChannels.map { it.id }

    if (existingThemedChannel != null) {
        if (baseChannel != null) {
            val baseBlockedWhileThemedActive =
                baseChannel.importance == NotificationManager.IMPORTANCE_NONE &&
                    existingThemedChannel.importance > NotificationManager.IMPORTANCE_NONE
            val baseSilencedWhileThemedAudible =
                baseChannel.isSilenced && !existingThemedChannel.isSilenced
            val baseLoweredBelowDefaultAndThemed =
                baseChannel.importance < defaultImportance &&
                    baseChannel.importance < existingThemedChannel.importance
            val baseCustomSoundWhileThemedUsesTheme =
                baseChannel.hasUserCustomSound &&
                    !existingThemedChannel.isSilenced &&
                    existingThemedChannel.importance > NotificationManager.IMPORTANCE_NONE &&
                    !existingThemedChannel.hasUserCustomSound &&
                    baseChannel.importance <= existingThemedChannel.importance
            if (baseBlockedWhileThemedActive ||
                baseSilencedWhileThemedAudible ||
                baseLoweredBelowDefaultAndThemed ||
                baseCustomSoundWhileThemedUsesTheme
            ) {
                return ThemedChannelPlan.UseExisting(
                    channelId = defaultChannelId,
                    deleteChannelIds = (outdatedIds + existingThemedChannel.id).distinct(),
                )
            }
            val baseDisabledVibrate =
                defaultVibrate && !baseChannel.shouldVibrate && existingThemedChannel.shouldVibrate
            val baseDisabledBadge =
                !baseChannel.canShowBadge && existingThemedChannel.canShowBadge
            if (!existingThemedChannel.isSilenced &&
                existingThemedChannel.importance > NotificationManager.IMPORTANCE_NONE &&
                (baseDisabledVibrate || baseDisabledBadge)
            ) {
                val rotatedSound = when {
                    existingThemedChannel.hasUserCustomSound ->
                        ThemedChannelSound.UserCustom(existingThemedChannel.userCustomSoundUri!!)
                    existingThemedChannel.importance < NotificationManager.IMPORTANCE_DEFAULT ->
                        ThemedChannelSound.Muted
                    else -> ThemedChannelSound.ThemeCue
                }
                return ThemedChannelPlan.Create(
                    channelId = themedChannelId,
                    importance = existingThemedChannel.importance,
                    sound = rotatedSound,
                    shouldVibrate = existingThemedChannel.shouldVibrate && baseChannel.shouldVibrate,
                    canShowBadge = existingThemedChannel.canShowBadge && baseChannel.canShowBadge,
                    lockscreenVisibility = existingThemedChannel.lockscreenVisibility,
                    shouldShowLights = existingThemedChannel.shouldShowLights,
                    lightColor = existingThemedChannel.lightColor,
                    vibrationPattern = existingThemedChannel.vibrationPattern,
                    deleteChannelIds = (outdatedIds + existingThemedChannel.id).distinct(),
                )
            }
        }
        return ThemedChannelPlan.UseExisting(
            channelId = existingThemedChannel.id,
            deleteChannelIds = outdatedIds,
        )
    }

    val sources = buildList {
        if (baseChannel != null) add(baseChannel)
        addAll(outdatedThemedChannels)
    }

    if (sources.isEmpty()) {
        return ThemedChannelPlan.Create(
            channelId = themedChannelId,
            importance = defaultImportance,
            sound = if (defaultImportance >= NotificationManager.IMPORTANCE_DEFAULT) {
                ThemedChannelSound.ThemeCue
            } else {
                ThemedChannelSound.Muted
            },
            shouldVibrate = defaultVibrate,
            canShowBadge = true,
            deleteChannelIds = outdatedIds,
        )
    }

    val inheritedImportance: Int
    val inheritedSoundMuted: Boolean
    val inheritedVibrate: Boolean
    val inheritedBadge: Boolean
    val preferredExtras: ChannelSettingsSnapshot

    if (sources.size == 1) {
        val only = sources.single()
        inheritedImportance = only.importance
        inheritedSoundMuted = only.soundMuted
        inheritedVibrate = only.shouldVibrate
        inheritedBadge = only.canShowBadge
        preferredExtras = only
    } else {
        val minImp = sources.minOf { it.importance }
        val maxImp = sources.maxOf { it.importance }
        inheritedImportance = when {
            minImp < defaultImportance -> minImp
            maxImp > defaultImportance -> maxImp
            else -> defaultImportance
        }
        inheritedSoundMuted = sources.any { it.soundMuted }
        inheritedVibrate = when {
            inheritedImportance <= NotificationManager.IMPORTANCE_LOW -> false
            defaultVibrate -> sources.all { it.shouldVibrate }
            else -> sources.any { it.shouldVibrate }
        }
        inheritedBadge = sources.all { it.canShowBadge }
        preferredExtras = outdatedThemedChannels.firstOrNull() ?: baseChannel ?: sources.first()
    }

    val preservedUserSoundUri = outdatedThemedChannels
        .firstOrNull { it.hasUserCustomSound }
        ?.userCustomSoundUri
        ?: baseChannel?.takeIf { it.hasUserCustomSound }?.userCustomSoundUri

    val inheritedSound = when {
        inheritedSoundMuted || inheritedImportance < NotificationManager.IMPORTANCE_DEFAULT ->
            ThemedChannelSound.Muted
        preservedUserSoundUri != null ->
            ThemedChannelSound.UserCustom(preservedUserSoundUri)
        else ->
            ThemedChannelSound.ThemeCue
    }

    // If the base channel itself is already silenced and no outdated themed channel is even
    // stricter, post straight to the base channel instead of spawning a redundant muted channel.
    if (baseChannel != null && baseChannel.isSilenced && baseChannel.importance <= inheritedImportance) {
        return ThemedChannelPlan.UseExisting(
            channelId = defaultChannelId,
            deleteChannelIds = outdatedIds,
        )
    }

    // If the user chose a custom system sound on the base channel and no outdated themed channel
    // imposes stricter settings or its own custom sound, keep posting directly to the base channel.
    if (baseChannel != null &&
        baseChannel.hasUserCustomSound &&
        !inheritedSoundMuted &&
        baseChannel.importance <= inheritedImportance &&
        outdatedThemedChannels.none { it.hasUserCustomSound } &&
        (!baseChannel.shouldVibrate || inheritedVibrate) &&
        (!baseChannel.canShowBadge || inheritedBadge)
    ) {
        return ThemedChannelPlan.UseExisting(
            channelId = defaultChannelId,
            deleteChannelIds = outdatedIds,
        )
    }

    return ThemedChannelPlan.Create(
        channelId = themedChannelId,
        importance = inheritedImportance,
        sound = inheritedSound,
        shouldVibrate = inheritedVibrate,
        canShowBadge = inheritedBadge,
        lockscreenVisibility = preferredExtras.lockscreenVisibility,
        shouldShowLights = preferredExtras.shouldShowLights,
        lightColor = preferredExtras.lightColor,
        vibrationPattern = preferredExtras.vibrationPattern,
        deleteChannelIds = outdatedIds,
    )
}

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
