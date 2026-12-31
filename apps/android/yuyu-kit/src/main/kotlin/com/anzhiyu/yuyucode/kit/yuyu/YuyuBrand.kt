package com.anzhiyu.yuyucode.kit.yuyu

/**
 * Yuyu Code's identity on Android: the ids and addresses that set this fork apart from Kettu, so
 * both apps can live on one phone and this one never reaches Kettu's services. Upstream's
 * constants take their values from here, which keeps each of those files a line away from upstream
 * when a sync merges it, as `src/shared/yuyu/brand.ts` does for the desktop and `YuyuBrand.swift`
 * for iOS.
 */
object YuyuBrand {
    /**
     * The app's name, which the string table says for Kettu (tools/yuyu/android-strings.mjs), and
     * in Chinese.
     */
    const val NAME: String = "Yuyu Code"
    const val CHINESE_NAME: String = "鱼鱼 Code"

    /** The name in the language the interface shows, for text the code writes itself. */
    fun shownName(chinese: Boolean): String = if (chinese) CHINESE_NAME else NAME

    /** The application id, which `app/build.gradle.kts` sets too. */
    const val APPLICATION_ID: String = "com.anzhiyu.yuyucode.android"

    /** The iOS app's bundle id, whose scheme the app takes sign-in callbacks on as upstream does. */
    const val IOS_BUNDLE_ID: String = "com.anzhiyu.yuyucode.ios"

    /** The scheme of the app's own links, as on the desktop and iOS. */
    const val URL_SCHEME: String = "yuyu"

    /** The website and its account API, which also serves the pairing page. */
    const val HOST: String = "code.anzhiyu.com"
    const val SITE: String = "https://$HOST"

    /** The hosted web app, whose pairing links open the app as the site's do. */
    const val APP_HOST: String = "yuyu-code-app.anzhiyu.com"

    /** The main relay, the push gateway and the downloads, where the update feed lives. */
    const val RELAY: String = "https://yuyu-code-relay.anzhiyu.com"
    const val PUSH: String = "https://yuyu-code-push.anzhiyu.com"
    const val DOWNLOADS_HOST: String = "yuyu-code-download.anzhiyu.com"

    /**
     * Where [DOWNLOADS_HOST] may send a download on to: its CDN in mainland China, and elsewhere
     * the release on GitHub, which sends it on to its own file hosts. Whole names only.
     */
    val DOWNLOAD_REDIRECT_HOSTS: Set<String> = setOf(
        "codestatic.anzhiyu.site",
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
    )

    /** The code repository on GitHub, as owner/name, and its page. */
    const val REPOSITORY: String = "yuyu-works/yuyu-code"
    const val REPOSITORY_URL: String = "https://github.com/$REPOSITORY"

    /** The license notice, which also says what we modified and since when. */
    const val LICENSE_NOTICE_URL: String = "$REPOSITORY_URL/blob/main/LICENSE-EXCEPTION"

    /** The daemon's command, as in `yuyu pair`, which installs beside Kettu's `kettu`. */
    const val CLI: String = "yuyu"

    /**
     * The hosts of this project's own services, with the hosts under each: the site, the relay,
     * push, the downloads, the web app and the connectors. Not anzhiyu.com, the domain they are
     * named under, which has other sites on it too.
     */
    val SERVICE_DOMAINS: List<String> = listOf(
        HOST,
        "yuyu-code-relay.anzhiyu.com",
        "yuyu-code-push.anzhiyu.com",
        DOWNLOADS_HOST,
        APP_HOST,
        "yuyu-code-connectors.anzhiyu.com",
    )

    /**
     * The domain the services are named under, which has other sites on it too: a relay on it
     * vouches only for the relays named after it, not for the rest of the domain
     * ([com.anzhiyu.yuyucode.kit.remote.Relay.isTrusted]).
     */
    const val SHARED_DOMAIN: String = "anzhiyu.com"

