package com.anzhiyu.yuyucode.android.voice

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import android.view.ViewTreeObserver
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YouSubPage
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LocalAppLocked
import com.anzhiyu.yuyucode.android.ui.composer.VoiceDraft
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVoicePlayback
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun label(en: String, zh: String) = if (YuyuStrings.isChinese()) zh else en

private fun issueText(issue: VoiceIssue?) = when (issue) {
    VoiceIssue.CLOUD_BLOCKED -> YuyuStrings.t("Your company’s settings don’t allow cloud speech recognition.")
    VoiceIssue.PERMISSION -> label(
        "Allow microphone access in Android settings to dictate.", "请在系统设置中允许访问麦克风，才能使用语音输入。",
    )
    VoiceIssue.UNAVAILABLE -> label(
        "No speech service is available for this device or language. Try Volcengine or keyboard dictation.",
        "当前设备或语言没有可用的系统识别服务。请改用火山引擎或输入法的语音输入。",
    )
    VoiceIssue.CREDENTIALS -> label(
        "Check your Volcengine credentials and Resource ID in Voice input settings.",
        "请在语音输入设置中检查火山引擎凭据和资源 ID。",
    )
    VoiceIssue.QUOTA -> label(
        "Check the balance, quota and concurrency limit on your Volcengine account.",
        "请检查火山引擎账号的余额、额度和并发上限。",
    )
    VoiceIssue.NO_SPEECH -> label("No speech detected. Try again.", "没有听到语音，请重试。")
    VoiceIssue.AUDIO -> label("Can’t record audio. Check the microphone and try again.", "无法录音，请检查麦克风后重试。")
    VoiceIssue.NETWORK -> label("Check your network connection and try again.", "请检查网络后重试。")
    else -> label("The speech service is busy. Try again later.", "语音服务繁忙，请稍后重试。")
}

internal class VoiceInput(
    private val app: AppModel?,
    private val sample: Boolean,
    private val scope: CoroutineScope,
    val controller: VoiceInputController,
    private val onStart: () -> Unit,
) {
    var requestPermission by mutableStateOf(false)
    var waitingForGrant = false
    private var systemAfterGrant = false
    var storageError by mutableStateOf(false)
    private var loading by mutableStateOf<Job?>(null)

    val active: Boolean
        get() = loading != null || controller.phase in listOf(
            VoicePhase.PREPARING, VoicePhase.RECORDING, VoicePhase.FINALIZING,
        )

    fun start(systemOnce: Boolean = false) {
        if (active) return
        cancel()
        onStart()
        val language = app?.state?.value?.language ?: YuyuStrings.currentLocale
        if (systemOnce || sample || app == null || !app.voiceInputUsesVolcengine()) {
            controller.start(language, false)
            return
        }
        val owner = app.account.voiceSessions.value
        if (!owner.allowsCloudVoice) {
            controller.start(language, true)
            return
        }
        val secrets = app.voiceSecrets
        loading = scope.launch {
            val credentials = try {
                withContext(Dispatchers.IO) { secrets.load() }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                loading = null
                storageError = true
                return@launch
            }
            loading = null
            if (app.account.voiceSessions.value !== owner) return@launch
            controller.start(language, true, credentials, app.voicePolish())
        }
    }

    /** Starts listening, after asking for the microphone where that is still needed. */
    fun startOrAsk(context: Context, systemOnce: Boolean = false) {
        if ((!systemOnce && !sample && app?.voiceInputUsesVolcengine() == true && !app.account.voiceSessions.value.allowsCloudVoice) ||
            context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        ) {
            start(systemOnce)
        } else {
            // The first permission request can follow an offer to use on-device recognition.
            systemAfterGrant = systemOnce
            requestPermission = true
        }
    }

    fun permissionGranted() = start(systemAfterGrant)

    fun interrupt() {
        loading?.cancel()
        loading = null
        controller.interrupt()
    }

    fun cancel() {
        loading?.cancel()
        loading = null
        requestPermission = false
        waitingForGrant = false
        systemAfterGrant = false
        storageError = false
        controller.cancel()
    }
}

