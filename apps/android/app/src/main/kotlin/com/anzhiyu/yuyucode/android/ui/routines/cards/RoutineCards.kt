package com.anzhiyu.yuyucode.android.ui.routines.cards

import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.anzhiyu.yuyucode.android.BuildConfig

internal const val ROUTINE_CARDS = true
internal const val ROUTINE_CARDS_EXTRA = "yuyu_routine_cards"

internal fun resolveRoutineCardsEnabled(
    isDebug: Boolean,
    debugOverride: Boolean? = null,
): Boolean = if (isDebug && debugOverride != null) debugOverride else ROUTINE_CARDS

@Composable
internal fun routineCardsEnabled(): Boolean {
    val activity = LocalActivity.current
    val intent = activity?.intent
    return remember(intent) {
        val override = if (BuildConfig.DEBUG && intent != null && intent.hasExtra(ROUTINE_CARDS_EXTRA)) {
            intent.getBooleanExtra(ROUTINE_CARDS_EXTRA, ROUTINE_CARDS)
        } else {
            null
        }
        resolveRoutineCardsEnabled(isDebug = BuildConfig.DEBUG, debugOverride = override)
    }
}
