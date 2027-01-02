package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

/**
 * Optional test-only recomposition probe. Null in production so reading it adds no allocations
 * and no snapshot invalidation subscriptions; tests supply a counter via `CompositionLocalProvider`.
 */
internal val LocalRecompositionProbe = staticCompositionLocalOf<((String) -> Unit)?> { null }

/**
 * 订阅 [StateFlow] 的精确派生切片：
 * 仅当 [selector] 产出的切片值发生变更时触发重组，并同步取当前快照作为首帧初始值，
 * 避免大状态容器（如 `AppUiState`、`HostUiState`、`RequestStore.Snapshot`）无关字段更新引发整页重组。
 */
@Composable
internal fun <T, R> StateFlow<T>.collectSliceAsState(
    vararg keys: Any?,
    selector: (T) -> R,
): State<R> {
    val initial = remember(this, *keys) { selector(snapshotValue(this)) }
    val sliceFlow = remember(this, *keys) { map(selector).distinctUntilChanged() }
    return sliceFlow.collectAsState(initial = initial)
}

/**
 * Projects [HostUiState] to the subset relevant to a single open session so unrelated sessions,
 * host load ticks, and other sessions' tabs/viewers do not trigger recomposition.
 */
internal fun HostUiState.forSession(
    sessionId: String,
    includeDescendants: Boolean = false,
): HostUiState {
    val relevantSessions = if (sessionId.isEmpty()) {
        emptyList()
    } else {
        var self: SessionSummary? = null
        var hasParented = false
        for (s in sessions) {
            if (s.id == sessionId) self = s
            if (s.parentId != null) hasParented = true
        }
        if (!hasParented) {
            if (self != null) listOf(self) else emptyList()
        } else {
            val keep = HashSet<String>(8)
            keep.add(sessionId)
            var cur = self?.parentId
            var hops = 0
            while (cur != null && keep.add(cur) && hops++ < 32) {
                cur = sessions.firstOrNull { it.id == cur }?.parentId
            }
            if (includeDescendants) {
                var added = true
                var depth = 0
                while (added && depth++ < 8) {
                    added = false
                    for (s in sessions) {
                        if (s.parentId != null && s.parentId in keep && keep.add(s.id)) {
                            added = true
                        }
                    }
                }
            }
            sessions.filter { it.id in keep }
        }
    }
    val tabs = if (sessionId.isEmpty()) emptyMap() else browserTabsBySession[sessionId]?.let { mapOf(sessionId to it) } ?: emptyMap()
    val viewers = if (sessionId.isEmpty()) emptyMap() else sessionViewers[sessionId]?.let { mapOf(sessionId to it) } ?: emptyMap()
    val taskSess = if (sessionId.isEmpty()) emptyMap() else taskSessionsById[sessionId]?.let { mapOf(sessionId to it) } ?: emptyMap()
    return copy(
        load = null,
        liveLoad = null,
        sessions = relevantSessions,
        taskSessionsById = taskSess,
        browserTabsBySession = tabs,
        sessionViewers = viewers,
    )
}

/** 读取 StateFlow 当前瞬间快照，供 [collectSliceAsState] 在 `remember` 内初始化首帧值。 */
private fun <T> snapshotValue(flow: StateFlow<T>): T = flow.value
