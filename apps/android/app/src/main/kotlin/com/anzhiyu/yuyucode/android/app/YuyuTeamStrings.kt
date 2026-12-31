package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/**
 * Bilingual copy for teams, kept apart from the generated `YuyuStrings.kt` like that for company
 * servers. The English text is the key.
 */
object YuyuTeamStrings {
    const val updateRequired =
        "This team uses a newer feature. Update Yuyu Code to open it again."
    const val hostedAccount =
        "Yuyu Code account"
    const val hostedRestoring =
        "The team is being restored"
    const val hostedRetry =
        "Try again later. Ask the team owner if it persists. If that doesn’t help, use “Report a problem”."
    const val hostedMismatch =
        "Nothing was sent. Choose “They don’t match” on the new device, request again and compare the numbers. If they still differ, ask the team owner, then use “Report a problem” if needed."
    const val hostedJoinMismatch =
        "This code no longer works. Request again and compare the numbers. If they still differ, ask whoever invited you, then use “Report a problem” if needed."
    const val hostedUnproven =
        "The request keys were deleted. Request again and check the security code. If this happens again, ask the team owner, then use “Report a problem” if needed."
    const val hostedChanged =
        "Team keys were removed from this phone. Don’t reuse this invite. Ask whoever invited you. If that doesn’t help, use “Report a problem”."
    const val hostedBadLink =
        "You haven’t joined. Don’t reuse this link. Ask whoever invited you. If that doesn’t help, use “Report a problem”."
    const val hostedStopped =
        "The server record differs from the one this phone checked. Contact the team owner. If that doesn’t help, use “Report a problem”."
    const val hostedPaused =
        "Don’t approve devices for now. Send the details to the team owner. If that doesn’t help, use “Report a problem”."
    const val hostedDiffers =
        "Not approved. Team actions are paused. Don’t retry. Send the details to the team owner. If that doesn’t help, use “Report a problem”."
    const val hostedNotMine =
        "Someone used your Yuyu Code account to add a device. Secure your account and contact the team owner. If you still need help, use “Report a problem”."
    const val hostedOwner =
        "Team ownership changed"
    const val hostedOwnerHelp =
        "The owner changed from %@ to %@. If you didn’t expect this change, contact the team owner. If that doesn’t help, use “Report a problem”."
    const val ownerOnly =
        "You’re the only member of this team. You can dissolve it under My account › Teams on the website without transferring ownership."
    const val owner =
        "You own this team. Transfer ownership to another member first. To dissolve the team, remove all other members, then go to My account › Teams on the website."
    const val hostedEmpty =
        "These projects will be empty. Only a project recovery code can reopen them."
    const val hostedUnsupported =
        "This version only supports invites from Yuyu Code."
    const val hostedRetryOne =
        "This can’t be done right now. Try again later. Ask the team owner if it persists. If that doesn’t help, use “Report a problem”."

