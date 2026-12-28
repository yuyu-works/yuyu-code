package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.appcompat.app.AppCompatActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.PairingAnswerResult
import com.anzhiyu.yuyucode.android.app.PairingRequestCard
import com.anzhiyu.yuyucode.android.app.PairingRequestsController
import com.anzhiyu.yuyucode.android.system.BiometricAuthOutcome
import com.anzhiyu.yuyucode.android.system.failureForAuthOutcome
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.remote.MAX_DEVICE_NAME
import java.util.Locale

private enum class PairingSubmitAction { Allow, Decline }

/**
 * Root host that displays the front pending same-account discovery approval sheet above all tabs.
 */
@Composable
fun PairingRequestSheetHost(
    app: AppModel,
    activity: AppCompatActivity,
) {
    val pairingState by app.pairingRequests.state.collectAsState()
    val card = pairingState.frontCard ?: return
    YuyuProtectedSurface {
        PairingRequestSheet(
            card = card,
            app = app,
            activity = activity,
        )
    }
}

/**
 * Persistent tappable top banner shown on Computers and Home whenever one or more pairing
 * approval sheets were collapsed ("Later" or swiped down) without being answered, until resolved
 * or automatically expired.
 */
@Composable
fun PendingPairingBanner(
    app: AppModel,
    modifier: Modifier = Modifier,
) {
    val pairingState by app.pairingRequests.state.collectAsState()
    val dismissedCards = pairingState.dismissedCards
    val first = dismissedCards.firstOrNull() ?: return
    val colors = Palette.colors

    val langVersion = LocalLanguageVersion.current
    val targetNames = remember(first.id, first.requests, langVersion) {
        val names = first.requests.mapNotNull { req -> app.hostById(req.hostId)?.state?.value?.name }
        if (names.isEmpty()) {
            YuyuStrings.t("your computer")
        } else {
            val sep = if (YuyuStrings.isChinese()) "、" else ", "
            names.joinToString(sep)
        }
    }
    val prefix = YuyuStrings.tf("%lld pending approvals: ", dismissedCards.size)
    val detail = "${first.device.name} → $targetNames (${first.formattedCode})"
    val shape = RoundedCornerShape(14.dp)

    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.attTint)
            .border(0.75.dp, colors.attRing, shape)
            .clickable { app.pairingRequests.reopen(first.id) }
            .padding(horizontal = 13.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .background(colors.attDot),
        )
        Text(
            text = buildAnnotatedString {
                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
                    append(prefix)
                }
                append(detail)
            },
            style = YuyuType.facts.copy(fontSize = 13.5.sp),
            color = colors.att,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = YuyuStrings.t("Review"),
                style = YuyuType.facts.copy(fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold),
                color = colors.att,
                maxLines = 1,
                softWrap = false,
            )
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.att)
        }
    }
}

