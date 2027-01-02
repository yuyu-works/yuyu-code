package com.anzhiyu.yuyucode.android.app

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.math.BigDecimal
import java.math.RoundingMode

/** One listener for every window, including a conversation visible alongside Settings. */
internal object ReadingStore : SharedPreferences.OnSharedPreferenceChangeListener {
    private lateinit var prefs: SharedPreferences
    var current by mutableStateOf(ReadingPreferences())
        private set

    fun bind(storage: SharedPreferences) {
        if (::prefs.isInitialized) prefs.unregisterOnSharedPreferenceChangeListener(this)
        prefs = storage
        prefs.registerOnSharedPreferenceChangeListener(this)
        onSharedPreferenceChanged(storage, null)
    }

    override fun onSharedPreferenceChanged(storage: SharedPreferences, key: String?) {
        when (key) {
            null, ReadingPreferences.REPLY, ReadingPreferences.CODE, ReadingPreferences.TERMINAL,
            ReadingPreferences.TOKEN_UNIT -> current = ReadingPreferences.read { field ->
                try {
                    if (field == ReadingPreferences.TOKEN_UNIT) storage.getString(field, null)
                    else storage.getInt(field, -1)
                } catch (_: ClassCastException) {
                    null
                }
            }
        }
    }

    fun setSize(key: String, index: Int?) {
        val editor = prefs.edit()
        if (index == null) editor.remove(key) else editor.putInt(key, index)
        editor.apply()
    }

    fun setKmb(enabled: Boolean) {
        prefs.edit().putString(ReadingPreferences.TOKEN_UNIT, if (enabled) "kmb" else "locale").apply()
    }

    /** English following the language retains the precision of the calling view. */
    fun compactTokens(count: Long): String? {
        val units = when {
            current.kmb == null -> return null
            current.kmb == true -> latin
            YuyuStrings.isChinese() -> chinese
            else -> return null
        }
        val number = BigDecimal.valueOf(count)
        for ((places, suffix) in units) {
            val scaled = number.movePointLeft(places)
            if (scaled.abs() >= BigDecimal.ONE) {
                return scaled.setScale(1, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString() + suffix
            }
        }
        return count.toString()
    }

    private val latin = listOf(12 to "T", 9 to "B", 6 to "M", 3 to "K")
    private val chinese = listOf(8 to "亿", 4 to "万")
}
