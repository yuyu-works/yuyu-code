package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry

/**
 * Refreshes missing computer targets and managed SSH servers independently for a Bot confirmation
 * or timeline card. Using two separate [LaunchedEffect]s ensures completing one directory refresh
 * and recomposing never cancels the other in-flight request, and each flag is recorded only after
 * its refresh succeeds so failed lookups can retry after reconnecting.
 */
@Composable
internal fun BotGrantLookupRefresher(
    cardKey: String,
    hostId: String?,
    isOnline: Boolean,
    missingLookup: BotGrantMissingLookup,
    onRefreshBotTargets: suspend () -> Result<*>,
    onRefreshSshServers: suspend () -> Result<*>,
) {
    var refreshedTargetsOnce by remember(cardKey, hostId) { mutableStateOf(false) }
    var refreshedSshOnce by remember(cardKey, hostId) { mutableStateOf(false) }
    LaunchedEffect(cardKey, hostId, isOnline, missingLookup.needsBotTargets) {
        if (!isOnline || !missingLookup.needsBotTargets || refreshedTargetsOnce) return@LaunchedEffect
        if (onRefreshBotTargets().isSuccess) {
            refreshedTargetsOnce = true
        }
    }
    LaunchedEffect(cardKey, hostId, isOnline, missingLookup.needsSshServers) {
        if (!isOnline || !missingLookup.needsSshServers || refreshedSshOnce) return@LaunchedEffect
        if (onRefreshSshServers().isSuccess) {
            refreshedSshOnce = true
        }
    }
}

/**
 * Keeps a card's expanded state stable when late-arriving computer/SSH names re-render its rows,
 * resetting only when the card request or underlying entry changes.
 */
@Composable
internal fun rememberBotChangeListExpanded(
    requestId: String,
    entry: BotChangeEntry,
): MutableState<Boolean> = remember(requestId, entry) { mutableStateOf(false) }
