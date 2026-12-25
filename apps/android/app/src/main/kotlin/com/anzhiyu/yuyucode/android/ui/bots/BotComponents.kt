package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.BotSortMode
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.BotAvatarLoadState
import com.anzhiyu.yuyucode.android.ui.common.BotAvatarRegistry
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.TypingDotsCapsule
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotChannelConnectionState
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotDispatchEntry
import com.anzhiyu.yuyucode.kit.model.BotHandoffEntry
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestSourceKind
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.isInterruptedWaiting
import com.anzhiyu.yuyucode.kit.model.ProjectIcon
import com.anzhiyu.yuyucode.kit.yuyu.shownSummary
import java.util.Locale
import kotlin.math.abs

// ============================================================================
// Reusable Compose components for Kettu Bots (avatars, plugin badges, dispatch cards)
// ============================================================================

/**
 * Squircle Bot avatar rendering one of the 12 characters in its set, a monogram tile,
 * an uploaded custom photo (`bots.readAvatar`) with crop support, or the still image of an
 * avatar from a pack,
 * plus optional status dot overlay and top-right private lock badge.
 */
@Composable
fun BotAvatarView(
    avatar: BotAvatar,
    name: String,
    size: Dp,
    modifier: Modifier = Modifier,
    botId: String? = null,
    host: HostModel? = null,
    status: BotStatus? = null,
    showStatusDot: Boolean = false,
    unread: Boolean = false,
    isPrivate: Boolean = false,
    offline: Boolean = false,
    ground: Color = Palette.colors.app,
    showReadyDot: Boolean = false,
    motionMode: BotAvatarMotionMode = BotAvatarMotionMode.LIST,
    interactive: Boolean = false,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(size * 0.265f)

    val effectiveMotionMode = if (offline) BotAvatarMotionMode.STATIC else motionMode
    val presetIdentityKey: Any = if (avatar is BotAvatar.Preset) {
        botId ?: "${avatar.drawnSet.rawValue}:${avatar.preset.animalName}"
    } else {
        Unit
    }
    val presetMotionAllowed = if (avatar is BotAvatar.Preset) rememberBotMotionAllowed() else false
    val presetLifecycleResumed = if (avatar is BotAvatar.Preset) rememberLifecycleResumed() else false
    var presetOnScreen by remember { mutableStateOf(true) }
    val presetVisible = presetLifecycleResumed && presetOnScreen
    val presetFigureState = if (avatar is BotAvatar.Preset) {
        rememberBotFigureState(
            identityKey = presetIdentityKey,
            status = if (offline) null else status,
            unread = unread,
        )
    } else {
        null
    }
    val presetController = if (avatar is BotAvatar.Preset && presetFigureState != null) {
        rememberBotFigureMotionController(
            identityKey = presetIdentityKey,
            set = avatar.drawnSet,
            state = presetFigureState,
            size = size,
            mode = effectiveMotionMode,
            isVisible = presetVisible,
            motionAllowed = presetMotionAllowed,
        )
    } else {
        null
    }
    val presetInteractive = presetController != null &&
        allowsInteraction(interactive && !offline, effectiveMotionMode, size.value, presetMotionAllowed) &&
        presetVisible
    val presetBurstsAllowed = presetController != null &&
        allowsParticles(effectiveMotionMode, size.value, presetMotionAllowed, presetVisible)

    val rootModifier = modifier
        .size(size)
        .then(
            if (avatar is BotAvatar.Preset && effectiveMotionMode != BotAvatarMotionMode.STATIC) {
                Modifier.onGloballyPositioned { coords ->
                    val bounds = if (coords.isAttached) coords.boundsInWindow() else null
                    presetOnScreen = bounds != null && !bounds.isEmpty && bounds.width > 0f && bounds.height > 0f
                }
            } else {
                Modifier
            },
        )
        .then(
            if (presetController != null) {
                Modifier.botAvatarInteractiveGestures(
                    controller = presetController,
                    enabled = presetInteractive,
                    burstsAllowed = presetBurstsAllowed,
                )
            } else {
                Modifier
            },
        )

    Box(modifier = rootModifier) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .clip(shape)
                .alpha(if (offline) 0.72f else 1f)
                .border(0.5.dp, colors.line, shape),
            contentAlignment = Alignment.Center,
        ) {
            when (avatar) {
                is BotAvatar.Preset -> {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(avatar.palette.tileBackground(colors.isDark)),
                        contentAlignment = Alignment.Center,
                    ) {
                        BotFigure(
                            preset = avatar.preset,
                            palette = avatar.palette,
                            size = size,
                            set = avatar.drawnSet,
                            outfit = avatar.drawnOutfit,
                            status = if (offline) null else status,
                            unread = unread,
                            quiet = offline,
                            mode = effectiveMotionMode,
                            interactive = false,
                            identityKey = presetIdentityKey,
                            resolvedState = presetFigureState,
                            externalController = presetController,
                        )
                    }
                }

                is BotAvatar.Monogram -> {
                    val text = avatar.text.trim().take(2).uppercase(Locale.ROOT)
                        .ifEmpty { name.trim().take(1).uppercase(Locale.ROOT).ifEmpty { "B" } }
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(avatar.palette.tileBackground(colors.isDark)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = text,
                            fontSize = (size.value * (if (text.length > 1) 0.36f else 0.44f)).sp,
                            fontWeight = FontWeight.Bold,
                            color = avatar.palette.ink(colors.isDark),
                            maxLines = 1,
                        )
                    }
                }

                is BotAvatar.Image, is BotAvatar.Pack, is BotAvatar.Unknown -> {
                    BotPictureAvatarContent(
                        avatar = avatar,
                        name = name,
                        size = size,
                        botId = botId,
                        host = host,
                        offline = offline,
                    )
                }
            }
        }

        val dotColor: Color? = when {
            !showStatusDot -> null
            offline -> colors.disabled
            status == BotStatus.NEEDS_YOU -> colors.attDot
            status == BotStatus.RUNNING -> colors.online
            status == BotStatus.PAUSED -> colors.disabled
            status == BotStatus.IDLE && unread -> colors.control
            status == BotStatus.IDLE && showReadyDot -> colors.online
            status == null && unread -> colors.control
            else -> null
        }

        if (dotColor != null) {
            val dotSize = (size.value * 0.24f).coerceIn(8f, 11f).dp
            val dotOffset = (size.value * 0.045f).coerceAtLeast(1.5f).dp
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .offset(x = dotOffset, y = dotOffset)
                    .clip(CircleShape)
                    .background(ground)
                    .padding(2.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(dotSize)
                        .clip(CircleShape)
                        .background(dotColor),
                )
            }
        }

        if (isPrivate && size >= 28.dp) {
            val badgeSize = (size.value * 0.34f).coerceIn(14f, 18f).dp
            val badgeOffset = (size.value * 0.06f).coerceAtLeast(2f).dp
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .offset(x = badgeOffset, y = -badgeOffset)
                    .size(badgeSize)
                    .clip(CircleShape)
                    .background(ground)
                    .padding(1.5.dp)
                    .clip(CircleShape)
                    .background(colors.ink3.copy(alpha = 0.16f)),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Lock,
                    size = badgeSize * 0.52f,
                    tint = colors.ink2,
                )
            }
        }

        val burstSink = LocalBotBurstSink.current
        if (presetController != null && presetBurstsAllowed) {
            if (burstSink != null) {
                SideEffect { burstSink(presetIdentityKey, presetController) }
            } else {
                BotParticleBurstOverlay(controller = presetController)
            }
        }
    }
}