    /**
     * What a relay calls itself in its answer to `GET /v1`: the project's relays say yuyu, and
     * Kettu's own relay program, which people may run for themselves, says kettu. The app takes
     * either ([com.anzhiyu.yuyucode.kit.remote.RelayInfo.fromJson]).
     */
    val RELAY_NAMES: Set<String> = setOf("yuyu", "kettu")

    /** The OAuth clients the account service knows the app, and the daemons it signs in, by. */
    const val ACCOUNT_CLIENT_ID: String = "yuyu-android"
    const val DAEMON_CLIENT_ID: String = "yuyu-daemon"

    /**
     * Whether Settings offers Kettu's other app icons. They are pictures of Kettu's fox, so the
     * app keeps its one icon until it has alternates of its own.
     */
    const val PICKS_APP_ICON: Boolean = false

    /** Hosted services. Self-hosted alternatives remain available independently. */
    const val CLOUD_SHARING: Boolean = true
    /**
     * An access code of the user's own for a shared page. Off until the sharing service takes one:
     * it only makes random codes now, so a chosen one would be dropped without a word.
     */
    const val CUSTOM_SHARE_CODES: Boolean = false
    const val CLOUD_SYNC: Boolean = false
    const val PRO_RELAY: Boolean = false
    const val HOSTED_TEAMS: Boolean = true
    /** Team Edition company server UI entry points; kept off by default until server support ships. */
    const val TEAM_INSTANCES: Boolean = false
    /** Keep project task availability in sync with the desktop. */
    const val TEAM_TASKS: Boolean = false

    /** Relay nodes other people run and share. Off hides them whole, and only official ones are used. */
    const val SPONSOR_NODES: Boolean = true
    const val BETA_VERIFICATION: Boolean = false
    const val ACCOUNT_POINTS: Boolean = false
    const val PAID_PLANS: Boolean = false
    const val ACCOUNT_EXPORT: Boolean = false

    /**
     * A page of the site in the interface's language, without the scheme: Chinese at the root and
     * English under /en, the other way round from Kettu's site.
     */
    fun sitePage(path: String, chinese: Boolean): String = "$HOST${if (chinese) "" else "/en"}$path"

    /** The wire id of the built-in MCP server, kept as upstream's for protocol compatibility. */
    const val MCP_SERVER: String = "kettu"

    private val MCP_CLAUDE_NAME = Regex("""^mcp__(\S+?)__(\S+)$""")
    private val MCP_COLON_NAME = Regex("""^kettu\s*[:：]\s*([a-z0-9_]+)$""")
    private val MCP_JOINED_NAME = Regex("""^kettu([_./])([a-z0-9_]+)$""")
    private val MCP_FLAT_NAME = Regex("""^(?:mcp__?)?kettu_([A-Za-z0-9_-]+)$""")
    private val MCP_WRAPPED_PREFIX = Regex("""^mcp__?kettu_""")
    private val MCP_DOTTED_CALL = Regex("""^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*$""")
    private val SIDE_CHAT_KETTU_STEP = Regex("""^kettu ([a-z0-9_]+)$""")

    /** Display-only name of a built-in MCP tool; keep the original name for wire calls and matching. */
    fun builtinToolName(name: String): String = when (name) {
        "read_kettu_guide" -> "read_guide"
        "call_kettu_tool" -> "call_tool"
        else -> name
    }

    /** Display-only title for a built-in MCP tool in the current UI language. */
    fun builtinToolTitle(tool: String, chinese: Boolean): String =
        shownName(chinese) + (if (chinese) "：" else ": ") + builtinToolName(tool)

    /** The suffix to look up for display when the server and tool share a single underscore. */
    fun joinedToolName(name: String): String? =
        if (MCP_CLAUDE_NAME.matches(name)) null else MCP_FLAT_NAME.matchEntire(name)?.groupValues?.get(1)

    /** Display-only server name for grants and forms: recognizes only the exact built-in server id. */
    fun displayServerName(server: String, chinese: Boolean): String =
        if (server == MCP_SERVER) shownName(chinese) else server

