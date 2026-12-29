package com.anzhiyu.yuyucode.android.ui.common

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import com.anzhiyu.yuyucode.android.app.InstanceExternalLinkPolicy
import kotlinx.coroutines.flow.MutableStateFlow

/** The last link the active server's policy kept in, until the user has dealt with it. */
private val heldBackLink = MutableStateFlow<String?>(null)

internal fun allowExternalUrl(url: String): Boolean {
    if (InstanceExternalLinkPolicy.canOpen(url)) return true
    heldBackLink.value = url
    return false
}

/**
 * Opens [url] in the browser, or in a tab above this app with [inAppTab]. Every web link leaves the
 * app here, so that none gets past the active server's policy. One that is kept in is shown to the
 * user by [HeldBackLinkDialog], with a way to copy it.
 *
 * @param onNoBrowser runs when nothing on this device could open the link.
 * @return whether the link opened.
 */
internal fun openExternalUrl(
    context: Context,
    url: String,
    inAppTab: Boolean = false,
    onNoBrowser: () -> Unit = {},
): Boolean {
    if (!allowExternalUrl(url)) return false
    val opened = runCatching {
        val uri = Uri.parse(url)
        if (inAppTab) {
            CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, uri)
        } else {
            context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }.isSuccess
    if (!opened) onNoBrowser()
    return opened
}

/** Says that a link was not opened and offers to copy it, over whatever screen it was tapped on. */
@Composable
internal fun HeldBackLinkDialog() {
    val context = LocalContext.current
    val url = heldBackLink.collectAsState().value ?: return
    LinkConfirmationDialog(
        url = url,
        onConfirm = {
            heldBackLink.value = null
            openExternalUrl(context, url)
        },
        onDismiss = { heldBackLink.value = null },
    )
}
