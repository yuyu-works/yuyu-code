package com.anzhiyu.yuyucode.android.ui.routines.cards

import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.anzhiyu.yuyucode.android.BuildConfig

internal const val ROUTINE_CARDS = false

@Composable
internal fun routineCardsEnabled(): Boolean {
    if (!BuildConfig.DEBUG) return false
    val activity = LocalActivity.current
    return remember(activity) {
        ROUTINE_CARDS || activity?.intent?.getBooleanExtra("yuyu_routine_cards", false) == true
    }
}
