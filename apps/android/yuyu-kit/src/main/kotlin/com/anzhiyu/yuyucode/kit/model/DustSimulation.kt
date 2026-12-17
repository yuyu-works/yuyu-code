package com.anzhiyu.yuyucode.kit.model

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.random.Random

/** Straight (non-premultiplied) RGBA color channels (0..255). */
data class DustRGBA(
    val r: Int,
    val g: Int,
    val b: Int,
    val a: Int = 255,
)

/**
 * Pixel snapshot of one dissolving row piece (such as a parent session row or expanded children).
 * Stores little-endian premultiplied BGRA32 bytes (`[B, G, R, A]` per pixel).
 */
class DustPieceSource(
    val originX: Double,
    val originY: Double,
    val widthDp: Double,
    val heightDp: Double,
    val pixelWidth: Int,
    val pixelHeight: Int,
    val bytesPerRow: Int,
    val bgraBytes: ByteArray,
    val background: DustRGBA,
) {
    companion object {
        /**
         * Builds a [DustPieceSource] from Android / Compose unpremultiplied `0xAARRGGBB` ARGB
         * pixels (such as `ImageBitmap.readPixels` or `Bitmap.getPixels`).
         */
        fun fromArgbPixels(
            originX: Double,
            originY: Double,
            widthDp: Double,
            heightDp: Double,
            pixelWidth: Int,
            pixelHeight: Int,
            argbPixels: IntArray,
            background: DustRGBA,
        ): DustPieceSource {
            val rowStride = pixelWidth * 4
            val bytes = ByteArray(pixelHeight * rowStride)
            val total = min(pixelWidth * pixelHeight, argbPixels.size)
            for (i in 0 until total) {
                val argb = argbPixels[i]
                val a = (argb ushr 24) and 0xFF
                val r = (argb ushr 16) and 0xFF
                val g = (argb ushr 8) and 0xFF
                val b = argb and 0xFF
                val pr = (r * a + 127) / 255
                val pg = (g * a + 127) / 255
                val pb = (b * a + 127) / 255
                val offset = i * 4
                bytes[offset] = pb.toByte()
                bytes[offset + 1] = pg.toByte()
                bytes[offset + 2] = pr.toByte()
                bytes[offset + 3] = a.toByte()
            }
            return DustPieceSource(
                originX = originX,
                originY = originY,
                widthDp = widthDp,
                heightDp = heightDp,
                pixelWidth = pixelWidth,
                pixelHeight = pixelHeight,
                bytesPerRow = rowStride,
                bgraBytes = bytes,
                background = background,
            )
        }
    }
}

/** Deterministic SplitMix64 PRNG for reproducible particle initialization and tests. */
class DustRNG(seed: Long) {
    private var state: Long = if (seed == 0L) -0x61c8864680b583ebL else seed

    fun nextLong(): Long {
        state += -0x61c8864680b583ebL // 0x9E3779B97F4A7C15
        var z = state
        z = (z xor (z ushr 30)) * -0x40a7b892e31b1a47L // 0xBF58476D1CE4E5B9
        z = (z xor (z ushr 27)) * -0x6b2fb644ecceee15L // 0x94D049BB133111EB
        return z xor (z ushr 31)
    }

    /** Returns a uniformly distributed double in `[0, 1)`. */
    fun nextUnit(): Double = (nextLong() ushr 11).toDouble() * (1.0 / (1L shl 53).toDouble())
}

/**
 * Particle dust-dissolve physics and software rasterizer matching desktop `lib/dust.ts` and iOS
 * `DustSimulation.swift`. Samples non-background row pixels via Color-to-Alpha, detaches them
 * along a left-to-right (slightly top-to-bottom) sweep wave, and drifts them up-right while fading.
 */
