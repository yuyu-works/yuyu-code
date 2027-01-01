package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.usage.formatCompactNumber
import com.anzhiyu.yuyucode.android.ui.usage.formatUsageCost
import com.anzhiyu.yuyucode.kit.model.BotHostTarget
import com.anzhiyu.yuyucode.kit.model.BotSpend
import com.anzhiyu.yuyucode.kit.model.SessionSpend
import com.anzhiyu.yuyucode.kit.model.UsageCalendar
import com.anzhiyu.yuyucode.kit.model.UsageRange
import com.anzhiyu.yuyucode.kit.model.currencyRank
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal const val BOT_SPEND_POLL_INTERVAL_MS: Long = 60_000L

/** Half-open local `[from, to)` epoch millisecond bounds for "Today", matching the Usage page. */
internal fun botSpendTodayRange(
    nowMs: Long = System.currentTimeMillis(),
    zoneId: ZoneId = ZoneId.systemDefault(),
): Pair<Long, Long> {
    val cal = UsageCalendar(zoneId = zoneId)
    val today = cal.day(nowMs.toDouble())
    val range = cal.range(UsageRange.Days(1), today, null)
    return range.from.toLong() to range.to.toLong()
}

/**
 * Formats one spend bucket using the Usage page's existing formatters.
 * Currencies are never added together; unpriced usage renders tokens rather than zero currency.
 */
internal fun formatSessionSpendAmount(spend: SessionSpend): String? {
    val costParts = spend.normalizedCosts()
        .entries
        .sortedWith(compareBy<Map.Entry<String, Double>> { currencyRank(it.key) }.thenBy { it.key })
        .map { (code, amount) -> formatUsageCost(amount, code) }
    val unpriced = spend.safeUnpricedTokens
    val tokens = spend.safeTokens
    return when {
        costParts.isNotEmpty() -> {
            val parts = if (unpriced > 0L) {
                costParts + YuyuStrings.tf("%@ tokens", formatCompactNumber(unpriced.toDouble()))
            } else {
                costParts
            }
            parts.joinToString(" + ")
        }
        unpriced > 0L -> YuyuStrings.tf("%@ tokens", formatCompactNumber(unpriced.toDouble()))
        tokens > 0L -> YuyuStrings.tf("%@ tokens", formatCompactNumber(tokens.toDouble()))
        else -> null
    }
}

/** Formatted daily Bot spend for the header: amount segments on the first line and an optional missing-computer note below. */
@Immutable
data class BotSpendDisplay(
    val amountSegments: List<String> = emptyList(),
    val missingNote: String? = null,
) {
    val isEmpty: Boolean get() = amountSegments.isEmpty() && missingNote.isNullOrBlank()

    companion object {
        val EMPTY: BotSpendDisplay = BotSpendDisplay()
    }
}

/** Formats the neutral missing-computer note shown beneath daily Bot spend. */
internal fun formatBotSpendMissingNote(missingHosts: List<String>): String? {
    if (missingHosts.isEmpty()) return null
    val first = missingHosts.first()
    return if (missingHosts.size == 1) {
        YuyuStrings.tf("Spend on %@ isn’t included", first)
    } else {
        YuyuStrings.tf(
            "Spend on %lld computers, including %@, isn’t included",
            missingHosts.size.toLong(),
            first,
        )
    }
}

/**
 * Formats a [BotSpend] snapshot into amount segments and a separate missing-computer note.
 * When nothing was used locally and computers are missing, only the missing note is populated.
 */
internal fun formatBotSpendDisplay(
    spend: BotSpend,
    resolveHostName: (String) -> String = { it },
): BotSpendDisplay {
    val totalText = formatSessionSpendAmount(spend.total)
    val chatText = formatSessionSpendAmount(spend.chat)
    val workText = formatSessionSpendAmount(spend.work)
    val missing = spend.cleanMissingHosts
        .map { raw -> resolveHostName(raw).trim().ifEmpty { raw } }
        .distinct()
    val amountSegments = if (totalText != null) {
        buildList {
            add(YuyuStrings.tf("Today %@", totalText))
            if (chatText != null) add(YuyuStrings.tf("Chat %@ (spend)", chatText))
            if (workText != null) add(YuyuStrings.tf("Dispatched work %@ (spend)", workText))
        }
    } else {
        emptyList()
    }
    return BotSpendDisplay(
        amountSegments = amountSegments,
        missingNote = formatBotSpendMissingNote(missing),
    )
}

