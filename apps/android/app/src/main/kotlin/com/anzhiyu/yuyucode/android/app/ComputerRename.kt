package com.anzhiyu.yuyucode.android.app

/** Who took a computer's new name. */
enum class ComputerRename(private val said: String) {
    /** The computer itself, so every device sees it. */
    Computer("Renamed"),

    /** Only this phone, because the computer was not connected. */
    ThisDevice("Changed the name on this phone only");

    /** What the user is told. */
    val message: String get() = YuyuStrings.t(said)
}
