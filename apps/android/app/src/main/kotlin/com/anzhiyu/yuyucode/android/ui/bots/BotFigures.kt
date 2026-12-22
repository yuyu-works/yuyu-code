package com.anzhiyu.yuyucode.android.ui.bots

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.kit.model.BotAvatarOutfit
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotAvatarSet
import com.anzhiyu.yuyucode.kit.model.BotStatus
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

/** Light/dark tile background color aligned with Kettu avatar tokens. */
fun BotAvatarPalette.tileBackground(isDark: Boolean): Color = when (this) {
    BotAvatarPalette.FOX -> if (isDark) Color(0xFF362219) else Color(0xFFFFF0E8)
    BotAvatarPalette.SLATE -> if (isDark) Color(0xFF252A32) else Color(0xFFEFF1F5)
    BotAvatarPalette.SAGE -> if (isDark) Color(0xFF1C2E24) else Color(0xFFEAF4EE)
    BotAvatarPalette.INDIGO -> if (isDark) Color(0xFF22253A) else Color(0xFFEEF0FF)
    BotAvatarPalette.AMBER -> if (isDark) Color(0xFF312819) else Color(0xFFFDF5E4)
    BotAvatarPalette.ROSE -> if (isDark) Color(0xFF361F27) else Color(0xFFFDEEF2)
    BotAvatarPalette.CYAN -> if (isDark) Color(0xFF192D33) else Color(0xFFE8F5F8)
    BotAvatarPalette.PLUM -> if (isDark) Color(0xFF2C2136) else Color(0xFFF5EFFA)
}

/** Foreground ink color for monogram letters and palette accents. */
fun BotAvatarPalette.ink(isDark: Boolean): Color = when (this) {
    BotAvatarPalette.FOX -> if (isDark) Color(0xFFFF9A6C) else Color(0xFFC2410C)
    BotAvatarPalette.SLATE -> if (isDark) Color(0xFFC2CBD6) else Color(0xFF3B4656)
    BotAvatarPalette.SAGE -> if (isDark) Color(0xFF7FD4A0) else Color(0xFF266945)
    BotAvatarPalette.INDIGO -> if (isDark) Color(0xFF9CA8FF) else Color(0xFF3E47B8)
    BotAvatarPalette.AMBER -> if (isDark) Color(0xFFEBBD62) else Color(0xFF8C5C00)
    BotAvatarPalette.ROSE -> if (isDark) Color(0xFFF08CA9) else Color(0xFFAB2E52)
    BotAvatarPalette.CYAN -> if (isDark) Color(0xFF72CFE0) else Color(0xFF146375)
    BotAvatarPalette.PLUM -> if (isDark) Color(0xFFCCA2F0) else Color(0xFF6B3D96)
}

/** Shared by the preset bodies and palette picker. */
fun BotAvatarPalette.swatchColor(): Color = when (this) {
    BotAvatarPalette.FOX -> Color(0xFFFA5615)
    BotAvatarPalette.SLATE -> Color(0xFF5D6E84)
    BotAvatarPalette.SAGE -> Color(0xFF2E9E64)
    BotAvatarPalette.INDIGO -> Color(0xFF4F5BE6)
    BotAvatarPalette.AMBER -> Color(0xFFF2A516)
    BotAvatarPalette.ROSE -> Color(0xFFE8457A)
    BotAvatarPalette.CYAN -> Color(0xFF169CB8)
    BotAvatarPalette.PLUM -> Color(0xFF9455D0)
}

/** The shown half of an English and Chinese pair. */
internal fun Pair<String, String>.shown(): String = if (YuyuStrings.isChinese()) second else first

/** The character's name in a set: each set fills the twelve presets with its own cast. */
fun BotAvatarPreset.displayLabel(set: BotAvatarSet = BotAvatarSet.GEO): String =
    BotFigureText.names[set.rawValue]?.get(animalName)?.shown() ?: animalName

/** The palette's localized name, matching the desktop catalog. */
fun BotAvatarPalette.displayLabel(): String =
    BotFigureText.palettes[rawValue]?.shown() ?: rawValue

/** The set's localized name, matching the desktop catalog. */
fun BotAvatarSet.displayLabel(): String =
    BotFigureText.sets[rawValue]?.shown() ?: rawValue

/** The outfit's localized name, matching the desktop catalog. */
fun BotAvatarOutfit.displayLabel(): String =
    BotFigureText.outfits[rawValue]?.shown() ?: rawValue

