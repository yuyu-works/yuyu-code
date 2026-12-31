package com.anzhiyu.yuyucode.android.app

/** Device preferences independent of the interface scale and of the connected computers. */
internal data class ReadingPreferences(
    val reply: Int? = null,
    val code: Int? = null,
    val terminal: Int = 12,
    val kmb: Boolean? = null,
) {
    companion object {
        const val REPLY = "replyTextSize"
        const val CODE = "codeTextSize"
        const val TERMINAL = "terminal.textSize"
        const val TOKEN_UNIT = "tokenUnit"
        val terminalSizes = listOf(10, 11, 12, 13, 14, 16, 18)

        fun read(value: (String) -> Any?): ReadingPreferences {
            fun scale(key: String) = (value(key) as? Int)?.takeIf { it in 0..6 }
            return ReadingPreferences(
                reply = scale(REPLY),
                code = scale(CODE),
                terminal = (value(TERMINAL) as? Int)?.takeIf { it in terminalSizes } ?: 12,
                kmb = when (value(TOKEN_UNIT)) {
                    "kmb" -> true
                    "locale" -> false
                    else -> null
                },
            )
        }
    }
}
