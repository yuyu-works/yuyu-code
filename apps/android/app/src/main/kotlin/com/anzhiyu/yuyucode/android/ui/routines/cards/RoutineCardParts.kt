package com.anzhiyu.yuyucode.android.ui.routines.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.answerGrantsFullAccess
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LocalAppLocked
import com.anzhiyu.yuyucode.android.ui.common.SiteIconRegistry
import com.anzhiyu.yuyucode.android.ui.common.answersPaused
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.rememberAskingPress
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.saysRequestWhole
import com.anzhiyu.yuyucode.android.ui.requests.visualTextUnits
import com.anzhiyu.yuyucode.android.ui.session.McpCall
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.resolvePermissionRisk
import com.anzhiyu.yuyucode.kit.model.unwrapFencedOutput
import com.anzhiyu.yuyucode.kit.yuyu.asksForAccess
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json

@Composable
internal fun RoutineAvatar(
    agentId: String,
    bot: BotView? = null,
    host: HostModel? = null,
    size: Dp = 44.dp,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val radii = Palette.radii
    val shape = RoundedCornerShape(if (radii.hasCustomRadius) radii.tile.dp else size * 0.28f)
    Box(modifier.size(size).clip(shape), contentAlignment = Alignment.Center) {
        if (bot != null) {
            BotAvatarView(bot.avatar, bot.name, size, botId = bot.id, host = host, offline = host?.isOnline == false)
        } else {
            val tint = when (agentId.substringBefore("~")) {
                "claude-code" -> colors.att.copy(alpha = 0.10f)
                "codex" -> colors.violet.copy(alpha = 0.12f)
                else -> colors.subtle
            }
            Box(Modifier.fillMaxSize().background(colors.card).background(tint), contentAlignment = Alignment.Center) {
                AgentMark(agentId, size = size * 0.56f)
            }
        }
    }
}

internal fun routineFreshText(count: Int, isZh: Boolean): String =
    if (isZh) "$count 条新" else "$count new"

@Composable
internal fun RoutineFreshCount(count: Int, isZh: Boolean, modifier: Modifier = Modifier) {
    if (count > 0) {
        Text(
            routineFreshText(count, isZh), modifier, color = Palette.colors.control,
            style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
        )
    }
}

@Composable
internal fun RoutineSecondLine(
    text: String,
    fresh: Int,
    isZh: Boolean,
    modifier: Modifier = Modifier,
    color: Color = Palette.colors.ink3,
) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        RoutineFreshCount(fresh, isZh)
        Text(
            text, style = YuyuType.facts.copy(fontSize = 14.sp), color = color,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
internal fun RoutineTimeSlot(
    time: String?,
    caption: String?,
    working: Boolean = false,
    captionColor: Color = Palette.colors.ink3,
    inline: Boolean = false,
) {
    val content: @Composable () -> Unit = {
        if (working) DotMatrix(size = 15.dp)
        if (time != null) {
            Text(
                time, color = Palette.colors.ink, textAlign = if (inline) TextAlign.Start else TextAlign.End,
                style = YuyuType.navTitle.copy(fontSize = 19.sp, lineHeight = 23.sp, fontFeatureSettings = "tnum"),
            )
        }
        if (!caption.isNullOrEmpty()) {
            Text(
                caption, color = captionColor, style = YuyuType.pill.copy(fontWeight = FontWeight.Normal),
                textAlign = if (inline) TextAlign.Start else TextAlign.End,
            )
        }
    }
    if (inline) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) { content() }
    } else {
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) { content() }
    }
}

internal enum class RoutineActionStyle { SECONDARY, PRIMARY, DANGER }