/** Resolves a missing host entry (name or host ID) to a readable computer name. */
internal fun resolveMissingSpendHostName(
    raw: String,
    knownHostNamesById: Map<String, String>,
    botTargets: List<BotHostTarget>,
): String {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return ""
    knownHostNamesById[trimmed]?.takeIf { it.isNotBlank() }?.let { return it }
    botTargets.firstOrNull { it.hostId == trimmed && it.name.isNotBlank() }?.let { return it.name }
    return trimmed
}

/** Joins segments with `" · "` into lines fitting [maxWidthPx] without mid-segment breaks or ellipsis. */
internal fun wrapSpendSegmentsToLines(
    segments: List<String>,
    maxWidthPx: Int,
    measureWidthPx: (String) -> Int,
): List<String> {
    if (segments.isEmpty()) return emptyList()
    if (maxWidthPx <= 0) return listOf(segments.joinToString(" · "))
    val lines = mutableListOf<String>()
    var current = ""
    for (segment in segments) {
        val candidate = if (current.isEmpty()) segment else "$current · $segment"
        if (current.isNotEmpty() && measureWidthPx(candidate) > maxWidthPx) {
            lines += current
            current = segment
        } else {
            current = candidate
        }
    }
    if (current.isNotEmpty()) lines += current
    return lines
}

internal data class BotSpendDisplayState(
    val hostId: String = "",
    val botId: String = "",
    val dayStartMs: Long? = null,
    val spend: BotSpend? = null,
)

/**
 * Per-host shared poller for `bots.spend`, keyed by Bot ID.
 *
 * Multiple visible surfaces for the same `(host, botId)` (such as [BotPageScreen] and
 * [BotColumnSheet]) share one polling loop so at most one request fires per minute, and polling
 * stops as soon as no surface is visible.
 */