    private val zh: Map<String, String> = mapOf(
        updateRequired to "这个团队用到了新版功能，更新鱼鱼 Code 后再打开",
        hostedAccount to "鱼鱼 Code 账号",
        hostedRestoring to "团队正在恢复",
        hostedRetry to "请稍后再试。仍有问题请联系团队所有者，还不行请用「报告问题」告诉我们。",
        hostedMismatch to "没有发送任何内容。请在新设备上选「对不上」，重新申请并核对数字。仍对不上请联系团队所有者，还不行请用「报告问题」告诉我们。",
        hostedJoinMismatch to "这组数字已失效。请重新申请并核对数字。仍对不上请联系邀请你的人，还不行请用「报告问题」告诉我们。",
        hostedUnproven to "已删除本次申请的密钥。请重新申请并核对安全码。再次遇到请联系团队所有者，还不行请用「报告问题」告诉我们。",
        hostedChanged to "已清除本机的团队密钥。请勿再用这份邀请。请联系邀请你的人，还不行请用「报告问题」告诉我们。",
        hostedBadLink to "你还没加入。请勿再用这条链接。请联系邀请你的人，还不行请用「报告问题」告诉我们。",
        hostedStopped to "服务器的记录和本机核对过的不一致。请联系团队所有者，还不行请用「报告问题」告诉我们。",
        hostedPaused to "请暂停批准设备，把详情发给团队所有者。还不行请用「报告问题」告诉我们。",
        hostedDiffers to "未批准，团队操作已暂停。请勿重试。请把详情发给团队所有者，还不行请用「报告问题」告诉我们。",
        hostedNotMine to "有人用你的鱼鱼 Code 账号添加设备。请立即检查账号安全并联系团队所有者。还需要帮助请用「报告问题」告诉我们。",
        hostedOwner to "团队所有者已变更",
        hostedOwnerHelp to "团队所有者已从 %@ 变为 %@。如果你不知道这次变更，请联系团队所有者，还不行请用「报告问题」告诉我们。",
        hostedEmpty to "这些项目将没有成员，只能用项目恢复码重新打开。",
        hostedUnsupported to "此版本只支持来自鱼鱼 Code 官方服务的邀请。",
        hostedRetryOne to "现在无法操作。请稍后再试。仍有问题请联系团队所有者，还不行请用「报告问题」告诉我们。",
        // The list of computers and teams
        "Company server invites aren’t supported in this version." to "这个版本暂不支持公司服务器的邀请。",
        "Computers & teams" to "电脑和团队",
        "Computers" to "电脑",
        "%@ project" to "%@ 个项目",
        "%@ projects" to "%@ 个项目",
        "%@ waiting" to "%@ 台待核准",
        "Phone not approved yet" to "这台手机还没核准",
        "Waiting for approval" to "等待核准",
        "Join with invite link…" to "用邀请链接加入…",
        "Paused for safety" to "已暂停以保安全",
        "Removed" to "已移出",
        // People and things without a name
        "Company account" to "公司账号",
        "the new member" to "新成员",
        "Unnamed team" to "未命名团队",
        "Project" to "项目",
        "You" to "你",
        // Leaving the team or one project
        "You can’t leave from this phone yet. Leave from a computer." to "暂时无法在手机上退出团队。请在电脑上退出。",
        "Leave team" to "退出团队",
        "Leave project" to "退出项目",
        "Leave the team “%@”?" to "退出团队「%@」？",
        "Leave the project “%@”?" to "退出项目「%@」？",
        "Confirm it’s you before leaving" to "退出前请确认是你本人",
        "You’ll leave all projects in this team. This phone will clear the team and project keys and saved content. You’ll need a new invitation to rejoin." to
            "你也会退出这个团队的所有项目。这台手机会清除该团队和项目的密钥及缓存。重新加入需要新的邀请。",
        "You’ll stay in the team. This phone will clear only this project’s keys and saved content. Ask a lead to add you back." to
            "你仍在团队里。这台手机只会清除该项目的密钥及缓存。重新加入需要请项目负责人把你加回来。",
        "Code on your computers, including undelivered changes, will be kept, but you may lose access to it in the app. To review or deliver your work first, cancel and use your computer." to
            "电脑上的代码和未交付的改动都会保留，但退出后可能无法再从应用里找到它们。要先检查或交付，请取消退出，去电脑上处理。",
        "These projects will be empty. Only a project recovery code or the company’s recovery key can reopen them." to
            "以下项目将不再有成员，只能用项目恢复码或公司的恢复密钥重新打开。",
        "You’re not in any projects in this team." to "你未加入这个团队的任何项目。",
        "Projects you’ll leave that will still have members" to "你退出后仍有成员的项目",
        "Member" to "成员",
        "%@ member" to "%@ 名成员",
        "%@ members" to "%@ 名成员",
        "Leave and keep code" to "退出并保留代码",
        ownerOnly to "团队里只有你一个人，不用转让。到官网「我的账号 › 团队」里解散它就行。",
        owner to "你是团队所有者。先把团队转让给另一位成员；想解散，先移出其他成员，再到官网「我的账号 › 团队」里解散。",
        "Dissolve on the website" to "去官网解散",
        "You’re the only lead. Make another member a lead on each affected project first." to
            "你是唯一的项目负责人，请先为每个受影响的项目指定另一名负责人。",
        "You’re the only member. Add another member and make them a lead, or leave the whole team." to
            "项目里只有你一人，请先添加其他成员并设为负责人，或退出整个团队。",
        "Membership has changed. Refresh and check the affected projects again." to "成员有变化，请刷新后重新核对受影响的项目。",
        "Couldn’t reach the server. Check your connection and try again." to "连不上服务器，请检查网络后再试。",
        "Couldn’t confirm whether you left. Refresh to check your access." to "还不能确认是否已退出，请刷新后查看。",
        "You’ve left. This phone will retry clearing the local data." to "已退出。这台手机会重试清理本地数据。",
        "You left the team." to "已退出团队。",
        "You left the project." to "已退出项目。",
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
        "Approve this phone" to "核准这台手机",
        "Approve this phone again" to "重新核准这台手机",
        "New phone? Approve it once more" to "换了手机，要重新核准一次",
        "Team keys don’t move with a backup. Scan it with your old phone, or check 3 groups of digits on a computer." to
            "团队密钥不会跟着备份搬过来。用旧手机扫一下，或者在电脑上核对 3 组数字。",
        "Waiting for approval · %@" to "等待核准 · %@",
        "Waiting for %@ · %@ min left" to "等%@核准 · 还剩 %@ 分钟",
        "Did the numbers match?" to "还差一步：数字对上了吗？",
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
        "Update team keys" to "更新团队密钥",
        "Updated too often. Try again later." to "更新得太频繁了，过一会儿再试。",
        "Waiting for a security update" to "等待安全更新",
        "You can read, but not change anything yet. It usually takes a few minutes." to "现在能看，暂时不能改。通常几分钟就好。",
        "The security update has been waiting for an hour" to "安全更新等了 1 小时还没做完",
        "Open an approved computer and leave it on for a few minutes. It finishes on its own." to
            "打开一台已核准的电脑，放几分钟就会自动完成。",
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
        "What this phone was before. It doesn’t work any more." to "这台手机以前的登记，已经用不了。",
        "Lost a phone? Revoke it here and it gets nothing new." to "手机丢了？在这里注销它，它就拿不到新内容了。",
        "Use a computer for recovery codes and ownership transfer." to "恢复码和转让所有者，到电脑上操作。",
        "All device keys are up to date." to "所有设备的密钥都是最新的。",
        "Scan to approve a device" to "扫码核准新设备",
        // Joining with an invitation: getting to its server
        "Team invite" to "团队邀请",
        "Paste an invite link" to "粘贴邀请链接",
        "Paste an invite link or an invite code." to "邀请链接、邀请码都能贴。",
        "Nothing changes, and nobody gets your phone, until you choose Join team." to
            "点「加入团队」之前，什么都不会改，也不会把这台手机交给别人。",
        "View invite" to "查看邀请",
        "This link is incomplete" to "这个链接不完整",
        "Copy the whole link, including the part after #." to "把整条链接复制过来，包括 # 后面的部分。",
        "Invite code isn’t valid" to "邀请码格式不正确",
        "Check that you pasted the full invite code and chose the matching server, then try again." to
            "请确认已完整粘贴邀请码并选择了对应的服务器，然后重试。",
        "Paste again" to "重新粘贴",
        "2 steps left" to "还差两步",
        "One step left" to "还差一步",
        "This invite is from %@" to "这条邀请来自 %@",
        "You haven’t used this server before. Check it, then sign in with your company account to see the invite." to
            "你还没用过这台服务器。先核对它，再用公司账号登录，就能看到邀请。",
        "Server checked. Sign in with your company account to see the invite." to
            "已经核对过这台服务器。用公司账号登录后，就能看到邀请。",
        "Check the server" to "核对服务器",
        "Review the invite" to "看邀请，决定加不加入",
        "Check server" to "去核对",
        "The link stays on this phone until you sign in." to "邀请链接留在这台手机上，登录之前不会发出去。",
        "You’re not connected to this invite’s server yet" to "还没连上这条邀请的服务器",
        "Ask whoever invited you for your company server’s address. You’ll come back here once it’s added." to
            "问邀请你的人要公司服务器的地址，添加好会自动回到这里。",
        "For a company team, ask whoever invited you for the server’s address. For any other team, sign in to Yuyu Code." to
            "公司的团队，问邀请你的人要服务器地址。别的团队，登录鱼鱼 Code 账号就能看到。",
        "Which server is this invite from?" to "这是哪台服务器的邀请？",
        "This invite isn’t from %@" to "这条邀请不在%@上",
        "It’s from a team on the official service. Switch back to your computer to see it. That signs you out of %@." to
            "它是官方服务上的团队发的。先回到你的电脑，就能看到邀请。切回去会退出%@，再用时要重新登录。",
        "Your company’s settings don’t allow this invite" to "公司的设置不让打开这条邀请",
        "Ask your company’s IT." to "找公司 IT 问一下。",
        "Sign in to Yuyu Code first" to "先登录鱼鱼 Code 账号",
        "Then you’ll see the invite." to "登录以后，就能看到邀请。",
        // Joining with an invitation: what it is to
        "Loading invite…" to "正在读邀请…",
        "Expires in %@ h" to "%@ 小时后过期",
        "Expires in %@ min" to "%@ 分钟后过期",
        "Expiring soon" to "快过期了",
        "%@ invited you to %@" to "%@邀请你加入%@",
        "Check that you know this person and this server before you decide." to "先核对是不是你认识的人和服务器，再决定。",
        "The inviter" to "邀请人",
        "Invited by" to "邀请人",
        "Only members’ devices. Not the server, not your company." to "只有成员的设备，服务器和公司都不能",
        "Your company can recover it: two people approve, it goes to one chosen device, and it’s always on record." to
            "公司可以恢复：要两人同意，只恢复到指定的设备，每次都留记录",
        "Verified against the team record" to "已核对邀请人与团队记录",
        "Not checked yet. You’ll confirm it after approval." to "未经核对，核准后再确认一次",
        "After you join" to "加入以后",
        "Your computer is never handed over to anyone" to "你的电脑不会交给任何人",
        "Every task waits for your review and confirmation before running on your computer." to
            "每个任务都要你在自己电脑上核对，点了「在这台电脑运行」才会开始。",
        "Your own skills, prompts, memory and sessions stay private" to "个人的技能、提示词、记忆和会话不会带进团队",
        "The team can’t see or change them." to "团队看不到，也不会被改。",
        "Task details unlock once %@ checks your device" to "%@核对你的设备以后，才看得到任务内容",
        "You’ll see shared skills and prompts once %@ checks your device" to "%@核对你的设备以后，才看得到共享的技能和提示词",
        "Until then, only IDs and status are shown." to "在那之前只有编号和状态。",
        "Join team" to "加入团队",
        "The team’s keys are updating. You’ll join once that’s done." to "团队正在更新密钥，做完会接着加入。",
        // Joining with an invitation: what came of it
        "You didn’t join %@" to "没有加入%@",
        "Nothing changed on this phone." to "这台手机什么都没改。",
        "This invite doesn’t work anymore" to "这条邀请用不了了",
        "It may have expired, been withdrawn or used, or be for another account. Ask whoever invited you for a new one." to
            "可能过期、被撤回或者用过了，也可能是发给别的账号的。请邀请你的人再发一条。",
        "Can’t find this invite" to "找不到这条邀请",
        "Check that you chose the right server. If you did, ask whoever invited you for a new one." to
            "看看服务器选对没有。选对了，就请邀请你的人再发一条。",
        "You’re already in this team" to "你已经在团队里了",
        "You don’t need to join again." to "不用重复加入。",
        "Open %@" to "打开%@",
        "Can’t reach the server" to "连不上服务器",
        "Check your connection and try again. The invite link is still valid." to
            "网络暂时连不上，链接本身没失效。检查网络后再试。",
        "Something went wrong on the server" to "服务器出了点问题",
        "Try again in a bit, and ask IT if it keeps happening." to "过一会儿再试；一直这样就找 IT。",
        "This invite doesn’t match the team on the server" to "这条邀请和服务器上的团队对不上",
        "We stopped, and you haven’t joined. Don’t use this link again. Tell whoever invited you and your company’s IT." to
            "已经停下，你没有加入。别再点这条链接，告诉邀请你的人和公司 IT。",
        // Doing something about a team, step by step
        "Can’t reach %@. This picks up once you’re back." to "连不上%@，连上以后接着来。",
        "Not now" to "以后再说",
        "That was too quick" to "点得太快了",
        "Try again in a bit." to "过一会儿再试。",
        "That was too quick. Try again in a bit." to "点得太快了，过一会儿再试。",
        "This phone can’t store team keys right now" to "这台手机暂时存不了团队密钥",
        "Restart it and try again. If that doesn’t help, use a computer for now." to
            "重启手机再试一次。还不行就先在电脑上用。",
        "This can’t be done right now" to "现在做不了这一步",
        "Try again in a bit, and ask your company’s IT if it keeps happening." to "过一会儿再试，一直这样就找公司 IT。",
        "This can’t be done right now. Try again in a bit, and ask your company’s IT if it keeps happening." to
            "现在做不了这一步。过一会儿再试，一直这样就找公司 IT。",
        "Someone else just changed the team. Try once more." to "刚才有别人也在改团队。再点一次。",
        "To keep things safe, sign in to this server again, then try once more." to
            "为了安全，请重新登录这台服务器，再试一次。",
        "%@ minute left" to "还剩 %@ 分钟",
        "%@ minutes left" to "还剩 %@ 分钟",
        "%@ hour left" to "还剩 %@ 小时",
        "%@ hours left" to "还剩 %@ 小时",
        "%@ %@ min left." to "%@还剩 %@ 分钟。",
        "Today %@" to "今天 %@",
        "Reminded %@" to "%@提醒过",
        // People and devices inside of a sentence
        "phone" to "手机",
        "computer" to "电脑",
        "your other phone" to "你的另一台手机",
        "your computer" to "你的电脑",
        "the team owner" to "团队所有者",
        "an admin" to "管理员",
        "the team owner or an admin" to "团队所有者或管理员",
        "its lead" to "项目负责人",
        "%@ (%@)" to "%@（%@）",
        "Group %@" to "第 %@ 组",
        // What a page says about a device or a team
        "Server" to "服务器",
        "Kind" to "类型",
        "Account" to "账号",
        "Requested" to "申请时间",
        "Joined with" to "怎么加入",
        "Web link" to "网页链接",
        "Open invite" to "公开邀请",
        "Invite link in the app" to "应用里的邀请链接",
        "Checking with" to "核对的人",
        "Their device" to "对方用的设备",
        "Approved by" to "核准你的人",
        "Who can decrypt" to "谁能解密内容",
        "Only members’ devices" to "只有成员的设备",
        "Your company can recover it. Two people must approve." to "公司可以恢复，要两人同意",
        "Company recovery key fingerprint" to "公司恢复密钥指纹",
        "It should match the one your IT published." to "和 IT 公布的一样才对。",
        // Getting this phone in: a code to scan, or somebody to wait for
        "Scan this with your other phone" to "用你的另一台手机扫一下",
        "On that phone, open %@ and tap Scan at the top." to "在那台手机上打开%@，点最上面的「扫码」。",
        "Use a security code instead" to "改用安全码",
        "Good for 48 hours. You can leave this page." to "48 小时内有效，可以先离开这一页。",
        "Approval code. Scan it with another device." to "核准码，用另一台设备扫描",
        "This phone’s fingerprint" to "这台手机的指纹",
        "Start the check on your computer" to "在电脑上开始核对",
        "Start the check on your other phone" to "在另一台手机上开始核对",
        "Open Members & approvals in %@, find this phone and choose Start security check." to
            "打开%@的「成员与核准」，找到这台手机，点「开始安全码核对」。",
        "On that phone, open %@, tap Scan at the top, then Use a security code instead." to
            "在那台手机上打开%@，点最上面的「扫码」，再点「改用安全码」。",
        "Don’t have any of them?" to "这些设备都不在手上？",
        "Waiting for %@…" to "等%@…",
        "I’ve asked to join %@. Please approve my phone in Yuyu Code, under Members & approvals." to
            "我申请加入%@了，麻烦在鱼鱼 Code 的「成员与核准」里核准我的手机。",
        "Waiting for %@ to approve this phone" to "等%@核准这台手机",
        "%@ only needs to tap once. There’s no code to check. You can leave, and this page updates when it’s done." to
            "%@点一下就好，不用核对数字。可以先离开，好了这里会变。",
        "You’ll check 3 groups of digits together, on a call or in person. Agree on a time first." to
            "你们要一起核对 3 组数字，打电话或者当面都行。先约个时间。",
        "Remind %@" to "提醒%@",
        "Send a reminder" to "提醒对方",
        "Can’t reach %@. Your request is still there and picks up once you’re back." to
            "连不上%@。申请还在，连上以后接着等。",
        // Getting this phone in: comparing digits
        "Choose who you’re checking with" to "选正在和你核对的人",
        "Check with %@" to "和%@核对",
        "%@ is ready to check" to "%@在等你核对",
        "Make sure it’s the one in front of you. Once the code shows, you can’t switch to another device." to
            "确认是你手边这台，再显示数字。显示以后，就不能换别的设备核对了。",
        "Call or meet first and make sure it’s %@. Once the code shows, you can’t switch to someone else." to
            "先打电话或者当面，确认是%@本人，再显示数字。显示以后，就不能换人核对了。",
        "Show 3-group security code" to "显示 3 组安全码",
        "Waiting for %@ to approve…" to "等%@核准…",
        "They match" to "对上了",
        "They don’t match" to "对不上",
        "Waiting for %@… %@ min left" to "等%@核对… 还剩 %@ 分钟",
        "Read these 3 groups to %@" to "把这 3 组数字念给%@",
        "Read them on a call or in person. Don’t send a screenshot. Once %@ says they all match, tap “They match”." to
            "打电话或者当面念，不要截图发过去。%@说都对上了，再点「对上了」。",
        "This page moves on once %@ approves." to "%@点了核准，这里会自己往下走。",
        "It’s been a while. Check with %@ before you tap." to "隔得有点久了，先问一声%@再点。",
        "Enter these 3 groups on your other phone" to "把这 3 组数字填到另一台手机上",
        "Enter them in order. When that phone says it’s approved, come back and tap “They match”." to
            "按顺序填。那台手机说核准好了，再回来点「对上了」。",
        "This page moves on once it’s approved on that phone." to "那边核准好，这里会自己往下走。",
        "It’s been a while. Check that your other phone says it’s approved before you tap." to
            "隔得有点久了，先看看那台手机上是不是核准好了，再点。",
        "Enter these 3 groups on your computer" to "把这 3 组数字填到电脑上",
        "Enter them in order. When your computer says it’s approved, come back and tap “They match”." to
            "按顺序填。电脑说核准好了，再回来点「对上了」。",
        "This page moves on once it’s approved there." to "电脑那边核准好，这里会自己往下走。",
        "It’s been a while. Check that your computer says it’s approved before you tap." to
            "隔得有点久了，先看看电脑上是不是核准好了，再点。",
        // Getting this phone in: whose team it is
        "Confirm this team" to "再确认一次团队信息",
        "You joined with a web link, so these couldn’t be checked at first. Now they have been. Take a look." to
            "你是用网页链接加入的，加入前这些没法核对。现在核对过了，看看对不对。",
        "These couldn’t be checked before the approval. Now they have been. Take a look." to
            "核准之前，这些没法核对。现在核对过了，看看对不对。",
        "Confirm and keep access" to "确认无误，继续使用",
        "Not my team" to "不是我要加的团队",
        "Leave %@?" to "退出%@？",
        "This phone’s team keys are cleared. Your own computers and sessions aren’t affected." to
            "这台手机上的团队密钥会清掉。你自己的电脑和会话不受影响。",
        "Leave and clear" to "退出并清理",
        "Before you joined" to "加入前",
        "Now" to "现在",
        "None" to "没有",
        // Getting this phone in: how a request ended, and asking again
        "This check timed out" to "这次核对超时了",
        "The code works for 10 minutes. Agree on a time, then request again." to "数字 10 分钟内有效。约好时间，重新申请一次。",
        "This request expired" to "这次申请过期了",
        "Nobody approved it within 48 hours. You don’t need to join again. Just request once more." to
            "48 小时内没人核准。不用重新加入，再申请一次就行。",
        "You declined this phone on another device" to "你在另一台设备上拒绝了这台手机",
        "%@ didn’t approve this phone" to "%@没有核准这台手机",
        "Check with them first. You can request again if you need to." to "先问问对方。需要的话可以再申请一次。",
        "Stopped. This phone didn’t join." to "停下了，没有加入",
        "These numbers no longer work, and this phone got nothing. Request again and check once more. If they still don’t match, tell your company’s IT." to
            "这次的数字作废了，这台手机什么都没拿到。重新申请，再核对一次。再对不上，就告诉公司 IT。",
        "Couldn’t confirm which device approved this phone" to "没能确认是谁核准了这台手机",
        "So the approval wasn’t accepted, and the keys of this request were deleted from this phone. Request again, then check the security code. If it happens again, contact your company’s IT." to
            "所以没有接受，这次申请的密钥也从这台手机删掉了。重新申请，再核对安全码。要是又碰到，联系公司 IT。",
        "Team details changed since you joined" to "团队信息和加入前不一样",
        "We stopped and cleared this phone’s team keys. Don’t use this invite again. Tell whoever invited you and your company’s IT." to
            "已经停下，这台手机上的团队密钥也清掉了。别再用这条邀请，告诉邀请你的人和公司 IT。",
        "Request again" to "重新申请",
        "5 of your devices are already waiting" to "你有 5 台设备在等核准",
        "Withdraw the ones you don’t need, then request again." to "先撤回不用的，再来申请这台。",
        "View requests" to "看看是哪几台",
        "Withdraw request" to "撤回申请",
        "Continue" to "继续",
        "You’ve reached the device limit in %@" to "你在%@的设备满了",
        "Each person can have 20. Revoke one you don’t use on an approved device or on the web, then request again." to
            "一个人最多 20 台。在已核准的设备或网页上注销一台不用的，再来申请。",
        "This invite is no longer valid" to "这条邀请失效了",
        "It expired or was withdrawn. Ask whoever invited you for a new one." to "过期了，或者被撤回了。请邀请你的人再发一条。",
        "This phone is already on the device list" to "这台手机已经在设备名单上",
        "Its keys were deleted, so that entry doesn’t work any more. Revoke it, then request again and check once more." to
            "上次的密钥已经删掉了，名单上那台用不了。先注销它，再重新申请，核对一次。",
        // Getting this phone in without any other device
        "Don’t have your old devices?" to "旧设备都不在手上了？",
        "Revoke them first, then check a security code with the owner or an admin." to
            "先把它们注销，再请所有者或管理员核对安全码。",
        "Revoke this one and request again" to "注销这台，重新申请",
        "Revoke these %@ and request again" to "注销这 %@ 台，重新申请",
        "Keep looking" to "再找找",
        "Use your team recovery code" to "要用团队恢复码找回",
        "Install Yuyu Code on a computer, open Devices & security in %@ and choose Recover team with recovery code. Then approve this phone from that computer." to
            "在一台电脑上装鱼鱼 Code，打开%@的「设备与安全」，点「用恢复码找回团队」。找回以后，再用那台电脑核准这台手机。",
        "Don’t have the recovery code either?" to "恢复码也没了？",
        "If only members can decrypt this team, nobody can recover it. If your company can, ask your IT." to
            "只有成员能解密的团队，谁都恢复不了。公司可以恢复的团队，去找 IT。",
        // Letting in another device
        "The team’s keys are updating. Approval continues when that’s done." to "团队正在更新密钥，做完会接着核准。",
        "Approve this %@?" to "核准这台%@？",
        "Approve %@’s phone?" to "核准%@的手机？",
        "Approve %@’s computer?" to "核准%@的电脑？",
        "Once approved, it joins %@ as you. First check 3 groups of digits, with both devices in front of you." to
            "核准以后，它会用你的账号进%@。先核对 3 组数字，两台设备都要在手边。",
        "Once approved, it can open what’s in %@. First check 3 groups of digits with %@, on a call or in person." to
            "核准以后，它就能打开%@的内容。先和%@核对 3 组数字，打电话或者当面都行。",
        "Start security check" to "开始安全码核对",
        "Not mine" to "不是我的",
        "Decline" to "拒绝",
        "Start once you’re on the call. You’ll have 10 minutes." to "打通电话再点开始，10 分钟内要核对完。",
        "All of %@’s earlier devices were revoked. Make sure it’s really them before you check." to
            "%@之前的设备都注销了。先确认真的是本人，再核对。",
        "It’s quickest on the computer that sent the invite. Here you’ll check 3 groups of digits." to
            "在发邀请的那台电脑上点一下最快。在这里要核对 3 组数字。",
        "Waiting for the code…" to "等新%@显示数字…",
        "Waiting for %@’s code…" to "等%@显示数字…",
        "On the new %@, open %@ and choose Show 3-group security code." to "在新%@上打开%@，点「显示 3 组安全码」。",
        "Ask them to open %@ and tap Show 3-group security code." to "让对方打开%@，点「显示 3 组安全码」。",
        "Confirm it’s you before approving this device" to "确认是你本人，再核准这台设备",
        "Set a screen lock first" to "先给手机设个锁屏密码",
        "Open Settings" to "去设置",
        "Enter what the new %@ shows" to "照着新%@填进来",
        "Type what %@ reads out" to "听%@念，填进来",
        "Enter the 3 groups in order. You can’t skip this." to "按顺序填 3 组数字，不能跳过。",
        "Ask them to read the 3 groups in order. You can’t skip this." to "请对方按顺序念 3 组数字，不能跳过。",
        "Approving…" to "正在核准…",
        "They really don’t match" to "数字确实不一样",
        "Group %@ doesn’t match. Look at the new %@ again, in case you mistyped it." to
            "第 %@ 组不一样。再看一眼新%@，是不是填错了。",
        "Group %@ doesn’t match. Ask them to read it again, in case you misheard." to
            "第 %@ 组不一样。请对方再念一遍，看看是不是听错了。",
        "All 3 groups match" to "3 组都对上了",
        "A match moves you to the next group." to "对上一组，自动到下一组。",
        "Approve this %@" to "核准这台%@",
        // How letting in a device ended
        "Approved" to "核准好了",
        "Now choose “They match” on the new %@. Then it can open %@." to "回到新%@上点「对上了」，它就能打开%@了。",
        "Tell %@ the numbers match, so they can tap “They match”. After that, their %@ can open %@." to
            "告诉%@：数字都对上了，可以点「对上了」。点了以后，那台%@才能打开%@。",
        "Your new %@ can open %@. Older content fills in over time." to "新%@能打开%@了。较早的内容会慢慢补齐。",
        "Next" to "下一台",
        "Still using your old phone?" to "旧手机还在用吗？",
        "If not, revoke it, so nobody can open %@ with it." to "不用了就注销它，免得丢了以后还能打开%@。",
        "Still using it" to "还在用",
        "Revoke old phone" to "注销旧手机",
        "Revoke this phone" to "注销这台手机",
        "The numbers don’t match. Not approved." to "数字对不上，没有核准",
        "That %@ got nothing. Choose “They don’t match” on it, then request again and check once more. If they still don’t match, tell your company’s IT." to
            "那台%@什么都没拿到。在它上面点「对不上」，再重新申请，核对一次。再对不上，就告诉公司 IT。",
        "That %@ got nothing. Ask %@ to tap “They don’t match”, then request again and check once more. If they still don’t match, tell your company’s IT." to
            "那台%@什么都没拿到。请%@点「对不上」，再重新申请，核对一次。再对不上，就告诉公司 IT。",
        "The check timed out. Open %@ in Yuyu Code, tap Request again, then let me know." to
            "刚才的核对超时了。打开鱼鱼 Code 的%@，点「重新申请」，好了告诉我。",
        "It wasn’t finished within 10 minutes, so it no longer counts. Choose Request again on the new %@ and start over." to
            "10 分钟内没核对完，这次作废了。在新%@上点「重新申请」，再来一次。",
        "It wasn’t finished within 10 minutes, so it no longer counts. Ask %@ to request again, and start once you’re on the call." to
            "10 分钟内没核对完，这次作废了。请%@重新申请一次，打通电话再开始。",
        "Not approved" to "没有核准",
        "Someone used your company account to add a device. Change your company password, then tell your IT." to
            "有人用你的公司账号申请了一台新设备。先改公司账号的密码，再告诉公司 IT。",
        "%@ already approved it" to "%@已经核准了",
        "You already approved it on another device" to "你在另一台设备上核准过了",
        "You’re already checking it on another device" to "你正在另一台设备上核对它",
        "You’re already checking with %@ on another device" to "你正在另一台设备上和%@核对",
        "%@ is already checking with %@" to "%@正在和%@核对",
        "This phone can’t check a code with it any more" to "这台手机不能再和它核对安全码了",
        "Scan its code to go on, or request again on the new device." to "扫它的码接着核准，或者在新设备上重新申请。",
        "The project this person would join has changed, so nothing was approved. Check the one shown now, then approve again." to
            "要加入的项目和刚才写的不一样了，所以没有核准。看清楚现在写的项目，再核准一次。",
        "This request is gone" to "这条申请已经没了",
        "It was withdrawn, or it expired." to "对方撤回了，或者过期了。",
        "You can’t approve devices any more" to "你不能核准设备了",
        "Ask the team owner or another admin." to "请团队所有者或别的管理员来。",
        "This invite includes a project, so %@ needs to approve it." to "这条邀请带了项目，要%@来核准。",
        "%@ requested again" to "%@重新申请了",
        "The earlier request no longer counts. Check the new one from the start." to "刚才那条作废了，从新的那条重新核对。",
        "Open new request" to "看新的申请",
        "Check" to "核对",
        "Scan" to "扫码",
        // Scanning the code of another device
        "Scan the code on your new device" to "扫新设备上的二维码",
        "Open %@ there and request approval to show it." to "在新设备上打开%@，申请核准以后会出现。",
        "No camera access. You can use a security code instead." to "没有相机权限。可以改用安全码。",
        "This device can’t scan codes. You can use a security code instead." to "这台设备用不了扫码。可以改用安全码。",
        "It joins %@ as you and sees the projects you can see." to "它会用你的账号进%@，看到你能看到的项目。",
        "The same fingerprint is next to the code on the new device." to "新设备的二维码旁边有同一串指纹，可以对一下。",
        "Approve" to "核准",
        "That’s not an approval code" to "这不是核准码",
        "On the new device, open Devices & security in %@ and scan the code there." to
            "在新设备上打开%@的「设备与安全」，扫那里的二维码。",
        "Scan again" to "再扫一次",
        "This isn’t your device" to "这不是你的设备",
        "Scanning only approves your own devices. For someone else’s, check a security code." to
            "扫码只能核准你自己的设备。别人的设备要核对安全码。",
        "Check a security code" to "去核对安全码",
        "This code is for %@" to "这是%@的核准码",
        "Switch to %@" to "切到%@",
        "This code has expired" to "这个码过期了",
        "Scan the code the new device shows now. If there isn’t one, tap Request again there." to
            "扫新设备上现在显示的码。没有码就在那边点「重新申请」。",
        "This device doesn’t match its request" to "这台设备和登记的不一样",
        "Not approved, and team actions are paused. Don’t try again. Send the details to your company’s IT." to
            "没有核准，团队操作也先停了。不要再试，把详情发给公司 IT。",
        "Its code no longer works" to "它的核准码用不了了",
        "This request is already being checked with a security code. Finish that check, or request again on the new device." to
            "这条申请已经在核对安全码。接着把数字核对完，或者在新设备上重新申请。",
        // Taking a device out
        "Revoke this %@?" to "注销这台%@？",
        "It gets nothing new, and clears what it saved as soon as it’s online. Team keys update on their own. If you find it, approve it again." to
            "它拿不到新内容了，一联网就会清掉存下的。团队密钥也会自动更新。找回来的话，要重新核准。",
        "Revoke" to "注销",
        "This is your last approved device" to "这是你最后一台核准过的设备",
        "After this, you’ll need the owner or an admin to check a security code with you." to
            "注销以后，要找所有者或管理员核对安全码才能回来。",
        "After this, you’ll need the team recovery code to get back in. Make sure you have it." to
            "注销以后，要用团队恢复码才能回来。先确认恢复码在手边。",
        "Revoke anyway" to "仍然注销",
        "Confirm it’s you before revoking this device" to "确认是你本人，再注销这台设备",
        "Revoking…" to "正在注销",
        "Revoked" to "注销好了",
        "You’re also in %@. Revoke this %@ there too." to "你还在%@。这台%@在那边也要注销一次。",
        "Go to %@" to "去%@",
        // The overview
        "%@ decisions recorded" to "%@ 条拍板留痕",
        "Teams" to "团队",
        "Device" to "设备",
        "Approve %@’s phone" to "核准%@的手机",
        "Approve %@’s computer" to "核准%@的电脑",
        "Approve your new phone" to "核准你的新手机",
        "Approve your new computer" to "核准你的新电脑",
        "%@ · Check 3 groups of digits" to "%@ · 核对 3 组数字",
        "%@ · Scan" to "%@ · 扫码",
        "Approved %@’s phone" to "核准了%@的手机",
        "Approved %@’s computer" to "核准了%@的电脑",
        "Approved your new phone" to "核准了你的新手机",
        "Approved your new computer" to "核准了你的新电脑",
        "Didn’t approve %@’s phone" to "没有核准%@的手机",
        "Didn’t approve %@’s computer" to "没有核准%@的电脑",
        "Didn’t approve your new phone" to "没有核准你的新手机",
        "Didn’t approve your new computer" to "没有核准你的新电脑",
        // The company account, and its server without a team
        "When someone sends you an invite link, open it to join." to "收到团队邀请链接后，点开就能加入。",
        "Account ID" to "账号 ID",
        "The person inviting you may ask for this." to "邀请你的人可能会要。",
    )

