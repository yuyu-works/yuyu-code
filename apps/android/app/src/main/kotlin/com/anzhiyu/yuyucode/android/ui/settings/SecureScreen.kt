package com.anzhiyu.yuyucode.android.ui.settings

import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import java.util.WeakHashMap

internal const val SECURITY_PREFS_NAME = "kettu_security_ui_prefs"
internal const val KEY_FLAG_SECURE = "flagSecureRecents"

/** Window surface controlled by screenshot and recent-apps preview protection. */
internal interface SecureScreenWindow {
    fun addSecureFlag()
    fun clearSecureFlag()
    fun setRecentsScreenshotEnabled(enabled: Boolean)
}

/** Reads whether screenshot and recent-apps preview protection is enabled. */
internal fun readSecureScreenEnabled(context: Context): Boolean =
    context.getSharedPreferences(SECURITY_PREFS_NAME, Context.MODE_PRIVATE)
        .getBoolean(KEY_FLAG_SECURE, false)

/** Persists screenshot protection and applies it to [activity] immediately. */
internal fun saveSecureScreen(activity: Activity, enabled: Boolean) {
    activity.getSharedPreferences(SECURITY_PREFS_NAME, Context.MODE_PRIVATE).edit {
        putBoolean(KEY_FLAG_SECURE, enabled)
    }
    applySecureScreen(activity, enabled)
}

/** Activities with pages in front that stay out of recent-apps previews whatever the setting says. */
private val privatePages = WeakHashMap<Activity, Int>()

/**
 * Keeps [activity] out of recent-apps previews until the returned function runs. Screenshots the
 * user takes still work. Android before 13 has no way to do just that, so nothing changes there.
 */
internal fun hideFromRecents(activity: ComponentActivity): () -> Unit {
    fun apply() = activity.asSecureScreenWindow().setRecentsScreenshotEnabled(!readSecureScreenEnabled(activity))
    privatePages[activity] = (privatePages[activity] ?: 0) + 1
    apply()
    return {
        privatePages[activity] = (privatePages[activity] ?: 0) - 1
        // Leaving the front closes the page before the system takes the preview, with the page still
        // drawn. Previews stay off until the activity's next resume applies the setting again.
        if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) apply()
    }
}

/** Keeps [window] out of screenshots and recent-apps previews, or allows them again. */
internal fun applySecureScreen(window: SecureScreenWindow, enabled: Boolean) {
    if (enabled) {
        window.addSecureFlag()
    } else {
        window.clearSecureFlag()
    }
    window.setRecentsScreenshotEnabled(!enabled)
}

/** Keeps the activity window out of screenshots and recent-apps previews, or allows them again. */
internal fun applySecureScreen(activity: Activity, enabled: Boolean) {
    applySecureScreen(activity.asSecureScreenWindow(), enabled)
}

private fun Activity.asSecureScreenWindow(): SecureScreenWindow = object : SecureScreenWindow {
    override fun addSecureFlag() {
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun clearSecureFlag() {
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun setRecentsScreenshotEnabled(enabled: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            this@asSecureScreenWindow.setRecentsScreenshotEnabled(
                enabled && (privatePages[this@asSecureScreenWindow] ?: 0) == 0,
            )
        }
    }
}

/**
 * Keeps an activity window synchronized with the stored screenshot protection preference across
 * activity creation, resumes, and live preference updates.
 */
internal class SecureScreenObserver(
    private val readEnabled: () -> Boolean,
    private val registerListener: ((String?) -> Unit) -> () -> Unit,
    private val apply: (Boolean) -> Unit,
) {
    private var unregister: (() -> Unit)? = null

    /** Applies the current stored setting immediately. */
    fun sync() {
        apply(readEnabled())
    }

    /** Applies the current setting and observes future preference changes until [stop]. */
    fun start() {
        sync()
        if (unregister != null) return
        unregister = registerListener { key ->
            if (key == null || key == KEY_FLAG_SECURE) {
                apply(readEnabled())
            }
        }
    }

    /** Stops observing preference changes. */
    fun stop() {
        unregister?.invoke()
        unregister = null
    }
}

/** Creates a [SecureScreenObserver] bound to [activity] and its security preferences. */
internal fun createSecureScreenObserver(activity: Activity): SecureScreenObserver =
    SecureScreenObserver(
        readEnabled = { readSecureScreenEnabled(activity) },
        registerListener = { onChanged ->
            val prefs = activity.getSharedPreferences(SECURITY_PREFS_NAME, Context.MODE_PRIVATE)
            // Keep a strong reference in the unregister closure so SharedPreferences' weak map retains it.
            val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
                onChanged(key)
            }
            prefs.registerOnSharedPreferenceChangeListener(listener)
            val unregister: () -> Unit = {
                prefs.unregisterOnSharedPreferenceChangeListener(listener)
            }
            unregister
        },
        apply = { enabled -> applySecureScreen(activity, enabled) },
    )