internal class BotSpendPollRegistry(
    private val scope: CoroutineScope,
    private val hostId: String,
    private val fetch: suspend (botId: String, from: Long, to: Long) -> Result<BotSpend?>,
    private val pollIntervalMs: Long = BOT_SPEND_POLL_INTERVAL_MS,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val zoneId: () -> ZoneId = ZoneId::systemDefault,
) {
    private class Entry(val botId: String) {
        val viewers: MutableSet<Any> = LinkedHashSet()
        var supported: Boolean = false
        var online: Boolean = false
        var nextPollAtMs: Long = Long.MIN_VALUE
        var generation: Long = 0L
        var job: Job? = null
    }

    private val lock = Any()
    private val entries = LinkedHashMap<String, Entry>()
    private val _states = MutableStateFlow<Map<String, BotSpendDisplayState>>(emptyMap())
    val states: StateFlow<Map<String, BotSpendDisplayState>> = _states.asStateFlow()

    internal fun todayStartMs(): Long = botSpendTodayRange(nowMs(), zoneId()).first

    internal fun stateOf(botId: String): BotSpendDisplayState? = _states.value[botId]

    fun attach(
        viewer: Any,
        botId: String,
        supported: Boolean,
        online: Boolean,
    ) {
        var toCancel: Job? = null
        var toStart: Job? = null
        synchronized(lock) {
            val entry = entries.getOrPut(botId) { Entry(botId) }
            entry.viewers.add(viewer)
            entry.supported = supported
            entry.online = online

            if (!supported) {
                entry.generation++
                toCancel = entry.job
                entry.job = null
                entry.nextPollAtMs = Long.MIN_VALUE
                removeStateLocked(botId)
            } else {
                val (todayStart, _) = botSpendTodayRange(nowMs(), zoneId())
                val current = _states.value[botId]
                if (current?.dayStartMs != null && current.dayStartMs != todayStart) {
                    removeStateLocked(botId)
                    entry.nextPollAtMs = Long.MIN_VALUE
                }
                if (!online) {
                    entry.generation++
                    toCancel = entry.job
                    entry.job = null
                } else {
                    val existing = entry.job
                    if (existing == null || existing.isCompleted || existing.isCancelled) {
                        val gen = ++entry.generation
                        val job = createPollJob(entry, gen)
                        entry.job = job
                        toStart = job
                    }
                }
            }
        }
        toCancel?.cancel()
        toStart?.start()
    }

    fun detach(viewer: Any, botId: String) {
        var toCancel: Job? = null
        synchronized(lock) {
            val entry = entries[botId] ?: return
            if (!entry.viewers.remove(viewer)) return
            if (entry.viewers.isEmpty()) {
                entry.generation++
                toCancel = entry.job
                entry.job = null
                if (_states.value[botId] == null && entry.nextPollAtMs == Long.MIN_VALUE) {
                    entries.remove(botId)
                }
            }
        }
        toCancel?.cancel()
    }

    fun clearBot(botId: String) {
        var toCancel: Job? = null
        synchronized(lock) {
            val entry = entries[botId]
            if (entry != null) {
                entry.generation++
                toCancel = entry.job
                entry.job = null
                entry.nextPollAtMs = Long.MIN_VALUE
                if (entry.viewers.isEmpty()) {
                    entries.remove(botId)
                }
            }
            removeStateLocked(botId)
        }
        toCancel?.cancel()
    }

    fun clear() {
        val toCancel = mutableListOf<Job>()
        synchronized(lock) {
            val iter = entries.values.iterator()
            while (iter.hasNext()) {
                val entry = iter.next()
                entry.generation++
                entry.job?.let { toCancel += it }
                entry.job = null
                entry.nextPollAtMs = Long.MIN_VALUE
                if (entry.viewers.isEmpty()) {
                    iter.remove()
                }
            }
            if (_states.value.isNotEmpty()) {
                _states.value = emptyMap()
            }
        }
        for (job in toCancel) job.cancel()
    }

    private fun createPollJob(entry: Entry, gen: Long): Job = scope.launch(start = CoroutineStart.LAZY) {
        while (isActive) {
            val now = nowMs()
            val (from, to) = botSpendTodayRange(now, zoneId())
            val initialWaitMs = synchronized(lock) {
                if (entry.generation != gen || entry.viewers.isEmpty() || !entry.supported || !entry.online) {
                    -1L
                } else {
                    val priorDay = _states.value[entry.botId]?.dayStartMs
                    if (priorDay != null && priorDay != from) {
                        removeStateLocked(entry.botId)
                        entry.nextPollAtMs = Long.MIN_VALUE
                    }
                    val nextAt = entry.nextPollAtMs
                    if (nextAt != Long.MIN_VALUE && now < nextAt && nextAt - now <= pollIntervalMs) {
                        minOf(nextAt - now, (to - now).coerceAtLeast(1L))
                    } else {
                        0L
                    }
                }
            }
            if (initialWaitMs < 0L) break
            if (initialWaitMs > 0L) {
                delay(initialWaitMs)
                continue
            }

            val result = try {
                fetch(entry.botId, from, to)
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                Result.failure(t)
            }

            val afterNow = nowMs()
            val (afterFrom, afterTo) = botSpendTodayRange(afterNow, zoneId())
            val waitMs = synchronized(lock) {
                if (entry.generation != gen || entry.viewers.isEmpty() || !entry.supported || !entry.online) {
                    -1L
                } else if (afterFrom != from) {
                    removeStateLocked(entry.botId)
                    entry.nextPollAtMs = Long.MIN_VALUE
                    0L
                } else {
                    result.onSuccess { fetched ->
                        if (fetched != null) {
                            putStateLocked(
                                BotSpendDisplayState(
                                    hostId = hostId,
                                    botId = entry.botId,
                                    dayStartMs = from,
                                    spend = fetched,
                                ),
                            )
                        }
                    }
                    val nextDelay = if (afterNow < afterTo) {
                        minOf(pollIntervalMs, afterTo - afterNow)
                    } else {
                        pollIntervalMs
                    }.coerceAtLeast(1L)
                    entry.nextPollAtMs = afterNow + nextDelay
                    nextDelay
                }
            }
            if (waitMs < 0L) break
            if (waitMs > 0L) {
                delay(waitMs)
            }
        }
    }

    private fun putStateLocked(state: BotSpendDisplayState) {
        val current = _states.value
        if (current[state.botId] == state) return
        _states.value = current + (state.botId to state)
    }

    private fun removeStateLocked(botId: String) {
        val current = _states.value
        if (botId !in current) return
        _states.value = current - botId
    }
}

