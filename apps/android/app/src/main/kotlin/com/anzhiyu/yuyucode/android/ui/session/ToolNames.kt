package com.anzhiyu.yuyucode.android.ui.session

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.PluginToolName
import com.anzhiyu.yuyucode.kit.model.SideChatEntry
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.yuyu.YUYU_OWN_TOOLS
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.util.Locale

/**
 * The MCP tool a tool call runs, parsed from the tool title as each agent writes it,
 * aligned 1:1 with iOS `ToolNames.swift`.
 */
internal data class McpCall(
    val server: String,
    val tool: String,
    /** False when a script the agent ran called the tool, so the call's input is the script. */
    val direct: Boolean,
) {
    companion object {
        const val KETTU = YuyuBrand.MCP_SERVER

        private val CLAUDE_NAME = Regex("""^mcp__(\S+?)__(\S+)$""")
        private val COLON_NAME = Regex("""^kettu\s*[:：]\s*([a-z0-9_]+)$""")
        private val JOINED_NAME = Regex("""^kettu([_./])([a-z0-9_]+)$""")

        /**
         * Returns the MCP tool(s) a title names: one, or a comma-separated list (OpenCode Code Mode);
         * null unless every part names an MCP tool. When [strict] is true, ambiguous `kettu[_./]*`
         * forms are ignored so shell commands, paths, and hostnames stay intact.
         */
        fun of(title: String, strict: Boolean = false): List<McpCall>? {
            val parts = title.split(',')
            if (parts.isEmpty()) return null
            val calls = ArrayList<McpCall>(parts.size)
            for (part in parts) {
                val parsed = one(part, strict) ?: return null
                calls.add(parsed)
            }
            return calls
        }

        /**
         * Rule 1: ambiguous `kettu_x`/`kettu.x`/`kettu/x` titles are treated as built-in tools
         * only for `other`, `switch_mode`, unspecified kinds, or `execute` calls whose `rawInput`
         * is a JSON object without `command`/`cmd`.
         */
        fun allowsAmbiguousToolTitle(kind: ToolEntry.Kind?, rawInput: String? = null): Boolean = when (kind) {
            null, ToolEntry.Kind.OTHER, ToolEntry.Kind.SWITCH_MODE -> true
            ToolEntry.Kind.EXECUTE -> isNonCommandJsonObject(rawInput)
            ToolEntry.Kind.READ,
            ToolEntry.Kind.EDIT,
            ToolEntry.Kind.DELETE,
            ToolEntry.Kind.MOVE,
            ToolEntry.Kind.SEARCH,
            ToolEntry.Kind.FETCH,
            ToolEntry.Kind.THINK,
            -> false
        }

        private fun isNonCommandJsonObject(rawInput: String?): Boolean {
            val trimmed = rawInput?.trim() ?: return false
            if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false
            val obj = runCatching { Json.parseToJsonElement(trimmed) as? JsonObject }.getOrNull() ?: return false
            return "command" !in obj && "cmd" !in obj
        }

        fun builtinToolName(name: String): String = YuyuBrand.builtinToolName(name)

        fun builtinTitle(tool: String): String = YuyuBrand.builtinToolTitle(tool, YuyuStrings.isChinese())

        fun displayServerName(server: String): String = YuyuBrand.displayServerName(server, YuyuStrings.isChinese())

        // Keep the original title for tool dispatch and permission matching.
        fun displayTitle(
            title: String,
            toolKind: ToolEntry.Kind? = null,
            rawInput: String? = null,
        ): String = YuyuBrand.displayToolTitle(
            title = title,
            chinese = YuyuStrings.isChinese(),
            strict = !allowsAmbiguousToolTitle(toolKind, rawInput),
        )

        /**
         * Rule 2: bodies starting with `Wants to use ` or `想使用 ` name a tool (rename strict and
         * ambiguous forms); bare bodies without that prefix rename only unambiguous tool titles so
         * commands like `kettu_sync` or `kettu/log` stay verbatim.
         */
        fun permissionBody(body: String): String {
            val prefix = listOf("Wants to use ", "想使用 ").firstOrNull { body.startsWith(it) }
            val zh = YuyuStrings.isChinese()
            return if (prefix != null) {
                prefix + YuyuBrand.displayToolTitle(body.removePrefix(prefix), zh, strict = false)
            } else {
                YuyuBrand.displayToolTitle(body, zh, strict = true)
            }
        }

        private fun one(raw: String, strict: Boolean = false): McpCall? {
            val name = raw.trim()
            if (name.isEmpty()) return null
            CLAUDE_NAME.matchEntire(name)?.let { m ->
                return McpCall(server = m.groupValues[1], tool = m.groupValues[2], direct = true)
            }
            COLON_NAME.matchEntire(name)?.let { m ->
                return McpCall(server = KETTU, tool = m.groupValues[1], direct = true)
            }
            if (!strict) {
                JOINED_NAME.matchEntire(name)?.let { m ->
                    return McpCall(server = KETTU, tool = m.groupValues[2], direct = m.groupValues[1] != ".")
                }
            }
            return null
        }
    }
}

