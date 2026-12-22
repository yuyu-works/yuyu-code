package com.anzhiyu.yuyucode.kit.yuyu

/**
 * Yuyu Code's identity on Android: the ids and addresses that set this fork apart from Kettu, so
 * both apps can live on one phone and this one never reaches Kettu's services. Upstream's
 * constants take their values from here, which keeps each of those files a line away from upstream
 * when a sync merges it, as `src/shared/yuyu/brand.ts` does for the desktop and `YuyuBrand.swift`
 * for iOS.
 */
object YuyuBrand {
    /**
     * The app's name, which the string table says for Kettu (tools/yuyu/android-strings.mjs), and
     * in Chinese.
     */
    const val NAME: String = "Yuyu Code"
    const val CHINESE_NAME: String = "鱼鱼 Code"

    /** The name in the language the interface shows, for text the code writes itself. */
    fun shownName(chinese: Boolean): String = if (chinese) CHINESE_NAME else NAME

    /** The application id, which `app/build.gradle.kts` sets too. */
    const val APPLICATION_ID: String = "com.anzhiyu.yuyucode.android"

    /** The iOS app's bundle id, whose scheme the app takes sign-in callbacks on as upstream does. */
    const val IOS_BUNDLE_ID: String = "com.anzhiyu.yuyucode.ios"

    /** The scheme of the app's own links, as on the desktop and iOS. */
    const val URL_SCHEME: String = "yuyu"

    /** The website and its account API, which also serves the pairing page. */
    const val HOST: String = "code.anzhiyu.com"
    const val SITE: String = "https://$HOST"

    /** The hosted web app, whose pairing links open the app as the site's do. */
    const val APP_HOST: String = "yuyu-code-app.anzhiyu.com"

    /** The main relay, the push gateway and the downloads, where the update feed lives. */
    const val RELAY: String = "https://yuyu-code-relay.anzhiyu.com"
    const val PUSH: String = "https://yuyu-code-push.anzhiyu.com"
    const val DOWNLOADS_HOST: String = "yuyu-code-download.anzhiyu.com"

    /**
     * Where [DOWNLOADS_HOST] may send a download on to: its CDN in mainland China, and elsewhere
     * the release on GitHub, which sends it on to its own file hosts. Whole names only.
     */
    val DOWNLOAD_REDIRECT_HOSTS: Set<String> = setOf(
        "codestatic.anzhiyu.site",
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
    )

    /** The code repository on GitHub, as owner/name, and its page. */
    const val REPOSITORY: String = "yuyu-works/yuyu-code"
    const val REPOSITORY_URL: String = "https://github.com/$REPOSITORY"

    /** The license notice, which also says what we modified and since when. */
    const val LICENSE_NOTICE_URL: String = "$REPOSITORY_URL/blob/main/LICENSE-EXCEPTION"

    /** The daemon's command, as in `yuyu pair`, which installs beside Kettu's `kettu`. */
    const val CLI: String = "yuyu"

    /**
     * The hosts of this project's own services, with the hosts under each: the site, the relay,
     * push, the downloads, the web app and the connectors. Not anzhiyu.com, the domain they are
     * named under, which has other sites on it too.
     */
    val SERVICE_DOMAINS: List<String> = listOf(
        HOST,
        "yuyu-code-relay.anzhiyu.com",
        "yuyu-code-push.anzhiyu.com",
        DOWNLOADS_HOST,
        APP_HOST,
        "yuyu-code-connectors.anzhiyu.com",
    )

    /**
     * The domain the services are named under, which has other sites on it too: a relay on it
     * vouches only for the relays named after it, not for the rest of the domain
     * ([com.anzhiyu.yuyucode.kit.remote.Relay.isTrusted]).
     */
    const val SHARED_DOMAIN: String = "anzhiyu.com"

    /**
     * What a relay calls itself in its answer to `GET /v1`: the project's relays say yuyu, and
     * Kettu's own relay program, which people may run for themselves, says kettu. The app takes
     * either ([com.anzhiyu.yuyucode.kit.remote.RelayInfo.fromJson]).
     */
    val RELAY_NAMES: Set<String> = setOf("yuyu", "kettu")

    /** The OAuth clients the account service knows the app, and the daemons it signs in, by. */
    const val ACCOUNT_CLIENT_ID: String = "yuyu-android"
    const val DAEMON_CLIENT_ID: String = "yuyu-daemon"

    /**
     * Whether Settings offers Kettu's other app icons. They are pictures of Kettu's fox, so the
     * app keeps its one icon until it has alternates of its own.
     */
    const val PICKS_APP_ICON: Boolean = false

    /** Hosted services. Self-hosted alternatives remain available independently. */
    const val CLOUD_SHARING: Boolean = true
    /**
     * An access code of the user's own for a shared page. Off until the sharing service takes one:
     * it only makes random codes now, so a chosen one would be dropped without a word.
     */
    const val CUSTOM_SHARE_CODES: Boolean = false
    const val CLOUD_SYNC: Boolean = false
    const val PRO_RELAY: Boolean = false
    /** Team Edition company server UI entry points; kept off by default until server support ships. */
    const val TEAM_INSTANCES: Boolean = false

    /** Relay nodes other people run and share. Off hides them whole, and only official ones are used. */
    const val SPONSOR_NODES: Boolean = true
    const val BETA_VERIFICATION: Boolean = false
    const val ACCOUNT_POINTS: Boolean = false
    const val PAID_PLANS: Boolean = false
    const val ACCOUNT_EXPORT: Boolean = false

    /**
     * A page of the site in the interface's language, without the scheme: Chinese at the root and
     * English under /en, the other way round from Kettu's site.
     */
    fun sitePage(path: String, chinese: Boolean): String = "$HOST${if (chinese) "" else "/en"}$path"
}
