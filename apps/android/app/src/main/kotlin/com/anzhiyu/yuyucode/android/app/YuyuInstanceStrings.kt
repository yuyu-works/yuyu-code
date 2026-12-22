package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/**
 * Bilingual copy catalog for company server switching, full-page certificate verification,
 * and company security settings (kept separate from upstream-synced `YuyuStrings.kt`).
 */
object YuyuInstanceStrings {
    private val zh: Map<String, String> = mapOf(
        // Vocabulary and switcher
        "Server" to "服务器",
        "Servers" to "服务器",
        "Teams" to "团队",
        "Switch server…" to "切换服务器…",
        "Yuyu Code official service" to "${YuyuBrand.CHINESE_NAME} 官方服务",
        "Official service" to "官方服务",
        "Company server" to "公司服务器",
        "Company servers" to "公司服务器",
        "Company account" to "公司账号",
        "Company account on %@" to "%@的公司账号",
        "Add company server" to "添加公司服务器",
        "Add company server…" to "添加公司服务器…",
        "Manage servers…" to "管理服务器…",
        "Company server · No teams yet" to "公司服务器 · 还没有团队",
        "Company server · Not signed in" to "公司服务器 · 没登录",
        "Connecting…" to "正在连接…",
        "Sign in again" to "要重新登录",
        "Can’t connect" to "连不上",
        "This device is offline" to "这台设备没联网",
        "Certificate changed · Check again" to "证书变了，要重新核对",
        "Update Yuyu Code first" to "要先更新${YuyuBrand.CHINESE_NAME}",
        "Account turned off" to "账号停用了",
        "Company settings need an update" to "公司的安全设置要更新",
        "No company servers yet" to "还没有添加公司服务器",
        "Add the address from your company’s IT to use a company server." to
            "输入公司 IT 给的地址，就能使用公司服务器。",
        "Back to my computers" to "回到我的电脑",
        "My computers" to "我的电脑",
        "Switch back to use it" to "切回去就能用",

        // Step 1: Enter address
        "Not connected" to "还没连上",
        "Address" to "地址",
        "Change" to "改地址",
        "https://yuyu.example.com" to "https://yuyu.example.com",
        "The address from your company’s IT." to "公司 IT 给的地址。",
        "This only reads what the server shows everyone. Your account isn’t sent." to
            "这一步只读服务器公开的信息，不会发送你的账号。",
        "Next" to "下一步",
        "Cancel" to "取消",
        "Try again" to "再试一次",
        "Check again" to "再检查一次",
        "Connecting to %@…" to "正在连接 %@…",
        "%@ hasn’t answered yet…" to "%@ 还没回应…",
        "That’s not an address. Start with https://, like https://yuyu.example.com" to
            "这不是网址。以 https:// 开头，比如 https://yuyu.example.com",
        "Company server addresses start with https://." to "公司服务器的地址要以 https:// 开头。",
        "Enter only the server address without a username, password, or path." to
            "请只输入服务器地址，不要带用户名、密码或路径。",
        "Use the official service for Yuyu Code’s own address." to
            "官方地址请直接使用「官方服务」。",
        "Can’t reach %@. Check that you’re on your company’s network or VPN, and that the address is right." to
            "连不上 %@。看看是不是连着公司内网或 VPN，地址有没有写错。",
        "This address sends you somewhere else, so Yuyu Code stopped. Ask IT for the server’s exact address." to
            "这个地址会跳到别处，为了安全没有跟过去。找 IT 要服务器的正式地址。",
        "This isn’t a Yuyu Code company server. Check the address or ask IT." to
            "这个地址不是${YuyuBrand.CHINESE_NAME}的公司服务器。核对一下地址，或者问 IT。",
        "The server reports a different address from the one you entered, so Yuyu Code stopped. Ask IT for the exact address." to
            "服务器报的地址和你填的不一样，为了安全停下了。找 IT 核对正式地址。",
        "You’ve already added %@." to "已经加过%@了。",
        "Open %@" to "打开%@",
        "This server uses a newer format. Update Yuyu Code, then try again." to
            "这台服务器需要更新版本的${YuyuBrand.CHINESE_NAME}，更新后再试。",
        "This company server has no company sign-in set up yet. Ask IT to check it." to
            "这台公司服务器还没配置公司登录方式，找 IT 处理。",
        "Something went wrong on %@. It’s not on your side. Try again in a bit, and tell IT if it keeps happening." to
            "%@出了点问题。不是你这边的事。过一会儿再试；一直这样就找 IT。",

        // Step 2: Review server and certificate
        "Not signed in" to "还没登录",
        "Company" to "公司",
        "Sign-in" to "登录方式",
        "Company account, in your browser" to "公司账号，在浏览器里登录",
        "Separate from your Yuyu Code account." to "和${YuyuBrand.CHINESE_NAME}账号是两回事。",
        "Check the certificate" to "核对证书",
        "This server uses your company’s own certificate, which this device doesn’t know yet. Check it once to be sure it’s really your company’s server." to
            "这台服务器用的是公司自己的证书，这台设备还不认识。核对一次，确认连的是公司那台，不是别人冒充的。",
        "Certificate" to "证书",
        "Trusted by this device" to "这台设备信任这张证书",
        "Issued by %@, valid until %@." to "由 %1$@ 签发，%2$@ 到期。",
        "Fingerprint from the server" to "服务器给出的指纹",
        "Fingerprint from IT" to "IT 给你的指纹",
        "New fingerprint from IT" to "IT 给你的新指纹",
        "Get it in person, by phone or in a ticket, not from this page." to
            "当面、电话或工单里拿，别从这个页面复制。",
        "Paste the fingerprint from IT" to "粘贴 IT 给的指纹",
        "They match" to "两边一样",
        "They don’t match" to "不一样",
        "Don’t go on. This may not be your company’s server. Check with IT." to
            "不一样就别继续，可能连错了服务器。找 IT 确认。",
        "Need the full 64-character fingerprint." to "请粘贴完整的 64 位指纹。",
        "Invalid format" to "格式不对",
        "Check certificate" to "核对证书",
        "Certificate unchanged" to "证书没变",
        "Checked on %@. Valid until %@." to "%1$@ 核对过，%2$@ 到期。",
        "Done" to "完成",
        "No fingerprint?" to "没有指纹？",
        "Ask your company’s IT. Yuyu Code won’t trust a server you haven’t checked." to
            "找公司 IT 要。没核对过的服务器，${YuyuBrand.CHINESE_NAME}不会信任。",
        "Domain & validity" to "域名和有效期",
        "Issued to %@, valid until %@." to "签给 %1$@，%2$@ 到期。",
        "OK" to "对得上",
        "Paste" to "粘贴",
        "Clear" to "清空",
        "Copy details" to "复制详情",
        "Details" to "详情",
        "Hide details" to "收起详情",
        "Server ID" to "服务器编号",
        "Issuer" to "颁发者",
        "Valid" to "有效期",
        "%@ to %@" to "%1$@ 至 %2$@",
        "Full fingerprint (SHA-256)" to "完整指纹（SHA-256）",
        "Sign-in service" to "登录服务",
        "Minimum version" to "最低版本",

        // Disclosure cards
        "Internet use" to "连不连公网",
        "Off" to "不连",
        "On" to "会连",
        "No official service, public relays, marketplace or public updates" to
            "不连官方服务、公共中继、市场和公网更新",
        "Everything goes through your company’s network" to "要用的都走公司内网",
        "In-app refresh only" to "应用内刷新",
        "Push alerts are off on internal networks. Open the app to check for updates." to
            "内网不连外部推送，打开应用就会刷新。",
        "Models" to "模型",
        "Code" to "代码",
        "Who can recover team content" to "谁能恢复团队内容",
        "Members only" to "只有成员",
        "Each team decides" to "团队自己选",
        "Only members’ devices can open team content" to "只有成员的设备能打开团队内容",
        "Not your company, not the server’s admins." to "公司和服务器管理员都打不开。",
        "Teams can choose to let your company recover content" to "团队可以选择让公司恢复内容",
        "It takes two people to approve, goes to one chosen device, and is always on record. Before you join a team, you’ll see what it chose." to
            "要审批人和保管人两人同意，只恢复到指定的设备，每次都留记录。加入团队前，会告诉你这个团队选了什么。",
        "Your own content isn’t included" to "你的个人内容不在里面",
        "Your skills, prompts, memory and sessions never go up." to
            "技能、提示词、记忆和会话不会传上去。",
        "Nothing about your account is sent until you confirm." to
            "确认之前，不会发送你的账号和任何登录信息。",
        "Verify & continue" to "核对并继续",
        "Trust and sign in" to "信任这台，去登录",

        // Step 3: Signing in in browser
        "Sign in to your company account in your browser" to "在浏览器里登录公司账号",
        "Your browser opened %@. You’ll come back here when you’re done." to
            "浏览器打开了 %@。登录完会自动回到这里。",
        "Your browser opened your company’s sign-in page. You’ll come back here when you’re done." to
            "浏览器已打开公司登录页。登录完会自动回到这里。",
        "Signing in switches you to %@. Your own computers keep running, and you can switch back any time." to
            "登录后会切到%@。你自己的电脑照常运行，随时能切回来。",
        "Open browser again" to "重新打开浏览器",
        "Copy sign-in address" to "复制登录地址",
        "Sign-in cancelled" to "登录已取消",
        "You cancelled sign-in in your browser. Choose Try again whenever you’re ready." to
            "你在浏览器里取消了登录。准备好后点「再试一次」。",
        "Your browser didn’t come back within 10 minutes." to "等了 10 分钟，没等到浏览器回来。",
        "Seeing an error in your browser?" to "浏览器里显示出错了？",
        "Usually your company account isn’t set up for Yuyu Code yet, or it’s turned off. Ask IT, then try again." to
            "常见原因是公司账号还没开通${YuyuBrand.CHINESE_NAME}，或者被停用了。找 IT 处理好再试。",
        "Sign-in didn’t finish" to "登录没完成",
        "%@ didn’t accept this sign-in. Try again, and ask IT if it keeps happening." to
            "%@ 没收下这次登录。再试一次，还不行就找 IT。",

        // Company server home empty state
        "No teams here yet" to "这里还没有你的团队",
        "When someone sends you an invite link, open it to join." to "收到团队邀请链接后，点开就能加入。",
        "Signed in" to "已登录",
        "Internet off" to "不连公网",

        // Full-page problem states
        "Can’t connect to %@" to "连不上%@",
        "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile." to
            "看看是不是连着公司内网或 VPN。连不上的时候，${YuyuBrand.CHINESE_NAME}不会改走公网。",
        "%@’s certificate changed" to "%@的证书变了",
        "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing." to
            "可能是公司换了证书，也可能有人冒充。已经停下，没有发送你的账号。",
        "Get the new fingerprint from IT. You can go on only if it matches." to
            "找 IT 要新的指纹，两边一样才能继续。",
        "Fingerprint you trusted" to "上次信任的指纹",
        "Fingerprint received now" to "这次收到的指纹",
        "Trust new certificate" to "信任新证书，继续",
        "Not now" to "先不连",
        "This certificate isn’t for this address" to "这张证书不是给这个地址的",
        "It’s issued to %@, but you’re connecting to %@. This may be the wrong server, so Yuyu Code stopped and sent nothing." to
            "证书签给 %1$@，你连的是 %2$@。可能连错了服务器，已经停下，什么都没发送。",
        "Change address" to "改地址",
        "%@’s certificate has expired" to "%@的证书过期了",
        "It expired on %@. Ask IT to renew it, then try again. Yuyu Code stopped and sent nothing." to
            "%@ 到期。请 IT 换一张新证书，换好再试。已经停下，什么都没发送。",
        "%@’s certificate isn’t valid yet" to "%@的证书还没生效",
        "This device’s clock may be wrong. Check the date and time, then try again." to
            "可能是这台设备的时间不对。看看系统时间，再试一次。",
        "%@ needs version %@ or later. This device has %@. Your own computers and sessions aren’t affected." to
            "%1$@要求 %2$@ 或更新的版本，这台设备是 %3$@。你自己的电脑和会话不受影响。",
        "Your %@ sign-in expired" to "%@的登录过期了",
        "Your company asks you to sign in again from time to time. Choose Sign in and confirm in your browser." to
            "公司要求隔一阵重新登录。点「登录」，在浏览器里确认一下。",
        "Sign in to %@" to "登录%@",
        "Use your company account, in your browser." to "用公司账号在浏览器里登录。",
        "Sign in" to "登录",
        "Your %@ account is turned off" to "你在%@的账号停用了",
        "Your company account isn’t set up for Yuyu Code" to "你的公司账号还没开通${YuyuBrand.CHINESE_NAME}",
        "Ask IT to give your account access, then try again." to "找 IT 给你的账号开通，再试一次。",
        "Ask your company’s IT. Your own computers and sessions aren’t affected." to
            "找公司 IT 问问。你自己的电脑和会话不受影响。",
        "Sign out of company account" to "退出公司账号",
        "%@’s settings need an update" to "%@的安全设置要更新",
        "To stay safe, team actions are paused. Your own computers and sessions still work. Ask IT to fix it." to
            "为了安全，团队相关的操作先停下了。你自己的电脑和会话照常能用。找 IT 处理。",
        "This version is missing a safety feature your company requires" to
            "这个版本缺一项公司要求的安全功能",
        "Update Yuyu Code, then try again." to "更新${YuyuBrand.CHINESE_NAME}后再试。",
        "%@ is now a different server" to "%@上换了一台服务器",
        "It isn’t the one you trusted, so Yuyu Code stopped and sent nothing. Check with IT, then remove it and add it again." to
            "和你信任的那台不是同一台，已经停下，什么都没发送。找 IT 确认后，移除再重新添加。",
        "Remove this server…" to "移除这台服务器…",

        // Server info, switching, removal, managed device
        "Remove %@?" to "移除%@？",
        "This device forgets its certificate and your sign-in there. Nothing on the server is deleted. To use it again, you’ll add, check and sign in again." to
            "这台设备会忘掉它的证书和你在那里的登录。服务器上的东西不会删。以后要用，得重新添加、核对、登录。",
        "Remove" to "移除",
        "Switch to %@?" to "切换到%@？",
        "Active connections on your current server will disconnect. Your own computers and sessions stay saved." to
            "当前服务器的连接会先断开。你自己的电脑和会话都会保留，切回来就能继续用。",
        "Switch" to "切换",
        "Managed by your company · %@ only" to "公司管理的设备，只能用%@",
        "This device is managed by your company and can only use allowed company servers." to
            "这台设备由公司管理，只能使用允许的公司服务器。",
        "This device can only connect to %@." to "这台设备由公司管理，只能连 %@。",
        "Can’t load saved company server settings." to "读不到之前保存的公司服务器设置。",
        "To stay safe, public internet access is paused until you choose a server again." to
            "为了安全，先暂停了公网连接。重新选一台服务器就能继续用。",
        "Checked · %@" to "已核对 · %@",
        "Session expires in %d min" to "本次登录还剩约 %d 分钟",
        "Session expires soon" to "本次登录即将过期",
        "Company sign-ins last up to 15 minutes. When it expires, sign in again in your browser." to
            "公司登录最长有效 15 分钟，到期后再点「登录」确认即可。",
        "Admin" to "管理员",
        "Review certificate" to "核对证书",

        // Unavailable features on company server (no public internet)
        "This is a public link, so it wasn’t opened." to "这是公网链接，没有自动打开。",
        "Copy link" to "复制链接",
        "Company servers stay off the internet, so the marketplace isn’t available. Ask IT for plugins or skills." to
            "公司服务器不连公网，这里用不了市场。要装插件或技能，找公司 IT。",
        "Marketplace isn’t available here" to "这里用不了市场",
        "Your company manages updates." to "更新由公司管理。",
        "Official relays aren’t used on %@." to "在%@里不走官方中继。",
        "Short pairing codes aren’t used on company servers. Scan the QR code or paste a pairing link instead." to
            "公司服务器不走公网，不能用短配对码。请扫码或粘贴配对链接。",
        "Reports aren’t uploaded to the official service from a company server. Copy the diagnostic summary instead." to
            "公司服务器不连公网，不会上传报告到官方服务。可复制诊断摘要交给 IT。",
        "Unavailable on company server" to "公司服务器下不可用",
    )

    fun t(key: String): String =
        if (YuyuStrings.isChinese()) zh[key] ?: key else key

    fun tf(key: String, vararg args: Any?): String {
        return YuyuStrings.formatAppleTemplate(
            template = t(key),
            locale = YuyuStrings.activeLocale(),
            args = args,
        )
    }
}