/** The title as the app shows it: in its own language where Kettu wrote it, else as the agent did. */
internal val ToolEntry.displayTitle: String
    get() = titleTemplate?.text ?: McpCall.displayTitle(title, toolKind = toolKind, rawInput = rawInput)

internal fun ToolEntry.approvalTitle(label: String? = null): String {
    if (label == null) titleTemplate?.text?.let { return it }
    val name = label ?: title
    if ("kettu." in name && name.split(',').any { it.trimStart().startsWith("kettu.") }) {
        if (toolKind != ToolEntry.Kind.OTHER) return name
        return YuyuBrand.displayApprovalScript(name, YuyuStrings.isChinese())
    }
    return if (label == null) displayTitle else McpCall.displayTitle(label, toolKind, rawInput)
}

/** Only a changed title standing alone needs a separate width for approval actions. */
internal fun ToolEntry.approvalTitleForLayout(shown: String): String? {
    titleTemplate?.textForApprovalLayout?.let { text -> return text.trim().takeUnless { it == shown } }
    if (toolKind != ToolEntry.Kind.OTHER && toolKind != ToolEntry.Kind.SWITCH_MODE) return null
    if ("kettu_" !in title && "kettu." !in title) return null
    return YuyuBrand.toolTitleForLayout(title, YuyuStrings.isChinese()).trim().takeUnless { it == shown }
}

internal val BotWorkRequestEntry.displayTitle: String
    get() = toolTitleTemplate?.text ?: McpCall.displayTitle(toolTitle, toolKind = toolKind, rawInput = rawInput)

/** What the work waits on. The computer clears the title alone, so its message counts only beside one. */
internal val BotRequest.shownWaitingTitle: String?
    get() = waitingTitle?.trim()?.takeIf { it.isNotEmpty() }
        ?.let { waitingTitleTemplate?.text ?: McpCall.displayTitle(it) }

/** Display-only request text for a plugin denial line: renames only explicit built-in MCP tool ids. */
internal fun pluginDenialDisplayRequest(request: String): String =
    McpCall.displayTitle(request, toolKind = ToolEntry.Kind.EXECUTE)

/** Display-only title for a side-chat step (renames only `other` steps matching `kettu <tool>`). */
internal fun sideChatStepDisplayTitle(step: SideChatEntry.Step): String =
    YuyuBrand.displaySideChatStepTitle(step.kind, step.title, YuyuStrings.isChinese())

/**
 * Short localized display name, optional argument target, monospace hint, and icon for a tool call.
 */
internal data class ToolDisplayName(
    val name: String,
    val target: String?,
    val mono: Boolean,
    val icon: YuyuIcon,
)

internal object ToolNames {
    private sealed class Target {
        data class Arg(val key: String, val mono: Boolean = false) : Target()
        data class Path(val key: String) : Target()
        data class JoinList(val key: String, val separator: String) : Target()
        data class Session(val key: String) : Target()
    }

    private data class ToolSpec(
        val key: String,
        val targets: List<Target> = emptyList(),
    )

