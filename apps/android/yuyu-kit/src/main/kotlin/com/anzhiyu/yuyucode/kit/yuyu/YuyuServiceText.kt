package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.model.HostAppIssue

/** Copy for the services available in this build, separate from the upstream catalogs. */
object YuyuServiceText {
    fun appIssue(chinese: Boolean, issue: HostAppIssue): String = when (issue) {
        HostAppIssue.SUSPENDED -> if (chinese) "这台电脑的内存用光了，macOS 暂停了鱼鱼 Code 的窗口。到那台电脑上点「继续」，会话还在跑。"
            else "That computer ran out of memory, so macOS paused the Yuyu Code window. Click “Resume” on that computer. Your session is still running."
        HostAppIssue.UNRESPONSIVE -> if (chinese) "鱼鱼 Code 的窗口没有响应，会话还在跑"
            else "The Yuyu Code window is not responding. Your session is still running."
    }

    fun deviceLimit(chinese: Boolean, devices: Int?, limit: Int?): String {
        val count = if (devices != null && limit != null) " ($devices/$limit)" else ""
        return if (chinese) "已达到设备上限$count。请移除一台不用的设备后重试。"
        else "Device limit reached$count. Remove an unused device and try again."
    }

    fun desktopRoute(chinese: Boolean): String = if (chinese) {
        "远程桌面需要直连、点对点连接、自建中继或标有「远程桌面」的赞助节点"
    } else {
        "Use a direct connection, P2P, a self-hosted relay or a sponsor marked for Remote Desktop"
    }

    fun p2pAcrossNetworks(chinese: Boolean): String = if (chinese) {
        "跨网 P2P 暂不可用，目前只有同一网络里的设备能直连。"
    } else {
        "P2P across networks isn't available right now, so only devices on the same network can connect directly."
    }

    fun desktopRestriction(chinese: Boolean): String = if (chinese) {
        "请使用同一局域网、VPN、点对点连接、自建中继或标有「远程桌面」的赞助节点。"
    } else {
        "Use the same LAN, a VPN, P2P, a self-hosted relay or a sponsored node marked for Remote Desktop."
    }

    fun bootFinding(chinese: Boolean): String = if (chinese) "正在寻找你的电脑…" else "Looking for your computer…"

    fun bootConnecting(chinese: Boolean, name: String): String =
        if (chinese) "正在连接 $name…" else "Connecting to $name…"

    fun bootLoading(chinese: Boolean): String = if (chinese) "正在载入会话…" else "Loading sessions…"

    fun botReorder(chinese: Boolean): String = if (chinese) "调整顺序" else "Reorder"

    fun botReorderHint(chinese: Boolean): String =
        if (chinese) "也可以按住头像直接拖动" else "Or hold and drag the avatar"

    fun englishOriginal(chinese: Boolean): String = if (chinese) "EN 原文" else "EN"
}
