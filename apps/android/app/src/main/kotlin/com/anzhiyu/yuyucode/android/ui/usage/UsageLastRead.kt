package com.anzhiyu.yuyucode.android.ui.usage

import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
internal fun rememberUsageReadClock(nowMs: Double): UsageReadClock {
    val language = LocalLanguageVersion.current
    val zone = ZoneId.systemDefault()
    val use24 = DateFormat.is24HourFormat(LocalContext.current)
    return remember(nowMs, zone, language, use24) { UsageReadClock(nowMs, zone, use24) }
}

internal class UsageReadClock(nowMs: Double, private val zone: ZoneId, use24: Boolean) {
    private val today = Instant.ofEpochMilli(nowMs.toLong()).atZone(zone).toLocalDate()
    private val zh = YuyuStrings.isChinese()
    private val locale = if (zh) Locale.SIMPLIFIED_CHINESE else Locale.US
    private val time = DateTimeFormatter.ofPattern(if (use24) "HH:mm" else if (zh) "ah:mm" else "h:mm a", locale)
    private val date = DateTimeFormatter.ofPattern(if (zh) "MM-dd " else "MMM d, ", locale)

    fun stamp(atMs: Double): String {
        val at = Instant.ofEpochMilli(atMs.toLong()).atZone(zone)
        return if (at.toLocalDate() == today) at.format(time) else at.format(date) + at.format(time)
    }

    fun lastRead(atMs: Double, offline: Boolean): String {
        val stamp = stamp(atMs)
        return if (offline) YuyuStrings.tf("Offline · Last read %@", stamp) else YuyuStrings.tf("Last read %@", stamp)
    }
}

internal fun PlanCardItem.lastRead(clock: UsageReadClock): String? = readAt?.let { at ->
    val source = hosts.firstOrNull { it.hostId == primaryHostId }
    clock.lastRead(at, offline = source?.isOnline == false)
}