private class BotAvatarCropMemo {
    var versionKey: String? = null
    var crop: BotAvatar.Crop? = null
}

/**
 * The picture of an uploaded or pack avatar, read from its computer. Until it is here, and for an
 * avatar kind this app does not know, a neutral tile or the Bot's initial, never another character.
 */
@Composable
private fun BotPictureAvatarContent(
    avatar: BotAvatar,
    name: String,
    size: Dp,
    botId: String?,
    host: HostModel?,
    offline: Boolean,
) {
    val colors = Palette.colors
    val botCacheVersion by BotAvatarRegistry.version.collectAsState()
    val botRetryEpoch by BotAvatarRegistry.retryEpoch.collectAsState()
    val customFile = avatar.imageFile
    val avatarCrop = (avatar as? BotAvatar.Image)?.crop
    val tile = (avatar as? BotAvatar.Pack)?.tilePalette ?: BotAvatarPalette.SLATE
    val tileColor = tile.tileBackground(colors.isDark)
    val customVersionKey = if (botId != null && host != null && customFile != null) {
        host.botAvatarVersionKey(botId, customFile).takeIf { it.isNotEmpty() }
    } else {
        null
    }
    val hasCustomSource = botId != null && host != null && customVersionKey != null
    val customState = remember(botCacheVersion, host?.id, botId, customVersionKey) {
        if (hasCustomSource) {
            BotAvatarRegistry.resolve(hostId = host!!.id, botId = botId!!, versionKey = customVersionKey!!)
        } else {
            BotAvatarLoadState.Fallback
        }
    }
    if (hasCustomSource) {
        LaunchedEffect(host!!.id, botId!!, customVersionKey!!, botRetryEpoch) {
            BotAvatarRegistry.load(host = host, botId = botId, versionKey = customVersionKey)
        }
    }

    val cropMemo = remember(host?.id, botId) { BotAvatarCropMemo() }
    when (customState) {
        is BotAvatarLoadState.Ready -> {
            // Keep the previous photo's own crop until the replacement version finishes decoding.
            val crop = if (customState.fileKey == customVersionKey) {
                cropMemo.versionKey = customVersionKey
                cropMemo.crop = avatarCrop
                avatarCrop
            } else if (cropMemo.versionKey == customState.fileKey) {
                cropMemo.crop
            } else {
                null
            }
            val desatFilter = if (offline) {
                ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0.25f) })
            } else {
                null
            }
            Image(
                bitmap = customState.image,
                contentDescription = name,
                contentScale = ContentScale.Crop,
                colorFilter = desatFilter,
                modifier = Modifier
                    .fillMaxSize()
                    // A tinted pack avatar is see-through and stands on its palette.
                    .then(if (avatar is BotAvatar.Pack) Modifier.background(tileColor) else Modifier)
                    .graphicsLayer {
                        if (crop != null) {
                            val s = crop.scale.toFloat().coerceIn(1f, 4f)
                            scaleX = s
                            scaleY = s
                            translationX = crop.x.toFloat() * this.size.width
                            translationY = crop.y.toFloat() * this.size.height
                        }
                    },
            )
        }
        BotAvatarLoadState.Loading -> {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(tileColor),
            )
        }
        BotAvatarLoadState.Fallback -> {
            val initial = name.trim().take(1).uppercase(Locale.ROOT).ifEmpty { "B" }
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(tileColor),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = initial,
                    fontSize = (size.value * 0.44f).sp,
                    fontWeight = FontWeight.Bold,
                    color = tile.ink(colors.isDark),
                )
            }
        }
    }
}