// A tablet sheet and the desktop behind it have separate compositions but share this activity.
internal val LocalDesktopPlayback = staticCompositionLocalOf<RemoteDesktopVoicePlayback?> { null }

/** [draftHostOnline] is null for remote control, which has only a temporary preview. */
@Composable
internal fun rememberVoiceInput(
    app: AppModel?,
    isSample: Boolean,
    draft: VoiceDraft? = null,
    draftHostOnline: Boolean? = null,
    draftHost: HostModel? = draft?.host,
    onResult: (String, Boolean) -> Unit,
): VoiceInput {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val current by rememberUpdatedState(onResult)
    val desktop = LocalDesktopPlayback.current
    val playback = remember(desktop) {
        desktop?.let { VoicePlaybackGate(it::setSpeaking, it::awaitQuiet) }
    }
    val account = app?.account
    val session = key(account) { account?.voiceSessions?.collectAsState()?.value }
    val voice = remember(app, isSample, session, draftHost, draft?.save, playback) {
        var startedOn: Any? = null
        // Keep the original server and writer. The updated editor can already belong to somebody else.
        val hosts = app?.knownHostStore
        val server = app?.state?.value?.activeInstance?.key
        val owner = account?.status?.value?.accountOrNull?.profile?.id?.takeIf {
            draft != null && app?.hostById(draft.host.id) === draft.host && draft.host.currentKnownHost.accountId == it
        }
        val controller = VoiceInputController(context, scope, session, playback) { text, send ->
            if (session?.isCurrent != false && app?.account?.voiceSessions?.value === session) {
                // Only a recording started offline can explicitly queue across an outage.
                val canSend = startedOn == null || startedOn === draftHost?.voiceConnection
                current(text, send && canSend)
            } else {
                val binding = if (owner != null && draft != null && hosts != null &&
                    !hosts.readout.value.bindingPending && app?.serverBeingRemoved?.value != server
                ) hosts.find(draft.host.id) else null
                // The screen's own scope can end before the draft writer answers.
                if (app != null) app.launchPersistentAction {
                    if (draft?.keep(owner, binding, text) != true) {
                        app.showToast(YuyuStrings.t("Voice input was interrupted, and the recognized text wasn’t kept."))
                    }
                }
            }
        }
        VoiceInput(app, isSample, scope, controller) { startedOn = draftHost?.voiceConnection }
    }
    val controller = voice.controller
    // Disposal runs inside the outgoing composer's key. Deliver the partial synchronously while
    // its draft is still bound, even if the screen's coroutine scope has already been cancelled.
    fun leave() {
        if (session?.isCurrent == false || (draftHostOnline != null && voice.active)) voice.interrupt() else voice.cancel()
    }
    LaunchedEffect(voice, draftHostOnline) {
        if (draftHostOnline == false && voice.active) voice.interrupt()
    }
    fun beginIfGranted() {
        if (voice.waitingForGrant && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
            context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        ) {
            voice.permissionGranted()
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (voice.waitingForGrant) {
            if (granted) beginIfGranted() else {
                voice.waitingForGrant = false
                controller.permissionDenied()
            }
        }
    }
    val view = LocalView.current
    DisposableEffect(lifecycle, voice, view) {
        // A tablet sheet can cover the composer without pausing its Activity.
        val focusListener = ViewTreeObserver.OnWindowFocusChangeListener { focused ->
            if (!focused && voice.active) voice.interrupt()
        }
        view.viewTreeObserver.addOnWindowFocusChangeListener(focusListener)
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> beginIfGranted()
                Lifecycle.Event.ON_PAUSE -> voice.interrupt()
                Lifecycle.Event.ON_STOP -> leave()
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            view.viewTreeObserver.removeOnWindowFocusChangeListener(focusListener)
            lifecycle.removeObserver(observer)
            leave()
        }
    }
    if (LocalAppLocked.current) LaunchedEffect(voice) { leave() }
    val consent = controller.phase == VoicePhase.CONSENT
    val fallback = controller.canFallback || voice.storageError
    val denied = controller.issue == VoiceIssue.PERMISSION
    val settings = app != null && !isSample && !app.isDemoMode && controller.issue == VoiceIssue.UNAVAILABLE
    if (voice.requestPermission || consent || controller.phase == VoicePhase.ERROR || voice.storageError) {
        AlertDialog(
            onDismissRequest = voice::cancel,
            title = { Text(label("Voice input", "语音输入")) },
            text = {
                Text(when {
                    voice.requestPermission -> label(
                        "Microphone access lets you dictate messages and preview text for Remote Desktop.",
                        "允许使用麦克风后，可以语音输入消息，也可以在远程桌面预览识别出的文字。",
                    )
                    consent -> label(
                        "On-device recognition is unavailable. Your system speech service may send audio online. Continue this time?",
                        "本机识别不可用，系统语音服务可能会将音频发送到云端。这次允许吗？",
                    )
                    voice.storageError -> label(
                        "Couldn’t read encrypted credentials. Unlock this device and try again.",
                        "无法读取加密凭据，请解锁设备后重试。",
                    )
                    else -> issueText(controller.issue)
                })
            },
            confirmButton = {
                TextButton(onClick = {
                    when {
                        voice.requestPermission -> {
                            voice.requestPermission = false
                            voice.waitingForGrant = true
                            permission.launch(Manifest.permission.RECORD_AUDIO)
                        }
                        consent -> controller.confirmSystemConsent()
                        denied -> {
                            voice.cancel()
                            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:${context.packageName}".toUri())
                            runCatching { context.startActivity(intent) }
                        }
                        fallback -> voice.startOrAsk(context, systemOnce = true)
                        settings -> {
                            voice.cancel()
                            app?.navigateTo(AppRoute.YouPage(YouSubPage.VoiceInput))
                        }
                        else -> voice.cancel()
                    }
                }) {
                    Text(when {
                        voice.requestPermission || consent -> label("Continue", "继续")
                        denied || settings -> label("Open settings", "打开设置")
                        fallback -> label("Use system recognition this time", "这次用系统识别")
                        else -> label("OK", "好")
                    })
                }
            },
            dismissButton = {
                if (voice.requestPermission || consent || fallback || denied || settings) {
                    TextButton(onClick = voice::cancel) { Text(YuyuStrings.t("Cancel")) }
                }
            },
        )
    }
    return voice
}

