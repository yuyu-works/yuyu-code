package com.anzhiyu.yuyucode.android.ui.bots

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
import com.anzhiyu.yuyucode.kit.model.BotAvatarOutfit
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotAvatarSet
import java.io.ByteArrayOutputStream
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private enum class AvatarPickerTab {
    Monsters,
    Monogram,
    Photo,
}

/**
 * Interactive Bot avatar picker sheet supporting:
 * 1. 12 characters in a set (geometric monsters, which can wear an outfit, or plush blobs) × 8 color palettes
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
        is BotAvatar.Image -> if (host != null && botId != null) AvatarPickerTab.Photo else AvatarPickerTab.Monsters
    }
    val initialPreset = (initialAvatar as? BotAvatar.Preset)?.preset ?: BotAvatarPreset.Fox
    val initialPalette = when (initialAvatar) {
        is BotAvatar.Preset -> initialAvatar.palette
        is BotAvatar.Monogram -> initialAvatar.palette
        is BotAvatar.Image -> BotAvatarPalette.FOX
    }
    val initialMono = (initialAvatar as? BotAvatar.Monogram)?.text?.take(2)
        ?: botName.trim().take(2).uppercase(Locale.ROOT).ifEmpty { "B" }

    var tab by remember { mutableStateOf(initialTab) }
    var preset by remember { mutableStateOf(initialPreset) }
    var palette by remember { mutableStateOf(initialPalette) }
    var monogram by remember { mutableStateOf(initialMono) }
    // The set and outfit as stored, ids only a newer app draws included, so a pick keeps them.
    val initialLook = initialAvatar as? BotAvatar.Preset
    var set by remember { mutableStateOf(initialLook?.set ?: BotAvatarSet.GEO.rawValue) }
    var outfit by remember { mutableStateOf(initialLook?.outfit ?: BotAvatarOutfit.NONE.rawValue) }
    // The outfit put away while trying the plush set, which wears none.
    var worn by remember { mutableStateOf<String?>(outfit) }
    val look = BotAvatar.Preset(preset = preset, palette = palette, set = set, outfit = outfit)

    // Plush blobs wear nothing, so trying them puts the outfit away, and back with the monsters it
    // goes on again.
    fun chooseSet(next: BotAvatarSet) {
        if (next == look.drawnSet) return
        if (next == BotAvatarSet.BLOB) {
            worn = outfit
            outfit = BotAvatarOutfit.NONE.rawValue
        } else {
            outfit = worn ?: BotAvatarOutfit.NONE.rawValue
        }
        set = next.rawValue
    }

    // Custom photo crop state
    var pickedBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var cropScale by remember { mutableFloatStateOf(((initialAvatar as? BotAvatar.Image)?.crop?.scale?.toFloat() ?: 1f).coerceIn(1f, 3.5f)) }
    var lastZoomHapticTick by remember { mutableIntStateOf((cropScale * 10f).roundToInt()) }
    var cropX by remember { mutableFloatStateOf(((initialAvatar as? BotAvatar.Image)?.crop?.x?.toFloat() ?: 0f).coerceIn(-0.45f, 0.45f)) }
    var cropY by remember { mutableFloatStateOf(((initialAvatar as? BotAvatar.Image)?.crop?.y?.toFloat() ?: 0f).coerceIn(-0.45f, 0.45f)) }
    var uploading by remember { mutableStateOf(false) }
    var uploadError by remember { mutableStateOf<String?>(null) }

    val canUploadPhoto = host != null && botId != null && host.isOnline
    val previewSizeDp = 132.dp
    val previewSizePx = with(density) { previewSizeDp.toPx() }

    val photoLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia(),
    ) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        uploadError = null
        scope.launch {
            val decoded = withContext(Dispatchers.IO) { decodeScaledBitmap(context.contentResolver, uri, maxDim = 1024) }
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

    ModalBottomSheet(
        onDismissRequest = { if (!uploading) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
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
                    enabled = !uploading,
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
                    tab = it
                    uploadError = null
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
                            .pointerInput(previewSizePx) {
                                detectTransformGestures { _, pan, zoom, _ ->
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

                    Text(
                        text = BotFigureText.set.shown(),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    YuyuSegmentedControl(
                        options = BotAvatarSet.entries.map { it to it.displayLabel() },
                        selected = look.drawnSet,
                        onSelect = { chooseSet(it) },
                        modifier = Modifier.fillMaxWidth(),
                    )

                    // 12-preset 4x3 grid
                    val rows = remember { BotAvatarPreset.ALL_PRESETS.chunked(4) }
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
                                        val isSelected = item == preset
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
                                                    haptics.segmentTick()
                                                    preset = item
                                                }
                                                .semantics {
                                                    botPresetCellSemantics(isSelected)
                                                }
                                                .padding(vertical = 8.dp, horizontal = 4.dp),
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            BotAvatarView(
                                                avatar = look.copy(preset = item),
                                                name = item.displayLabel(look.drawnSet),
                                                size = 44.dp,
                                                motionMode = BotAvatarMotionMode.STATIC,
                                            )
                                            Text(
                                                text = item.displayLabel(look.drawnSet),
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

                    Text(
                        text = BotFigureText.outfit.shown(),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    if (look.drawnSet == BotAvatarSet.GEO) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .selectableGroup(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            BotAvatarOutfit.entries.forEach { item ->
                                val picked = item == look.drawnOutfit
                                Text(
                                    text = item.displayLabel(),
                                    style = YuyuType.tag.copy(
                                        fontSize = 13.sp,
                                        fontWeight = if (picked) FontWeight.SemiBold else FontWeight.Normal,
                                    ),
                                    color = if (picked) colors.control else colors.ink2,
                                    maxLines = 1,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(if (picked) colors.controlTint else colors.card)
                                        .border(
                                            width = if (picked) 1.5.dp else 0.5.dp,
                                            color = if (picked) colors.control else colors.line,
                                            shape = CircleShape,
                                        )
                                        .clickable {
                                            haptics.segmentTick()
                                            outfit = item.rawValue
                                        }
                                        .semantics {
                                            botOutfitChipSemantics(picked)
                                        }
                                        .padding(horizontal = 12.dp, vertical = 7.dp),
                                )
                            }
                        }
                    } else {
                        Text(
                            text = BotFigureText.noOutfit.shown(),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }

                    YuyuButton(
                        text = YuyuStrings.t("Use this avatar"),
                        style = YuyuButtonStyle.Primary,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            onPick(look)
                            onDismiss()
                        },
                    )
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
                            enabled = !uploading,
                            modifier = Modifier.weight(1f),
                            onClick = {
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
                                enabled = canUploadPhoto && !uploading,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    val bmp = pickedBitmap ?: return@YuyuButton
                                    uploading = true
                                    uploadError = null
                                    scope.launch {
                                        val encoded = withContext(Dispatchers.Default) { encodeAvatarJpegBase64(bmp) }
                                        val crop = BotAvatar.Crop(
                                            x = cropX.toDouble(),
                                            y = cropY.toDouble(),
                                            scale = cropScale.toDouble(),
                                        )
                                        host.uploadBotAvatar(
                                            botId = botId,
                                            mimeType = "image/jpeg",
                                            dataBase64 = encoded,
                                            crop = crop,
                                        ).onSuccess { updatedBot ->
                                            uploading = false
                                            onPick(updatedBot.avatar)
                                            onDismiss()
                                        }.onFailure { err ->
                                            uploading = false
                                            uploadError = err.message ?: YuyuStrings.t("Upload failed")
                                        }
                                    }
                                },
                            )
                        }
                    }

                    if (uploading) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            DotMatrix(size = 16.dp, color = colors.fox, animated = true)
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

internal fun SemanticsPropertyReceiver.botOutfitChipSemantics(isSelected: Boolean) {
    role = Role.RadioButton
    selected = isSelected
}

private fun decodeScaledBitmap(
    resolver: android.content.ContentResolver,
    uri: Uri,
    maxDim: Int,
): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    val largest = max(bounds.outWidth, bounds.outHeight)
    while (largest / (sample * 2) >= maxDim) {
        sample *= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    val raw = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) } ?: return null
    val scale = min(1f, maxDim.toFloat() / max(raw.width, raw.height).toFloat())
    if (scale >= 0.99f) return raw
    val targetW = max(1, (raw.width * scale).toInt())
    val targetH = max(1, (raw.height * scale).toInt())
    return Bitmap.createScaledBitmap(raw, targetW, targetH, true).also {
        if (it !== raw) raw.recycle()
    }
}

private fun encodeAvatarJpegBase64(bitmap: Bitmap): String {
    val out = ByteArrayOutputStream()
    bitmap.compress(Bitmap.CompressFormat.JPEG, 86, out)
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
}
