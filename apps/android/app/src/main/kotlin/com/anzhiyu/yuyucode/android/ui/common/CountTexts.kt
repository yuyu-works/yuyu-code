package com.anzhiyu.yuyucode.android.ui.common

import com.anzhiyu.yuyucode.android.app.YuyuStrings

/** "1 turn", "2 turns". */
internal fun turnsText(count: Int): String =
    YuyuStrings.tf("%lld turns", count)

/** "1 file", "2 files". */
internal fun filesText(count: Int): String =
    YuyuStrings.tf("%lld files", count)
