package com.anzhiyu.yuyucode.android.share

import android.content.ContentResolver
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri

/** Whose file a shared address names. */
internal enum class ShareSource {
    OTHER_APP,

    /** Yuyu Code's own files, which nobody shares to it. */
    OWN_APP,

    /** No app offers it through a content provider, the way Android shares files between apps. */
    NOT_OFFERED,

    /** Yuyu Code's own providers could not be listed, so the owner is not known. */
    UNKNOWN,
}

/**
 * Tells whose file it is from the [provider] that serves it. [ownProviders] is null when they could not
 * be listed.
 */
internal fun shareSourceOf(isContent: Boolean, provider: String?, ownProviders: Set<String>?): ShareSource = when {
    !isContent || provider.isNullOrBlank() -> ShareSource.NOT_OFFERED
    ownProviders == null -> ShareSource.UNKNOWN
    ownProviders.any { it.equals(provider, ignoreCase = true) } -> ShareSource.OWN_APP
    else -> ShareSource.OTHER_APP
}

/** Only another app's file is read: the read runs with Yuyu Code's own access, not the sender's. */
internal fun acceptsShareFrom(source: ShareSource): Boolean = source == ShareSource.OTHER_APP

internal fun shareSourceOf(uri: Uri, ownProviders: Set<String>?): ShareSource = shareSourceOf(
    isContent = uri.scheme == ContentResolver.SCHEME_CONTENT,
    // The system puts the user before the provider's name, as in a share from the work profile.
    provider = uri.authority?.substringAfterLast('@'),
    ownProviders = ownProviders,
)

/** The names Yuyu Code's own content providers answer to, or null when the system does not say. */
internal fun ownProviderNames(context: Context): Set<String>? = runCatching {
    @Suppress("DEPRECATION")
    context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PROVIDERS)
        .providers
        ?.flatMap { it.authority.orEmpty().split(';') }
        ?.filter { it.isNotBlank() }
        ?.toSet()
        // The app declares a provider, so an empty list is no answer.
        ?.takeIf { it.isNotEmpty() }
}.getOrNull()