/**
 * Global Kettu-native bottom sheet for approving, declining, or deferring ("Later") a same-account
 * discovery pairing request on mobile, guarded by biometric/device credential authentication.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PairingRequestSheet(
    card: PairingRequestCard,
    app: AppModel,
    activity: AppCompatActivity,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    val hosts: List<HostModel> = remember(card.id, card.requests) {
        card.requests.mapNotNull { app.hostById(it.hostId) }
    }
    val hostNames: List<String> = hosts.map { it.state.value.name }.ifEmpty {
        card.requests.map { it.hostId }
    }
    val langVersion = LocalLanguageVersion.current
    val joinedHostNames = remember(hostNames, langVersion) {
        val separator = if (YuyuStrings.isChinese()) "、" else ", "
        hostNames.joinToString(separator)
    }

    var deviceName by remember(card.id) {
        mutableStateOf(
            PairingRequestsController.trimToMaxCodePoints(card.device.name, MAX_DEVICE_NAME),
        )
    }
    var submitting by remember(card.id) { mutableStateOf<PairingSubmitAction?>(null) }
    var authenticating by remember(card.id) { mutableStateOf(false) }
    var errorText by remember(card.id) { mutableStateOf<String?>(null) }
    var nowMs by remember(card.id) { mutableLongStateOf(System.currentTimeMillis()) }

    // Update the countdown every second and expire the card automatically once it ends.
    LaunchedEffect(card.id, card.endsAt) {
        while (true) {
            val current = System.currentTimeMillis()
            nowMs = current
            if (current.toDouble() >= card.endsAt) {
                app.pairingRequests.expire(current)
                break
            }
            delay(1_000L)
        }
    }

    val trimmedName = deviceName.trim()
    val nameCodePoints = PairingRequestsController.codePointCount(trimmedName)
    val isNameValid = trimmedName.isNotEmpty() && nameCodePoints <= MAX_DEVICE_NAME
    val isBusy = submitting != null || authenticating
    val canAllow = card.confirmed && isNameValid && !isBusy &&
        nowMs.toDouble() < card.endsAt && hosts.size == card.requests.size

    val remainingMs = (card.endsAt.toLong() - nowMs).coerceAtLeast(0L)
    val countdownText = formatPairingCountdown(remainingMs)
    val subtitleMeta = remember(card.device.model, card.device.platform, card.device.kind) {
        buildList {
            card.device.model.trim().takeIf { it.isNotEmpty() }?.let(::add)
            formatDevicePlatformLabel(card.device.platform, card.device.kind).takeIf { it.isNotEmpty() }?.let(::add)
        }.joinToString(" · ")
    }

    // The visible request, host or active account may change while the system prompt is open.
    fun canStillApprove(): Boolean {
        val now = System.currentTimeMillis()
        if (now.toDouble() >= card.endsAt) {
            app.pairingRequests.expire(now)
            return false
        }
        return !app.lock.locked.value && app.pairingRequests.state.value.frontCard == card &&
            hosts.size == card.requests.size && hosts.all { app.hostById(it.id) === it }
    }

    fun submitAnswer(add: Boolean) {
        if (isBusy) return
        if (add && (!canAllow || !canStillApprove())) return
        errorText = null
        if (!add) {
            submitting = PairingSubmitAction.Decline
            scope.launch {
                val result = app.pairingRequests.answer(card = card, add = false, name = "")
                submitting = null
                if (result is PairingAnswerResult.Failed) {
                    errorText = result.message
                }
            }
            return
        }

        val authTitle = if (hostNames.size <= 1) {
            YuyuStrings.tf("Add %@ to %@", trimmedName, hostNames.firstOrNull().orEmpty())
        } else {
            YuyuStrings.tf("Add %@ to %lld computers", trimmedName, hostNames.size)
        }
        val authSubtitle = YuyuStrings.t("Verify to allow this device")
        authenticating = true
        app.lock.confirmSensitiveActionOutcome(
            activity = activity,
            title = authTitle,
            subtitle = authSubtitle,
        ) { outcome ->
            authenticating = false
            when (outcome) {
                BiometricAuthOutcome.Confirmed -> {
                    errorText = null
                    submitting = PairingSubmitAction.Allow
                    scope.launch {
                        try {
                            if (!canStillApprove()) return@launch
                            val result = app.pairingRequests.answer(card = card, add = true, name = trimmedName)
                            if (result is PairingAnswerResult.Failed) errorText = result.message
                        } finally {
                            submitting = null
                        }
                    }
                }
                BiometricAuthOutcome.Cancelled -> Unit
                is BiometricAuthOutcome.Unavailable,
                is BiometricAuthOutcome.Failed,
                -> {
                    errorText = failureForAuthOutcome(outcome)?.message
                }
            }
        }
    }

    ModalBottomSheet(
        onDismissRequest = {
            if (!isBusy) {
                app.pairingRequests.dismiss(card)
            }
        },
        sheetState = sheetState,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        containerColor = colors.card,
        dragHandle = { BottomSheetDefaults.DragHandle(color = colors.lineStrong) },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .imePadding()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(top = 4.dp, bottom = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Host icon tile (single host or overlapped stack for multi-host groups).
            PairingHostMarks(hosts = hosts)

            Spacer(Modifier.height(12.dp))

            // Title: "Allow <device> to connect to <host>?".
            Text(
                text = YuyuStrings.tf("Allow %@ to connect to %@?", card.device.name, joinedHostNames),
                style = YuyuType.navTitle.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(horizontal = 6.dp),
            )

            Spacer(Modifier.height(4.dp))

            // Subtitle: "model · platform · countdown".
            val countdownSpoken = YuyuStrings.tf("Expires in %@", countdownText)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.padding(horizontal = 8.dp),
            ) {
                if (subtitleMeta.isNotEmpty()) {
                    Text(
                        text = subtitleMeta,
                        style = YuyuType.facts,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Text(
                        text = "·",
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
                Text(
                    text = countdownText,
                    style = YuyuType.facts.copy(fontFeatureSettings = "tnum"),
                    color = colors.ink3,
                    maxLines = 1,
                    modifier = Modifier.semantics { contentDescription = countdownSpoken },
                )
            }

            if (card.device.known) {
                Spacer(Modifier.height(8.dp))
                YuyuTag(
                    text = YuyuStrings.t("Already paired"),
                    color = colors.ink2,
                    background = colors.subtle,
                )
            }

            Spacer(Modifier.height(14.dp))

            // Prominent 6-digit verification code block (dimmed until the asking device confirms).
            VerificationCodeBox(
                code = card.code,
                muted = !card.confirmed,
            )

            Spacer(Modifier.height(12.dp))

            // D4 one-way authorization disclosure.
            val oneWayNotice = if (hostNames.size == 1) {
                YuyuStrings.tf(
                    "%@ Allowing only lets %@ control %@, never the reverse.",
                    YuyuStrings.t("One-way authorization:"),
                    card.device.name,
                    hostNames.first(),
                )
            } else {
                YuyuStrings.tf(
                    "%@ Allowing only lets %@ control these computers, never the reverse.",
                    YuyuStrings.t("One-way authorization:"),
                    card.device.name,
                )
            }
            HostBanner(
                text = oneWayNotice,
                icon = YuyuIcon.ShieldCheck,
                tone = "info",
            )

            Spacer(Modifier.height(12.dp))

            // Target computer & requesting device card.
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = if (hostNames.size > 1) {
                            YuyuStrings.t("Target computers")
                        } else {
                            YuyuStrings.t("Target computer")
                        },
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                    Spacer(Modifier.weight(1f))
                    if (hosts.size == 1) {
                        HostSystemIcon(
                            system = hosts.first().state.value.platform,
                            size = 15.dp,
                            tint = colors.ink2,
                        )
                    }
                    Text(
                        text = joinedHostNames,
                        style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(2f, fill = false),
                    )
                }

                HorizontalDivider(thickness = 0.5.dp, color = colors.line)

                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = YuyuStrings.t("Requesting device"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        if (nameCodePoints >= 48) {
                            Text(
                                text = "$nameCodePoints/$MAX_DEVICE_NAME",
                                style = YuyuType.tag.copy(fontFeatureSettings = "tnum"),
                                color = if (nameCodePoints > MAX_DEVICE_NAME) colors.danger else colors.ink3,
                            )
                        }
                    }
                    HostTextField(
                        value = deviceName,
                        onValueChange = { next ->
                            deviceName = PairingRequestsController.trimToMaxCodePoints(next, MAX_DEVICE_NAME)
                            if (errorText != null) errorText = null
                        },
                        placeholder = card.device.name,
                        enabled = !isBusy,
                        singleLine = true,
                    )
                }
            }

            if (!errorText.isNullOrBlank()) {
                Spacer(Modifier.height(8.dp))
                Text(
                    text = errorText!!,
                    style = YuyuType.facts,
                    color = colors.dangerStrong,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            // Quiet waiting hint while the asking device has not yet confirmed the code.
            AnimatedVisibility(
                visible = !card.confirmed,
                enter = fadeIn(),
                exit = fadeOut(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center,
                ) {
                    DotMatrix(size = 12.dp, color = colors.ink3, animated = true)
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = YuyuStrings.t("Waiting for the other device to confirm the code…"),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        textAlign = TextAlign.Center,
                    )
                }
            }

            Spacer(Modifier.height(16.dp))

            // Primary action row: Decline + biometric-protected Allow (using 3x3 DotMatrix while busy).
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                PairingActionButton(
                    text = YuyuStrings.t("Decline"),
                    backgroundColor = colors.dangerTint,
                    contentColor = colors.dangerStrong,
                    enabled = !isBusy,
                    submitting = submitting == PairingSubmitAction.Decline,
                    onClick = { submitAnswer(add = false) },
                    modifier = Modifier.weight(1f),
                )
                PairingActionButton(
                    text = YuyuStrings.t("Allow"),
                    icon = YuyuIcon.Fingerprint,
                    backgroundColor = colors.primaryBg,
                    contentColor = colors.primaryInk,
                    enabled = canAllow,
                    submitting = submitting == PairingSubmitAction.Allow || authenticating,
                    onClick = { submitAnswer(add = true) },
                    modifier = Modifier.weight(1.35f),
                )
            }

            Spacer(Modifier.height(8.dp))

            // Collapse sheet without declining or losing the pending request (remains in top banner).
            PairingActionButton(
                text = YuyuStrings.t("Later"),
                backgroundColor = colors.subtle,
                contentColor = colors.ink2,
                enabled = !isBusy,
                submitting = false,
                onClick = { app.pairingRequests.dismiss(card) },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun PairingHostMarks(hosts: List<HostModel>) {
    val colors = Palette.colors
    if (hosts.size > 1) {
        Row(
            horizontalArrangement = Arrangement.spacedBy((-10).dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            hosts.take(4).forEach { host ->
                val shape = RoundedCornerShape(12.dp)
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(shape)
                        .background(colors.subtle)
                        .border(2.dp, colors.card, shape),
                    contentAlignment = Alignment.Center,
                ) {
                    HostSystemIcon(
                        system = host.state.value.platform,
                        size = 20.dp,
                        tint = colors.ink2,
                    )
                }
            }
        }
    } else {
        val platform = hosts.firstOrNull()?.state?.value?.platform
        Box(
            modifier = Modifier
                .size(52.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(colors.primaryBg),
            contentAlignment = Alignment.Center,
        ) {
            HostSystemIcon(
                system = platform,
                size = 26.dp,
                tint = colors.primaryInk,
            )
        }
    }
}

/**
 * Full-width action button using Kettu's native 3x3 [DotMatrix] while submitting (never a spinner).
 */