    private val TOOLS: Map<String, ToolSpec> = mapOf(
        "read_kettu_guide" to ToolSpec("Read Kettu guide", listOf(Target.Arg("topic"))),
        "call_kettu_tool" to ToolSpec("Look up Kettu tool", listOf(Target.Arg("tool", mono = true))),
        "create_artifact" to ToolSpec("Create artifact", listOf(Target.Arg("title"))),
        "read_artifact" to ToolSpec("Read artifact", listOf(Target.Arg("path", mono = true))),
        "update_artifact" to ToolSpec("Update artifact", listOf(Target.Arg("title"))),
        "list_artifacts" to ToolSpec("List artifacts", listOf(Target.Arg("query"))),
        "delete_artifact" to ToolSpec("Delete artifact"),
        "list_artifact_versions" to ToolSpec("List artifact versions"),
        "restore_artifact_version" to ToolSpec("Restore artifact version"),
        "list_artifact_types" to ToolSpec("List artifact types"),
        "read_artifact_type" to ToolSpec("Read artifact type", listOf(Target.Arg("reference"), Target.Arg("type"))),
        "create_artifact_from_type" to ToolSpec("Create artifact from type", listOf(Target.Arg("title"))),
        "read_comments" to ToolSpec("Read comments"),
        "reply_comment" to ToolSpec("Reply to comment"),
        "resolve_comment" to ToolSpec("Resolve comment"),
        "read_artifact_data" to ToolSpec("Read artifact data", listOf(Target.Arg("collection", mono = true))),
        "write_artifact_data" to ToolSpec("Write artifact data", listOf(Target.Arg("collection", mono = true))),
        "list_agents" to ToolSpec("List agents"),
        "list_sessions" to ToolSpec("List sessions", listOf(Target.Arg("query"))),
        "get_session" to ToolSpec("Read session", listOf(Target.Session("id"))),
        "rename_session" to ToolSpec("Rename session", listOf(Target.Arg("title"))),
        "archive_session" to ToolSpec("Archive session", listOf(Target.Session("id"))),
        "start_session" to ToolSpec("Start session", listOf(Target.Arg("title"))),
        "handoff_to_bot" to ToolSpec("Hand off to Bot", listOf(Target.Arg("title"))),
        "read_session_history" to ToolSpec("Read session history", listOf(Target.Session("id"))),
        "send_message" to ToolSpec("Send message", listOf(Target.Session("id"))),
        "set_plan" to ToolSpec("Update plan"),
        "report_problem" to ToolSpec("Draft problem report", listOf(Target.Arg("title"))),
        "request_decision" to ToolSpec("Ask for decision", listOf(Target.Arg("title"))),
        "request_file_access" to ToolSpec("Request file access"),
        "browser_navigate" to ToolSpec("Open page", listOf(Target.Arg("url", mono = true))),
        "browser_navigate_back" to ToolSpec("Go back"),
        "browser_reload" to ToolSpec("Reload page"),
        "browser_snapshot" to ToolSpec("Read page"),
        "browser_click" to ToolSpec("Click on page", listOf(Target.Arg("element"))),
        "browser_type" to ToolSpec("Type on page", listOf(Target.Arg("element"))),
        "browser_press_key" to ToolSpec("Press key on page", listOf(Target.Arg("key", mono = true))),
        "browser_scroll" to ToolSpec("Scroll page"),
        "browser_select_option" to ToolSpec("Choose option on page", listOf(Target.Arg("element"))),
        "browser_take_screenshot" to ToolSpec("Browser screenshot"),
        "browser_wait_for" to ToolSpec("Wait for page", listOf(Target.Arg("text"), Target.Arg("text_gone"))),
        "browser_console_messages" to ToolSpec("Read console"),
        "browser_network_requests" to ToolSpec("Read network requests"),
        "browser_evaluate" to ToolSpec("Run script on page"),
        "browser_ask_user" to ToolSpec("Ask for your help", listOf(Target.Arg("reason"))),
        "browser_tabs" to ToolSpec("Browser tabs"),
        "device_list" to ToolSpec("List devices"),
        "device_open" to ToolSpec("Open device"),
        "device_close" to ToolSpec("Close device"),
        "device_snapshot" to ToolSpec("Read device screen"),
        "device_tap" to ToolSpec("Tap on device"),
        "device_fill" to ToolSpec("Fill in on device"),
        "device_type" to ToolSpec("Type on device"),
        "device_scroll" to ToolSpec("Scroll on device"),
        "device_swipe" to ToolSpec("Swipe on device"),
        "device_press_button" to ToolSpec("Press device button"),
        "device_rotate" to ToolSpec("Rotate device"),
        "device_screenshot" to ToolSpec("Device screenshot"),
        "device_install_app" to ToolSpec("Install app", listOf(Target.Path("path"))),
        "device_launch_app" to ToolSpec("Launch app", listOf(Target.Arg("app", mono = true))),
        "device_terminate_app" to ToolSpec("Quit app", listOf(Target.Arg("app", mono = true))),
        "device_open_url" to ToolSpec("Open link on device", listOf(Target.Arg("url", mono = true))),
        "device_logs" to ToolSpec("Read device logs"),
        "device_set_appearance" to ToolSpec("Set device appearance"),
        "device_set_location" to ToolSpec("Set device location"),
        "device_set_permission" to ToolSpec("Set app permission", listOf(Target.Arg("app", mono = true))),
        "terminal_list" to ToolSpec("List terminals"),
        "terminal_run" to ToolSpec("Run in terminal", listOf(Target.Arg("command", mono = true))),
        "terminal_read" to ToolSpec("Read terminal"),
        "terminal_wait" to ToolSpec("Wait for terminal"),
        "terminal_input" to ToolSpec("Type in terminal"),
        "terminal_stop" to ToolSpec("Stop terminal"),
        "terminal_rename" to ToolSpec("Rename terminal", listOf(Target.Arg("name"))),
        "computer_list_apps" to ToolSpec("List apps"),
        "computer_list_windows" to ToolSpec("List windows"),
        "computer_get_window_state" to ToolSpec("Read window", listOf(Target.Arg("query"))),
        "computer_click" to ToolSpec("Click in app"),
        "computer_type_text" to ToolSpec("Type in app"),
        "computer_press_key" to ToolSpec("Press key in app", listOf(Target.Arg("key", mono = true))),
        "computer_hotkey" to ToolSpec("Press shortcut", listOf(Target.JoinList("keys", "+"))),
        "computer_scroll" to ToolSpec("Scroll in app"),
        "computer_drag" to ToolSpec("Drag in app"),
        "computer_invoke_menu" to ToolSpec("Choose menu item", listOf(Target.JoinList("path", " \u203A "))),
        "list_memories" to ToolSpec("List memories"),
        "read_memory" to ToolSpec("Read memory", listOf(Target.Arg("id", mono = true))),
        "remember" to ToolSpec("Remember", listOf(Target.Arg("title"))),
        "update_memory" to ToolSpec("Update memory", listOf(Target.Arg("title"), Target.Arg("id", mono = true))),
        "forget_memory" to ToolSpec("Forget memory", listOf(Target.Arg("id", mono = true))),
        "marketplace_check" to ToolSpec("Check before publishing", listOf(Target.Path("path"))),
        "marketplace_publish" to ToolSpec("Publish to Marketplace", listOf(Target.Path("path"))),
        "marketplace_mine" to ToolSpec("List published"),
        "marketplace_unlist" to ToolSpec("Unlist from Marketplace", listOf(Target.Arg("listing"))),
        "list_workflows" to ToolSpec("List workflows"),
        "suggest_workflow" to ToolSpec("Suggest workflow", listOf(Target.Arg("title"))),
        "create_workflow" to ToolSpec("Create workflow"),
        "report_step" to ToolSpec("Report step", listOf(Target.Arg("outcome"))),
        "pick_step_agents" to ToolSpec("Pick step agents"),
        "find_settings" to ToolSpec("Find settings", listOf(Target.Arg("query"))),
        "open_settings" to ToolSpec("Open settings", listOf(Target.Arg("id", mono = true))),
        "change_settings" to ToolSpec("Change settings"),
        "ssh_list_servers" to ToolSpec("List managed SSH servers", listOf(Target.Arg("group"), Target.Arg("query"))),
        "ssh_request_access" to ToolSpec("Request SSH access", listOf(Target.JoinList("servers", ", "))),
        "ssh_read_file" to ToolSpec("Read remote SSH file", listOf(Target.Arg("path", mono = true), Target.Arg("server"))),
        "ssh_exec" to ToolSpec("Run SSH command", listOf(Target.Arg("command", mono = true))),
    )

