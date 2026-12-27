package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/**
 * Bilingual copy for company servers, certificates and company security settings, kept apart from
 * the generated `YuyuStrings.kt`. The English text is the key.
 */
object YuyuInstanceStrings {
    private val zh: Map<String, String> = mapOf(
        // Servers and the computer list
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
        "Can’t connect · %@" to "连不上 · %@",
        "Something went wrong" to "出了点问题",
        "This device is offline" to "这台设备没联网",
        "Certificate changed · Check again" to "证书变了，要重新核对",
        "Certificate problem" to "证书有问题",
        "Now a different server" to "换了一台服务器",
        "Account turned off" to "账号停用了",
        "No access" to "不能再用了",
        "Can’t confirm sign-in" to "没法确认登录",
        "Company settings need an update" to "公司的安全设置要更新",
        "Not allowed by your company" to "公司不允许使用",
        "Choose a server" to "选一台服务器",
        "No company servers added yet" to "还没有添加公司服务器",
        "Add one using the address or QR code from your company’s IT." to
            "拿到公司 IT 给的地址或二维码后，可以在这里添加。",
        "Certificate: Checked · %@" to "证书：已核对 · %@",
        "Back to my computer" to "回到我的电脑",
        "My computers" to "我的电脑",
        "Switch back to use it" to "切回去就能用",
        "Switch" to "切换",
        "Internet off" to "不连公网",
        "Signed in" to "已登录",

        // Adding a server: the address
        "Not connected" to "还没连上",
        "Address" to "地址",
        "Change" to "改地址",
        "The address from your company’s IT." to "公司 IT 给的地址。",
        "This only reads what the server shows everyone. Your account isn’t sent." to
            "这一步只读服务器公开的信息，不会发送你的账号。",
        "Have setup text or a QR code?" to "有配置文字或二维码？",
        "Setup text" to "配置文字",
        "Paste the setup text from IT" to "粘贴 IT 发来的配置文字",
        "Yuyu Code can’t read this setup text. Paste all of it, exactly as IT sent it." to
            "这段配置读不懂。把 IT 发来的整段原样粘贴过来。",
        "Yuyu Code can’t read this QR code. Scan the one from your company’s IT." to
            "这个二维码读不懂。扫公司 IT 给的那个。",
        "Scan QR code" to "扫码",
        "Point the camera at the QR code from IT" to "把镜头对准 IT 给的二维码",
        "No camera access. You can paste the setup text from IT instead." to
            "没有相机权限。可以粘贴 IT 发来的配置文字。",
        "Camera scan isn’t available on this device. Paste the setup text from IT instead." to
            "这台设备用不了扫码，可以粘贴 IT 发来的配置文字。",
        "Allow camera" to "允许使用相机",
        "Next" to "下一步",
        "Cancel" to "取消",
        "Try again" to "再试一次",
        "Check again" to "再检查一次",
        "Connecting to %@…" to "正在连接%@…",
        "%@ hasn’t answered yet…" to "%@还没回应…",
        "That’s not an address. Start with https://, like https://yuyu.example.com" to
            "这不是网址。以 https:// 开头，比如 https://yuyu.example.com",
        "Company server addresses start with https://." to "公司服务器的地址要以 https:// 开头。",
        "Enter only the server address without a path, like https://yuyu.example.com" to
            "只填服务器地址就行，不要带后面的路径，比如 https://yuyu.example.com",
        "That’s the official service address, so you don’t need to add it as a company server." to
            "这是官方服务的地址，不用作为公司服务器添加。",
        "You can add up to 31 company servers. Remove one you don’t use, then try again." to
            "最多能加 31 台公司服务器。先移除一台不用的，再添加。",
        "Can’t reach %@. Check that you’re on your company’s network or VPN, and that the address is right." to
            "连不上%@。看看是不是连着公司内网或 VPN，地址有没有写错。",
        "%@ didn’t answer. Check that you’re on your company’s network or VPN." to
            "%@一直没回应。看看是不是连着公司内网或 VPN。",
        "This device is offline. Connect, then try again." to "这台设备没联网。连上网络再试。",
        "This address sends you somewhere else, so Yuyu Code stopped. Ask IT for the server’s exact address." to
            "这个地址会跳到别处，为了安全没有跟过去。找 IT 要服务器的正式地址。",
        "This isn’t a Yuyu Code company server. Check the address or ask IT." to
            "这个地址不是${YuyuBrand.CHINESE_NAME} 的公司服务器。核对一下地址，或者问 IT。",
        "The server reports a different address from the one you entered, so Yuyu Code stopped. Ask IT for the exact address." to
            "服务器报的地址和你填的不一样，为了安全停下了。找 IT 核对正式地址。",
        "You’ve already added %@." to "已经加过%@了。",
        "Open %@" to "打开%@",
        "This server uses a newer format. Update Yuyu Code, then try again." to
            "这台服务器需要更新版本的${YuyuBrand.CHINESE_NAME}，更新后再试。",
        "This company server has no company sign-in set up yet. Ask IT to check it." to
            "这台公司服务器还没配置公司登录方式，找 IT 处理。",

        // Checking the server and its certificate
        "Not signed in" to "还没登录",
        "Company" to "公司",
        "Sign-in" to "登录方式",
        "Company account, in your browser" to "公司账号，在浏览器里登录",
        "Separate from your Yuyu Code account." to "和${YuyuBrand.CHINESE_NAME} 账号是两回事。",
        "The server chose this name. Go by the address above." to "这个名字是服务器自己写的，请认准上面的地址。",
        "Check the certificate" to "核对证书",
        "This server uses your company’s own certificate, which this device doesn’t know yet. Check it once to be sure it’s really your company’s server." to
            "这台服务器用的是公司自己的证书，这台设备还不认识。核对一次，确认连的是公司那台，不是别人冒充的。",
        "Certificate" to "证书",
        "Checked" to "已核对",
        "Trusted by this device" to "这台设备信任这张证书",
        "Issued by %@, valid until %@." to "由%1$@签发，%2$@到期。",
        "Fingerprint from the server" to "服务器给出的指纹",
        "Fingerprint from IT" to "IT 给你的指纹",
        "New fingerprint from IT" to "IT 给你的新指纹",
        "Get it in person, by phone or in a ticket, not from this page." to
            "当面、电话或工单里拿，别从这个页面复制。",
        "Paste the fingerprint from IT" to "粘贴 IT 给的指纹",
        "From the setup text you pasted" to "来自你粘贴的配置",
        "From the QR code you scanned" to "来自你扫的二维码",
        "They match" to "两边一样",
        "They don’t match" to "不一样",
        "Don’t go on. This may not be your company’s server. Check with IT." to
            "不一样就别继续，可能连错了服务器。找 IT 确认。",
        "Invalid format" to "格式不对",
        "That’s the fingerprint from this page. Use the one IT gave you." to
            "这是这个页面上的指纹，要用 IT 给你的那串。",
        "Don’t have a fingerprint?" to "没有指纹？",
        "Ask your company’s IT. Yuyu Code won’t trust a server you haven’t checked." to
            "找公司 IT 要。没核对过的服务器，${YuyuBrand.CHINESE_NAME} 不会信任。",
        "Domain & validity" to "域名和有效期",
        "Issued to %@, valid until %@." to "签给%1$@，%2$@到期。",
        "OK" to "对得上",
        "Paste" to "粘贴",
        "Clear" to "清空",
        "Copy details" to "复制详情",
        "Details" to "详情",
        "Hide details" to "收起详情",
        "Server ID" to "服务器编号",
        "Issuer" to "颁发者",
        "Valid" to "有效期",
        "%@ to %@" to "%1$@至%2$@",
        "Full fingerprint (SHA-256)" to "完整指纹（SHA-256）",
        "Sign-in service" to "登录服务",
        "Minimum version" to "最低版本",
        "Nothing about your account is sent until you confirm." to
            "确认之前，不会发送你的账号和任何登录信息。",
        "Trust and sign in" to "信任这台，去登录",
        "If your browser says the site isn’t private, this device doesn’t have your company’s certificate yet. Don’t continue there. Ask IT to install it, then try again." to
            "如果浏览器说这个网站不安全，是这台设备还没装公司的证书。别点继续访问，找 IT 装好再来。",

        // What the server means for the user
        "Internet use" to "连不连公网",
        "Off" to "不连",
        "On" to "会连",
        "No official service, public relays, marketplace or public updates" to
            "不连官方服务、公共中继、市场和公网更新",
        "Everything goes through your company’s network" to "要用的都走公司内网",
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

        // Checking a saved server's certificate again
        "Check certificate" to "核对证书",
        "Certificate unchanged" to "证书没变",
        "Checked on %@. Valid until %@." to "%1$@核对过，%2$@到期。",
        "Done" to "完成",

        // Signing in in the browser
        "Sign in to your company account in your browser" to "在浏览器里登录公司账号",
        "Your browser opened %@. You’ll come back here when you’re done." to
            "浏览器打开了%@。登录完会自动回到这里。",
        "Your browser opened your company’s sign-in page. You’ll come back here when you’re done." to
            "浏览器打开了公司的登录页。登录完会自动回到这里。",
        "Signing in switches you to %@. Your own computers keep running, and you can switch back any time." to
            "登录后会切到%@。你自己的电脑照常运行，随时能切回来。",
        "Open browser again" to "重新打开浏览器",
        "Seeing an error in your browser?" to "浏览器里显示出错了？",
        "Usually your company account isn’t set up for Yuyu Code yet, or it’s turned off. Ask IT, then try again." to
            "常见原因是公司账号还没开通${YuyuBrand.CHINESE_NAME}，或者被停用了。找 IT 处理好再试。",
        "Couldn’t open your browser" to "打不开浏览器",
        "Copy this address into your browser." to "把这个地址复制到浏览器里打开。",
        "Copy address" to "复制地址",
        "Sign-in didn’t finish" to "登录没完成",
        "Couldn’t sign in" to "没登录成功",
        "Try again." to "再试一次。",
        "Your browser didn’t come back within 10 minutes." to "等了 10 分钟，没等到浏览器回来。",
        "%@ didn’t accept this sign-in. Try again, and ask IT if it keeps happening." to
            "%@没收下这次登录。再试一次，还不行就找 IT。",
        "Your company’s sign-in service couldn’t finish. Try again in a bit, or ask IT if it keeps happening." to
            "公司登录服务没能完成验证。过一会儿再试，一直这样就找 IT。",
        "Something went wrong on this device. Try again." to "这台设备上出了点问题。再试一次。",
        "Not now" to "先不登录",

        // The home of a company server
        "No teams here yet" to "这里还没有你的团队",
        "Your own computers keep running. Switch back to see them. You won’t get their notifications here." to
            "你自己的电脑照常运行，切回去就能看到。在这边时收不到它们的通知。",
        "Still connecting to %@…" to "还在连%@…",
        "Can’t connect to %@" to "连不上%@",
        "Last connected %@." to "上次连上是%@。",
        "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile." to
            "看看是不是连着公司内网或 VPN。连不上的时候，${YuyuBrand.CHINESE_NAME} 不会改走公网。",
        "Keeps trying on its own." to "会自己隔一会儿再试。",
        "It reconnects to %@ once you’re back online." to "连上网络后，会自动重连%@。",
        "Something went wrong on %@" to "%@出了点问题",
        "It’s not on your side. Try again in a bit, and tell IT if it keeps happening." to
            "不是你这边的事。过一会儿再试；一直这样就找 IT。",
        "Your %@ sign-in expired" to "%@的登录过期了",
        "Your company asks you to sign in again from time to time. Choose Sign in and confirm in your browser." to
            "公司要求隔一阵重新登录。点「登录」，在浏览器里确认一下。",
        "Sign in to %@" to "登录%@",
        "Use your company account, in your browser." to "用公司账号在浏览器里登录。",
        "Sign in" to "登录",
        "Your %@ account is turned off" to "你在%@的账号停用了",
        "Ask your company’s IT. Your own computers and sessions aren’t affected." to
            "找公司 IT 问问。你自己的电脑和会话不受影响。",
        "Your company account can’t use %@ anymore" to "你的公司账号不能再用%@了",
        "Your team or access may have changed. Ask your company’s IT. Your own computers and sessions aren’t affected." to
            "可能是部门或权限变了，找公司 IT 问问。你自己的电脑和会话不受影响。",
        "This device was signed out of %@ to stay safe" to "为了安全，这台设备退出了%@",
        "This usually means the connection dropped at a bad moment. Sign in to pick up where you left off, and tell IT if it keeps happening." to
            "多半是续登录时网络断了。重新登录就能接着用；老是这样就告诉公司 IT。",
        "This device was signed out of %@" to "这台设备已经退出%@",
        "It was done from another of your devices. Sign in to keep using it. If that wasn’t you, tell your company’s IT." to
            "是从你的另一台设备上退的。要接着用，重新登录。不是你退的，就告诉公司 IT。",
        "An admin signed you out of %@" to "管理员让你退出了%@",
        "Sign in to keep using it. Ask your company’s IT if you’re not sure why." to
            "要接着用，重新登录。不清楚原因就问公司 IT。",
        "Can’t confirm your sign-in right now" to "暂时没法确认你的登录",
        "%@ can’t reach your company’s sign-in service. It keeps trying on its own, so you don’t need to sign in again." to
            "%@连不上公司的登录服务。会自己隔一会儿再试，不用重新登录。",
        "You’ll need to sign in to %@ again at %@" to "%2$@要重新登录%1$@",
        "Sign in now" to "现在登录",
        "Your company account isn’t set up for Yuyu Code" to "你的公司账号还没开通${YuyuBrand.CHINESE_NAME}",
        "Ask IT to give your account access, then try again." to "找 IT 给你的账号开通，再试一次。",
        "Sign out of company account" to "退出公司账号",
        "Server admin" to "服务器管理员",

        // Certificates that stop the connection
        "%@’s certificate changed" to "%@的证书变了",
        "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing." to
            "可能是公司换了证书，也可能有人冒充。已经停下，没有发送你的账号。",
        "Get the new fingerprint from IT. You can go on only if it matches." to
            "找 IT 要新的指纹，两边一样才能继续。",
        "Fingerprint you trusted" to "上次信任的指纹",
        "Fingerprint received now" to "这次收到的指纹",
        "Trust new certificate" to "信任新证书，继续",
        "This certificate isn’t for this address" to "这张证书不是给这个地址的",
        "It’s issued to %@, but you’re connecting to %@. This may be the wrong server, so Yuyu Code stopped and sent nothing." to
            "证书签给%1$@，你连的是%2$@。可能连错了服务器，已经停下，什么都没发送。",
        "Change address" to "改地址",
        "%@’s certificate has expired" to "%@的证书过期了",
        "It expired on %@. Ask IT to renew it, then try again. Yuyu Code stopped and sent nothing." to
            "%@到期。请 IT 换一张新证书，换好再试。已经停下，什么都没发送。",
        "%@’s certificate isn’t valid yet" to "%@的证书还没生效",
        "This device’s clock may be wrong. Check the date and time, then try again." to
            "可能是这台设备的时间不对。看看系统时间，再试一次。",
        "Couldn’t read this certificate" to "读不懂这张证书",
        "Yuyu Code couldn’t read the server’s certificate and stopped before sending anything." to
            "${YuyuBrand.CHINESE_NAME} 读不懂这台服务器的证书，已经停下，什么都没发送。",
        "%@ is now a different server" to "%@上换了一台服务器",
        "It isn’t the one you trusted, so Yuyu Code stopped and sent nothing. Check with IT, then remove it and add it again." to
            "和你信任的那台不是同一台，已经停下，什么都没发送。找 IT 确认后，移除再重新添加。",

        // Updates and company settings
        "Update Yuyu Code first" to "先更新${YuyuBrand.CHINESE_NAME}",
        "%@ needs version %@ or later. This device has %@. Your own computers and sessions aren’t affected." to
            "%1$@要求 %2$@ 或更新的版本，这台设备是 %3$@。你自己的电脑和会话不受影响。",
        "Your company manages updates on this device. Ask IT for the new version." to
            "这台设备的更新由公司管理，找 IT 装新版本。",
        "Check for updates" to "检查更新",
        "Checking…" to "正在检查…",
        "Up to date" to "已是最新版本",
        "Update Yuyu Code, then try again." to "更新${YuyuBrand.CHINESE_NAME} 后再试。",
        "%@’s settings need an update" to "%@的安全设置要更新",
        "To stay safe, team actions are paused. Your own computers and sessions still work. Ask IT to fix it." to
            "为了安全，团队相关的操作先停下了。你自己的电脑和会话照常能用。找 IT 处理。",
        "This version is missing a safety feature your company requires" to
            "这个版本缺一项公司要求的安全功能",
        "Can’t read your saved servers" to "读不到保存的服务器",
        "To stay safe, nothing is connected until you choose a server. Your own computers and sign-in are still saved." to
            "为了安全，选好服务器之前什么都不连。你自己的电脑和登录都还在。",
        "Can’t read your company’s settings for this device" to "读不到这台设备的公司设置",
        "Your company’s settings for this device have expired" to "这台设备的公司设置过期了",
        "To stay safe, nothing is connected for now. Ask IT to check this device." to
            "为了安全，现在什么都不连。找 IT 检查这台设备。",

        // Devices a company manages
        "Managed by your company · %@ only" to "公司管理的设备，只能用%@",
        "Connect to your company server" to "连接公司服务器",
        "Your company filled this in for you." to "公司已经替你填好了。",
        "This device can only use %@" to "这台设备只能用%@",
        "This device is managed by your company and can only use its company server." to
            "这台设备由公司管理，只能用公司的服务器。",

        // Removing a server
        "Remove this server…" to "移除这台服务器…",
        "Remove %@?" to "移除%@？",
        "This device forgets its certificate and your sign-in there. Nothing on the server is deleted. To use it again, you’ll add, check and sign in again." to
            "这台设备会忘掉它的证书和你在那里的登录。服务器上的东西不会删。以后要用，得重新添加、核对、登录。",
        "Remove" to "移除",

        // What a company server leaves out, as it stays off the public internet
        "This is a public link, so it wasn’t opened." to "这是公网链接，没有自动打开。",
        "Copy link" to "复制链接",
        "Company servers stay off the internet, so the marketplace isn’t available. Ask IT for plugins or skills." to
            "公司服务器不连公网，这里用不了市场。要装插件或技能，找公司 IT。",
        "Marketplace isn’t available here" to "这里用不了市场",
        "Your company manages updates." to "更新由公司管理。",
        "Your company has turned off public sharing" to "公司关掉了公开分享",
        "You can still stop sharing what’s already out" to "已经分享出去的，还能在这里取消",
        "Your company doesn’t allow publishing pages online." to "公司不允许把页面发布到网上。",
        "Official relays aren’t used on %@." to "在%@里不走官方中继。",
        "Connecting to computers is paused. Open Servers to see why." to
            "现在不能连接电脑。到「服务器」里看看原因。",
        "Short pairing codes aren’t used on company servers. Scan the QR code or paste a pairing link instead." to
            "公司服务器不走公网，不能用短配对码。请扫码或粘贴配对链接。",
        "Reports aren’t uploaded to the official service from a company server. Copy the diagnostic summary instead." to
            "公司服务器不连公网，不会上传报告到官方服务。可复制诊断摘要交给 IT。",
        "Unavailable on company server" to "公司服务器下不可用",
    )

