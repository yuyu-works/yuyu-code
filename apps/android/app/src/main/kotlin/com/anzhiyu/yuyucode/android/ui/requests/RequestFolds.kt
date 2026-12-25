package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS

/**
 * Tracks every folded section inside an approval surface so no allow action can fire while part
 * of what it approves is still hidden. Tapping allow while [any] is true opens every folded
 * section instead; rejecting or cancelling is never blocked.
 */
@Stable
internal class RequestFolds(
    private val clockMs: () -> Long = { System.nanoTime() / 1_000_000L },
    private val openPauseMs: Long = ANSWER_PAUSE_MS,
) {
    private val entries = mutableStateMapOf<Any, Entry>()
    private var openGeneration by mutableIntStateOf(0)
    private var openedAtMs: Long? = null

    private class Entry(
        val folded: Boolean,
        val open: () -> Unit,
    )

    /** True while at least one registered section in this card still hides content. */
    val any: Boolean
        get() = entries.values.any { it.folded }

    /** Monotonic counter incremented on every [openAll] call. */
    val openedCount: Int
        get() = openGeneration

    /** Records whether [key] still hides content and how to expand it in full. */
    fun update(key: Any, folded: Boolean, open: () -> Unit) {
        val current = entries[key]
        if (!folded) {
            if (current != null) entries.remove(key)
        } else {
            entries[key] = Entry(folded = true, open = open)
        }
    }

    /** Stops tracking [key] when its composable leaves composition. */
    fun remove(key: Any) {
        entries.remove(key)
    }

    /** Expands every currently folded section in this approval surface. */
    fun openAll() {
        openGeneration += 1
        openedAtMs = clockMs()
        val snapshot = entries.values.toList()
        entries.clear()
        snapshot.forEach { it.open() }
    }

    /**
     * Guards an answer: when [allows] is true and [any] section is still folded, expands every
     * folded section and returns `true` so the caller does not send the answer yet. Also ignores
     * immediate follow-up allow taps within [openPauseMs] of [openAll] so a double-tap on
     * "Show all" cannot fire the allow button that replaces it. Rejections (`allows == false`)
     * always return `false`.
     */
    fun interceptAllow(allows: Boolean): Boolean {
        if (!allows) return false
        if (any) {
            openAll()
            return true
        }
        val opened = openedAtMs
        if (opened != null && clockMs() - opened < openPauseMs) {
            return true
        }
        return false
    }
}

/** The [RequestFolds] governing the surrounding approval card, or null in read-only views. */
internal val LocalRequestFolds = compositionLocalOf<RequestFolds?> { null }

@Composable
internal fun RequestFoldsScope(
    folds: RequestFolds,
    content: @Composable () -> Unit,
) {
    CompositionLocalProvider(LocalRequestFolds provides folds, content = content)
}

/** Registers a folding control with the nearest [RequestFoldsScope], if one is present. */
@Composable
internal fun RegisterRequestFold(
    folded: Boolean,
    onOpen: () -> Unit,
) {
    val folds = LocalRequestFolds.current ?: return
    val key = remember { Any() }
    val openRef = rememberUpdatedState(onOpen)
    SideEffect {
        folds.update(key, folded) { openRef.value() }
    }
    DisposableEffect(folds, key) {
        onDispose { folds.remove(key) }
    }
}