    private val lenientJson = Json { ignoreUnknownKeys = true; isLenient = true }

    /** Resolves an MCP tool call into a short display name, target, monospace flag, and icon. */
    fun ofMcp(
        tool: ToolEntry,
        projectPath: String? = null,
        sessionTitleLookup: (String) -> String? = { null },
        projectRoots: List<String> = emptyList(),
    ): ToolDisplayName? {
        val raw = tool.title
        val strict = !McpCall.allowsAmbiguousToolTitle(tool.toolKind, tool.rawInput)
        val parts = if (!strict && "kettu_" in raw) raw.split(',') else emptyList()
        val title = if (parts.isEmpty()) raw else parts.map { part ->
            val joined = YuyuBrand.joinedToolName(part.trim()) ?: return@map part
            if (joined !in YUYU_OWN_TOOLS && PluginToolName.parse(joined) == null) {
                return ToolDisplayName(raw, null, mono = false, icon = YuyuIcon.Mcp)
            }
            if (parts.size == 1 && joined in YUYU_OWN_TOOLS && part.trimStart().startsWith("mcp_")) {
                return ToolDisplayName(McpCall.builtinTitle(joined), null, mono = false, icon = YuyuIcon.Mcp)
            }
            "kettu_$joined"
        }.joinToString(",")
        val calls = McpCall.of(title, strict) ?: return null
        val first = calls.firstOrNull() ?: return null
        if (calls.size > 1) {
            val names = calls.mapIndexed { index, call ->
                val joined = parts.getOrNull(index)?.let { YuyuBrand.joinedToolName(it.trim()) }
                val plugin = joined?.let { PluginToolName.parse(it) }
                when {
                    plugin != null -> "${plugin.plugin}: ${plugin.tool}"
                    call.server == McpCall.KETTU -> kettuName(call.tool)
                    else -> "${call.server}: ${call.tool}"
                }
            }
            return ToolDisplayName(name = names.joinToString(", "), target = null, mono = false, icon = YuyuIcon.Mcp)
        }
        if (first.server != McpCall.KETTU) {
            val icon = if (first.server.equals("github", ignoreCase = true)) YuyuIcon.Github else YuyuIcon.Mcp
            return ToolDisplayName(name = "${first.server}:", target = first.tool, mono = true, icon = icon)
        }
        val icon = iconForKettuTool(first.tool)
        val spec = TOOLS[first.tool]
        if (spec == null) {
            PluginToolName.parse(first.tool)?.let { plugin ->
                return ToolDisplayName(name = plugin.tool, target = plugin.plugin, mono = false, icon = YuyuIcon.Puzzle)
            }
            return ToolDisplayName(name = McpCall.builtinToolName(first.tool), target = null, mono = false, icon = icon)
        }
        val args = if (first.direct) parseArgs(tool.rawInput) else emptyMap()
        for (target in spec.targets) {
            val resolved = resolveTarget(target, args, projectPath, projectRoots, sessionTitleLookup)
            if (resolved != null) {
                return ToolDisplayName(
                    name = YuyuStrings.t(spec.key),
                    target = if (first.tool == "call_kettu_tool") McpCall.builtinToolName(resolved.first) else resolved.first,
                    mono = resolved.second,
                    icon = icon,
                )
            }
        }
        return ToolDisplayName(name = YuyuStrings.t(spec.key), target = null, mono = false, icon = icon)
    }

