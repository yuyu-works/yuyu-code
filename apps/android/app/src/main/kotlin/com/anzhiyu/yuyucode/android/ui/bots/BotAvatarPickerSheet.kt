package com.anzhiyu.yuyucode.android.ui.bots

import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotAvatarSet
import java.util.Locale
import kotlin.math.roundToInt

private enum class AvatarPickerTab {
    Monsters,
    Monogram,
    Photo,
}

/**
 * Interactive Bot avatar picker sheet supporting:
 * 1. The characters of every built-in set, one group per set × 8 color palettes
 * 2. Monogram initials (1–2 characters) × 8 color palettes
 * 3. Custom photo picker + interactive drag/zoom square crop uploading via `bots.uploadAvatar`
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotAvatarPickerSheet(
    initialAvatar: BotAvatar,
    botName: String,
    host: HostModel? = null,
    botId: String? = null,
    onPick: (BotAvatar) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val haptics = rememberYuyuHaptics()
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current

    val initialTab = when (initialAvatar) {
        is BotAvatar.Preset -> AvatarPickerTab.Monsters
        is BotAvatar.Monogram -> AvatarPickerTab.Monogram
        // These show the current avatar until another one is picked.
        is BotAvatar.Image, is BotAvatar.Pack, is BotAvatar.Unknown ->
            if (host != null && botId != null) AvatarPickerTab.Photo else AvatarPickerTab.Monsters
    }
    val initialPalette = when (initialAvatar) {
        is BotAvatar.Preset -> initialAvatar.palette
        is BotAvatar.Monogram -> initialAvatar.palette
        is BotAvatar.Pack -> initialAvatar.tilePalette
        is BotAvatar.Image, is BotAvatar.Unknown -> BotAvatarPalette.FOX
    }
    val initialMono = (initialAvatar as? BotAvatar.Monogram)?.text?.take(2)
        ?: botName.trim().take(2).uppercase(Locale.ROOT).ifEmpty { "B" }

    var tab by remember { mutableStateOf(initialTab) }
    // Kept as stored, ids only a newer app draws included, until another character is picked. The
    // outfit stays through that too: the plush set is drawn without it.
    var character by remember { mutableStateOf(initialAvatar as? BotAvatar.Preset ?: BotAvatar.Preset()) }
    var palette by remember { mutableStateOf(initialPalette) }
    var monogram by remember { mutableStateOf(initialMono) }
    val look = character.copy(palette = palette)

    // Custom photo crop state
    var pickedBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var cropScale by remember { mutableFloatStateOf(((initialAvatar as? BotAvatar.Image)?.crop?.scale?.toFloat() ?: 1f).coerceIn(1f, 3.5f)) }
    var lastZoomHapticTick by remember { mutableIntStateOf((cropScale * 10f).roundToInt()) }
    var cropX by remember { mutableFloatStateOf(((initialAvatar as? BotAvatar.Image)?.crop?.x?.toFloat() ?: 0f).coerceIn(-0.45f, 0.45f)) }
    var cropY by remember { mutableFloatStateOf(((initialAvatar as? BotAvatar.Image)?.crop?.y?.toFloat() ?: 0f).coerceIn(-0.45f, 0.45f)) }
    val coordinator = remember { BotAvatarPickerCoordinator() }
    var decoding by remember { mutableStateOf(false) }
    var uploading by remember { mutableStateOf(false) }
    var uploadError by remember { mutableStateOf<String?>(null) }
    val busy = uploading || decoding

    DisposableEffect(Unit) {
        onDispose { coordinator.dispose() }
    }

    val canUploadPhoto = host != null && botId != null && host.isOnline
    val previewSizeDp = 132.dp
    val previewSizePx = with(density) { previewSizeDp.toPx() }

    val photoLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia(),
    ) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        val token = coordinator.beginPick() ?: return@rememberLauncherForActivityResult
        decoding = true
        uploadError = null
        scope.launch {
            val decoded = try {
                withContext(Dispatchers.IO) {
                    decodeOrientedAvatarBitmap(context.contentResolver, uri, maxDim = 1024)
                }
            } catch (ce: CancellationException) {
                coordinator.finishPick(token)
                decoding = coordinator.decoding
                throw ce
            } catch (_: Throwable) {
                null
            }
            val accepted = coordinator.acceptPick(token)
            decoding = coordinator.decoding
            if (!accepted) {
                if (decoded != null && !decoded.isRecycled) decoded.recycle()
                return@launch
            }
            if (decoded == null) {
                uploadError = YuyuStrings.t("Couldn't read the selected image.")
            } else {
                pickedBitmap = decoded
                cropScale = 1f
                cropX = 0f
                cropY = 0f
            }
        }
    }

    val currentPreviewAvatar: BotAvatar = when (tab) {
        AvatarPickerTab.Monsters -> look
        AvatarPickerTab.Monogram -> BotAvatar.Monogram(
            text = monogram.trim().take(2).uppercase(Locale.ROOT).ifEmpty {
                botName.trim().take(1).uppercase(Locale.ROOT).ifEmpty { "B" }
            },
            palette = palette,
        )
        AvatarPickerTab.Photo -> initialAvatar
    }

    // The groups of characters are taller than a phone, so their button stays below the scrolling part.
    val pinsButton = tab == AvatarPickerTab.Monsters

    ModalBottomSheet(
        onDismissRequest = { if (!busy) onDismiss() },
        sheetState = rememberModalBottomSheetState(
            skipPartiallyExpanded = true,
            confirmValueChange = { !coordinator.busy && !uploading && !decoding },
        ),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .weight(1f, fill = false)
                .fillMaxWidth()
                .then(if (pinsButton) Modifier else Modifier.navigationBarsPadding())
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = if (pinsButton) 4.dp else 20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.t("Choose avatar"),
                    style = YuyuType.navTitle.copy(fontSize = 17.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    enabled = !busy,
                    onClick = onDismiss,
                ) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            }

            // Segmented mode picker (Monsters / Monogram / Photo)
            val tabOptions = buildList {
                add(AvatarPickerTab.Monsters to (if (YuyuStrings.isChinese()) "角色" else "Characters"))
                add(AvatarPickerTab.Monogram to YuyuStrings.t("Letters"))
                if (host != null && botId != null) {
                    add(AvatarPickerTab.Photo to YuyuStrings.t("Photo"))
                }
            }
            YuyuSegmentedControl(
                options = tabOptions,
                selected = tab,
                onSelect = {
                    if (!busy) {
                        tab = it
                        uploadError = null
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )

            // Live preview stage
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                if (tab == AvatarPickerTab.Photo && pickedBitmap != null) {
                    val bmp = pickedBitmap!!
                    val shape = RoundedCornerShape(percent = 26)
                    Box(
                        modifier = Modifier
                            .size(previewSizeDp)
                            .clip(shape)
                            .background(colors.subtle)
                            .border(0.5.dp, colors.line, shape)
                            .pointerInput(previewSizePx, busy) {
                                detectTransformGestures { _, pan, zoom, _ ->
                                    if (busy) return@detectTransformGestures
                                    val nextScale = (cropScale * zoom).coerceIn(1f, 3.5f)
                                    val maxOffset = ((nextScale - 1f) * 0.5f).coerceAtLeast(0.15f)
                                    val dx = if (previewSizePx > 0f) pan.x / previewSizePx else 0f
                                    val dy = if (previewSizePx > 0f) pan.y / previewSizePx else 0f
                                    cropScale = nextScale
                                    cropX = (cropX + dx).coerceIn(-maxOffset, maxOffset)
                                    cropY = (cropY + dy).coerceIn(-maxOffset, maxOffset)
                                }
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Image(
                            bitmap = bmp.asImageBitmap(),
                            contentDescription = botName,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .fillMaxSize()
                                .graphicsLayer {
                                    scaleX = cropScale
                                    scaleY = cropScale
                                    translationX = cropX * size.width
                                    translationY = cropY * size.height
                                },
                        )
                    }
                } else {
                    BotAvatarView(
                        avatar = currentPreviewAvatar,
                        name = botName,
                        size = 88.dp,
                        botId = botId,
                        host = host,
                        motionMode = BotAvatarMotionMode.HERO,
                        interactive = true,
                    )
                }
            }

            when (tab) {
                AvatarPickerTab.Monsters -> {
                    // 8-color palette strip
                    BotPaletteSwatchRow(
                        selected = palette,
                        onSelect = {
                            haptics.segmentTick()
                            palette = it
                        },
                    )

                    BotAvatarSet.entries.forEach { group ->
                        BotCharacterGroup(
                            group = group,
                            look = look,
                            onSelect = {
                                haptics.segmentTick()
                                character = it
                            },
                        )
                    }
                }

                AvatarPickerTab.Monogram -> {
                    BotPaletteSwatchRow(
                        selected = palette,
                        onSelect = {
                            haptics.segmentTick()
                            palette = it
                        },
                    )

                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(0.5.dp, colors.line),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = YuyuStrings.t("Initials (1–2 characters)"),
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                            BasicTextField(
                                value = monogram,
                                onValueChange = { incoming ->
                                    monogram = incoming.trim().take(2).uppercase(Locale.ROOT)
                                },
                                singleLine = true,
                                textStyle = YuyuType.navTitle.copy(color = colors.ink, fontSize = 20.sp),
                                cursorBrush = SolidColor(colors.control),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(colors.subtle)
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                            )
                        }
                    }

                    YuyuButton(
                        text = YuyuStrings.t("Use letters"),
                        style = YuyuButtonStyle.Primary,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            val clean = monogram.trim().take(2).uppercase(Locale.ROOT)
                                .ifEmpty { botName.trim().take(1).uppercase(Locale.ROOT).ifEmpty { "B" } }
                            onPick(BotAvatar.Monogram(text = clean, palette = palette))
                            onDismiss()
                        },
                    )
                }

                AvatarPickerTab.Photo -> {
                    if (pickedBitmap != null) {
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(0.5.dp, colors.line),
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = YuyuStrings.t("Drag to position, slide to zoom"),
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                    )
                                    Text(
                                        text = String.format(Locale.US, "%.1fx", cropScale),
                                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium).tabular,
                                        color = colors.ink3,
                                    )
                                }
                                Slider(
                                    value = cropScale,
                                    enabled = !busy,
                                    onValueChange = { next ->
                                        cropScale = next
                                        val tick = (next * 10f).roundToInt()
                                        if (tick != lastZoomHapticTick) {
                                            lastZoomHapticTick = tick
                                            haptics.segmentTick()
                                        }
                                        val maxOffset = ((next - 1f) * 0.5f).coerceAtLeast(0.15f)
                                        cropX = cropX.coerceIn(-maxOffset, maxOffset)
                                        cropY = cropY.coerceIn(-maxOffset, maxOffset)
                                    },
                                    valueRange = 1f..3.5f,
                                    colors = SliderDefaults.colors(
                                        thumbColor = colors.control,
                                        activeTrackColor = colors.control,
                                    ),
                                )
                            }
                        }
                    } else {
                        Text(
                            text = YuyuStrings.t("Pick a photo from your device and adjust the crop."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    if (!uploadError.isNullOrBlank()) {
                        Text(
                            text = uploadError!!,
                            style = YuyuType.facts,
                            color = colors.dangerStrong,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuButton(
                            text = if (pickedBitmap == null) YuyuStrings.t("Choose photo") else YuyuStrings.t("Change photo"),
                            icon = YuyuIcon.Image,
                            style = YuyuButtonStyle.Subtle,
                            enabled = !busy,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                if (busy) return@YuyuButton
                                runCatching {
                                    photoLauncher.launch(
                                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                                    )
                                }.onFailure {
                                    uploadError = YuyuStrings.t("No photo picker is available on this device.")
                                }
                            },
                        )
                        if (pickedBitmap != null && host != null && botId != null) {
                            YuyuButton(
                                text = if (uploading) YuyuStrings.t("Uploading…") else YuyuStrings.t("Upload"),
                                style = YuyuButtonStyle.Primary,
                                enabled = canUploadPhoto && !busy,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    if (busy) return@YuyuButton
                                    val bmp = pickedBitmap ?: return@YuyuButton
                                    val token = coordinator.beginUpload() ?: return@YuyuButton
                                    uploading = true
                                    uploadError = null
                                    scope.launch {
                                        try {
                                            val encoded = withContext(Dispatchers.Default) { encodeSquareBotAvatar(bmp) }
                                            if (!coordinator.isUploadCurrent(token)) return@launch
                                            if (encoded == null) {
                                                uploadError = YuyuStrings.t("This picture is too large to send, even scaled down.")
                                                return@launch
                                            }
                                            val crop = BotAvatar.Crop(
                                                x = cropX.toDouble(),
                                                y = cropY.toDouble(),
                                                scale = cropScale.toDouble(),
                                            )
                                            host.uploadBotAvatar(
                                                botId = botId,
                                                mimeType = encoded.mimeType,
                                                dataBase64 = encoded.dataBase64,
                                                crop = crop,
                                            ).onSuccess { updatedBot ->
                                                if (!coordinator.isUploadCurrent(token)) return@onSuccess
                                                onPick(updatedBot.avatar)
                                                onDismiss()
                                            }.onFailure { err ->
                                                if (!coordinator.isUploadCurrent(token)) return@onFailure
                                                uploadError = err.message ?: YuyuStrings.t("Upload failed")
                                            }
                                        } finally {
                                            coordinator.finishUpload(token)
                                            uploading = coordinator.uploading
                                        }
                                    }
                                },
                            )
                        }
                    }

                    if (busy) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            DotMatrix(size = 16.dp, color = colors.ink3, animated = true)
                        }
                    }
                }
            }
        }

        if (pinsButton) {
            YuyuButton(
                text = YuyuStrings.t("Use this avatar"),
                style = YuyuButtonStyle.Primary,
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 20.dp),
                onClick = {
                    onPick(look)
                    onDismiss()
                },
            )
        }
    }
}

/** One set of characters under its name: a 4x3 grid that marks the character [look] shows. */
@Composable
private fun BotCharacterGroup(
    group: BotAvatarSet,
    look: BotAvatar.Preset,
    onSelect: (BotAvatar.Preset) -> Unit,
) {
    val colors = Palette.colors
    val rows = remember { BotAvatarPreset.ALL_PRESETS.chunked(4) }
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = group.displayLabel(),
            style = YuyuType.facts,
            color = colors.ink2,
            modifier = Modifier.semantics { heading() },
        )
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            color = colors.card,
            border = BorderStroke(0.5.dp, colors.line),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                rows.forEach { rowItems ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        rowItems.forEach { item ->
                            val isSelected = group == look.drawnSet && item == look.preset.resolvedAnimal
                            val cellShape = RoundedCornerShape(12.dp)
                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(cellShape)
                                    .background(if (isSelected) colors.controlTint else Color.Transparent)
                                    .border(
                                        width = if (isSelected) 1.5.dp else 0.5.dp,
                                        color = if (isSelected) colors.control else colors.lineSubtle,
                                        shape = cellShape,
                                    )
                                    .clickable {
                                        onSelect(if (isSelected) look else look.copy(preset = item, set = group.rawValue))
                                    }
                                    .semantics {
                                        botPresetCellSemantics(isSelected)
                                    }
                                    .padding(vertical = 8.dp, horizontal = 4.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                BotAvatarView(
                                    avatar = look.copy(preset = item, set = group.rawValue),
                                    name = item.displayLabel(group),
                                    size = 44.dp,
                                    motionMode = BotAvatarMotionMode.STATIC,
                                )
                                Text(
                                    text = item.displayLabel(group),
                                    style = YuyuType.tag.copy(
                                        fontSize = 11.sp,
                                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                                    ),
                                    color = if (isSelected) colors.control else colors.ink2,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    textAlign = TextAlign.Center,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** 8-color circular swatch strip used by both preset and monogram pickers. */
@Composable
fun BotPaletteSwatchRow(
    selected: BotAvatarPalette,
    onSelect: (BotAvatarPalette) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp)
            .selectableGroup()
            .semantics {
                botPaletteGroupSemantics()
            },
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BotAvatarPalette.entries.forEach { pal ->
            val isPicked = pal == selected
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .then(
                        if (isPicked) {
                            Modifier.border(2.dp, colors.ink, CircleShape)
                        } else {
                            Modifier
                        },
                    )
                    .padding(3.dp)
                    .clip(CircleShape)
                    .background(pal.swatchColor())
                    .clickable { onSelect(pal) }
                    .semantics {
                        botPaletteSwatchSemantics(pal, isPicked)
                    },
                contentAlignment = Alignment.Center,
            ) {
                if (isPicked) {
                    YuyuIconView(icon = YuyuIcon.Check, size = 13.dp, tint = Color.White)
                }
            }
        }
    }
}

internal fun SemanticsPropertyReceiver.botPaletteGroupSemantics() {
    contentDescription = BotFigureText.palette.shown()
}

internal fun SemanticsPropertyReceiver.botPaletteSwatchSemantics(
    palette: BotAvatarPalette,
    isSelected: Boolean,
) {
    role = Role.RadioButton
    selected = isSelected
    contentDescription = palette.displayLabel()
}

internal fun SemanticsPropertyReceiver.botPresetCellSemantics(isSelected: Boolean) {
    role = Role.Button
    selected = isSelected
}