class DustSimulation private constructor(
    val step: Int,
    val renderScale: Double,
    val pieceCount: Int,
    val pieceSweepMs: Double,
    val totalDurationMs: Double,
    val count: Int,
    private val aliveFlags: BooleanArray,
    private val piece: ByteArray,
    private val startX: FloatArray,
    private val startY: FloatArray,
    private val vx: FloatArray,
    private val vy: FloatArray,
    private val lift: FloatArray,
    private val phase: FloatArray,
    private val delay: FloatArray,
    private val life: FloatArray,
    private val red: ByteArray,
    private val green: ByteArray,
    private val blue: ByteArray,
    private val baseAlpha: ByteArray,
    private val big: ByteArray,
    private val stillPixelBgra: IntArray,
    private val stillPixelRgba: IntArray,
) {
    val alive: List<Boolean> get() = aliveFlags.toList()

    val isEmpty: Boolean get() = count == 0 || aliveFlags.none { it }

    /** Delay (ms) when the sweep finishes clearing [pieceIndex] so the row height can collapse. */
    fun sweepPassedMs(pieceIndex: Int): Double =
        max(0, pieceIndex).toDouble() * STAGGER_MS + pieceSweepMs

    /** Stops rendering particles belonging to [pieceIndex] (used when rollback restores a row). */
    fun stop(pieceIndex: Int) {
        if (pieceIndex in aliveFlags.indices) {
            aliveFlags[pieceIndex] = false
        }
    }

    /** Stops rendering all pieces. */
    fun stopAll() {
        aliveFlags.fill(false)
    }

    /**
     * Renders particle state at [elapsedMs] into premultiplied `0xAARRGGBB` words (matching iOS
     * little-endian BGRA32 layout). Returns true while any particles remain alive.
     */
    fun render(
        elapsedMs: Double,
        pixels: IntArray,
        width: Int,
        height: Int,
    ): Boolean = renderInternal(elapsedMs, pixels, width, height, rgbaOutput = false)

    /**
     * Renders particle state at [elapsedMs] into Android premultiplied `0xAABBGGRR` words suitable
     * for zero-copy `Bitmap.copyPixelsFromBuffer(IntBuffer.wrap(pixels))` with `ARGB_8888`.
     * Returns true while any particles remain alive.
     */
    fun renderAndroidRgba(
        elapsedMs: Double,
        pixels: IntArray,
        width: Int,
        height: Int,
    ): Boolean = renderInternal(elapsedMs, pixels, width, height, rgbaOutput = true)

    private fun renderInternal(
        elapsedMs: Double,
        pixels: IntArray,
        width: Int,
        height: Int,
        rgbaOutput: Boolean,
    ): Boolean {
        if (width <= 0 || height <= 0) return false
        val pixelCount = width * height
        if (pixels.size < pixelCount) return false
        pixels.fill(0, 0, pixelCount)
        if (isEmpty) return false

        val t = elapsedMs.toFloat()
        val scale = renderScale.toFloat()
        val baseSize = step
        val bigSize = if (renderScale >= 2.0) step + 1 else step
        val mid = baseSize / 2
        val stillArr = if (rgbaOutput) stillPixelRgba else stillPixelBgra
        var anyActive = false

        for (i in 0 until count) {
            val pieceIndex = piece[i].toInt() and 0xFF
            if (!aliveFlags[pieceIndex]) continue

            val lived = t - delay[i]
            if (lived <= 0f) {
                anyActive = true
                val px = (startX[i] * scale).roundToInt()
                val py = (startY[i] * scale).roundToInt()
                put(px, py, baseSize, mid, stillArr[i], pixels, width, height)
                continue
            }

            val duration = life[i]
            val k = lived / duration
            if (k >= 1f) continue

            anyActive = true
            val s = lived * 0.001f
            val driftX = startX[i] + vx[i] * s + sin((phase[i] + s * 9.0f).toDouble()).toFloat() * 3.0f * k
            val driftY = startY[i] + vy[i] * s + lift[i] * s * s
            val px = (driftX * scale).roundToInt()
            val py = (driftY * scale).roundToInt()

            val fade = (1.0 - k.toDouble()).pow(1.8).toFloat()
            val alpha = ((baseAlpha[i].toInt() and 0xFF) * fade).roundToInt()
            if (alpha <= 0) continue

            val r = red[i].toInt() and 0xFF
            val g = green[i].toInt() and 0xFF
            val b = blue[i].toInt() and 0xFF
            val color = if (rgbaOutput) {
                premultiplyRgba(r, g, b, alpha)
            } else {
                premultiplyBGRA(r, g, b, alpha)
            }
            val size = if (big[i].toInt() != 0) bigSize else baseSize
            put(px, py, size, mid, color, pixels, width, height)
        }

        return anyActive
    }

    private data class Sample(
        val piece: Byte,
        val fx: Double,
        val fy: Double,
        val x: Double,
        val y: Double,
        val color: DustRGBA,
    )

    companion object {
        const val STAGGER_MS: Double = 40.0
        const val SWEEP_MS: Double = 320.0
        const val JITTER_MS: Double = 110.0
        const val LIFE_MS: Double = 620.0
        const val ROOM_ABOVE: Double = 64.0
        const val ROOM_BELOW: Double = 14.0
        const val ROOM_LEFT: Double = 4.0
        const val ROOM_RIGHT: Double = 80.0
        const val MAX_PARTICLES: Int = 24_000

        /**
         * Builds a [DustSimulation] from captured row pieces; returns null when all pixels match
         * their reference background color.
         */
        fun create(
            pieces: List<DustPieceSource>,
            renderScale: Double,
            baseStep: Int = 1,
            seed: Long = Random.nextLong().let { if (it == 0L) 1L else it },
        ): DustSimulation? {
            if (pieces.isEmpty() || renderScale <= 0.0) return null
            val totalPixels = pieces.sumOf { max(0, it.pixelWidth) * max(0, it.pixelHeight) }
            if (totalPixels <= 0) return null

            var chosenStep = max(1, baseStep)
            if (totalPixels > 280_000 && chosenStep < 2) {
                chosenStep = 2
            }

            var samples = extractSamples(pieces, chosenStep)
            while (samples.size > MAX_PARTICLES && chosenStep < 4) {
                chosenStep++
                samples = extractSamples(pieces, chosenStep)
            }
            if (samples.isEmpty()) return null

            val total = samples.size
            val rng = DustRNG(seed)

            val pieceArr = ByteArray(total)
            val startXArr = FloatArray(total)
            val startYArr = FloatArray(total)
            val vxArr = FloatArray(total)
            val vyArr = FloatArray(total)
            val liftArr = FloatArray(total)
            val phaseArr = FloatArray(total)
            val delayArr = FloatArray(total)
            val lifeArr = FloatArray(total)
            val rArr = ByteArray(total)
            val gArr = ByteArray(total)
            val bArr = ByteArray(total)
            val aArr = ByteArray(total)
            val bigArr = ByteArray(total)
            val stillBgra = IntArray(total)
            val stillRgba = IntArray(total)

            var maxPieceSweep = 0.0
            for (i in 0 until total) {
                val sample = samples[i]
                pieceArr[i] = sample.piece
                startXArr[i] = sample.x.toFloat()
                startYArr[i] = sample.y.toFloat()
                vxArr[i] = (22.0 + rng.nextUnit() * 78.0).toFloat()
                vyArr[i] = -(8.0 + rng.nextUnit() * 40.0).toFloat()
                liftArr[i] = -(20.0 + rng.nextUnit() * 70.0).toFloat()
                phaseArr[i] = (rng.nextUnit() * Math.PI * 2.0).toFloat()

                val pieceSweep =
                    (sample.fx * 0.88 + (1.0 - sample.fy) * 0.12) * SWEEP_MS + rng.nextUnit() * JITTER_MS
                if (pieceSweep > maxPieceSweep) maxPieceSweep = pieceSweep
                delayArr[i] = ((sample.piece.toInt() and 0xFF).toDouble() * STAGGER_MS + pieceSweep).toFloat()
                lifeArr[i] = (LIFE_MS * (0.7 + rng.nextUnit() * 0.5)).toFloat()

                rArr[i] = sample.color.r.toByte()
                gArr[i] = sample.color.g.toByte()
                bArr[i] = sample.color.b.toByte()
                aArr[i] = sample.color.a.toByte()
                bigArr[i] = if (rng.nextUnit() < 0.35) 1 else 0
                stillBgra[i] = premultiplyBGRA(sample.color.r, sample.color.g, sample.color.b, sample.color.a)
                stillRgba[i] = premultiplyRgba(sample.color.r, sample.color.g, sample.color.b, sample.color.a)
            }

            return DustSimulation(
                step = chosenStep,
                renderScale = renderScale,
                pieceCount = pieces.size,
                pieceSweepMs = maxPieceSweep,
                totalDurationMs = max(0, pieces.size - 1).toDouble() * STAGGER_MS + maxPieceSweep + LIFE_MS * 1.2,
                count = total,
                aliveFlags = BooleanArray(pieces.size) { true },
                piece = pieceArr,
                startX = startXArr,
                startY = startYArr,
                vx = vxArr,
                vy = vyArr,
                lift = liftArr,
                phase = phaseArr,
                delay = delayArr,
                life = lifeArr,
                red = rArr,
                green = gArr,
                blue = bArr,
                baseAlpha = aArr,
                big = bigArr,
                stillPixelBgra = stillBgra,
                stillPixelRgba = stillRgba,
            )
        }

        /**
         * Color-to-Alpha unblend on a premultiplied BGRA pixel against [background].
         * Returns null when the pixel visually matches the background; otherwise returns straight
         * foreground RGBA that composites identically back onto [background].
         */
        fun unblendPremultipliedBGRA(
            pb: Int,
            pg: Int,
            pr: Int,
            pa: Int,
            background: DustRGBA,
        ): DustRGBA? {
            if (pa < 4) return null

            val srcA = pa / 255.0
            val ba = background.a / 255.0
            val underR = (background.r / 255.0) * ba
            val underG = (background.g / 255.0) * ba
            val underB = (background.b / 255.0) * ba

            val invSrcA = 1.0 - srcA
            val outA = srcA + ba * invSrcA
            val outR = pr / 255.0 + invSrcA * underR
            val outG = pg / 255.0 + invSrcA * underG
            val outB = pb / 255.0 + invSrcA * underB

            var alpha = if (ba < 1.0) (outA - ba) / (1.0 - ba) else 0.0
            if (underR > 0.0) alpha = max(alpha, 1.0 - outR / underR)
            if (underR < 1.0) alpha = max(alpha, (outR - underR) / (1.0 - underR))
            if (underG > 0.0) alpha = max(alpha, 1.0 - outG / underG)
            if (underG < 1.0) alpha = max(alpha, (outG - underG) / (1.0 - underG))
            if (underB > 0.0) alpha = max(alpha, 1.0 - outB / underB)
            if (underB < 1.0) alpha = max(alpha, (outB - underB) / (1.0 - underB))

            alpha = min(1.0, alpha)
            if (alpha < 0.02) return null

            val invAlpha = 1.0 - alpha
            return DustRGBA(
                r = clampByte((outR - invAlpha * underR) / alpha),
                g = clampByte((outG - invAlpha * underG) / alpha),
                b = clampByte((outB - invAlpha * underB) / alpha),
                a = clampByte(alpha),
            )
        }

        /** Packs straight RGB + alpha into premultiplied `0xAARRGGBB` (little-endian BGRA32). */
        fun premultiplyBGRA(r: Int, g: Int, b: Int, a: Int): Int {
            val aa = a.coerceIn(0, 255)
            val pr = (r * aa + 127) / 255
            val pg = (g * aa + 127) / 255
            val pb = (b * aa + 127) / 255
            return (aa shl 24) or (pr shl 16) or (pg shl 8) or pb
        }

        /** Packs straight RGB + alpha into Android native premultiplied `0xAABBGGRR` (RGBA byte order). */
        fun premultiplyRgba(r: Int, g: Int, b: Int, a: Int): Int {
            val aa = a.coerceIn(0, 255)
            val pr = (r * aa + 127) / 255
            val pg = (g * aa + 127) / 255
            val pb = (b * aa + 127) / 255
            return (aa shl 24) or (pb shl 16) or (pg shl 8) or pr
        }

        private fun extractSamples(pieces: List<DustPieceSource>, step: Int): List<Sample> {
            val mid = step / 2
            val out = ArrayList<Sample>(2048)

            for ((pieceIndex, source) in pieces.withIndex()) {
                if (pieceIndex >= 255 ||
                    source.pixelWidth <= 0 ||
                    source.pixelHeight <= 0 ||
                    source.widthDp <= 0.0 ||
                    source.heightDp <= 0.0
                ) {
                    continue
                }

                val scaleX = source.pixelWidth.toDouble() / source.widthDp
                val scaleY = source.pixelHeight.toDouble() / source.heightDp
                val spanX = max(1, source.pixelWidth).toDouble()
                val spanY = max(1, source.pixelHeight).toDouble()
                val bytes = source.bgraBytes
                val rowStride = source.bytesPerRow
                if (bytes.size < source.pixelHeight * rowStride) continue

                var y = 0
                while (y + mid < source.pixelHeight) {
                    val rowOffset = (y + mid) * rowStride
                    val fy = y.toDouble() / spanY
                    val dpY = source.originY + ((y + mid).toDouble() + 0.5) / scaleY

                    var x = 0
                    while (x + mid < source.pixelWidth) {
                        val offset = rowOffset + (x + mid) * 4
                        if (offset + 3 < bytes.size) {
                            val color = unblendPremultipliedBGRA(
                                pb = bytes[offset].toInt() and 0xFF,
                                pg = bytes[offset + 1].toInt() and 0xFF,
                                pr = bytes[offset + 2].toInt() and 0xFF,
                                pa = bytes[offset + 3].toInt() and 0xFF,
                                background = source.background,
                            )
                            if (color != null) {
                                out.add(
                                    Sample(
                                        piece = pieceIndex.toByte(),
                                        fx = x.toDouble() / spanX,
                                        fy = fy,
                                        x = source.originX + ((x + mid).toDouble() + 0.5) / scaleX,
                                        y = dpY,
                                        color = color,
                                    ),
                                )
                            }
                        }
                        x += step
                    }
                    y += step
                }
            }
            return out
        }

        private fun clampByte(unit: Double): Int =
            (min(1.0, max(0.0, unit)) * 255.0).roundToInt().coerceIn(0, 255)

        /** Integer Porter-Duff source-over for premultiplied 32-bit pixels (channel-order symmetric). */
        private fun blendOver(src: Int, dst: Int): Int {
            if (dst == 0) return src
            val sa = src ushr 24
            if (sa >= 255) return src
            val inv = 255 - sa
            val da = dst ushr 24
            val d2 = (dst ushr 16) and 0xFF
            val d1 = (dst ushr 8) and 0xFF
            val d0 = dst and 0xFF
            val outA = min(255, sa + (da * inv + 127) / 255)
            val out2 = min(255, ((src ushr 16) and 0xFF) + (d2 * inv + 127) / 255)
            val out1 = min(255, ((src ushr 8) and 0xFF) + (d1 * inv + 127) / 255)
            val out0 = min(255, (src and 0xFF) + (d0 * inv + 127) / 255)
            return (outA shl 24) or (out2 shl 16) or (out1 shl 8) or out0
        }

        private fun put(
            x: Int,
            y: Int,
            size: Int,
            mid: Int,
            color: Int,
            pixels: IntArray,
            width: Int,
            height: Int,
        ) {
            val startY = y - mid
            val endY = startY + size
            val startX = x - mid
            val endX = startX + size
            for (py in startY until endY) {
                if (py < 0 || py >= height) continue
                val row = py * width
                for (px in startX until endX) {
                    if (px < 0 || px >= width) continue
                    val idx = row + px
                    pixels[idx] = blendOver(color, pixels[idx])
                }
            }
        }
    }
}
