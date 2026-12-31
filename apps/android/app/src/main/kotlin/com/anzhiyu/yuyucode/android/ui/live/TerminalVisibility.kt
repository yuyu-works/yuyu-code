package com.anzhiyu.yuyucode.android.ui.live

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.system.AppLockController

/** The page owns its presence independently of the lifetime of its connection and its tabs. */
@Composable
internal fun terminalPageLocked(lock: AppLockController): Boolean {
    val owner = LocalLifecycleOwner.current
    val locked by lock.terminalLocked.collectAsState()
    DisposableEffect(owner, lock) {
        var visible = false
        fun update(shown: Boolean) {
            if (shown == visible) return
            visible = shown
            if (shown) lock.onEnterTerminal() else lock.onLeaveTerminal()
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> update(true)
                Lifecycle.Event.ON_STOP -> update(false)
                else -> Unit
            }
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            update(false)
        }
    }
    // Check before the first frame, even before the lifecycle observer is attached.
    return locked || lock.isTerminalLocked()
}