    /** A list row states what the page of the same English title asks for. */
    val updateFirstStatus: String
        get() = if (YuyuStrings.isChinese()) "要先更新${YuyuBrand.CHINESE_NAME}" else "Update Yuyu Code first"

    /** A button offers what a list row of the same English text only states. */
    val signInAgainAction: String
        get() = if (YuyuStrings.isChinese()) "重新登录" else "Sign in again"

    fun t(key: String): String =
        if (YuyuStrings.isChinese()) zh[key] ?: key else key

    /** [t] with the names and dates of [key] filled in. */
    fun tf(key: String, vararg args: Any?): String = fillPlaces(t(key), args)
}

private val PLACEHOLDER = Regex("%(?:(\\d+)\\$)?@")

/**
 * Puts [args] in the places of [template]. In Chinese they stand next to the text without a space,
 * except where a Latin letter or a digit meets a Chinese one.
 */
internal fun fillPlaces(template: String, args: Array<out Any?>): String {
    var next = 0
    return PLACEHOLDER.replace(template) { place ->
        val index = place.groupValues[1].toIntOrNull()?.minus(1) ?: next++
        val value = args.getOrNull(index)?.toString().orEmpty()
        val before = template.getOrNull(place.range.first - 1)
        val after = template.getOrNull(place.range.last + 1)
        buildString {
            if (isChineseChar(before) && isLatinOrDigit(value.firstOrNull())) append(' ')
            append(value)
            if (isLatinOrDigit(value.lastOrNull()) && isChineseChar(after)) append(' ')
        }
    }
}

private fun isChineseChar(char: Char?): Boolean =
    char != null && Character.UnicodeScript.of(char.code) == Character.UnicodeScript.HAN

private fun isLatinOrDigit(char: Char?): Boolean =
    char != null && char.isLetterOrDigit() && !isChineseChar(char)
