package com.anzhiyu.yuyucode.android.system

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuBrandIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle

/**
 * Centered 64 dp Kettu brand icon badge displayed over the multitasking privacy blur in Android
 * Recents when App Lock is enabled (matching `g13-system/recents.html` and iOS PR #222 `RecentsIconBadge`).
 *
 * Designed to overlay any Activity wrapped in [AppLockGate] (`MainActivity` and `ShareActivity`).
 */
@Composable
fun RecentsPrivacyBlurOverlay(
    lock: AppLockController,
    modifier: Modifier = Modifier,
) {
    val locked by lock.locked.collectAsState()
    val obscured by lock.obscured.collectAsState()

    YuyuProtectedSurface {
        val colors = Palette.colors
        AnimatedVisibility(
            visible = obscured && !locked,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = modifier.fillMaxSize(),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(colors.app.copy(alpha = 0.56f)),
                contentAlignment = Alignment.Center,
            ) {
                YuyuBrandIcon(
                    size = 64.dp,
                    elevated = true,
                )
            }
        }
    }
}

/**
 * Hi-fi Android App Lock cover matching built-in Kettu trust styling (protected from themes).
 */
@Composable
fun YuyuLockCoverScreen(
    onUnlock: () -> Unit,
    modifier: Modifier = Modifier,
    failure: AppLockFailure? = null,
    onOpenSecuritySettings: (() -> Unit)? = null,
) {
    YuyuProtectedSurface {
        val colors = Palette.colors
        Column(
            modifier = modifier
                .fillMaxSize()
                .pointerInput(Unit) {
                    awaitPointerEventScope {
                        while (true) awaitPointerEvent().changes.forEach { it.consume() }
                    }
                }
                .background(colors.app.copy(alpha = 0.96f))
                .padding(32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Spacer(Modifier.weight(1f))
            YuyuBrandIcon(size = 64.dp, elevated = true)
            Spacer(Modifier.height(16.dp))
            Text(
                text = YuyuStrings.t("Kettu is locked"),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
            if (failure != null) {
                Spacer(Modifier.height(12.dp))
                Text(
                    text = failure.message,
                    style = YuyuType.facts,
                    color = colors.dangerStrong,
                    textAlign = TextAlign.Center,
                )
                if (failure.needsDeviceSetup && onOpenSecuritySettings != null) {
                    Spacer(Modifier.height(14.dp))
                    YuyuButton(
                        text = YuyuStrings.t("Open security settings"),
                        icon = YuyuIcon.External,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = onOpenSecuritySettings,
                    )
                }
            }
            Spacer(Modifier.weight(1f))
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable(onClick = onUnlock)
                    .padding(16.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .clip(CircleShape)
                        .background(colors.primaryBg),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Lock, size = 28.dp, tint = colors.primaryInk)
                }
                Spacer(Modifier.height(10.dp))
                Text(
                    text = YuyuStrings.t("Tap to unlock"),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}