@Composable
internal fun RoutineCardActions(
    firstLabel: String,
    onFirst: () -> Unit,
    secondLabel: String? = null,
    onSecond: (() -> Unit)? = null,
    enabled: Boolean = true,
    buttonHeight: Dp = 38.dp,
    firstStyle: RoutineActionStyle = RoutineActionStyle.SECONDARY,
    secondStyle: RoutineActionStyle = RoutineActionStyle.PRIMARY,
) {
    val colors = Palette.colors
    val radii = Palette.radii
    val shape = RoundedCornerShape(radii.pill.dp)
    val press = rememberAskingPress()
    val interactive = enabled && !press.waits && !answersPaused()

    @Composable
    fun Action(label: String, style: RoutineActionStyle, modifier: Modifier, onClick: () -> Unit) {
        val primary = style == RoutineActionStyle.PRIMARY
        Box(
            modifier.heightIn(min = 48.dp).clip(shape).alpha(if (interactive) 1f else 0.55f)
                .clickable(enabled = interactive, role = Role.Button) { press.run(onClick) },
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.fillMaxWidth().heightIn(min = buttonHeight)
                    .background(if (primary) colors.control else colors.card, shape)
                    .then(if (primary) Modifier else Modifier.border(0.5.dp, colors.line, shape))
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label, style = YuyuType.button.copy(fontWeight = FontWeight.SemiBold),
                    textAlign = TextAlign.Center,
                    color = when (style) {
                        RoutineActionStyle.PRIMARY -> colors.onFill
                        RoutineActionStyle.SECONDARY -> colors.ink
                        RoutineActionStyle.DANGER -> colors.danger
                    },
                )
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxWidth().dropsPausedTaps()) {
        if (secondLabel == null || onSecond == null) {
            Action(firstLabel, firstStyle, Modifier.fillMaxWidth(), onFirst)
        } else {
            val units = maxOf(visualTextUnits(firstLabel), visualTextUnits(secondLabel))
            val width = (units * 8 * LocalDensity.current.fontScale).dp + 24.dp
            if (width * 2 + 10.dp > maxWidth) {
                Column {
                    Action(firstLabel, firstStyle, Modifier.fillMaxWidth(), onFirst)
                    Action(secondLabel, secondStyle, Modifier.fillMaxWidth(), onSecond)
                }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Action(firstLabel, firstStyle, Modifier.weight(1f), onFirst)
                    Action(secondLabel, secondStyle, Modifier.weight(1f), onSecond)
                }
            }
        }
    }
}

// Approval precedes execution. Even a single fenced block may be an extra instruction.
private fun ToolContent.isRoutineEcho(command: String): Boolean {
    if (this !is ToolContent.Markdown || permissionLines != null) return false
    val text = markdown.trim().replace("\r\n", "\n")
    if (text == command || text == "$ $command") return true
    val fence = text.takeWhile { it == '`' }
    val echo = if (fence.length >= 3) {
        val language = text.substringBefore('\n').removePrefix(fence)
        if (language !in listOf("", "console", "shell", "sh", "bash", "zsh", "powershell")) return false
        unwrapFencedOutput(fence + "\n" + text.substringAfter('\n'))
    } else {
        text.removeSurrounding("`")
    }
    return echo == command || echo == "$ $command"
}

private fun singleRoutineCommand(text: String): Boolean {
    if ((text.startsWith('{') && text.endsWith('}') || text.startsWith('[') && text.endsWith(']')) &&
        runCatching { Json.parseToJsonElement(text) }.isSuccess
    ) return false
    // fitsOneLine already excludes &&, pipes, semicolons and line breaks.
    // A lone & starts another job, except in redirections like 2>&1 and &>log.
    for ((i, ch) in text.withIndex()) {
        if (ch != '&' || text.getOrNull(i + 1) == '>') continue
        val before = text.getOrNull(i - 1)
        if ((before == '>' || before == '<') && text.getOrNull(i - 2) != '\\') continue
        return false
    }
    return true
}

// Codex offers both decline and cancel as reject_once. Match the request dock's first choice.
internal fun PendingPermission.routineAnswerOption(kind: PermissionKind): PendingPermission.Option? {
    val option = when (kind) {
        PermissionKind.REJECT_ONCE -> options.firstOrNull { it.kind == kind }
        PermissionKind.ALLOW_ONCE -> options.singleOrNull { it.kind == kind }
        else -> null
    } ?: return null
    return option.takeIf { option.id.isNotBlank() && options.count { it.id == option.id } == 1 }
}