@Composable
internal fun rememberBotTodaySpendDisplay(
    app: AppModel,
    host: HostModel,
    hostState: HostUiState,
    botId: String,
    isOnline: Boolean,
): BotSpendDisplay {
    val langVersion = LocalLanguageVersion.current
    val viewer = remember { Any() }
    val displayState by host.botSpendPolls.states.collectSliceAsState(host, botId) { it[botId] }
    val knownHosts by app.state.collectSliceAsState { it.hosts }

    val supported = hostState.supportsBotWorkSpend
    LifecycleResumeEffect(host, botId, isOnline, supported) {
        host.botSpendPolls.attach(
            viewer = viewer,
            botId = botId,
            supported = supported,
            online = isOnline,
        )
        onPauseOrDispose {
            host.botSpendPolls.detach(viewer = viewer, botId = botId)
        }
    }

    if (!supported) return BotSpendDisplay.EMPTY
    val todayStart = host.botSpendPolls.todayStartMs()
    val spend = displayState
        ?.takeIf { it.hostId == host.id && it.botId == botId && it.dayStartMs == todayStart }
        ?.spend
        ?: return BotSpendDisplay.EMPTY

    val knownHostNames = remember(knownHosts, hostState.id, hostState.name) {
        buildMap {
            for (h in knownHosts) {
                val name = h.state.value.name
                if (name.isNotBlank()) put(h.id, name)
            }
            if (hostState.name.isNotBlank()) put(hostState.id, hostState.name)
        }
    }

    return remember(spend, knownHostNames, hostState.botTargets, langVersion) {
        formatBotSpendDisplay(spend) { raw ->
            resolveMissingSpendHostName(raw, knownHostNames, hostState.botTargets)
        }
    }
}

/**
 * Daily Bot spend summary shown beneath the Bot header profile.
 * Wraps amounts cleanly at segment boundaries and places any missing-computer note on a separate caption line below.
 */
@Composable
internal fun BotSpendSummaryLine(
    display: BotSpendDisplay,
    modifier: Modifier = Modifier,
) {
    if (display.isEmpty) return
    val colors = Palette.colors
    val style = YuyuType.tag.tabular
    val noteStyle = YuyuType.tag.copy(fontWeight = FontWeight.Normal, lineHeight = 15.sp)
    val measurer = rememberTextMeasurer()
    Column(
        modifier = modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        if (display.amountSegments.isNotEmpty()) {
            BoxWithConstraints(
                modifier = Modifier.fillMaxWidth(),
                contentAlignment = Alignment.Center,
            ) {
                val availablePx = with(LocalDensity.current) { maxWidth.roundToPx() }
                val text = remember(display.amountSegments, availablePx, style, measurer) {
                    wrapSpendSegmentsToLines(display.amountSegments, availablePx) { candidate ->
                        measurer.measure(candidate, style = style, softWrap = false).size.width
                    }.joinToString("\n")
                }
                Text(
                    text = text,
                    style = style,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                    softWrap = true,
                )
            }
        }
        display.missingNote?.takeIf { it.isNotBlank() }?.let { note ->
            Text(
                text = note,
                style = noteStyle,
                color = colors.ink3,
                textAlign = TextAlign.Center,
                softWrap = true,
            )
        }
    }
}