// ============================================================================
// Dynamic plugin channel pills & request source tags (D10, zero hardcoded platforms)
// ============================================================================

/** Deterministically maps any plugin-provided label to a muted accessible pill tone. */
private fun dynamicChannelColors(seed: String, isDark: Boolean): Pair<Color, Color> {
    val lightPalette = listOf(
        Color(0xFFE7F5FE) to Color(0xFF0B6FA4),
        Color(0xFFE6F8F5) to Color(0xFF0E7A6A),
        Color(0xFFF2EEFA) to Color(0xFF5F3DC4),
        Color(0xFFFEF6E4) to Color(0xFF9A6700),
        Color(0xFFEAF5EE) to Color(0xFF256A46),
        Color(0xFFFDECF1) to Color(0xFFB52E56),
    )
    val darkPalette = listOf(
        Color(0xFF172C3A) to Color(0xFF6BC5F8),
        Color(0xFF17312E) to Color(0xFF5EEAD4),
        Color(0xFF2B2638) to Color(0xFFC5B1F8),
        Color(0xFF332917) to Color(0xFFF5C969),
        Color(0xFF1E3128) to Color(0xFF8CD9B2),
        Color(0xFF3A2129) to Color(0xFFF8A1B8),
    )
    val table = if (isDark) darkPalette else lightPalette
    val index = abs(seed.trim().lowercase(Locale.ROOT).hashCode()) % table.size
    return table[index]
}

/** Short localized label for a Bot request source kind (D10). */
fun botSourceShortLabel(kind: BotRequestSourceKind, label: String? = null): String {
    val cleanLabel = label?.trim()?.takeIf { it.isNotEmpty() }
    return when (kind) {
        BotRequestSourceKind.Channel -> cleanLabel ?: YuyuStrings.t("Channel")
        BotRequestSourceKind.Routine -> YuyuStrings.t("Routine")
        BotRequestSourceKind.Webhook -> cleanLabel ?: YuyuStrings.t("Webhook")
        BotRequestSourceKind.Main -> YuyuStrings.t("Main")
        BotRequestSourceKind.Mention -> "@Bot"
        BotRequestSourceKind.Handoff -> YuyuStrings.t("Handoff")
        is BotRequestSourceKind.Other -> cleanLabel ?: kind.value
    }
}

/** Resolves the best external source badge label for a Bot session using its ref and request ledger. */
fun resolveBotSessionSourceLabel(
    ref: BotSessionRef,
    requests: List<BotRequest>,
): String? {
    ref.badgeLabel?.let { return it }
    val reqId = ref.requestId ?: return null
    val match = requests.firstOrNull { it.id == reqId } ?: return null
    return match.source.badgeLabel ?: match.source.senderLabel?.takeIf { it.isNotBlank() }
}