@Composable
internal fun botMotionEnabled(): Boolean = rememberBotMotionAllowed()

/** What a figure shows the Bot doing, as the desktop names it. */
internal enum class FigureState(val id: String) {
    IDLE("idle"),
    WORKING("working"),
    NEEDS("needs"),
    PAUSED("paused"),
    DONE("done"),
    UNREAD("unread"),
}

/** Resolves the visual [FigureState] for a Bot status, playing the short `DONE` flourish after work ends. */
@Composable
internal fun rememberBotFigureState(
    identityKey: Any,
    status: BotStatus?,
    unread: Boolean,
): FigureState {
    var previous by remember(identityKey) { mutableStateOf(status) }
    var done by remember(identityKey) { mutableStateOf(false) }
    LaunchedEffect(identityKey, status) {
        // Only finishing work plays the flourish; an unread result keeps the smile after it.
        done = previous == BotStatus.RUNNING && status == BotStatus.IDLE
        previous = status
        if (done) {
            delay(1800)
            done = false
        }
    }
    return when {
        done -> FigureState.DONE
        status == BotStatus.RUNNING -> FigureState.WORKING
        status == BotStatus.NEEDS_YOU -> FigureState.NEEDS
        status == BotStatus.PAUSED -> FigureState.PAUSED
        unread -> FigureState.UNREAD
        else -> FigureState.IDLE
    }
}

/**
 * A preset Bot's figure in its set as the desktop draws it, driven by GPU-composited transforms:
 * per-set state loops and transitions, ambient idle micro-behaviors (>= 38 dp on hero surfaces),
 * and opt-in tap/triple-tap/hold-pet reactions. Pauses automatically off-screen, in background, or
 * under system reduced motion.
 */
@Composable
internal fun BotFigure(
    preset: BotAvatarPreset,
    palette: BotAvatarPalette,
    size: Dp,
    modifier: Modifier = Modifier,
    set: BotAvatarSet = BotAvatarSet.GEO,
    outfit: BotAvatarOutfit = BotAvatarOutfit.NONE,
    status: BotStatus? = null,
    unread: Boolean = false,
    quiet: Boolean = false,
    mode: BotAvatarMotionMode = if (quiet) BotAvatarMotionMode.STATIC else BotAvatarMotionMode.LIST,
    interactive: Boolean = false,
    identityKey: Any = preset,
    resolvedState: FigureState? = null,
    externalController: BotFigureMotionController? = null,
) {
    val library = rememberBotFigureLibrary()
    val state = resolvedState ?: rememberBotFigureState(identityKey = identityKey, status = status, unread = unread)
    val compact = size <= 30.dp
    val figure = library?.figure(set, preset, state, outfit, compact = compact)
    val felt = if (figure?.felt == true) rememberFelt(preset) else null

    val effectiveMode = if (quiet) BotAvatarMotionMode.STATIC else mode
    val controller: BotFigureMotionController
    val interactionEnabled: Boolean
    val burstsAllowed: Boolean
    var isOnScreen by remember { mutableStateOf(true) }
    if (externalController != null) {
        controller = externalController
        interactionEnabled = false
        burstsAllowed = false
    } else {
        val motionAllowed = rememberBotMotionAllowed()
        val lifecycleResumed = rememberLifecycleResumed()
        val isVisible = lifecycleResumed && isOnScreen
        controller = rememberBotFigureMotionController(
            identityKey = identityKey,
            set = set,
            state = state,
            size = size,
            mode = effectiveMode,
            isVisible = isVisible,
            motionAllowed = motionAllowed,
        )
        interactionEnabled = allowsInteraction(interactive, effectiveMode, size.value, motionAllowed) && isVisible
        burstsAllowed = allowsParticles(effectiveMode, size.value, motionAllowed, isVisible)
    }

    val text = Palette.colors.ink3
    val containerModifier = modifier
        .size(size)
        .then(
            if (externalController == null && effectiveMode != BotAvatarMotionMode.STATIC) {
                Modifier.onGloballyPositioned { coords ->
                    val bounds = if (coords.isAttached) coords.boundsInWindow() else null
                    isOnScreen = bounds != null && !bounds.isEmpty && bounds.width > 0f && bounds.height > 0f
                }
            } else {
                Modifier
            },
        )
        .botAvatarInteractiveGestures(
            controller = controller,
            enabled = interactionEnabled,
            burstsAllowed = burstsAllowed,
        )

    Box(modifier = containerModifier) {
        if (library != null && figure != null && (!figure.felt || felt != null)) {
            val painter = remember(library, palette, preset, text, felt) {
                BotFigurePainter(library, palette, text, felt)
            }
            // Read all per-frame motion state inside graphicsLayer / Canvas draw lambdas so
            // animating avatars never recompose per frame.
            // A move carries the figure and what floats beside it: the outer layer turns it about its
            // middle and lifts it, the inner one squashes it from its feet. The state's loop then
            // moves the figure alone, matching desktop `monster.css`.
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        val moveTx = if (controller.isMotionActive) controller.moveTransform else FigureTransform.Identity
                        transformOrigin = TransformOrigin(0.5f, 0.52f)
                        translationY = moveTx.translationYFraction * this.size.height
                        rotationZ = moveTx.rotationDeg
                    }
                    .graphicsLayer {
                        val moveTx = if (controller.isMotionActive) controller.moveTransform else FigureTransform.Identity
                        transformOrigin = TransformOrigin(0.5f, 0.92f)
                        scaleX = moveTx.scaleX
                        scaleY = moveTx.scaleY
                    },
            ) {
                Canvas(
                    modifier = Modifier
                        .fillMaxSize()
                        .graphicsLayer {
                            val loopTx = if (controller.isMotionActive) controller.loopTransform else FigureTransform.Identity
                            transformOrigin = TransformOrigin(0.5f, 0.92f)
                            translationY = loopTx.translationYFraction * this.size.height
                            scaleX = loopTx.scaleX
                            scaleY = loopTx.scaleY
                            alpha = figure.fade ?: 1f
                        },
                ) {
                    val live = controller.isMotionActive
                    painter.drawBodyWithExpressions(
                        scope = this,
                        library = library,
                        set = set,
                        preset = preset,
                        state = state,
                        outfit = outfit,
                        compact = compact,
                        figure = figure,
                        mood = if (live) controller.moveSnapshot.mood else null,
                        blinkScaleY = if (live) controller.blinkScaleY else 1f,
                        gazeX = if (live) controller.gazeX.value else 0f,
                        gazeY = if (live) controller.gazeY.value else 0f,
                        gazeLook = if (live) controller.gazeLook.value else 0f,
                    )
                }
                if (figure.beside.isNotEmpty()) {
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        // A face for a moment takes the place of what says the state.
                        val mood = if (controller.isMotionActive) controller.moveSnapshot.mood else null
                        if (mood == null) painter.draw(this, figure, figure.beside)
                    }
                }
            }
            if (externalController == null && burstsAllowed) {
                BotParticleBurstOverlay(controller = controller)
            }
        }
    }
}

