package com.anzhiyu.yuyucode.android.app

import android.app.Application
import android.content.ComponentCallbacks2
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.anzhiyu.yuyucode.android.system.Traces
import com.anzhiyu.yuyucode.android.ui.bots.BotFigures
import com.anzhiyu.yuyucode.android.ui.common.AccountAvatarRegistry
import com.anzhiyu.yuyucode.android.ui.common.BotAvatarRegistry

/** Kettu Android 应用入口类，负责初始化全局 [AppModel] 并监听前后台切换。 */
class YuyuApplication : Application() {
    lateinit var appModel: AppModel
        private set

    override fun onCreate() {
        super.onCreate()
        appModel = Traces.section(Traces.START_APP) { AppModel(applicationContext) }
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    appModel.onEnterForeground()
                }

                override fun onStop(owner: LifecycleOwner) {
                    appModel.onEnterBackground()
                }
            },
        )
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            BotAvatarRegistry.trimMemory()
            AccountAvatarRegistry.trimMemory()
            BotFigures.trimMemory()
            if (::appModel.isInitialized) appModel.trimMemory()
        }
    }
}
