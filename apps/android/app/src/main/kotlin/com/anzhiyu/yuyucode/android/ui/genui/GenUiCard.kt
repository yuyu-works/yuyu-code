package com.anzhiyu.yuyucode.android.ui.genui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.quantizedPingPongPhase
import com.anzhiyu.yuyucode.android.ui.common.remember30FpsTimeMsState
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.kit.client.genUiDismiss
import com.anzhiyu.yuyucode.kit.client.genUiPromote
import com.anzhiyu.yuyucode.kit.client.genUiSubmit
import com.anzhiyu.yuyucode.kit.model.GenUiCardKey
import com.anzhiyu.yuyucode.kit.model.GenUiEntry
import com.anzhiyu.yuyucode.kit.model.GenUiMode
import com.anzhiyu.yuyucode.kit.model.GenUiNode
import com.anzhiyu.yuyucode.kit.model.GenUiSaveResult
import com.anzhiyu.yuyucode.kit.model.GenUiState
import com.anzhiyu.yuyucode.kit.model.GenUiStateDraftStore
import com.anzhiyu.yuyucode.kit.model.GenUiStatus
import com.anzhiyu.yuyucode.kit.model.GenUiSyncIssue
import com.anzhiyu.yuyucode.kit.model.GenUiValue
import com.anzhiyu.yuyucode.kit.model.canonicalGenUiStateJson
import com.anzhiyu.yuyucode.kit.model.classifyGenUiSaveFailure
import com.anzhiyu.yuyucode.kit.model.encodeGenUiState
import com.anzhiyu.yuyucode.kit.model.evalGenUiCondition
import com.anzhiyu.yuyucode.kit.model.evalGenUiExpr
import com.anzhiyu.yuyucode.kit.model.interpolateGenUiText

@OptIn(ExperimentalSerializationApi::class)
private val CopyPrettyJson = Json {
    prettyPrint = true
    prettyPrintIndent = "  "
}