/** The figures, read once in the background; null until then, or when the file is not one this reads. */
@Composable
private fun rememberBotFigureLibrary(): BotFigureLibrary? {
    val context = LocalContext.current.applicationContext
    val library by produceState(initialValue = BotFigures.cached, context) {
        if (value == null) value = withContext(Dispatchers.Default) { BotFigures.load(context) }
    }
    return library
}

@Composable
private fun rememberFelt(preset: BotAvatarPreset): Felt? {
    val context = LocalContext.current.applicationContext
    val animal = preset.animalName
    val felt by produceState(initialValue = BotFigures.cachedFelt(animal), context, animal) {
        if (value == null) value = withContext(Dispatchers.IO) { BotFigures.felt(context, animal) }
    }
    return felt
}

/** The plush set's felt: a mask the body color shows through, and the light and shade over it. */
internal class Felt(val dye: ImageBitmap, val shade: ImageBitmap)

/**
 * The Bot avatar figures as the desktop app draws them at rest, which `tools/yuyu/bot-figures.mjs`
 * compiles from its components into fills, strokes and felt on the desktop's grid. A color names
 * the part of the palette it takes, so one figure serves every palette.
 */
internal object BotFigures {
    @Volatile
    var cached: BotFigureLibrary? = null
        private set
    private val felts = ConcurrentHashMap<String, Felt>()

    /** Releases decoded Plush felt bitmaps under memory pressure; disk assets reload on demand. */
    fun trimMemory() {
        felts.clear()
    }

    fun load(context: Context): BotFigureLibrary? {
        cached?.let { return it }
        return synchronized(this) {
            cached ?: runCatching {
                context.assets.open("bot-figures.json").bufferedReader().use { BotFigureLibrary.parse(it.readText()) }
            }.getOrNull()?.also { cached = it }
        }
    }

