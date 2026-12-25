package com.anzhiyu.yuyucode.android.ui.welcome

import com.anzhiyu.yuyucode.android.app.YuyuStrings

/** Action button state shown on the onboarding sign-in step. */
internal data class WelcomeSignInActions(
    val primaryLabel: String,
    val canSignIn: Boolean,
    val showCancel: Boolean,
    val cancelLabel: String,
)

/**
 * Computes the sign-in and cancel controls for the onboarding sign-in step, matching the Settings
 * sign-in card so waiting for OAuth always offers Cancel and returns to the idle sign-in button.
 */
internal fun welcomeSignInActions(
    signingIn: Boolean,
    deviceLimitHit: Boolean = false,
): WelcomeSignInActions = WelcomeSignInActions(
    primaryLabel = when {
        signingIn -> YuyuStrings.t("Signing in…")
        deviceLimitHit -> YuyuStrings.t("Try again")
        else -> YuyuStrings.t("Continue with kettu.sh")
    },
    canSignIn = !signingIn,
    showCancel = signingIn,
    cancelLabel = YuyuStrings.t("Cancel"),
)

/** Cancels an active onboarding browser sign-in with the same sequence used in Settings. */
internal fun cancelWelcomeSignIn(
    cancelPendingOAuth: () -> Unit,
    cancelAccountSignIn: () -> Unit,
) {
    cancelPendingOAuth()
    cancelAccountSignIn()
}
