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
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.LocalAppLocked
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioFailure
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSound
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext

internal fun localizedSoundFailure(error: RemoteDesktopAudioFailure): String = when (error) {
    RemoteDesktopAudioFailure.UNSUPPORTED -> YuyuStrings.t("This computer can't share its sound")
    RemoteDesktopAudioFailure.DENIED -> YuyuStrings.t("Allow audio recording in that computer's system settings")
    RemoteDesktopAudioFailure.FAILED -> YuyuStrings.t("The sound stopped. Tap to try again")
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
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val locked = LocalAppLocked.current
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

    // Keep the route watch during interruptions. Unplugging while recording or on a call
    // must clear the saved choice before the phone can resume on its speaker.
    DisposableEffect(sound, lifecycle, locked) {
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        val power = context.getSystemService(PowerManager::class.java)
        val audio = context.getSystemService(AudioManager::class.java)
        var watching = false
        fun refresh() {
            sound.setLocked(!watching || locked || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) ||
                keyguard?.isKeyguardLocked == true || power?.isInteractive == false)
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP -> sound.setLocked(true)
                Lifecycle.Event.ON_RESUME -> refresh()
                else -> Unit
            }
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (!watching) return
                when (intent?.action) {
                    AudioManager.ACTION_AUDIO_BECOMING_NOISY -> sound.headphonesRemoved()
                    Intent.ACTION_SCREEN_OFF -> sound.setLocked(true)
                    Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> refresh()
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
        lifecycle.addObserver(observer)
        refresh()
        onDispose {
            watching = false
            sound.setLocked(true)
            lifecycle.removeObserver(observer)
            if (devicesRegistered) runCatching { audio?.unregisterAudioDeviceCallback(devices) }
            if (receiverRegistered) runCatching { context.unregisterReceiver(receiver) }
        }
    }
    return sound
}

private fun isHeadphones(type: Int): Boolean = type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
    type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_USB_HEADSET ||
    type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
    (Build.VERSION.SDK_INT >= 31 && type == AudioDeviceInfo.TYPE_BLE_HEADSET)
