package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.anzhiyu.yuyucode.android.BuildConfig

internal const val HOME_CARDS = false

/** Keep the launch choice across navigation, including the tablet sidebar. */
@Composable
internal fun homeCardsEnabled(): Boolean {
    if (HOME_CARDS || !(BuildConfig.DEBUG || BuildConfig.BENCH)) return HOME_CARDS
    val activity = LocalActivity.current
    return remember(activity) { activity?.intent?.getBooleanExtra("yuyu_home_cards", false) == true }
}
