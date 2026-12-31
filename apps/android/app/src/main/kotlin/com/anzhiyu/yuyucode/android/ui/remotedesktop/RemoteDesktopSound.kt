package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.PowerManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.android.system.AppLockCover
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioFailure
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSound
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield

internal fun localizedSoundFailure(error: RemoteDesktopAudioFailure): String = when (error) {
    RemoteDesktopAudioFailure.UNSUPPORTED -> YuyuStrings.t("This computer can't share its sound")
    RemoteDesktopAudioFailure.DENIED -> YuyuStrings.t("Allow audio recording in that computer's system settings")
    RemoteDesktopAudioFailure.FAILED -> YuyuStrings.t("The sound stopped. Tap to try again")
}

// Resume and screen broadcasts can arrive before Compose sees the new lock state.
internal class DesktopSoundLifecycle(
    private val lifecycle: Lifecycle,
    private val appLock: AppLockController,
    private val blocked: () -> Boolean,
    private val clipboard: RemoteDesktopClipboardAccess? = null,
    private val viewer: RemoteDesktopSessionController? = null,
    private val setLocked: (Boolean) -> Unit,
) : LifecycleEventObserver {
    private fun hiddenNow() = !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) ||
        appLock.cover != AppLockCover.CLEAR || blocked()

    private fun lockedNow() = !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) || hiddenNow()

    fun refresh() {
        val hidden = hiddenNow()
        update(hidden || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED), hidden)
    }

    fun lock() = update(locked = true, hidden = true)

    private fun update(locked: Boolean, hidden: Boolean) {
        setLocked(locked)
        clipboard?.updateLock(locked, ::lockedNow, temporary = !hidden)
        viewer?.visibilityChanged(locked, hidden, ::lockedNow)
    }

    override fun onStateChanged(source: LifecycleOwner, event: Lifecycle.Event) {
        when (event) {
            Lifecycle.Event.ON_STOP -> lock()
            Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_RESUME -> refresh()
            else -> Unit
        }
    }

    fun watch(scope: CoroutineScope): Job =
        combine(appLock.locked, appLock.obscured) { locked, obscured -> locked || obscured }
            .onEach { covered ->
                // Foreground clears the privacy cover just before checking the lock timeout.
                if (!covered) yield()
                refresh()
            }.launchIn(scope)
}

@Composable
internal fun rememberDesktopSound(
    hostId: String,
    prefs: RemoteDesktopPrefs,
    toast: (String) -> Unit,
    show: (Boolean?) -> Unit,
): RemoteDesktopSound {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current.applicationContext
    val sound = remember(hostId) {
        RemoteDesktopSound(
            scope, initiallyEnabled = prefs.sound(hostId), save = { prefs.setSound(hostId, it) },
            focus = DesktopAudioFocus(context),
            onFailure = { toast(localizedSoundFailure(it)) },
            onState = { visible, selected -> show(if (visible) selected else null) },
        )
    }
    LaunchedEffect(sound) {
        val name = withContext(Dispatchers.IO) { AndroidDesktopAudioOutput.decoderName() } ?: return@LaunchedEffect
        sound.decoderAvailable { AndroidDesktopAudioOutput.open(name, currentCoroutineContext().job) }
    }

    return sound
}

@Composable
internal fun WatchDesktopSound(
    sound: RemoteDesktopSound,
    appLock: AppLockController,
    viewer: RemoteDesktopSessionController,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current.applicationContext
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    // Keep the route watch during interruptions. Unplugging while recording or on a call
    // must clear the saved choice before the phone can resume on its speaker.
    DisposableEffect(sound, lifecycle, appLock, viewer) {
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        val power = context.getSystemService(PowerManager::class.java)
        val audio = context.getSystemService(AudioManager::class.java)
        var watching = false
        val observer = DesktopSoundLifecycle(
            lifecycle, appLock,
            blocked = { !watching || keyguard?.isKeyguardLocked == true || power?.isInteractive == false },
            clipboard = viewer.clipboardAccess,
            viewer = viewer,
            setLocked = sound::setLocked,
        )
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (!watching) return
                when (intent?.action) {
                    AudioManager.ACTION_AUDIO_BECOMING_NOISY -> sound.headphonesRemoved()
                    Intent.ACTION_SCREEN_OFF -> observer.lock()
                    Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> observer.refresh()
                }
            }
        }
        val devices = object : AudioDeviceCallback() {
            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
                if (watching && removedDevices.any { it.isSink && isHeadphones(it.type) }) sound.headphonesRemoved()
            }
        }
        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY).apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        val receiverRegistered = runCatching {
            ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        }.isSuccess
        val devicesRegistered = audio != null && runCatching {
            audio.registerAudioDeviceCallback(devices, null)
        }.isSuccess
        watching = receiverRegistered || devicesRegistered
        val lockWatch = observer.watch(scope)
        lifecycle.addObserver(observer)
        observer.refresh()
        onDispose {
            watching = false
            lockWatch.cancel()
            observer.lock()
            lifecycle.removeObserver(observer)
            if (devicesRegistered) runCatching { audio?.unregisterAudioDeviceCallback(devices) }
            if (receiverRegistered) runCatching { context.unregisterReceiver(receiver) }
        }
    }
}

private fun isHeadphones(type: Int): Boolean = type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
    type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_USB_HEADSET ||
    type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
    (Build.VERSION.SDK_INT >= 31 && type == AudioDeviceInfo.TYPE_BLE_HEADSET)