    /**
     * Resolves any [ToolEntry] into short verb + target + mono + icon, matching iOS `ToolEntry.words`.
     */
    fun resolve(
        tool: ToolEntry,
        done: Boolean,
        projectPath: String? = null,
        sessionTitleLookup: (String) -> String? = { null },
        projectRoots: List<String> = emptyList(),
    ): ToolDisplayName {
        ofMcp(tool, projectPath, sessionTitleLookup, projectRoots)?.let { return it }

        val verb: String? = when (tool.toolKind) {
            ToolEntry.Kind.READ -> YuyuStrings.t(if (done) "Read" else "Reading")
            ToolEntry.Kind.EDIT -> YuyuStrings.t(if (done) "Edited" else "Editing")
            ToolEntry.Kind.DELETE -> YuyuStrings.t(if (done) "Deleted" else "Deleting")
            ToolEntry.Kind.MOVE -> YuyuStrings.t(if (done) "Moved" else "Moving")
            ToolEntry.Kind.SEARCH -> YuyuStrings.t(if (done) "Searched" else "Searching")
            ToolEntry.Kind.EXECUTE -> YuyuStrings.t(if (done) "Ran" else "Running")
            ToolEntry.Kind.FETCH -> YuyuStrings.t(if (done) "Fetched" else "Fetching")
            ToolEntry.Kind.THINK -> YuyuStrings.t(if (done) "Thought" else "Thinking")
            ToolEntry.Kind.SWITCH_MODE, ToolEntry.Kind.OTHER -> null
        }
        val fallbackIcon = defaultIcon(tool.toolKind)
        if (verb == null) {
            val fallbackName = tool.label?.takeIf { it.isNotBlank() } ?: tool.displayTitle.ifBlank { tool.toolKind.rawValue }
            return ToolDisplayName(name = McpCall.displayTitle(fallbackName), target = null, mono = false, icon = fallbackIcon)
        }

        val firstPath = tool.locations.firstOrNull()?.path?.takeIf { it.isNotBlank() }
        return when (tool.toolKind) {
            ToolEntry.Kind.READ, ToolEntry.Kind.EDIT, ToolEntry.Kind.DELETE, ToolEntry.Kind.MOVE -> {
                if (firstPath != null) {
                    ToolDisplayName(verb, relativePath(firstPath, projectPath, projectRoots), mono = true, icon = fallbackIcon)
                } else {
                    val lowerTitle = tool.displayTitle.lowercase(Locale.ROOT)
                    val prefix = verb.lowercase(Locale.ROOT).take(4)
                    val redundant = prefix.isNotEmpty() && lowerTitle.startsWith(prefix)
                    ToolDisplayName(verb, if (redundant) null else tool.displayTitle.takeIf { it.isNotBlank() }, mono = false, icon = fallbackIcon)
                }
            }
            ToolEntry.Kind.EXECUTE -> {
                val cmd = tool.rawInput?.let(::extractCommandPreview)
                    ?: tool.displayTitle.takeIf { it.isNotBlank() && !it.equals(verb, ignoreCase = true) }
                ToolDisplayName(verb, cmd, mono = true, icon = fallbackIcon)
            }
            else -> {
                val rawTarget = extractGenericTarget(tool)?.trim()
                val cleaned = rawTarget?.takeIf { it.isNotEmpty() && !it.equals(verb, ignoreCase = true) }
                ToolDisplayName(verb, cleaned, mono = true, icon = fallbackIcon)
            }
        }
    }