/**
 * Connected thread entry card for an in-session GenUI card (Tier-1 declarative spec & Tier-2 HTML).
 *
 * Strictly follows Style A:
 * - Pure neutral clean card surface (`colors.card`) with `0.5dp` neutral hairline border (`colors.line`)
 * - Zero left orange accent stripe
 * - Quiet `7dp` fox-orange pulsing dot beside status text when `status == waiting`
 * - Compact recessed neutral summary bar when `submitted` or `dismissed` (tap to expand details)
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GenUiTimelineCard(
    entry: GenUiEntry,
    sessionId: String,
    host: HostModel,
    isOnline: Boolean,
    onOpenArtifact: (String) -> Unit,
    onToast: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current

    val cardKey = remember(host.id, sessionId, entry.id) {
        GenUiCardKey(hostId = host.id, sessionId = sessionId, entryId = entry.id)
    }
    val draftStore = host.genUiDrafts
    val draftSession = remember(draftStore, cardKey) {
        draftStore.open(
            key = cardKey,
            initialState = entry.state,
            status = entry.status,
        )
    }

    var draftState by remember(draftSession) { mutableStateOf(draftSession.currentDraft()) }
    var syncIssue by remember(draftSession) { mutableStateOf(draftSession.syncIssue()) }
    var locallySettled by remember(draftSession) { mutableStateOf(draftSession.isSettled()) }
    var busy by remember(cardKey) { mutableStateOf(false) }
    var promoting by remember(cardKey) { mutableStateOf(false) }
    var errorMessage by remember(cardKey) { mutableStateOf<String?>(null) }
    var settledExpanded by rememberSaveable(host.id, sessionId, entry.id) { mutableStateOf(false) }
    val entryArtifactId = entry.artifactId
    var localArtifactId by rememberSaveable(host.id, sessionId, entry.id) { mutableStateOf(entryArtifactId) }

    val remote = remember(entry.state, entry.status) { canonicalGenUiStateJson(entry.state) to entry.status }
    var lastRemote by remember(draftSession) { mutableStateOf(remote) }

    DisposableEffect(draftSession) {
        draftSession.attach { snapshot ->
            draftState = snapshot.draftState
            locallySettled = snapshot.settled
            syncIssue = draftSession.syncIssue()
        }
        syncIssue = draftSession.syncIssue()
        draftState = draftSession.currentDraft()
        locallySettled = draftSession.isSettled()
        onDispose {
            draftSession.dispose()
        }
    }

    // open() already handled the initial timeline snapshot, which can predate a reconnect read.
    LaunchedEffect(draftSession, remote) {
        if (lastRemote == remote) return@LaunchedEffect
        lastRemote = remote
        draftSession.syncRemote(entry.state, entry.status)
    }

    LaunchedEffect(draftSession, isOnline) {
        if (isOnline) {
            draftSession.flushIfOwed()
        }
    }

    LaunchedEffect(entryArtifactId) {
        if (!entryArtifactId.isNullOrBlank()) {
            localArtifactId = entryArtifactId
        }
    }

    val readOnly = entry.status.isSettled || locallySettled
    val effectiveArtifactId = entryArtifactId?.takeIf { it.isNotBlank() } ?: localArtifactId

    fun handleFieldChange(key: String, value: GenUiValue) {
        if (readOnly || busy || promoting) return
        errorMessage = null
        draftSession.editField(key, value)?.let { draftState = it }
    }

    fun handleHtmlSaveState(edit: GenUiHtmlEdit) {
        if (readOnly) return
        errorMessage = null
        draftSession.replaceState(edit.applyTo(draftSession.currentDraft()))?.let { draftState = it }
    }

    fun handleReset() {
        if (readOnly || busy || promoting) return
        val base = entry.initialState ?: entry.state
        errorMessage = null
        draftSession.resetState(base)?.let { draftState = it }
    }

    fun handleDismiss() {
        if (busy || promoting || readOnly || !isOnline) return
        val connection = host.genUiConnection ?: return
        if (!draftSession.beginTerminalAction()) return
        busy = true
        errorMessage = null
        scope.launch {
            var settled = false
            try {
                if (host.genUiConnection !== connection) return@launch
                host.client.genUiDismiss(sessionId = sessionId, entryId = entry.id)
                settled = true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (host.genUiConnection !== connection) return@launch
                if (classifyGenUiSaveFailure(e) == GenUiSaveResult.TERMINAL_REJECTED) {
                    settled = true
                }
                errorMessage = e.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Action failed")
            } finally {
                draftSession.endTerminalAction(succeeded = settled && host.genUiConnection === connection)
                busy = false
            }
        }
    }

    fun syncFailureText() = if (YuyuStrings.isChinese()) {
        "卡片未能同步，已保留你的修改。请重试。"
    } else {
        "Could not sync this card. Your edits are still here. Please try again."
    }

    fun showSyncFailure() {
        if (draftSession.isSettled()) {
            onToast(YuyuStrings.t("This request was already answered or withdrawn."))
        } else if (draftSession.syncIssue() == null) {
            errorMessage = syncFailureText()
        }
    }

    suspend fun readyState(connection: Any?, forSubmit: Boolean): GenUiState? {
        if (connection == null) {
            errorMessage = YuyuStrings.t("Host is offline")
            return null
        }
        if (host.genUiConnection !== connection) {
            showSyncFailure()
            return null
        }
        val state = draftSession.flushAndAwait(forSubmit)
        if (state != null && host.genUiConnection === connection) return state
        showSyncFailure()
        return null
    }

    fun handleSubmit(
        action: String,
        button: GenUiNode.Button? = null,
        html: GenUiHtmlSubmitEvent? = null,
    ) {
        // A queued HTML event may be the only copy of this edit, even if the action is now busy.
        html?.let { handleHtmlSaveState(it.edit) }
        if (busy || promoting || readOnly) return
        val connection = host.genUiConnection
        busy = true
        errorMessage = null
        scope.launch {
            var submission: GenUiStateDraftStore.TerminalAction? = null
            var settled = false
            try {
                val state = readyState(connection, forSubmit = true) ?: return@launch
                if (button != null) {
                    val disabled = button.disabledWhen != null && evalGenUiCondition(button.disabledWhen, state)
                    if (disabled || !evalGenUiCondition(button.visibleWhen, state)) {
                        errorMessage = if (YuyuStrings.isChinese()) {
                            "卡片已更新，请重新选择。"
                        } else {
                            "This card has changed. Please choose again."
                        }
                        return@launch
                    }
                }
                submission = draftSession.beginSubmission(state)
                if (submission == null) {
                    showSyncFailure()
                    return@launch
                }
                fun resolve(template: String?) =
                    template?.let { interpolateGenUiText(it, state).trim() }?.takeIf { it.isNotEmpty() }
                host.client.genUiSubmit(
                    sessionId = sessionId,
                    entryId = entry.id,
                    action = action,
                    state = state,
                    label = if (button != null) resolve(button.label) else html?.label,
                    summary = if (button != null) {
                        resolve(button.summaryTemplate ?: entry.spec?.footer?.summaryTemplate)
                    } else {
                        html?.summary
                    },
                    payload = html?.payload,
                )
                settled = true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (host.genUiConnection !== connection) return@launch
                if (classifyGenUiSaveFailure(e) == GenUiSaveResult.TERMINAL_REJECTED) {
                    settled = true
                }
                errorMessage = e.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Action failed")
            } finally {
                submission?.let {
                    draftSession.endTerminalAction(it, succeeded = settled && host.genUiConnection === connection)
                }
                busy = false
            }
        }
    }

    fun handleButton(button: GenUiNode.Button) {
        when (button.behavior) {
            GenUiNode.ButtonBehavior.RESET -> handleReset()
            GenUiNode.ButtonBehavior.COPY -> {
                val copyExpr = button.copyExpr
                val copyText = button.copyText
                val text = when {
                    copyExpr != null -> evalGenUiExpr(copyExpr, draftState)?.displayString().orEmpty()
                    copyText != null -> interpolateGenUiText(copyText, draftState)
                    else -> CopyPrettyJson.encodeToString(JsonObject.serializer(), encodeGenUiState(draftState))
                }
                clipboard.setText(AnnotatedString(text))
                onToast(YuyuStrings.t("Copied"))
            }
            GenUiNode.ButtonBehavior.SUBMIT -> handleSubmit(button.actionId, button = button)
        }
    }

    fun handlePromoteOrOpen() {
        val existing = effectiveArtifactId
        if (!existing.isNullOrBlank()) {
            onOpenArtifact(existing)
            return
        }
        if (promoting || busy || readOnly) return
        val connection = host.genUiConnection
        promoting = true
        errorMessage = null
        scope.launch {
            try {
                readyState(connection, forSubmit = false) ?: return@launch
                val result = host.client.genUiPromote(sessionId = sessionId, entryId = entry.id)
                if (host.genUiConnection !== connection) return@launch
                localArtifactId = result.artifactId
                onToast(YuyuStrings.t("Saved as Artifact"))
                onOpenArtifact(result.artifactId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (host.genUiConnection !== connection) return@launch
                errorMessage = e.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Could not save as Artifact")
            } finally {
                promoting = false
            }
        }
    }

    val renderCtx = remember(host, entry, draftState, readOnly, busy, promoting, isOnline, draftSession) {
        GenUiRenderContext(
            state = draftState,
            readOnly = readOnly,
            busy = busy || promoting,
            onChange = ::handleFieldChange,
            onButton = ::handleButton,
        )
    }

    // Compact recessed neutral summary bar for settled (submitted / dismissed) cards.
    if (entry.status.isSettled) {
        val isSubmitted = entry.status == GenUiStatus.SUBMITTED
        val summaryText = if (isSubmitted) {
            entry.submission?.summary?.takeIf { it.isNotBlank() }
                ?: entry.submission?.label?.takeIf { it.isNotBlank() }
                ?: entry.submission?.action?.takeIf { it.isNotBlank() }
                ?: YuyuStrings.t("Submitted")
        } else {
            YuyuStrings.t("Dismissed")
        }
        val barShape = RoundedCornerShape(10.dp)
        Column(
            modifier = modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp)
                .clip(barShape)
                .background(colors.codeBlock)
                .border(0.5.dp, colors.lineSubtle, barShape),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { settledExpanded = !settledExpanded }
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(
                    icon = if (isSubmitted) YuyuIcon.CheckCircle else YuyuIcon.XCircle,
                    size = 15.dp,
                    tint = if (isSubmitted) colors.success else colors.ink3,
                )
                Text(
                    text = entry.title.ifBlank { YuyuStrings.t("Interactive UI") },
                    style = YuyuType.facts.copy(fontSize = 13.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "·",
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
                Text(
                    text = summaryText,
                    style = YuyuType.facts.copy(fontSize = 12.5.sp),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Text(
                        text = if (settledExpanded) YuyuStrings.t("Collapse") else YuyuStrings.t("Expand"),
                        style = YuyuType.tag.copy(fontSize = 11.5.sp),
                        color = colors.ink3,
                    )
                    YuyuIconView(
                        icon = if (settledExpanded) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                        size = 12.dp,
                        tint = colors.ink3,
                    )
                }
            }

            AnimatedVisibility(
                visible = settledExpanded,
                enter = expandVertically() + fadeIn(),
                exit = shrinkVertically() + fadeOut(),
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.card)
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        GenUiBodyContent(
                            entry = entry,
                            draftState = draftState,
                            readOnly = true,
                            renderCtx = renderCtx,
                            onHtmlSaveState = {},
                            onHtmlSubmit = {},
                            onHtmlDismiss = {},
                        )
                        if (!effectiveArtifactId.isNullOrBlank()) {
                            YuyuButton(
                                text = YuyuStrings.t("Open Artifact"),
                                icon = YuyuIcon.Artifacts,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { onOpenArtifact(effectiveArtifactId) },
                            )
                        }
                    }
                }
            }
        }
        return
    }

    val isWaiting = entry.status == GenUiStatus.WAITING
    val footerActions = entry.spec?.footer?.actions.orEmpty()
    val footerSummary = entry.spec?.footer?.summaryTemplate
        ?.let { interpolateGenUiText(it, draftState).trim() }
        ?.takeIf { it.isNotEmpty() }
    val showFooter = footerActions.isNotEmpty() || footerSummary != null || isWaiting
    val initialState = entry.initialState
    val canReset = !readOnly && initialState != null &&
        canonicalGenUiStateJson(draftState) != canonicalGenUiStateJson(initialState)
    val showPromote = entry.mode == GenUiMode.HTML || !effectiveArtifactId.isNullOrBlank()

    // Style A: pure neutral card surface, 0.5dp hairline neutral border, zero left orange stripe.
    val cardShape = RoundedCornerShape(14.dp)
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp)
            .clip(cardShape)
            .background(colors.card)
            .border(0.5.dp, colors.line, cardShape),
    ) {
        // Card header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 14.dp, end = 14.dp, top = 13.dp, bottom = 9.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = entry.title.ifBlank { YuyuStrings.t("Interactive UI") },
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
                val subtitle = entry.spec?.subtitle?.takeIf { it.isNotBlank() }
                if (subtitle != null) {
                    Text(
                        text = interpolateGenUiText(subtitle, draftState),
                        style = YuyuType.facts.copy(fontSize = 12.5.sp),
                        color = colors.ink2,
                    )
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (isWaiting) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.padding(top = 2.dp),
                    ) {
                        GenUiWaitingPulseDot()
                        Text(
                            text = YuyuStrings.t("Waiting"),
                            style = YuyuType.tag.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                            color = colors.att,
                        )
                    }
                }
                if (canReset) {
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(RoundedCornerShape(7.dp))
                            .clickable(enabled = !busy && !promoting && !readOnly) { handleReset() },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Undo, size = 15.dp, tint = colors.iconInk)
                    }
                }
                if (showPromote) {
                    val hasArtifact = !effectiveArtifactId.isNullOrBlank()
                    val chipShape = RoundedCornerShape(7.dp)
                    Row(
                        modifier = Modifier
                            .clip(chipShape)
                            .background(colors.subtle)
                            .border(0.5.dp, colors.lineSubtle, chipShape)
                            .clickable(enabled = !promoting && (hasArtifact || (!busy && !readOnly))) {
                                handlePromoteOrOpen()
                            }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        YuyuIconView(
                            icon = if (hasArtifact) YuyuIcon.External else YuyuIcon.Artifacts,
                            size = 13.dp,
                            tint = colors.ink2,
                        )
                        Text(
                            text = when {
                                promoting -> YuyuStrings.t("Saving…")
                                hasArtifact -> YuyuStrings.t("Open Artifact")
                                else -> YuyuStrings.t("Save as Artifact")
                            },
                            style = YuyuType.tag.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
                            color = colors.ink2,
                        )
                    }
                }
            }
        }

        // Card body (Tier-1 declarative nodes or Tier-2 sandboxed HTML)
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(
                    start = if (entry.mode == GenUiMode.HTML) 0.dp else 14.dp,
                    end = if (entry.mode == GenUiMode.HTML) 0.dp else 14.dp,
                    top = 2.dp,
                    bottom = if (showFooter) 12.dp else 14.dp,
                ),
        ) {
            GenUiBodyContent(
                entry = entry,
                draftState = draftState,
                readOnly = readOnly,
                renderCtx = renderCtx,
                onHtmlSaveState = ::handleHtmlSaveState,
                onHtmlSubmit = { ev -> handleSubmit(ev.action, html = ev) },
                onHtmlDismiss = ::handleDismiss,
            )
        }

        val message = when (syncIssue) {
            GenUiSyncIssue.CONFLICT -> if (YuyuStrings.isChinese()) {
                "电脑也修改了同一项。已保留手机上的内容，确认后再保存。"
            } else {
                "The same field changed on the computer. Review your edits before saving."
            }
            GenUiSyncIssue.READ_FAILED -> syncFailureText()
            null -> errorMessage
        }
        if (!message.isNullOrBlank()) {
            val errShape = RoundedCornerShape(8.dp)
            SelectionContainer(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = message,
                    style = YuyuType.facts.copy(fontSize = 12.sp),
                    color = colors.danger,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 14.dp, end = 14.dp, bottom = 10.dp)
                        .clip(errShape)
                        .background(colors.dangerTint)
                        .border(0.5.dp, colors.dangerBorder, errShape)
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                )
            }
        }

        if (syncIssue == GenUiSyncIssue.CONFLICT) {
            val displayed = draftState
            YuyuButton(
                text = if (YuyuStrings.isChinese()) "确认保存手机上的修改" else "Save my edits",
                onClick = {
                    errorMessage = null
                    draftSession.confirmDraft(displayed)
                },
                enabled = !busy && !promoting && isOnline && !readOnly,
                style = YuyuButtonStyle.Subtle,
                compact = true,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
            )
        }

        // Card footer
        if (showFooter) {
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.subtle.copy(alpha = 0.45f))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (footerSummary != null) {
                    Text(
                        text = footerSummary,
                        style = YuyuType.facts.copy(fontSize = 12.sp, fontFeatureSettings = "tnum"),
                        color = colors.ink2,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (isWaiting || footerActions.isNotEmpty()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        if (isWaiting) {
                            YuyuButton(
                                text = YuyuStrings.t("Dismiss"),
                                style = YuyuButtonStyle.Ghost,
                                compact = true,
                                enabled = !busy && !promoting && !readOnly && isOnline,
                                onClick = ::handleDismiss,
                            )
                        }
                        if (footerActions.isNotEmpty()) {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                footerActions.forEach { btn ->
                                    GenUiButtonView(button = btn, ctx = renderCtx)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun GenUiBodyContent(
    entry: GenUiEntry,
    draftState: GenUiState,
    readOnly: Boolean,
    renderCtx: GenUiRenderContext,
    onHtmlSaveState: (GenUiHtmlEdit) -> Unit,
    onHtmlSubmit: (GenUiHtmlSubmitEvent) -> Unit,
    onHtmlDismiss: () -> Unit,
) {
    val colors = Palette.colors
    when {
        entry.mode == GenUiMode.HTML && !entry.html.isNullOrBlank() -> {
            GenUiHtmlSandbox(
                entryId = entry.id,
                html = entry.html!!,
                initialHeightPx = entry.height,
                state = draftState,
                readOnly = readOnly,
                actionPending = renderCtx.busy,
                onSaveState = onHtmlSaveState,
                onSubmit = onHtmlSubmit,
                onDismiss = onHtmlDismiss,
            )
        }
        entry.spec != null -> {
            GenUiNodeList(nodes = entry.spec!!.body, ctx = renderCtx)
        }
        !entry.fallbackMarkdown.isNullOrBlank() -> {
            YuyuMarkdown(markdown = entry.fallbackMarkdown!!)
        }
        else -> {
            Text(
                text = YuyuStrings.t("No interactive content"),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }
    }
}

/**
 * Quiet 7dp fox-orange breathing indicator shown beside the "Waiting" label on Style A cards.
 * Respects the Android animator duration scale so reduced-motion users see a calm static dot.
 */
@Composable
private fun GenUiWaitingPulseDot(modifier: Modifier = Modifier) {
    val colors = Palette.colors
    val timeMsState = remember30FpsTimeMsState(active = true)

    Canvas(modifier = modifier.size(13.dp)) {
        val elapsed = timeMsState.value
        val pulse = if (elapsed > 0L) {
            val raw = quantizedPingPongPhase(elapsedMs = elapsed, halfPeriodMs = 950L)
            1f - 0.45f * FastOutSlowInEasing.transform(raw)
        } else {
            1f
        }
        val center = Offset(size.width / 2f, size.height / 2f)
        val dotRadius = 3.5.dp.toPx() // 7dp diameter
        val ringRadius = dotRadius + 2.5.dp.toPx()
        drawCircle(
            color = colors.attRing.copy(alpha = colors.attRing.alpha * pulse),
            radius = ringRadius,
            center = center,
        )
        drawCircle(
            color = colors.attDot.copy(alpha = pulse),
            radius = dotRadius * (0.9f + 0.1f * pulse),
            center = center,
        )
    }
}
