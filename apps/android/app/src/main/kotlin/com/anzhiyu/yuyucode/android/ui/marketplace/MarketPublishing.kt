package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.observePublishingAccount
import com.anzhiyu.yuyucode.kit.model.MarketAccount

// Mirrors the host's HANDLE pattern, including one-character names.
private val publisherHandle = Regex("[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?")
internal fun validPublisherHandle(value: String): Boolean = publisherHandle.matches(value.trim())

/** Drop the previous computer's permission immediately on disconnect or host switch. */
@Composable
internal fun rememberPublishingAccount(
    host: HostModel,
    state: HostUiState,
    onUnavailable: (() -> Unit)? = null,
): MarketAccount? {
    val online = state.linkVisual == HostLinkVisual.Online
    val close by rememberUpdatedState(onUnavailable)
    var account by remember(host, state.marketRoutes, online) { mutableStateOf<MarketAccount?>(null) }
    LaunchedEffect(host, state.marketRoutes, online) {
        if (!online) {
            close?.invoke()
            return@LaunchedEffect
        }
        host.client.observePublishingAccount { updated ->
            val switched = account != null && account?.email != updated?.email
            account = updated
            if (updated == null || switched) close?.invoke()
        }
    }
    return account
}