    /** True when [tool] is a workflow step-check tool (`report_step` or `pick_step_agents`). */
    fun isStepCheckTool(tool: ToolEntry): Boolean {
        val calls = McpCall.of(tool.title) ?: return false
        val first = calls.singleOrNull() ?: return false
        return first.server == McpCall.KETTU && (first.tool == "report_step" || first.tool == "pick_step_agents")
    }

    internal fun kettuName(tool: String): String {
        val spec = TOOLS[tool] ?: return McpCall.builtinToolName(tool)
        return YuyuStrings.t(spec.key)
    }

    internal fun relativePath(
        path: String,
        projectPath: String?,
        projectRoots: List<String> = emptyList(),
    ): String {
        if (projectPath.isNullOrBlank() && projectRoots.isEmpty()) return path
        return displayPathRelativeToProject(
            path = path,
            projectFolder = projectPath.orEmpty(),
            projectRoots = projectRoots,
        )
    }

    private fun iconForKettuTool(tool: String): YuyuIcon = when {
        tool == "browser_take_screenshot" || tool == "device_screenshot" -> YuyuIcon.Screenshot
        tool == "set_plan" -> YuyuIcon.Plan
        tool == "list_agents" || tool == "pick_step_agents" -> YuyuIcon.Users
        tool == "report_problem" -> YuyuIcon.Bug
        tool == "read_kettu_guide" -> YuyuIcon.Book
        tool == "call_kettu_tool" -> YuyuIcon.Search
        tool == "request_decision" -> YuyuIcon.Shapes
        tool == "request_file_access" -> YuyuIcon.Lock
        "settings" in tool -> YuyuIcon.Settings
        tool.startsWith("browser_") -> YuyuIcon.Globe
        tool.startsWith("device_") -> YuyuIcon.Phone
        tool.startsWith("terminal_") -> YuyuIcon.Terminal
        tool.startsWith("computer_") -> YuyuIcon.Cursor
        "artifact" in tool || "comment" in tool -> YuyuIcon.Artifacts
        "session" in tool || tool == "send_message" -> YuyuIcon.Subsession
        "memor" in tool || tool == "remember" -> YuyuIcon.Memory
        tool.startsWith("marketplace_") -> YuyuIcon.Marketplace
        tool.startsWith("ssh_") -> YuyuIcon.Server
        "workflow" in tool || "step" in tool -> YuyuIcon.Workflow
        else -> YuyuIcon.Mcp
    }

