package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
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

/**
 * Formats a [BotSpend] snapshot into display segments for the Bot header line.
 * Returns an empty list when nothing was used today and no computer was missed.
 */
internal fun formatBotSpendSegments(
    spend: BotSpend,
    resolveHostName: (String) -> String = { it },
): List<String> {
    val totalText = formatSessionSpendAmount(spend.total)
    val chatText = formatSessionSpendAmount(spend.chat)
    val workText = formatSessionSpendAmount(spend.work)
    val missing = spend.cleanMissingHosts
        .map { raw -> resolveHostName(raw).trim().ifEmpty { raw } }
        .distinct()
    if (totalText == null && missing.isEmpty()) return emptyList()
    val segments = mutableListOf<String>()
    if (totalText != null) {
        segments += YuyuStrings.tf("Today %@", totalText)
        if (chatText != null) segments += YuyuStrings.tf("Chat %@ (spend)", chatText)
        if (workText != null) segments += YuyuStrings.tf("Dispatched work %@ (spend)", workText)
    } else {
        segments += YuyuStrings.t("Today")
    }
    if (missing.isNotEmpty()) {
        val separator = if (YuyuStrings.isChinese()) "、" else ", "
        segments += YuyuStrings.tf("Excluding %@ (spend)", missing.joinToString(separator))
    }
    return segments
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
 * Polls `bots.spend` on page open and at most once per minute while visible, stopping on leave,
 * keeping the last reading on failure, and preventing stale responses from crossing hosts or Bots.
 */
internal class BotSpendPollController(
    private val pollIntervalMs: Long = BOT_SPEND_POLL_INTERVAL_MS,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val zoneId: () -> ZoneId = ZoneId::systemDefault,
) {
    private val _state = MutableStateFlow(BotSpendDisplayState())
    val state: StateFlow<BotSpendDisplayState> = _state.asStateFlow()

    private var job: Job? = null
    private var generation: Long = 0L
    private var activeHostId: String = ""
    private var activeBotId: String = ""

    fun start(
        scope: CoroutineScope,
        hostId: String,
        botId: String,
        supported: Boolean,
        online: Boolean,
        fetch: suspend (from: Long, to: Long) -> Result<BotSpend?>,
    ) {
        job?.cancel()
        job = null
        val gen = ++generation
        val targetChanged = hostId != activeHostId || botId != activeBotId
        activeHostId = hostId
        activeBotId = botId

        val (todayStart, _) = botSpendTodayRange(nowMs(), zoneId())
        if (!supported) {
            _state.value = BotSpendDisplayState(hostId = hostId, botId = botId)
            return
        }
        val current = _state.value
        if (targetChanged || current.hostId != hostId || current.botId != botId ||
            (current.dayStartMs != null && current.dayStartMs != todayStart)
        ) {
            _state.value = BotSpendDisplayState(hostId = hostId, botId = botId)
        }
        if (!online) return

        job = scope.launch {
            while (isActive) {
                val (from, to) = botSpendTodayRange(nowMs(), zoneId())
                val priorDay = _state.value.dayStartMs
                if (priorDay != null && priorDay != from) {
                    _state.value = BotSpendDisplayState(hostId = hostId, botId = botId)
                }
                val result = try {
                    fetch(from, to)
                } catch (e: CancellationException) {
                    throw e
                } catch (t: Throwable) {
                    Result.failure(t)
                }
                if (generation != gen || activeHostId != hostId || activeBotId != botId) return@launch
                result.onSuccess { fetched ->
                    if (fetched != null) {
                        _state.value = BotSpendDisplayState(
                            hostId = hostId,
                            botId = botId,
                            dayStartMs = from,
                            spend = fetched,
                        )
                    }
                }
                val afterNow = nowMs()
                val waitMs = if (afterNow < to) minOf(pollIntervalMs, to - afterNow) else pollIntervalMs
                delay(waitMs.coerceAtLeast(1L))
            }
        }
    }

    fun stop() {
        generation++
        job?.cancel()
        job = null
    }
}

@Composable
internal fun rememberBotTodaySpendSegments(
    app: AppModel,
    host: HostModel,
    hostState: HostUiState,
    botId: String,
    isOnline: Boolean,
): List<String> {
    val langVersion = LocalLanguageVersion.current
    val scope = rememberCoroutineScope()
    val controller = remember { BotSpendPollController() }
    val displayState by controller.state.collectAsState()
    val appState by app.state.collectAsState()

    val supported = hostState.supportsBotWorkSpend
    LifecycleResumeEffect(host.id, botId, isOnline, supported) {
        controller.start(
            scope = scope,
            hostId = host.id,
            botId = botId,
            supported = supported,
            online = isOnline,
            fetch = { from, to -> host.botSpend(botId, from, to) },
        )
        onPauseOrDispose {
            controller.stop()
        }
    }

    if (!supported) return emptyList()
    val spend = displayState
        .takeIf { it.hostId == host.id && it.botId == botId }
        ?.spend
        ?: return emptyList()

    val knownHostNames = remember(appState.hosts, hostState.id, hostState.name) {
        buildMap {
            for (h in appState.hosts) {
                val name = h.state.value.name
                if (name.isNotBlank()) put(h.id, name)
            }
            if (hostState.name.isNotBlank()) put(hostState.id, hostState.name)
        }
    }

    return remember(spend, knownHostNames, hostState.botTargets, langVersion) {
        formatBotSpendSegments(spend) { raw ->
            resolveMissingSpendHostName(raw, knownHostNames, hostState.botTargets)
        }
    }
}

/**
 * Daily Bot spend summary line shown beneath the Bot header profile.
 * Wraps cleanly at segment boundaries without truncation, dots, icons, or color blocks.
 */
@Composable
internal fun BotSpendSummaryLine(
    segments: List<String>,
    modifier: Modifier = Modifier,
) {
    if (segments.isEmpty()) return
    val colors = Palette.colors
    val style = YuyuType.tag.tabular
    val measurer = rememberTextMeasurer()
    BoxWithConstraints(
        modifier = modifier.fillMaxWidth(),
        contentAlignment = Alignment.Center,
    ) {
        val availablePx = with(LocalDensity.current) { maxWidth.roundToPx() }
        val text = remember(segments, availablePx, style, measurer) {
            wrapSpendSegmentsToLines(segments, availablePx) { candidate ->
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