    fun cachedFelt(animal: String): Felt? = felts[animal]

    fun felt(context: Context, animal: String): Felt? = felts[animal] ?: runCatching {
        fun image(kind: String) = context.assets.open("bot-felt/$animal-$kind.png").use {
            BitmapFactory.decodeStream(it).asImageBitmap()
        }
        Felt(image("dye"), image("shade"))
    }.getOrNull()?.also { felts[animal] = it }
}

/** A color: fixed, or a part of the palette scaled by [weight] with [rest] added. */
internal sealed interface FigureTone {
    class Fixed(val color: Color) : FigureTone
    class Role(val role: String, val weight: Float, val rest: Int) : FigureTone
}

internal class FigureStop(val offset: Float, val tone: FigureTone, val opacity: Float)

/** A gradient over a shape's box, its ends as fractions of the box. */
internal class FigureShade(val start: Offset, val end: Offset, val stops: List<FigureStop>)

/** A clip; its path carries the fill rule. */
internal class FigureClip(val path: Path)

/** One drawing step: a fill, a stroke or the felt, each inside its clips. */
internal class FigureOp(
    val path: Path?,
    val fill: FigureTone?,
    val shade: FigureShade?,
    val stroke: FigureTone?,
    val style: Stroke?,
    val alpha: Float,
    val clips: List<FigureClip>,
    val felt: String?,
    /** The color the felt's dye takes. */
    val feltTint: FigureTone?,
    val rect: FloatArray?,
    val matrix: Matrix?,
)

internal class Figure(
    val x: Float,
    val y: Float,
    val side: Float,
    /** The opacity of the figure itself when paused, without what floats beside it. */
    val fade: Float?,
    val body: List<List<FigureOp>>,
    val beside: List<List<FigureOp>>,
) {
    val felt: Boolean = body.any { layer -> layer.any { it.felt != null } }
}

