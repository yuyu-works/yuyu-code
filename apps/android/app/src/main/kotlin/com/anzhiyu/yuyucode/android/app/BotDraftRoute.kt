package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.BotChat

internal enum class BotDraftRoute { MAIN, SIDE }

internal fun SessionModel.sendBotDraft(chat: BotChat?, steerNow: Boolean): BotDraftRoute {
    send(steerNow = steerNow)
    return BotDraftRoute.MAIN
}
