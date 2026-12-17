package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.account.AccountPlan
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/** What tells relay nodes the project runs from ones other people share, and why an account has Pro. */
object YuyuNodes {
    private fun text(english: String, chinese: String): String = if (YuyuStrings.isChinese()) chinese else english

    fun isSponsor(snapshot: RelayRegionService.Snapshot, origin: String): Boolean =
        snapshot.findRegionByOrigin(origin)?.isSponsor == true

    /** Whether the nodes people share show at all: some are listed, or the switch leaves them out. */
    fun shown(snapshot: RelayRegionService.Snapshot, officialOnly: Boolean): Boolean =
        YuyuBrand.SPONSOR_NODES && (officialOnly || snapshot.regions.any { it.isSponsor })

    fun operator(sponsor: Boolean): String = if (sponsor) text("Sponsored", "赞助") else text("Official", "官方")

    fun sponsoredNode(): String = text("Sponsored node", "赞助节点")

    fun sponsoredNodes(): String = text("Sponsored nodes", "赞助节点")

    fun officialOnly(): String = text("Official nodes only", "只用官方节点")

    fun officialOnlyNote(): String =
        text("When off, the fastest node is used, sponsored ones included", "关闭时自动选最快的节点，包括赞助节点")

    fun shareNode(): String = text("Share a node", "赞助节点")

    fun sourceLabel(): String = text("Source", "来源")

    fun untilLabel(): String = text("Valid until", "有效期至")

    fun source(plan: AccountPlan): String? = when (plan.source) {
        "node" -> text("For sharing a node", "来自赞助节点")
        "manual" -> text("Granted by the maintainers", "由维护者开通")
        else -> null
    }

    fun until(plan: AccountPlan): String? = plan.untilMs?.let {
        val locale = if (YuyuStrings.isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH
        DateFormat.getDateInstance(DateFormat.MEDIUM, locale).format(Date(it))
    }
}