internal class BotFigureLibrary(
    private val palettes: Map<String, Map<String, Int>>,
    private val figures: Map<String, Figure>,
) {
    fun roleColor(palette: BotAvatarPalette, role: String): Int = palettes[palette.rawValue]?.get(role) ?: 0

    /** The figure for a preset, falling back to the geometric monster when a set lacks one. */
    fun figure(
        set: BotAvatarSet,
        preset: BotAvatarPreset,
        state: FigureState,
        outfit: BotAvatarOutfit,
        compact: Boolean,
    ): Figure? {
        val size = if (compact) "s" else "l"
        // Up to 30 dp the desktop draws only the face, without outfits.
        val worn = if (set == BotAvatarSet.GEO && !compact) outfit else BotAvatarOutfit.NONE
        val animal = preset.animalName
        return figures["${set.rawValue}/$animal/${state.id}/${worn.rawValue}/$size"]
            ?: figures["geo/$animal/${state.id}/none/$size"]
            ?: figures["geo/fox/idle/none/$size"]
    }

    companion object {
        fun parse(text: String): BotFigureLibrary? {
            val root = Json.parseToJsonElement(text) as? JsonObject ?: return null
            if ((root["version"] as? JsonPrimitive)?.intOrNull != 1) return null
            val paths = root.array("paths").map { path((it as JsonPrimitive).content) }
            val evenOdd = HashMap<Int, Path>()
            fun pathOf(index: Int, evenOddRule: Boolean): Path = if (!evenOddRule) {
                paths[index]
            } else {
                evenOdd.getOrPut(index) {
                    Path().apply {
                        addPath(paths[index])
                        fillType = PathFillType.EvenOdd
                    }
                }
            }
            val layers = root.array("layers").map { layer ->
                (layer as JsonArray).map { op(it as JsonObject, ::pathOf) }
            }
            val palettes = (root["palettes"] as JsonObject).mapValues { (_, roles) ->
                (roles as JsonObject).mapValues { (_, value) -> hex((value as JsonPrimitive).content) }
            }
            val figures = (root["figures"] as JsonObject).mapValues { (_, value) ->
                val entry = value as JsonObject
                val view = entry.array("v").map { it.float() }
                fun layersOf(key: String) = entry.array(key).map { layers[(it as JsonPrimitive).intOrNull ?: 0] }
                Figure(
                    x = view[0],
                    y = view[1],
                    side = view[2],
                    fade = (entry["fade"] as? JsonPrimitive)?.doubleOrNull?.toFloat(),
                    body = layersOf("fig"),
                    beside = layersOf("over"),
                )
            }
            return BotFigureLibrary(palettes, figures)
        }

        private fun JsonObject.array(key: String): JsonArray = this[key] as? JsonArray ?: JsonArray(emptyList())

        private fun JsonElement.float(): Float = (this as JsonPrimitive).doubleOrNull?.toFloat() ?: 0f

        private fun hex(text: String): Int = text.removePrefix("#").toIntOrNull(16) ?: 0

        private fun tone(element: JsonElement?): FigureTone? = when (element) {
            is JsonPrimitive -> FigureTone.Fixed(Color(0xFF000000 or hex(element.content).toLong()))
            is JsonArray -> FigureTone.Role(
                role = (element[0] as JsonPrimitive).content,
                weight = element[1].float(),
                rest = hex((element[2] as JsonPrimitive).content),
            )
            else -> null
        }

        private fun op(o: JsonObject, pathOf: (Int, Boolean) -> Path): FigureOp {
            val stroke = tone(o["s"])
            val dash = (o["dash"] as? JsonArray)?.map { it.float() }?.toFloatArray()
            val shade = (o["g"] as? JsonObject)?.let { g ->
                val box = g.array("box").map { it.float() }
                val to = g.array("to").map { it.float() }
                FigureShade(
                    start = Offset(box[0] + to[0] * box[2], box[1] + to[1] * box[3]),
                    end = Offset(box[0] + to[2] * box[2], box[1] + to[3] * box[3]),
                    stops = g.array("stops").map { stop ->
                        val parts = stop as JsonArray
                        FigureStop(parts[0].float(), tone(parts[1])!!, parts[2].float())
                    },
                )
            }
            val m = (o["m"] as? JsonArray)?.map { it.float() }
            return FigureOp(
                path = (o["d"] as? JsonPrimitive)?.intOrNull?.let { pathOf(it, o["eo"] != null) },
                fill = tone(o["f"]).takeIf { o["img"] == null },
                shade = shade,
                stroke = stroke,
                style = stroke?.let {
                    Stroke(
                        width = (o["w"] as? JsonPrimitive)?.doubleOrNull?.toFloat() ?: 1f,
                        cap = if ((o["cap"] as? JsonPrimitive)?.content == "round") StrokeCap.Round else StrokeCap.Butt,
                        join = if ((o["join"] as? JsonPrimitive)?.content == "round") StrokeJoin.Round else StrokeJoin.Miter,
                        pathEffect = dash?.let { PathEffect.dashPathEffect(it, 0f) },
                    )
                },
                alpha = (o["a"] as? JsonPrimitive)?.doubleOrNull?.toFloat() ?: 1f,
                clips = o.array("c").map { clip ->
                    val parts = clip as JsonArray
                    FigureClip(pathOf((parts[0] as JsonPrimitive).intOrNull ?: 0, parts.size > 1))
                },
                felt = (o["img"] as? JsonPrimitive)?.content,
                feltTint = tone(o["f"]).takeIf { o["img"] != null },
                rect = o.array("r").map { it.float() }.toFloatArray().takeIf { it.size == 4 },
                matrix = m?.takeIf { it.size == 6 }?.let {
                    // The grid's affine matrix, a b c d e f, in Compose's 4x4 layout.
                    Matrix().apply {
                        values[Matrix.ScaleX] = it[0]
                        values[Matrix.SkewY] = it[1]
                        values[Matrix.SkewX] = it[2]
                        values[Matrix.ScaleY] = it[3]
                        values[Matrix.TranslateX] = it[4]
                        values[Matrix.TranslateY] = it[5]
                    }
                },
            )
        }

        /** Reads the absolute M, L, C and Z the exporter writes. */
        private fun path(text: String): Path {
            val path = Path()
            val numbers = FloatArray(6)
            var count = 0
            var command = ' '
            var value = 0.0
            var divisor = 1.0
            var fraction = false
            var negative = false
            var inNumber = false
            fun start(sign: Boolean) {
                inNumber = true
                value = 0.0
                divisor = 1.0
                fraction = false
                negative = sign
            }
            fun end() {
                if (inNumber && count < numbers.size) numbers[count++] = (if (negative) -value else value).toFloat()
                inNumber = false
            }
            fun flush() {
                when {
                    command == 'M' && count >= 2 -> path.moveTo(numbers[0], numbers[1])
                    command == 'L' && count >= 2 -> path.lineTo(numbers[0], numbers[1])
                    command == 'C' && count >= 6 ->
                        path.cubicTo(numbers[0], numbers[1], numbers[2], numbers[3], numbers[4], numbers[5])
                    command == 'Z' -> path.close()
                }
                count = 0
            }
            for (ch in text) {
                when (ch) {
                    in '0'..'9' -> {
                        if (!inNumber) start(false)
                        val digit = (ch - '0').toDouble()
                        if (fraction) {
                            divisor *= 10
                            value += digit / divisor
                        } else {
                            value = value * 10 + digit
                        }
                    }
                    '.' -> {
                        if (!inNumber) start(false)
                        fraction = true
                    }
                    '-' -> {
                        end()
                        start(true)
                    }
                    else -> {
                        end()
                        if (ch != ' ') {
                            flush()
                            command = ch
                        }
                    }
                }
            }
            end()
            flush()
            return path
        }
    }
}