// Use the notification's completeness check, with the in-app list's narrower set of actions.
// Never substitute an always/session choice for either of the two one-time choices.
internal fun routineQuickPermission(requests: List<ThreadRequest>): ThreadRequest.Permission? {
    val request = requests.singleOrNull() as? ThreadRequest.Permission ?: return null
    val tool = request.tool
    val permission = request.permission
    if (tool.toolKind != ToolEntry.Kind.EXECUTE && tool.toolKind != ToolEntry.Kind.FETCH) return null
    if (permission.requestId.isBlank() || permission.questions != null || permission.plan != null ||
        permission.elicitation != null || permission.asksForAccess || tool.asksForAccess ||
        resolvePermissionRisk(permission, tool.toolKind) == PermissionRisk.DESTRUCTIVE
    ) return null
    if (permission.mcpTool != null || permission.displayMcpTool != null) return null
    if (!tool.commandInput.isNullOrEmpty() || McpCall.of(tool.title) != null) return null
    val shown = buildPermissionRequestPresentation(request)
    val target = shown.targetText ?: return null
    if (target.isBlank() || shown.contentDigested || !shown.fitsOneLine || !saysRequestWhole(shown.headline)) return null
    val line = shown.line
    if (tool.toolKind == ToolEntry.Kind.EXECUTE) {
        if (target.trim() != line || !singleRoutineCommand(line) || tool.content.any { !it.isRoutineEcho(line) }) return null
    } else if (target != line || SiteIconRegistry.extractFirstHttpUrl(line) != line || tool.content.isNotEmpty()) {
        return null
    }
    for (kind in listOf(PermissionKind.ALLOW_ONCE, PermissionKind.REJECT_ONCE)) {
        val option = permission.routineAnswerOption(kind) ?: return null
        if (answerGrantsFullAccess(request, kind.rawValue, mapOf("optionId" to option.id))) return null
    }
    return request
}

internal fun sameRoutinePermission(
    request: ThreadRequest.Permission,
    current: List<ThreadRequest>,
    entries: Int,
    suggestions: Int,
    reported: Int,
): Boolean = entries == 1 && suggestions == 0 && reported <= 1 && routineQuickPermission(current) == request

@Composable
internal fun RoutineAnswerButtons(
    app: AppModel,
    host: HostModel,
    sessionId: String,
    request: ThreadRequest.Permission,
    enabled: Boolean = true,
    buttonHeight: Dp = 38.dp,
) {
    val locked = LocalAppLocked.current
    val answers by host.answers.state.collectAsState()
    val state = answers[sessionId]
    var sending by remember(host, sessionId, request) { mutableStateOf<PermissionKind?>(null) }

    val scope = rememberCoroutineScope()

    fun stillCurrent(epoch: Long): Boolean {
        if (app.lock.locked.value || !app.requests.isCurrent(host, sessionId, epoch) ||
            host.answers.of(sessionId).hides(request)
        ) return false
        val snapshot = app.requests.state.value
        val open = snapshot.asksByKey["${host.id}/$sessionId"] ?: return false
        val state = host.state.value
        val current = snapshot.waitingRequestsFor(host.id, sessionId, botRequests = state.botRequests)
        return sameRoutinePermission(
            request, current, open.entries.size, open.suggestions.orEmpty().size,
            state.session(sessionId)?.permissionCount ?: 0,
        )
    }

    fun send(kind: PermissionKind) {
        if (sending != null || !enabled || locked || app.lock.locked.value || !host.isOnline ||
            host.answers.of(sessionId).hides(request)
        ) return
        val option = request.permission.routineAnswerOption(kind) ?: return
        val epoch = host.state.value.connectionEpoch
        sending = kind
        scope.launch(Dispatchers.Main.immediate) {
            if (!app.requests.waitUntilCurrent(host, sessionId, epoch) || !stillCurrent(epoch)) {
                app.requests.requireReview(host.id, sessionId)
                sending = null
                app.showToast(YuyuStrings.t("Couldn't send your answer"))
                return@launch
            }
            val accepted = host.answers.answer(
                sessionId = sessionId,
                request = request,
                decision = kind.rawValue,
                payload = mapOf("optionId" to option.id),
                beforeSend = {
                    stillCurrent(epoch).also { valid ->
                        if (!valid) app.requests.requireReview(host.id, sessionId)
                    }
                },
                onFailed = { app.showToast(it) },
                onSettled = { sending = null },
                onAnswered = {
                    app.requests.invalidateSession(host.id, sessionId)
                    host.scheduleRefresh()
                },
            )
            if (!accepted) {
                sending = null
                app.showToast(YuyuStrings.t("Couldn't send your answer"))
            }
        }
    }

    val busy = sending != null || state?.hides(request) == true
    RoutineCardActions(
        firstLabel = YuyuStrings.t(if (sending == PermissionKind.REJECT_ONCE) "Sending…" else "Deny"),
        onFirst = { send(PermissionKind.REJECT_ONCE) },
        secondLabel = YuyuStrings.t(if (sending == PermissionKind.ALLOW_ONCE) "Sending…" else "Allow once"),
        onSecond = { send(PermissionKind.ALLOW_ONCE) },
        enabled = enabled && host.isOnline && !busy && !locked,
        buttonHeight = buttonHeight,
    )
    state?.failure(request)?.takeUnless { busy }?.let {
        Text(it, style = YuyuType.facts, color = Palette.colors.danger)
    }
}
