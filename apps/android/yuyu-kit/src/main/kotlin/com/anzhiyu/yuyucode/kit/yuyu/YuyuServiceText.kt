package com.anzhiyu.yuyucode.kit.yuyu

/** Copy for the services available in this build, separate from the upstream catalogs. */
object YuyuServiceText {
    fun deviceLimit(chinese: Boolean, devices: Int?, limit: Int?): String {
        val count = if (devices != null && limit != null) " ($devices/$limit)" else ""
        return if (chinese) "已达到设备上限$count。请移除一台不用的设备后重试。"
        else "Device limit reached$count. Remove an unused device and try again."
    }

    fun desktopRoute(chinese: Boolean): String = if (chinese) {
        "远程桌面需要直连、点对点连接或自建中继"
    } else {
        "Remote Desktop requires a direct connection, P2P, or a self-hosted relay"
    }

    fun desktopRestriction(chinese: Boolean): String = if (chinese) {
        "免费中继无法传输远程桌面视频。请使用同一局域网、VPN、点对点连接或自建中继。"
    } else {
        "The free relay cannot carry Remote Desktop video. Use the same LAN, a VPN, P2P, or a self-hosted relay."
    }

    fun bootFinding(chinese: Boolean): String = if (chinese) "正在寻找你的电脑…" else "Looking for your computer…"

    fun bootConnecting(chinese: Boolean, name: String): String =
        if (chinese) "正在连接 $name…" else "Connecting to $name…"

    fun bootLoading(chinese: Boolean): String = if (chinese) "正在载入会话…" else "Loading sessions…"
}