    private fun defaultIcon(kind: ToolEntry.Kind): YuyuIcon = when (kind) {
        ToolEntry.Kind.READ -> YuyuIcon.FileView
        ToolEntry.Kind.EDIT -> YuyuIcon.FileEdit
        ToolEntry.Kind.DELETE -> YuyuIcon.Trash
        ToolEntry.Kind.MOVE -> YuyuIcon.Folder
        ToolEntry.Kind.SEARCH -> YuyuIcon.Search
        ToolEntry.Kind.EXECUTE -> YuyuIcon.Terminal
        ToolEntry.Kind.FETCH -> YuyuIcon.Globe
        ToolEntry.Kind.THINK -> YuyuIcon.Think
        ToolEntry.Kind.SWITCH_MODE -> YuyuIcon.Sliders
        ToolEntry.Kind.OTHER -> YuyuIcon.Wrench
    }

    private fun parseArgs(rawInput: String?): Map<String, Any?> {
        if (rawInput.isNullOrBlank()) return emptyMap()
        val parsed = runCatching { lenientJson.parseToJsonElement(rawInput) as? JsonObject }.getOrNull()
        if (parsed != null) {
            return parsed.entries.associate { (k, v) -> k to unwrapJson(v) }
        }
        return mapOf("command" to rawInput.trim())
    }

    private fun unwrapJson(el: kotlinx.serialization.json.JsonElement): Any? = when (el) {
        is JsonPrimitive -> if (el.isString) el.content else el.content
        is JsonArray -> el.mapNotNull { (it as? JsonPrimitive)?.content }
        else -> null
    }

    private fun words(value: Any?): String? {
        val text = (value as? String)?.trim() ?: return null
        return text.ifEmpty { null }
    }

    private fun resolveTarget(
        target: Target,
        args: Map<String, Any?>,
        projectPath: String?,
        projectRoots: List<String>,
        sessionTitleLookup: (String) -> String?,
    ): Pair<String, Boolean>? = when (target) {
        is Target.Arg -> words(args[target.key])?.let { it to target.mono }
        is Target.Path -> words(args[target.key])?.let { relativePath(it, projectPath, projectRoots) to true }
        is Target.JoinList -> {
            val list = (args[target.key] as? List<*>)?.mapNotNull { words(it) }.orEmpty()
            if (list.isEmpty()) null else list.joinToString(target.separator) to true
        }
        is Target.Session -> words(args[target.key])?.let { sid ->
            sessionTitleLookup(sid)?.takeIf { it.isNotBlank() }?.let { it to false }
        }
    }

    private fun extractCommandPreview(rawInput: String): String? {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.startsWith("{")) {
            val obj = runCatching { lenientJson.parseToJsonElement(trimmed) as? JsonObject }.getOrNull()
            val cmd = (obj?.get("command") as? JsonPrimitive)?.content
                ?: (obj?.get("cmd") as? JsonPrimitive)?.content
            if (!cmd.isNullOrBlank()) return cmd.lineSequence().firstOrNull { it.isNotBlank() }?.trim()?.take(80)
        }
        return trimmed.lineSequence().firstOrNull { it.isNotBlank() }?.trim()?.take(80)
    }

    private fun extractGenericTarget(tool: ToolEntry): String? {
        val trimmed = tool.rawInput?.trim()
        if (!trimmed.isNullOrEmpty() && trimmed.startsWith("{")) {
            val obj = runCatching { lenientJson.parseToJsonElement(trimmed) as? JsonObject }.getOrNull()
            for (key in listOf("query", "pattern", "url", "path", "file_path", "target")) {
                val v = (obj?.get(key) as? JsonPrimitive)?.content?.trim()
                if (!v.isNullOrEmpty()) return v.take(80)
            }
        }
        return tool.locations.firstOrNull()?.path
            ?: tool.displayTitle.takeIf { it.isNotBlank() }
    }
}
