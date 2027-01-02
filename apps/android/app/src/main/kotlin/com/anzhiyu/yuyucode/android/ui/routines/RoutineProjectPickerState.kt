package com.anzhiyu.yuyucode.android.ui.routines

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostUiState

@Composable
internal fun rememberRoutineProject(
    host: HostUiState?,
    stagedHostId: String?,
    stagedPath: String?,
): Pair<String?, (String?) -> Unit> {
    var path by remember { mutableStateOf(stagedPath) }
    var picked by remember { mutableStateOf(false) }
    val returning = stagedHostId != null && host?.id == stagedHostId
    val candidate = if (returning && !picked) stagedPath else path
    val available = remember(host?.projects, candidate) {
        candidate?.takeIf { p -> host?.projects.orEmpty().any { it.path == p } }
    }
    // Only carry an automatic choice across computers while each one has that project.
    LaunchedEffect(available) {
        if (!picked) path = available
    }
    return available to { selected: String? ->
        // Choosing no project is also an explicit choice.
        picked = true
        path = selected
    }
}