    /**
     * Canonical wire ids of the host's built-in skills, kept in sync with `BUILTIN_SKILL_GROUP`
     * in `src/shared/yuyu-builtin.ts` and `tool-name-samples.json`.
     */
    val BUILTIN_SKILL_IDS: List<String> = listOf(
        "kettu-artifacts",
        "kettu-genui",
        "kettu-sessions",
        "kettu-workflows",
        "kettu-browser",
        "kettu-devices",
        "kettu-terminals",
        "kettu-computer-use",
        "kettu-marketplace",
        "kettu-settings",
        "kettu-routines",
        "kettu-mcp",
        "kettu-bots",
        "kettu-ssh",
        "kettu-plugins",
    )

    private val BUILTIN_SKILL_DISPLAY_BY_KEY: Map<String, String> = buildMap {
        for (id in BUILTIN_SKILL_IDS) {
            val branded = builtinSkillName(id)
            put(id, branded)
            put(branded, branded)
        }
    }

    /**
     * Display-only name for skills already known to come from the host's built-in skill list
     * (e.g. `MarketBuiltinScreen`). Rewrites any `kettu-` prefix to `yuyu-` so future upstream
     * built-in skills are still branded automatically. For workflow references whose origin is
     * unknown, use [workflowSkillName] instead.
     */
    fun builtinSkillName(name: String): String =
        if (name.startsWith("kettu-")) "yuyu-" + name.removePrefix("kettu-") else name

    /**
     * True when [name] matches one of the known built-in skills in [BUILTIN_SKILL_IDS]
     * (case-insensitive, accepting both `kettu-*` and `yuyu-*` spellings).
     */
    fun isBuiltinSkill(name: String): Boolean =
        BUILTIN_SKILL_DISPLAY_BY_KEY.containsKey(name.lowercase())

    /**
     * Display-only skill name for workflow tool lists where the skill may come from a third party.
     * Rewrites only known built-in skills in [BUILTIN_SKILL_IDS] (case-insensitive, `kettu-*` or
     * `yuyu-*`) to their canonical `yuyu-*` name and leaves all other names verbatim.
     */
    fun workflowSkillName(name: String): String =
        BUILTIN_SKILL_DISPLAY_BY_KEY[name.lowercase()] ?: name

    /** True when a workflow MCP server entry names the built-in server (case-insensitive exact `kettu`). */
    fun isBuiltinWorkflowServer(name: String): Boolean = name.equals(MCP_SERVER, ignoreCase = true)

    /** Display-only MCP server name for workflow lists (case-insensitive exact `kettu`). */
    fun workflowServerName(name: String, chinese: Boolean): String =
        if (isBuiltinWorkflowServer(name)) shownName(chinese) else name

    /**
     * Display-only title for a side-chat step: renames Codex's `"kettu <tool>"` spelling only when
     * [kind] is `"other"` and the whole title matches `^kettu ([a-z0-9_]+)$`, leaving commands and
     * other titles verbatim.
     */
    fun displaySideChatStepTitle(kind: String, title: String, chinese: Boolean): String {
        if (kind != "other") return title
        val match = SIDE_CHAT_KETTU_STEP.matchEntire(title) ?: return title
        return builtinToolTitle(match.groupValues[1], chinese)
    }

    /**
     * Brands only unambiguous built-in tool names (`mcp__kettu__<tool>`, `kettu: <tool>`,
     * `kettu：<tool>`). Mixed comma-separated lists keep third-party `mcp__<server>__<tool>`
     * segments verbatim and return [title] unchanged if any segment is ambiguous or unrecognized,
     * or if no segment names a built-in tool.
     */
    fun displayExplicitToolTitle(title: String, chinese: Boolean): String {
        if (!title.contains(MCP_SERVER)) return title
        val rawParts = title.split(',')
        val names = ArrayList<String>(rawParts.size)
        var branded = false
        for (part in rawParts) {
            val name = part.trim()
            val builtinTool = parseStrictBuiltinTool(name)
            if (builtinTool != null) {
                names.add(builtinToolTitle(builtinTool, chinese))
                branded = true
                continue
            }
            val external = MCP_CLAUDE_NAME.matchEntire(name)
            if (external != null && external.groupValues[1] != MCP_SERVER) {
                names.add(name)
                continue
            }
            return title
        }
        return if (branded) names.joinToString(", ") else title
    }

