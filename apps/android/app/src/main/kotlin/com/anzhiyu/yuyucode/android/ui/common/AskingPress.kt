package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.kit.core.AskFollower
import com.anzhiyu.yuyucode.kit.core.AskingChannel
import kotlinx.coroutines.delay

/** One button, from its press until the computer answered what the press asked for. */
@Stable
class AskingPress : AskFollower {
    private var asks by mutableIntStateOf(0)

    /** An answer is on its way: another press does nothing. */
    val waits: Boolean get() = asks > 0

    /** It has been on its way for long enough to be worth a spinner. */
    var shows by mutableStateOf(false)
        private set

    /** Runs a button's action, whose requests this press then follows. */
    fun run(action: () -> Unit) {
        if (!waits) AskingChannel.follow(this, action)
    }

    override fun began() {
        asks++
    }

    override fun ended() {
        asks--
        if (!waits) shows = false
    }

    internal fun lasts() {
        shows = waits
    }
}

@Composable
fun rememberAskingPress(): AskingPress {
    val press = remember { AskingPress() }
    if (press.waits) {
        LaunchedEffect(press) {
            delay(300)
            press.lasts()
        }
    }
    return press
}

/** A button's icon, which gives way to a spinner while the answer to [press] is on its way. */
@Composable
fun AskingIcon(press: AskingPress, icon: YuyuIcon, size: Dp, tint: Color) {
    if (press.shows) {
        DotMatrix(size = size, color = tint, animated = true)
    } else {
        YuyuIconView(icon = icon, size = size, tint = tint)
    }
}