@Composable
internal fun VoiceMicButton(
    voice: VoiceInput,
    enabled: Boolean = true,
    tint: Color = Palette.colors.ink2,
    modifier: Modifier = Modifier,
) {
    val focus = LocalFocusManager.current
    val context = LocalContext.current
    IconButton(
        onClick = {
            focus.clearFocus()
            voice.startOrAsk(context)
        },
        modifier = modifier.size(40.dp),
        enabled = enabled && !voice.active,
    ) {
        YuyuIconView(YuyuIcon.Mic, tint = if (enabled) tint else tint.copy(alpha = 0.4f),
            contentDescription = label("Voice input", "语音输入"))
    }
}

@Composable
internal fun VoiceRecordingBar(voice: VoiceInput, canSend: Boolean = true, remote: Boolean = false) {
    val controller = voice.controller
    RecordingContent(
        controller.phase, controller.transcript, controller.elapsedSeconds, controller.levels, controller.backend,
        if (remote) null else canSend, voice::cancel, controller::finish,
    )
}

@Composable
internal fun RecordingContent(
    phase: VoicePhase, text: String, seconds: Int, levels: List<Float>, backend: VoiceBackend,
    allowSend: Boolean?, cancel: () -> Unit, finish: (Boolean) -> Unit,
) {
    val colors = Palette.colors
    val recording = phase == VoicePhase.RECORDING
    // Remote Desktop, which only previews the text, has the room for full touch targets.
    val button = Modifier.size(if (allowSend == null) 48.dp else 42.dp)
    val scroll = rememberScrollState()
    LaunchedEffect(text, scroll.maxValue) { scroll.scrollTo(scroll.maxValue) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (recording) {
                Box(Modifier.size(7.dp).background(colors.dangerStrong, CircleShape))
            } else {
                DotMatrix(size = 12.dp, color = colors.ink3)
            }
            Text(when {
                phase == VoicePhase.FINALIZING -> label("Finishing recognition…", "正在完成识别…")
                !recording -> label("Preparing microphone…", "正在准备麦克风…")
                backend == VoiceBackend.VOLCENGINE -> label("Volcengine", "火山引擎")
                backend == VoiceBackend.DEVICE -> label("On-device recognition", "本机识别")
                else -> label("System recognition", "系统识别")
            }, color = colors.ink2, style = YuyuType.facts)
        }
        Box(Modifier.fillMaxWidth().height(70.dp).verticalScroll(scroll)) {
            Text(text.ifEmpty { label("Listening…", "正在聆听…") }, color = if (text.isEmpty()) colors.ink3 else colors.ink,
                style = YuyuType.body, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            IconButton(onClick = cancel, modifier = button) {
                YuyuIconView(YuyuIcon.Close, tint = colors.ink2, contentDescription = label("Cancel voice input", "取消语音输入"))
            }
            Row(Modifier.weight(1f).background(colors.subtle, CircleShape).padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val color = if (seconds >= 50) colors.dangerStrong else colors.control
                Canvas(Modifier.weight(1f).height(24.dp)) {
                    val step = size.width / levels.size
                    levels.forEachIndexed { index, level ->
                        val x = (index + 0.5f) * step
                        val half = size.height * level * 0.44f
                        drawLine(color, Offset(x, center.y - half), Offset(x, center.y + half), step * 0.52f, StrokeCap.Round)
                    }
                }
                Text(
                    String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60),
                    style = YuyuType.code, color = colors.ink2,
                    modifier = Modifier.semantics {
                        contentDescription = label(CountForms.english("Elapsed %d {second|seconds}", seconds), "已录制 $seconds 秒")
                    },
                )
            }
            IconButton(onClick = { finish(false) }, enabled = recording, modifier = button) {
                YuyuIconView(YuyuIcon.Check, tint = if (recording) colors.ink else colors.ink3,
                    contentDescription = if (allowSend == null) label("Stop and preview text", "停止并预览文字") else label("Finish and edit", "完成并编辑"))
            }
            if (allowSend != null) {
                val enabled = recording && allowSend && text.isNotBlank()
                IconButton(onClick = { finish(true) }, enabled = enabled, modifier = button) {
                    Box(Modifier.size(34.dp).background(if (enabled) colors.primaryBg else colors.subtle, CircleShape),
                        contentAlignment = Alignment.Center) {
                        YuyuIconView(YuyuIcon.Send, tint = if (enabled) colors.primaryInk else colors.ink3,
                            contentDescription = label("Finish and send", "完成并发送"))
                    }
                }
            }
        }
    }
}


@Composable
internal fun VoicePreview(text: String, onCancel: () -> Unit, onSend: (String) -> Unit) {
    val colors = Palette.colors
    var draft by remember(text) { mutableStateOf(text) }
    Column(Modifier.fillMaxWidth().background(colors.card, RoundedCornerShape(16.dp)).padding(10.dp)) {
        TextField(
            value = draft, onValueChange = { draft = it }, maxLines = 4,
            label = { Text(label("Preview before sending to computer", "发送到电脑前预览"), style = YuyuType.facts) },
            modifier = Modifier.fillMaxWidth(),
        )
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(onClick = onCancel) { Text(YuyuStrings.t("Cancel"), style = YuyuType.buttonSmall) }
            TextButton(enabled = draft.isNotBlank(), onClick = { onSend(draft.trim()) }) {
                Text(label("Send to computer", "发送到电脑"), style = YuyuType.buttonSmall)
            }
        }
    }
}
