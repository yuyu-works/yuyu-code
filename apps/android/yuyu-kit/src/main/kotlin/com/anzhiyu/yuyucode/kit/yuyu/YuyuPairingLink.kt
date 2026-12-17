package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.remote.PairingCode

/**
 * `yuyu://pairing#<code>`, which the site's pairing page opens from its "Open in the app" button,
 * since a phone may keep the page's own link in the browser. iOS takes it as the page's link
 * (`AppModel.openPairing`), and so does Android: it stands for the pairing page with the same code.
 *
 * Only the app's own scheme counts. App content can hold `kettu://` links, which the app follows
 * itself, so `kettu://pairing` must not start pairing.
 */
object YuyuPairingLink {
    /**
     * The pairing page that `yuyu://pairing#<fragment>` stands for, from the link's parts as
     * `android.net.Uri` gives them, or null for any other link. The host must be exactly `pairing`,
     * as on iOS. The code goes on as it came, for the pairing screen to check, and a link without one
     * stands for the page alone, which opens the scanner.
     */
    fun page(scheme: String?, host: String?, encodedFragment: String?): String? {
        if (!scheme.equals(YuyuBrand.URL_SCHEME, ignoreCase = true) || host != "pairing") return null
        return if (encodedFragment.isNullOrEmpty()) PairingCode.PAGE else "${PairingCode.PAGE}#$encodedFragment"
    }
}