/** Compact pill showing an installed plugin Bot channel's shortLabel and optional live state dot. */
@Composable
fun BotChannelPill(
    shortLabel: String,
    connectionState: BotChannelConnectionState? = null,
    showStateDot: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val label = shortLabel.trim().ifEmpty { YuyuStrings.t("Channel") }
    val (bg, fg) = dynamicChannelColors(label, colors.isDark)

    Row(
        modifier = modifier
            .clip(RoundedCornerShape(5.dp))
            .background(bg)
            .padding(horizontal = 5.dp, vertical = 1.5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        if (showStateDot && connectionState != null) {
            val dotColor = when (connectionState) {
                BotChannelConnectionState.CONNECTED -> colors.online
                BotChannelConnectionState.CONNECTING,
                BotChannelConnectionState.RECONNECTING,
                -> colors.warning
                BotChannelConnectionState.ERROR -> colors.dangerStrong
                BotChannelConnectionState.OFF -> colors.faint
            }
            Box(
                modifier = Modifier
                    .size(5.dp)
                    .clip(CircleShape)
                    .background(dotColor),
            )
        }
        Text(
            text = label,
            style = YuyuType.tag.copy(fontSize = 10.sp, fontWeight = FontWeight.SemiBold),
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Compact source badge rendered on dispatch cards, work rows, and Needs-you approvals (D10). */
@Composable
fun BotSourceTag(
    kind: BotRequestSourceKind,
    label: String? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val text = botSourceShortLabel(kind, label)
    val (bg, fg) = when (kind) {
        BotRequestSourceKind.Channel -> dynamicChannelColors(text, colors.isDark)
        BotRequestSourceKind.Routine -> if (colors.isDark) {
            Color(0xFF332917) to Color(0xFFF5C969)
        } else {
            Color(0xFFFEF6E4) to Color(0xFF9A6700)
        }
        else -> colors.subtle to colors.ink2
    }

    Box(
        modifier = modifier
            .clip(RoundedCornerShape(5.dp))
            .background(bg)
            .padding(horizontal = 5.dp, vertical = 1.5.dp),
    ) {
        Text(
            text = text,
            style = YuyuType.tag.copy(fontSize = 10.sp, fontWeight = FontWeight.SemiBold),
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Small Bot attribution badge shown on archived bot_work rows and Needs-you approval headers. */
@Composable
fun BotWorkAttributionChip(
    ref: BotSessionRef,
    sourceBadgeLabel: String? = null,
    modifier: Modifier = Modifier,
    bot: BotView? = null,
) {
    val colors = Palette.colors
    val handleText = bot?.handle?.takeIf { it.isNotBlank() }?.let { "@$it" }
        ?: bot?.name?.takeIf { it.isNotBlank() }
        ?: ref.botHandle?.takeIf { it.isNotBlank() }?.let { "@$it" }
        ?: ref.botName?.takeIf { it.isNotBlank() }
        ?: YuyuStrings.t("Bot")

    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(5.dp))
                .background(colors.primaryBg)
                .padding(horizontal = 5.dp, vertical = 1.5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Bot, size = 10.dp, tint = colors.primaryInk)
            Text(
                text = handleText,
                style = YuyuType.tag.copy(fontSize = 10.sp, fontWeight = FontWeight.SemiBold),
                color = colors.primaryInk,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        ref.sourceKind?.takeIf { it.isExternal }?.let { source ->
            BotSourceTag(kind = source, label = sourceBadgeLabel ?: ref.badgeLabel)
        }
    }
}

/**
 * Resolves installed plugin channels bound to a Bot (explicitly enabled in `bot.channels`
 * or routing to this Bot as `config.defaultBotId` while enabled on the host).
 */
fun resolvedBotChannels(
    bot: BotView,
    hostChannels: List<BotChannelView>,
): List<BotChannelView> {
    val enabledKeys = bot.enabledChannelKeys
    return hostChannels.filter { ch ->
        ch.channelKey in enabledKeys ||
            (ch.config.enabled && ch.config.defaultBotId == bot.id)
    }
}

// ============================================================================
// Thread entry cards: BotDispatchCard, BotHandoffRow, BotChangeTimelineCard
// ============================================================================

/** Localized status label and semantic colors for a Bot dispatch status. */
@Composable
fun botRequestStatusColors(status: BotRequestStatus): Triple<String, Color, Color> {
    val colors = Palette.colors
    return when (status) {
        BotRequestStatus.WaitingUser -> Triple(YuyuStrings.t("Needs approval"), colors.attTint, colors.att)
        BotRequestStatus.Running -> Triple(YuyuStrings.t("Running"), colors.primaryBg, colors.primaryInk)
        BotRequestStatus.Received,
        BotRequestStatus.Queued,
        -> Triple(YuyuStrings.t("Queued"), colors.subtle, colors.ink2)
        BotRequestStatus.WaitingHost -> Triple(YuyuStrings.t("Waiting host"), colors.warningTint, colors.warning)
        BotRequestStatus.ApprovalTimeout -> Triple(YuyuStrings.t("Approval timed out"), colors.warningTint, colors.warning)
        BotRequestStatus.Delivered -> Triple(YuyuStrings.t("Done"), colors.successTint, colors.success)
        BotRequestStatus.Failed -> Triple(YuyuStrings.t("Failed"), colors.dangerTint, colors.danger)
        BotRequestStatus.Cancelled -> Triple(YuyuStrings.t("Cancelled"), colors.subtle, colors.ink3)
        BotRequestStatus.Expired -> Triple(YuyuStrings.t("Expired"), colors.subtle, colors.ink3)
        is BotRequestStatus.Other -> Triple(status.value, colors.subtle, colors.ink2)
    }
}

/**
 * Compact 2-line Dispatch Card inside a Bot's main thread showing dynamic source badge, title,
 * status pill, target host + project + agent metadata, tap-to-open, and detach/retry/cancel actions.
 */
@Composable
fun BotDispatchCard(
    entry: BotDispatchEntry,
    request: BotRequest?,
    onOpenSession: (() -> Unit)?,
    projectIcon: ProjectIcon? = null,
    onDetachSession: (() -> Unit)? = null,
    onRetry: (() -> Unit)? = null,
    onCancel: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val isWaiting = entry.status == BotRequestStatus.WaitingUser
    val shape = RoundedCornerShape(14.dp)
    val borderColor = if (isWaiting) colors.attRing else colors.line
    val isInterrupted = isWaiting && request?.isInterruptedWaiting == true
    val (plainLabel, statusBg, statusFg) = botRequestStatusColors(entry.status)
    val statusLabel = if (isInterrupted) YuyuStrings.t("Interrupted") else plainLabel
    var menuOpen by remember { mutableStateOf(false) }

    val hasMenuActions = (entry.sessionId != null && onDetachSession != null) ||
        ((isInterrupted || entry.status == BotRequestStatus.WaitingHost || entry.status == BotRequestStatus.Failed) && onRetry != null) ||
        (entry.status.isWorking && onCancel != null)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(shape)
            .then(
                if (onOpenSession != null && entry.sessionId != null) {
                    Modifier.clickable(onClick = onOpenSession)
                } else {
                    Modifier
                },
            ),
        shape = shape,
        color = colors.card,
        border = BorderStroke(if (isWaiting) 1.dp else 0.5.dp, borderColor),
        shadowElevation = if (isWaiting) 2.dp else 0.dp,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            // Line 1: Source badge + title + status pill + optional overflow menu
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                entry.sourceKind?.let { src ->
                    if (src.isExternal || src == BotRequestSourceKind.Handoff || src == BotRequestSourceKind.Mention) {
                        BotSourceTag(kind = src, label = entry.sourceLabel)
                    }
                }
                Text(
                    text = entry.title.ifBlank { entry.projectName.ifBlank { YuyuStrings.t("Dispatched task") } },
                    style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(statusBg)
                        .padding(horizontal = 7.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = statusLabel,
                        style = YuyuType.tag.copy(fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold),
                        color = statusFg,
                        maxLines = 1,
                    )
                }
                if (hasMenuActions) {
                    Box {
                        Box(
                            modifier = Modifier
                                .size(24.dp)
                                .clip(CircleShape)
                                .clickable { menuOpen = true },
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.More, size = 14.dp, tint = colors.ink3)
                        }
                        DropdownMenu(
                            expanded = menuOpen,
                            onDismissRequest = { menuOpen = false },
                        ) {
                            if (entry.sessionId != null && onOpenSession != null) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Open session"), style = YuyuType.body, color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.External, size = 16.dp, tint = colors.ink2) },
                                    onClick = {
                                        menuOpen = false
                                        onOpenSession()
                                    },
                                )
                            }
                            if (entry.sessionId != null && onDetachSession != null) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Detach to session"), style = YuyuType.body, color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Unlink, size = 16.dp, tint = colors.ink2) },
                                    onClick = {
                                        menuOpen = false
                                        onDetachSession()
                                    },
                                )
                            }
                            if ((isInterrupted || entry.status == BotRequestStatus.WaitingHost || entry.status == BotRequestStatus.Failed) && onRetry != null) {
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            YuyuStrings.t(if (isInterrupted) "Resume" else "Retry"),
                                            style = YuyuType.body,
                                            color = colors.control,
                                        )
                                    },
                                    leadingIcon = { YuyuIconView(if (isInterrupted) YuyuIcon.Play else YuyuIcon.Refresh, size = 16.dp, tint = colors.control) },
                                    onClick = {
                                        menuOpen = false
                                        onRetry()
                                    },
                                )
                            }
                            if (entry.status.isWorking && onCancel != null) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Cancel"), style = YuyuType.body, color = colors.dangerStrong) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Close, size = 16.dp, tint = colors.dangerStrong) },
                                    onClick = {
                                        menuOpen = false
                                        onCancel()
                                    },
                                )
                            }
                        }
                    }
                }
            }

            // Line 2: Host + project + agent + replied/open indicator
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                HostSystemIcon(system = entry.targetPlatform, size = 12.dp, tint = colors.ink3)
                Text(
                    text = entry.targetHostName.ifBlank { YuyuStrings.t("This computer") },
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val project = entry.projectName.ifBlank { entry.projectPath.substringAfterLast('/') }
                if (project.isNotBlank()) {
                    Text("·", style = YuyuType.tag, color = colors.faint)
                    ProjectIconMark(
                        icon = projectIcon,
                        size = 12.dp,
                        defaultTint = colors.ink3,
                        iconDefaultTint = colors.ink3,
                    )
                    Text(
                        text = project,
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                }
                Text("·", style = YuyuType.tag, color = colors.faint)
                AgentMark(agentId = entry.agentId, size = 13.dp)
                if (entry.repliedAt != null) {
                    Text("·", style = YuyuType.tag, color = colors.faint)
                    Text(
                        text = YuyuStrings.t("Replied"),
                        style = YuyuType.tag,
                        color = colors.success,
                        maxLines = 1,
                    )
                }
                Spacer(Modifier.weight(1f))
                if (entry.sessionId != null && onOpenSession != null) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Open"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                            color = colors.control,
                        )
                        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 12.dp, tint = colors.control)
                    }
                }
            }

            // Optional brief error or summary note
            val errorText = request?.shownError?.takeIf { it.isNotBlank() } ?: entry.error?.takeIf { it.isNotBlank() }
            val noteText = errorText ?: request?.shownSummary?.takeIf { it.isNotBlank() }
                ?: entry.summary?.takeIf { it.isNotBlank() }
            if (noteText != null) {
                if (errorText != null) {
                    SelectionContainer {
                        Text(
                            text = noteText,
                            style = YuyuType.tag,
                            color = colors.danger,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                } else {
                    Text(
                        text = noteText,
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/** Inline row inside a regular session showing an @Bot handoff and its summary. */
@Composable
fun BotHandoffRow(
    entry: BotHandoffEntry,
    onOpenBot: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    val (statusLabel, statusTint) = when (entry.status) {
        BotHandoffEntry.Status.SENT -> YuyuStrings.t("Sent") to colors.primaryInk
        BotHandoffEntry.Status.COMPLETED -> YuyuStrings.t("Done") to colors.success
        BotHandoffEntry.Status.FAILED -> YuyuStrings.t("Failed") to colors.danger
    }

    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(shape)
            .background(colors.subtle)
            .border(0.5.dp, colors.line, shape)
            .then(if (onOpenBot != null) Modifier.clickable(onClick = onOpenBot) else Modifier)
            .padding(horizontal = 12.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(26.dp)
                .clip(RoundedCornerShape(percent = 26))
                .background(colors.primaryBg),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Bot, size = 14.dp, tint = colors.primaryInk)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = entry.botName.ifBlank { "@${entry.botHandle}" },
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (entry.botHandle.isNotBlank()) {
                    Text(
                        text = "@${entry.botHandle}",
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = statusLabel,
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = statusTint,
                )
            }
            val body = entry.summary?.takeIf { it.isNotBlank() } ?: entry.prompt
            if (body.isNotBlank()) {
                Text(
                    text = body,
                    style = YuyuType.facts,
                    color = colors.ink2,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (onOpenBot != null) {
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
        }
    }
}

/** Timeline receipt or waiting indicator for a Bot self-management confirmation card. */
@Composable
fun BotChangeTimelineCard(
    entry: BotChangeEntry,
    onJumpToPending: (() -> Unit)? = null,
    onEditFirst: ((NewBotPrefill) -> Unit)? = null,
    sessionId: String? = null,
    hostState: HostUiState? = null,
    host: HostModel? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val waiting = entry.outcome == null
    val shape = RoundedCornerShape(14.dp)
    val safeBotName = com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine(entry.bot.name)
    val actionTitle = when (entry.action) {
        BotChangeEntry.Action.CREATE -> YuyuStrings.tf("Create Bot %@", safeBotName)
        BotChangeEntry.Action.UPDATE -> YuyuStrings.tf("Update Bot %@", safeBotName)
        BotChangeEntry.Action.DELETE -> YuyuStrings.tf("Delete Bot %@", safeBotName)
        BotChangeEntry.Action.ROLE_EDIT -> YuyuStrings.tf("Update role for %@", safeBotName)
    }
    val statusText = when (val out = entry.outcome) {
        null -> YuyuStrings.t("Waiting for confirmation")
        is BotChangeEntry.Outcome.Done -> YuyuStrings.t("Confirmed")
        BotChangeEntry.Outcome.Declined -> YuyuStrings.t("Declined")
        BotChangeEntry.Outcome.Expired -> YuyuStrings.t("Expired")
        BotChangeEntry.Outcome.Ended -> YuyuStrings.t("Ended")
        is BotChangeEntry.Outcome.Failed -> out.message.ifBlank { YuyuStrings.t("Failed") }
    }
    val statusTint = when (entry.outcome) {
        null -> colors.att
        is BotChangeEntry.Outcome.Done -> colors.success
        is BotChangeEntry.Outcome.Failed -> colors.danger
        else -> colors.ink3
    }

    val grants = entry.bot.grants.orEmpty()
    val pairedHosts = host?.app?.state?.collectAsState()?.value?.hosts.orEmpty()
    val grantLookup = remember(hostState, pairedHosts) {
        com.anzhiyu.yuyucode.android.ui.requests.BotGrantLookup.from(hostState, pairedHosts)
    }
    val missingLookup = remember(grants, grantLookup) {
        com.anzhiyu.yuyucode.android.ui.requests.botGrantsMissingLookup(grants, grantLookup)
    }
    var refreshedTargetsOnce by remember(entry.id, host?.id) { mutableStateOf(false) }
    var refreshedSshOnce by remember(entry.id, host?.id) { mutableStateOf(false) }
    LaunchedEffect(entry.id, host?.id, host?.isOnline, missingLookup.needsBotTargets, missingLookup.needsSshServers) {
        val h = host ?: return@LaunchedEffect
        if (!h.isOnline) return@LaunchedEffect
        if (missingLookup.needsBotTargets && !refreshedTargetsOnce) {
            refreshedTargetsOnce = true
            h.refreshBotTargets()
        }
        if (missingLookup.needsSshServers && !refreshedSshOnce) {
            refreshedSshOnce = true
            h.refreshSshServers()
        }
    }
    val widerIndices = entry.proposer?.widerGrantIndices.orEmpty().toSet()
    val widerThanProposer = widerIndices.isNotEmpty()

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(shape)
            .then(
                if (waiting && onJumpToPending != null) {
                    Modifier.clickable(onClick = onJumpToPending)
                } else {
                    Modifier
                },
            ),
        shape = shape,
        color = colors.card,
        border = BorderStroke(if (waiting) 1.dp else 0.5.dp, if (waiting) colors.attRing else colors.line),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                BotAvatarView(
                    avatar = entry.bot.avatar,
                    name = entry.bot.name,
                    size = 34.dp,
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = actionTitle,
                        style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val proposerName = entry.proposer?.botName?.takeIf { it.isNotBlank() }
                    if (proposerName != null) {
                        Text(
                            text = YuyuStrings.tf(
                                "Proposed by %@",
                                com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine(proposerName),
                            ),
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (entry.outcome is BotChangeEntry.Outcome.Failed) {
                        SelectionContainer {
                            Text(
                                text = statusText,
                                style = YuyuType.tag,
                                color = statusTint,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    } else {
                        Text(
                            text = statusText,
                            style = YuyuType.tag,
                            color = statusTint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (widerThanProposer) {
                    BotMiniTag(
                        text = YuyuStrings.t("Wider than proposer"),
                        fg = colors.att,
                        bg = colors.attTint,
                        border = colors.attRing,
                    )
                }
            }

            if (grants.isNotEmpty()) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    grants.take(4).forEach { grant ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(
                                icon = BotV2Labels.grantKindIcon(grant),
                                size = 13.dp,
                                tint = colors.ink2,
                            )
                            val display = com.anzhiyu.yuyucode.android.ui.requests.resolveBotGrantDisplay(grant, grantLookup)
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(1.dp),
                            ) {
                                Text(
                                    text = display.title,
                                    style = YuyuType.facts,
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                display.detail?.let { detail ->
                                    Text(
                                        text = detail,
                                        style = YuyuType.code.copy(fontSize = 11.sp),
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            when (grant) {
                                is com.anzhiyu.yuyucode.kit.model.BotGrant.Ssh -> BotSshLevelPill(grant.level)
                                is com.anzhiyu.yuyucode.kit.model.BotGrant.Project -> BotGrantLevelPill(grant.level)
                                is com.anzhiyu.yuyucode.kit.model.BotGrant.Folder -> BotGrantLevelPill(grant.level)
                                is com.anzhiyu.yuyucode.kit.model.BotGrant.Computer -> BotGrantLevelPill(grant.level)
                                is com.anzhiyu.yuyucode.kit.model.BotGrant.McpTool -> BotMiniTag(
                                    text = YuyuStrings.t("Always allow"),
                                    fg = colors.control,
                                    bg = colors.controlTint,
                                )
                            }
                        }
                    }
                    if (grants.size > 4) {
                        Text(
                            text = YuyuStrings.tf("+%lld more", (grants.size - 4).toLong()),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                }
            }

            val canEditFromTimeline = onEditFirst != null &&
                entry.action == BotChangeEntry.Action.CREATE &&
                entry.bot.ownTools.orEmpty().isEmpty() &&
                entry.bot.installedTools != false &&
                !entry.hasUnknownFieldDiff
            if (waiting && (canEditFromTimeline || onJumpToPending != null)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (canEditFromTimeline) {
                        Text(
                            text = YuyuStrings.t("Edit first"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.control,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .background(colors.controlTint)
                                .clickable {
                                    onEditFirst(
                                        NewBotPrefill(
                                            name = entry.bot.name,
                                            handle = entry.bot.handle,
                                            description = entry.bot.description,
                                            avatar = entry.bot.avatar,
                                            agentId = entry.bot.agentId,
                                            model = entry.bot.model,
                                            effort = entry.bot.effort,
                                            roleMarkdown = entry.bot.roleMarkdown.orEmpty(),
                                            grants = grants,
                                            changeRequestId = entry.id,
                                            changeSessionId = sessionId,
                                        ),
                                    )
                                }
                                .padding(horizontal = 10.dp, vertical = 5.dp),
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    if (onJumpToPending != null) {
                        Text(
                            text = YuyuStrings.t("Waiting below"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                            color = colors.att,
                        )
                    }
                }
            }
        }
    }
}

// ============================================================================
// Shared Bot sort menu and long-press action sheet (Home and Bots screens)
// ============================================================================

/**
 * Dropdown sort switcher for Bot lists allowing users to choose between
 * last conversation time and status priority while keeping pinned Bots on top.
 */
@Composable
fun BotSortMenuButton(
    sortMode: BotSortMode,
    onSelectSortMode: (BotSortMode) -> Unit,
    circularButtonSize: Dp? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    var expanded by remember { mutableStateOf(false) }
    val sortLabel = YuyuStrings.t("Sort bots")
    val highlight = sortMode != BotSortMode.LastConversation

    Box(modifier = modifier) {
        if (circularButtonSize != null) {
            Box(
                modifier = Modifier
                    .size(circularButtonSize)
                    .semantics {
                        contentDescription = sortLabel
                        role = Role.Button
                    }
                    .clip(CircleShape)
                    .background(colors.card)
                    .border(0.5.dp, colors.line, CircleShape)
                    .clickable { expanded = true },
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Sort,
                    size = if (circularButtonSize >= 38.dp) 16.dp else 15.dp,
                    tint = if (highlight) colors.control else colors.ink,
                )
            }
        } else {
            Box(
                modifier = Modifier
                    .semantics {
                        contentDescription = sortLabel
                        role = Role.Button
                    }
                    .clip(RoundedCornerShape(8.dp))
                    .clickable { expanded = true }
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Sort,
                    size = 15.dp,
                    tint = if (highlight) colors.control else colors.ink3,
                )
            }
        }

        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = colors.raised,
        ) {
            BotSortChoiceItem(
                icon = YuyuIcon.Clock,
                label = YuyuStrings.t("Last conversation"),
                selected = sortMode == BotSortMode.LastConversation,
                onClick = {
                    onSelectSortMode(BotSortMode.LastConversation)
                    expanded = false
                },
            )
            BotSortChoiceItem(
                icon = YuyuIcon.Activity,
                label = YuyuStrings.t("Status priority"),
                selected = sortMode == BotSortMode.StatusPriority,
                onClick = {
                    onSelectSortMode(BotSortMode.StatusPriority)
                    expanded = false
                },
            )
        }
    }
}

@Composable
private fun BotSortChoiceItem(
    icon: YuyuIcon,
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    DropdownMenuItem(
        text = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.width(196.dp),
            ) {
                YuyuIconView(icon = icon, size = 15.dp, tint = colors.ink2)
                Text(
                    text = label,
                    style = YuyuType.buttonSmall,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (selected) {
                    YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                }
            }
        },
        onClick = onClick,
    )
}

/**
 * Long-press context action sheet for a Bot row or card (Pin/Unpin, Open chat, Channels, Edit, Pause/Resume, Delete).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BotActionSheet(
    item: ScopedBotItem,
    onDismiss: () -> Unit,
    onTogglePin: () -> Unit,
    onTogglePersonalAgent: (() -> Unit)? = null,
    onOpenChat: () -> Unit,
    onOpenChannels: (() -> Unit)? = null,
    onEdit: (() -> Unit)? = null,
    onTogglePaused: (() -> Unit)? = null,
    onDelete: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val bot = item.bot
    val isOnline = item.hostState.linkVisual == HostLinkVisual.Online

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                BotAvatarView(
                    avatar = bot.avatar,
                    name = bot.name,
                    size = 34.dp,
                    botId = bot.id,
                    host = item.host,
                    status = bot.effectiveStatus,
                    showStatusDot = true,
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        text = bot.name,
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (bot.handle.isNotBlank()) {
                        Text(
                            text = "@${bot.handle}",
                            style = YuyuType.tag.copy(fontFamily = YuyuMonoFont),
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = colors.line)

            BotSheetActionRow(
                icon = if (item.isPinned) YuyuIcon.Unpin else YuyuIcon.Pin,
                label = if (item.isPinned) YuyuStrings.t("Unpin Bot") else YuyuStrings.t("Pin Bot"),
                iconTint = if (item.isPinned) colors.ink2 else colors.usageOrange,
                onClick = {
                    onTogglePin()
                    onDismiss()
                },
            )
            if (isOnline && onTogglePersonalAgent != null) {
                BotSheetActionRow(
                    icon = YuyuIcon.Sparkles,
                    label = if (item.isPersonalAgent) {
                        YuyuStrings.t("Remove Personal Assistant role")
                    } else {
                        YuyuStrings.t("Set as Personal Assistant")
                    },
                    iconTint = if (item.isPersonalAgent) colors.ink2 else colors.primaryInk,
                    onClick = {
                        onTogglePersonalAgent()
                        onDismiss()
                    },
                )
            }
            BotSheetActionRow(
                icon = YuyuIcon.Chat,
                label = YuyuStrings.t("Open chat"),
                onClick = {
                    onDismiss()
                    onOpenChat()
                },
            )
            if (onOpenChannels != null) {
                BotSheetActionRow(
                    icon = YuyuIcon.Plug,
                    label = YuyuStrings.t("Channels"),
                    onClick = {
                        onDismiss()
                        onOpenChannels()
                    },
                )
            }
            if (isOnline && onEdit != null) {
                BotSheetActionRow(
                    icon = YuyuIcon.Edit,
                    label = YuyuStrings.t("Edit Bot"),
                    onClick = {
                        onDismiss()
                        onEdit()
                    },
                )
            }
            if (isOnline && onTogglePaused != null) {
                BotSheetActionRow(
                    icon = if (bot.paused) YuyuIcon.Play else YuyuIcon.Pause,
                    label = if (bot.paused) YuyuStrings.t("Resume Bot") else YuyuStrings.t("Pause Bot"),
                    onClick = {
                        onTogglePaused()
                        onDismiss()
                    },
                )
            }
            if (isOnline && onDelete != null) {
                HorizontalDivider(
                    thickness = 0.5.dp,
                    color = colors.lineSubtle,
                    modifier = Modifier.padding(vertical = 4.dp),
                )
                BotSheetActionRow(
                    icon = YuyuIcon.Trash,
                    label = YuyuStrings.t("Delete Bot"),
                    iconTint = colors.dangerStrong,
                    textColor = colors.dangerStrong,
                    onClick = {
                        onDismiss()
                        onDelete()
                    },
                )
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun BotSheetActionRow(
    icon: YuyuIcon,
    label: String,
    iconTint: Color = Palette.colors.ink2,
    textColor: Color = Palette.colors.ink,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        YuyuIconView(icon = icon, size = 18.dp, tint = iconTint)
        Text(text = label, style = YuyuType.body, color = textColor)
    }
}
