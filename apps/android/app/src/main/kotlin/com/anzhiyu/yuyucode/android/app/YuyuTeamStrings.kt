package com.anzhiyu.yuyucode.android.app

/**
 * Bilingual copy for teams, kept apart from the generated `YuyuStrings.kt` like that for company
 * servers. The English text is the key.
 */
object YuyuTeamStrings {
    private val zh: Map<String, String> = mapOf(
        // The list of computers and teams
        "Computers & teams" to "电脑和团队",
        "Computers" to "电脑",
        "%@ project" to "%@ 个项目",
        "%@ projects" to "%@ 个项目",
        "%@ waiting" to "%@ 台待核准",
        "Phone not approved yet" to "这台手机还没核准",
        "Paused for safety" to "已暂停以保安全",
        "Removed" to "已移出",
        // People and things without a name
        "Company account" to "公司账号",
        "the new member" to "新成员",
        "Unnamed team" to "未命名团队",
        "Project" to "项目",
        "You" to "你",
        // The home of a team
        "Nothing needs you here" to "这里没有需要你处理的",
        "%@ device is waiting for your approval" to "有 %@ 台设备等你核准",
        "%@ devices are waiting for your approval" to "有 %@ 台设备等你核准",
        "This phone isn’t approved yet" to "这台手机还没核准",
        "Read-only for now" to "现在只能看，不能改",
        "Can’t reach %@. This is what was saved at %@." to "连不上%@，下面是 %@ 存下来的内容。",
        "Can’t reach %@. This is what was saved on %@." to "连不上%@，下面是 %@存下来的内容。",
        "Can’t reach %@. It keeps trying on its own." to "连不上%@，会自己隔一会儿再试。",
        "the official service" to "官方服务",
        "Needs your approval" to "等你核准",
        "Projects" to "项目",
        "Team" to "团队",
        "%@’s phone" to "%@的手机",
        "%@’s computer" to "%@的电脑",
        "Your new phone" to "你的新手机",
        "Your new computer" to "你的新电脑",
        "Joined with a web link · %@" to "用网页链接加入 · %@",
        "Joined with an in-app invite link · %@" to "用应用里的邀请链接加入 · %@",
        "Requested %@" to "%@申请",
        "just now" to "刚刚",
        "%@ min ago" to "%@ 分钟前",
        "%@ h ago" to "%@ 小时前",
        "%@ d ago" to "%@ 天前",
        "You’re the lead · %@" to "你是负责人 · %@",
        "Led by %@ · %@" to "%@负责 · %@",
        "%@ person" to "%@ 人",
        "%@ people" to "%@ 人",
        "Members & approvals" to "成员与核准",
        "Team resources" to "团队资源",
        "%@ item" to "%@ 项",
        "%@ items" to "%@ 项",
        "Devices & security" to "设备与安全",
        "This phone is approved" to "这台手机已核准",
        "No projects yet" to "还没有项目",
        "Projects show up here once a lead adds you." to "负责人把你加进项目以后，会出现在这里。",
        // A phone that was not approved
        "Approve this phone to see your projects" to "核准这台手机，就能看到项目",
        "Scan it with a phone you’ve already approved." to "用你已经核准的手机扫一下就行。",
        "Check 3 groups of digits on a computer you’ve already approved." to "在你已经核准的电脑上核对 3 组数字就行。",
        "Check 3 groups of digits with the owner or an admin." to "和所有者或管理员核对 3 组数字就行。",
        "%@ project. Its name shows after approval." to "%@ 个项目，核准后显示名字",
        "%@ projects. Names show after approval." to "%@ 个项目，核准后显示名字",
        // A project
        "Project members" to "项目成员",
        "Project repository" to "项目仓库",
        "Active project resources" to "项目生效中的资源",
        "You’re the lead" to "你是负责人",
        "Lead" to "负责人",
        "Main branch %@" to "主分支 %@",
        "No repository registered yet." to "还没有登记项目仓库。",
        "No active skills or prompts on this project yet." to "这个项目还没有启用的技能或提示词。",
        "Change members, the repository or resources on a computer." to "改成员、仓库和资源，到电脑上操作。",
        "This project has no lead right now, so it’s read-only. The team owner can choose one." to
            "这个项目现在没有负责人，只能看。团队所有者可以指定一位。",
        "You’re no longer in this project" to "你不在这个项目里了",
        "Its content was cleared from this phone." to "它的内容已经从这台手机上清掉。",
        "Back to %@" to "回到%@",
        // Members, and devices that wait
        "Waiting for device approval" to "等待核准的设备",
        "Team members" to "团队成员",
        "%@ device" to "%@ 台设备",
        "%@ devices" to "%@ 台设备",
        "Needs device check" to "待核准设备",
        "Suspended" to "已停用",
        "Owner" to "所有者",
        "Admin" to "管理员",
        "Invite people, change roles, suspend or remove on a computer or on the web." to
            "邀请、改角色、停用和移出，到电脑或网页上操作。",
        // Resources
        "Skill" to "技能",
        "Prompt" to "提示词",
        "Team shared" to "团队通用",
        "Project only" to "项目专用",
        "No resources published in this scope yet." to "这里还没有发布过资源。",
        "This text isn’t on this phone yet." to "这台手机上还没有这段正文。",
        // Keys that are still to come
        "Waiting for its key" to "正在等密钥",
        "This project’s key hasn’t arrived" to "这个项目的密钥还没到",
        "Open a computer you’ve already approved. It hands the key over on its own." to
            "打开你已经核准的电脑，它会自动交过来。",
        "It arrives once any teammate on this project is online." to "项目里任何一位同事的设备在线，就会自动交过来。",
        "The key we received doesn’t work" to "收到的密钥打不开",
        "Updating the team’s keys fixes it, and nobody’s work is interrupted." to
            "更新一次团队密钥就能恢复，不影响同事手上的事。",
        "Older content is still filling in" to "较早的内容还在补",
        "It continues while your computer or a teammate’s device is online." to "你的电脑或同事的设备在线时，会接着补。",
        // Something about people or keys that everybody hears once
        "All devices were replaced for %@" to "%@的全部设备已更换",
        "Before you share anything important, call or meet to make sure it’s them." to
            "说重要的事之前，先打电话或者当面确认是本人。",
        "Ownership was transferred using company recovery" to "团队所有者已通过公司恢复完成交接",
        "The owner changed from %@ to %@. If this is news to you, ask your company’s IT." to
            "所有者从%@换成了%@。你不知道这件事的话，问问公司 IT。",
        "Got it" to "知道了",
        "Earlier notices" to "看过的提醒",
        // A team that ended for this phone
        "You were removed from %@" to "你已被移出「%@」",
        "This phone’s team keys and saved content were cleared. Your own computers, sessions and skills weren’t touched." to
            "这台手机上的团队密钥和缓存已经清理干净。你自己的电脑、会话和技能都没有受影响。",
        "Back to my computer" to "回到我的电脑",
        "Remove from list" to "从列表中移除",
        "Your access to %@ is suspended" to "你在%@的权限停用了",
        "This phone’s team keys were cleared. Ask the owner or an admin. Once you’re back, approve this phone again." to
            "这台手机上的团队密钥已经清掉。问问所有者或管理员。恢复以后，要重新核准这台手机。",
        "This phone was revoked" to "这台手机被注销了",
        "Its team keys were cleared. To use it again, approve it once more." to "团队密钥已经清掉。还要用，就重新核准一次。",
        "This phone forgets its certificate, your sign-in and its team keys. To use it again, you’ll add it, sign in and get approved again." to
            "这台手机会忘掉它的证书、登录和团队密钥。以后要用，得重新添加、登录，再核准一次。",
        // Paused for safety, and a server that is put back
        "%@ item couldn’t be verified" to "有 %@ 条数据无法验证",
        "%@ items couldn’t be verified" to "有 %@ 条数据无法验证",
        "We didn’t open it. Everything else is fine." to "没有打开它，别的内容不受影响。",
        "We didn’t open them. Everything else is fine." to "没有打开它，别的内容不受影响。",
        "Team actions are paused for safety" to "团队操作已暂停以保护安全",
        "The team record didn’t pass this phone’s safety check. You can still read what’s saved." to
            "团队记录没有通过这台手机的安全校验。存下的内容还能看。",
        "This project is paused for safety" to "这个项目已暂停以保护安全",
        "The project record didn’t pass this phone’s safety check. You can still read what’s saved." to
            "项目记录没有通过这台手机的安全校验。存下的内容还能看。",
        "Resync now" to "重新同步",
        "Checking again…" to "正在重新核对…",
        "It still doesn’t match" to "还是对不上",
        "Don’t approve devices on this phone for now. Send the details to your company’s IT." to
            "先别在这台手机上核准设备。把详情发给公司 IT。",
        "Copy details" to "复制详情",
        "Try again" to "再试一次",
        "The team record doesn’t match, so we stopped" to "团队记录对不上，已经停下",
        "The server’s record differs from what this phone checked before. It may have been restored from a backup, or someone may have changed it. Contact your company’s IT." to
            "服务器给的记录和这台手机以前核对过的不一样。服务器可能刚恢复过备份，也可能有人改过。联系公司 IT。",
        "View saved content" to "先看存下的内容",
        "Your company is restoring the server" to "公司正在恢复服务器",
        "You can read, but not change anything for now. It picks up on its own." to "这段时间只能看，不能改。恢复好了会自动继续。",
        // Devices
        "This phone" to "这台手机",
        "Approved %@" to "%@核准",
        "Approved by %@" to "由%@核准",
        "Approved device" to "已核准设备",
        "Device fingerprint" to "设备指纹",
        "My other devices" to "我的其他设备",
        "Computer" to "电脑",
        "Phone" to "手机",
        "No other devices" to "没有别的设备",
        "Approve one more, so losing this phone won’t lock you out." to "再核准一台，丢了手机也不怕回不来。",
        "Use a computer for recovery codes and ownership transfer." to "恢复码和转让所有者，到电脑上操作。",
        // The overview
        "Teams" to "团队",
        "Device" to "设备",
        "Approve %@’s phone" to "核准%@的手机",
        "Approve %@’s computer" to "核准%@的电脑",
        "Approve your new phone" to "核准你的新手机",
        "Approve your new computer" to "核准你的新电脑",
        "%@ · Check 3 groups of digits" to "%@ · 核对 3 组数字",
        "%@ · Scan" to "%@ · 扫码",
    )

    fun t(key: String): String = if (YuyuStrings.isChinese()) zh[key] ?: key else key

    /** [t] with the names, dates and numbers of [key] filled in. */
    fun tf(key: String, vararg args: Any?): String = fillPlaces(t(key), args)

    /** [one] for a single thing and [other] for any other number of them, with the number filled in. */
    fun count(number: Int, one: String, other: String): String = tf(if (number == 1) one else other, number)
}