    fun t(key: String): String = if (YuyuStrings.isChinese()) zh[key] ?: key else key

    /** [t] with the names, dates and numbers of [key] filled in. */
    fun tf(key: String, vararg args: Any?): String = fillPlaces(t(key), args)

    internal fun computerReview(tasks: Boolean = YuyuBrand.TEAM_TASKS): String? =
        if (tasks) t("Every task waits for your review and confirmation before running on your computer.") else null

    internal fun deviceApproval(inviter: String, tasks: Boolean = YuyuBrand.TEAM_TASKS): String = tf(
        if (tasks) "Task details unlock once %@ checks your device"
        else "You’ll see shared skills and prompts once %@ checks your device",
        inviter,
    )

    // The phone's leave preview cannot confirm a running task.
    internal val leaveCode: String get() = t(
        "Code on your computers, including undelivered changes, will be kept, but you may lose access to it in the app. To review or deliver your work first, cancel and use your computer.",
    )

    // These are the same words in English as others that are not the same in Chinese.

    /** The project that somebody joins along with the team. */
    val invitedProject: String get() = if (YuyuStrings.isChinese()) "一起加入的项目" else "Project"

    /** The same to the one who joins. */
    val projectToJoin: String get() = if (YuyuStrings.isChinese()) "加入的项目" else "Project"

    val declineInvite: String get() = if (YuyuStrings.isChinese()) "不加入" else "Decline"

    val companySignInStep: String get() = if (YuyuStrings.isChinese()) "登录公司账号" else "Sign in"

    /** [one] for a single thing and [other] for any other number of them, with the number filled in. */
    fun count(number: Int, one: String, other: String): String = tf(if (number == 1) one else other, number)
}