@Composable
private fun PairingActionButton(
    text: String,
    backgroundColor: Color,
    contentColor: Color,
    enabled: Boolean,
    submitting: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: YuyuIcon? = null,
) {
    val shape = RoundedCornerShape(12.dp)
    val effectiveAlpha = if (enabled || submitting) 1f else 0.45f
    Surface(
        modifier = modifier
            .heightIn(min = 44.dp)
            .clip(shape)
            .clickable(enabled = enabled && !submitting, onClick = onClick),
        shape = shape,
        color = backgroundColor.copy(alpha = backgroundColor.alpha * effectiveAlpha),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (submitting) {
                DotMatrix(
                    size = 15.dp,
                    color = contentColor,
                    animated = true,
                )
                Spacer(Modifier.width(8.dp))
            } else if (icon != null) {
                YuyuIconView(
                    icon = icon,
                    size = 16.dp,
                    tint = contentColor.copy(alpha = effectiveAlpha),
                )
                Spacer(Modifier.width(6.dp))
            }
            Text(
                text = text,
                style = YuyuType.button,
                color = contentColor.copy(alpha = effectiveAlpha),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** Formats remaining milliseconds as `m:ss` (e.g. `1:42`, `0:08`). */
internal fun formatPairingCountdown(remainingMs: Long): String {
    val totalSeconds = (remainingMs.coerceAtLeast(0L) + 999L) / 1_000L
    val minutes = totalSeconds / 60L
    val seconds = totalSeconds % 60L
    return String.format(Locale.US, "%d:%02d", minutes, seconds)
}

/** Formats raw device platform/kind tokens into a clean human-readable OS label. */
internal fun formatDevicePlatformLabel(platform: String, kind: String): String {
    val trimmed = platform.trim()
    if (trimmed.isNotEmpty()) {
        val parts = trimmed.split(' ', limit = 2)
        val os = when (parts[0].lowercase(Locale.ROOT)) {
            "darwin", "macos" -> "macOS"
            "win32", "windows" -> "Windows"
            "linux" -> "Linux"
            "ios" -> "iOS"
            "ipados" -> "iPadOS"
            "android" -> "Android"
            "harmonyos", "ohos" -> "HarmonyOS"
            else -> parts[0]
        }
        return if (parts.size > 1 && parts[1].isNotBlank()) "$os ${parts[1].trim()}" else os
    }
    return when (kind.lowercase(Locale.ROOT)) {
        "ios" -> "iOS"
        "android" -> "Android"
        "harmonyos" -> "HarmonyOS"
        "web" -> "Web"
        "desktop" -> "Desktop"
        else -> ""
    }
}
