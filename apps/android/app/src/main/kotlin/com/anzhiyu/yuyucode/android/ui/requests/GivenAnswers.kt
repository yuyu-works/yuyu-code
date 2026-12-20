package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.runtime.compositionLocalOf
import com.anzhiyu.yuyucode.android.app.SessionAnswers

/** The answers given on this device in the session that the screen shows. */
internal val LocalGivenAnswers = compositionLocalOf { SessionAnswers() }

/**
 * Whether the request of the card around was answered on this device. The card waits for the
 * computer to say so, which takes a while on a slow line.
 */
internal val LocalAnswerSent = compositionLocalOf { false }