/** Draws a figure's layers in a palette; the theme's tertiary text takes the part named `text`. */
internal class BotFigurePainter(
    private val library: BotFigureLibrary,
    private val palette: BotAvatarPalette,
    private val text: Color,
    private val felt: Felt?,
) {
    fun draw(scope: DrawScope, figure: Figure, layers: List<List<FigureOp>>) = with(scope) {
        val k = size.width / figure.side
        withTransform({
            scale(k, k, pivot = Offset.Zero)
            translate(-figure.x, -figure.y)
        }) {
            for (layer in layers) for (op in layer) drawClipped(op, 0)
        }
    }

    internal fun drawClippedOp(scope: DrawScope, op: FigureOp, index: Int) = with(scope) {
        drawClipped(op, index)
    }

    internal fun drawUnclippedOp(scope: DrawScope, op: FigureOp) = with(scope) {
        drawOpDirect(op)
    }

    private fun DrawScope.drawClipped(op: FigureOp, index: Int) {
        if (index < op.clips.size) {
            clipPath(op.clips[index].path, ClipOp.Intersect) { drawClipped(op, index + 1) }
            return
        }
        drawOpDirect(op)
    }

    private fun DrawScope.drawOpDirect(op: FigureOp) {
        val kind = op.felt
        if (kind != null) {
            drawFelt(kind, op)
            return
        }
        val path = op.path ?: return
        val stroke = op.stroke
        val style = op.style
        val shade = op.shade
        val fill = op.fill
        when {
            stroke != null && style != null -> drawPath(path, color(stroke), alpha = op.alpha, style = style)
            shade != null -> drawPath(
                path,
                Brush.linearGradient(
                    *shade.stops.map { it.offset to color(it.tone).copy(alpha = it.opacity) }.toTypedArray(),
                    start = shade.start,
                    end = shade.end,
                ),
                alpha = op.alpha,
                style = Fill,
            )
            fill != null -> drawPath(path, color(fill), alpha = op.alpha, style = Fill)
        }
    }

    /** The dye shows the body color through its mask; the shade lies over it as it is. */
    private fun DrawScope.drawFelt(kind: String, op: FigureOp) {
        val felt = felt ?: return
        val rect = op.rect ?: return
        val image = if (kind == "dye") felt.dye else felt.shade
        val tint = op.feltTint?.let { ColorFilter.tint(color(it), BlendMode.SrcIn) }
        withTransform({ op.matrix?.let { transform(it) } }) {
            drawImage(
                image = image,
                dstOffset = IntOffset(rect[0].toInt(), rect[1].toInt()),
                dstSize = IntSize(rect[2].toInt(), rect[3].toInt()),
                alpha = op.alpha,
                colorFilter = if (kind == "dye") tint else null,
            )
        }
    }

    private fun color(tone: FigureTone): Color = when (tone) {
        is FigureTone.Fixed -> tone.color
        is FigureTone.Role -> {
            if (tone.role == "text" && tone.weight == 1f && tone.rest == 0) {
                text
            } else {
                val part = if (tone.role == "text") {
                    Triple(text.red * 255, text.green * 255, text.blue * 255)
                } else {
                    val rgb = library.roleColor(palette, tone.role)
                    Triple((rgb shr 16 and 0xFF).toFloat(), (rgb shr 8 and 0xFF).toFloat(), (rgb and 0xFF).toFloat())
                }
                fun mix(value: Float, shift: Int) =
                    ((value * tone.weight + (tone.rest shr shift and 0xFF)) / 255f).coerceIn(0f, 1f)
                Color(mix(part.first, 16), mix(part.second, 8), mix(part.third, 0))
            }
        }
    }
}