    /**
     * Display-only tool title: renames recognized built-in MCP spellings and (when [strict] is
     * false) ambiguous spellings or mixed dotted script call lists while leaving third-party names
     * and free text intact. Never use for tool dispatch, permission matching, or ids.
     */
    fun displayToolTitle(title: String, chinese: Boolean, strict: Boolean = false): String {
        if (strict) return displayExplicitToolTitle(title, chinese)
        return formatToolList(title, chinese, forLayout = false)
    }

    /** Dotted names on approval cards also occur as file names. Only label listed calls. */
    fun displayApprovalScript(title: String, chinese: Boolean): String {
        if ('\n' in title || '\r' in title) return title
        val parts = title.split(',').map { it.trim() }
        if (!parts.all { MCP_DOTTED_CALL.matches(it) }) return title
        var changed = false
        val shown = parts.joinToString(", ") { part ->
            val tool = part.removePrefix("$MCP_SERVER.")
            if (tool != part && tool in YUYU_OWN_TOOLS) {
                changed = true
                builtinToolTitle(tool, chinese)
            } else part
        }
        return if (changed) shown else title
    }

    /** Keep the original one-line measurements independent of the labels chosen for display. */
    fun toolTitleForLayout(title: String, chinese: Boolean): String =
        formatToolList(title, chinese, forLayout = true)

    private fun formatToolList(title: String, chinese: Boolean, forLayout: Boolean): String {
        if (!title.contains(MCP_SERVER)) return title
        val rawParts = title.split(',')
        val directNames = ArrayList<String>(rawParts.size)
        var allDirect = true
        for (part in rawParts) {
            val name = part.trim()
            val joined = if (forLayout) null else joinedToolName(name)
            if (joined != null) {
                if (joined !in YUYU_OWN_TOOLS) return title
                directNames.add(builtinToolTitle(joined, chinese))
                continue
            }
            val call = parseBuiltinOrClaudeCall(name)
                ?: if (forLayout) parseBuiltinOrClaudeCall(name.replaceFirst(MCP_WRAPPED_PREFIX, "kettu: ")) else null
            when {
                call != null && call.first == MCP_SERVER -> directNames.add(builtinToolTitle(call.second, chinese))
                call != null || builtinToolName(name) != name -> directNames.add(builtinToolName(name))
                else -> {
                    allDirect = false
                    break
                }
            }
        }
        if (allDirect) return directNames.joinToString(", ")

        val parts = rawParts.map { it.trim() }
        val dottedPrefix = "$MCP_SERVER."
        if (parts.any { it.startsWith(dottedPrefix) } && parts.all { MCP_DOTTED_CALL.matches(it) }) {
            return parts.joinToString(", ") { part ->
                if (part.startsWith(dottedPrefix)) {
                    builtinToolTitle(part.removePrefix(dottedPrefix), chinese)
                } else {
                    part.replace(".", ": ")
                }
            }
        }
        return title
    }

    private fun parseStrictBuiltinTool(raw: String): String? {
        val name = raw.trim()
        if (name.isEmpty()) return null
        MCP_CLAUDE_NAME.matchEntire(name)?.let {
            if (it.groupValues[1] == MCP_SERVER) return it.groupValues[2]
        }
        MCP_COLON_NAME.matchEntire(name)?.let { return it.groupValues[1] }
        return null
    }

    private fun parseBuiltinOrClaudeCall(raw: String): Pair<String, String>? {
        if (raw.isEmpty()) return null
        MCP_CLAUDE_NAME.matchEntire(raw)?.let { return it.groupValues[1] to it.groupValues[2] }
        MCP_COLON_NAME.matchEntire(raw)?.let { return MCP_SERVER to it.groupValues[1] }
        MCP_JOINED_NAME.matchEntire(raw)?.let { return MCP_SERVER to it.groupValues[2] }
        return null
    }
}
