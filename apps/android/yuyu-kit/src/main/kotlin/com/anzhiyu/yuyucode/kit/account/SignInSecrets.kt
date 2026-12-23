package com.anzhiyu.yuyucode.kit.account

/** Takes the credentials of company sign-ins out of what leaves the app, as logs and problem reports. */
object SignInSecrets {
    /** Access and refresh tokens, also escaped as in a form or an address. */
    private val TOKEN = Regex("(yca|ycr)_[A-Za-z0-9_\\-+/=%.~\\\\]+")

    /** The payload of a proof is a map of six in CBOR that starts with 16 bytes, which reads so in base64. */
    private val PROOF = Regex("pgBQ[A-Za-z0-9+/=%\\\\]+\\.[A-Za-z0-9+/=%\\\\]+")

    /** Where a private key is in what [AccountStore] writes, also as text within JSON. */
    private val KEY = Regex("(\\bkey\\\\*\"\\s*:\\s*\\\\*\")[A-Za-z0-9+/=\\\\]+")

    fun masked(text: String): String = text
        .replace(TOKEN, "$1_***")
        .replace(PROOF, "***")
        .replace(KEY, "$1***")
}
