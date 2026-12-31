package com.anzhiyu.yuyucode.android.ui.bots

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.util.Base64
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Target square edge length in pixels for uploaded Bot avatars, matching desktop. */
internal const val BOT_AVATAR_TARGET_PX = 160

/** Maximum raw bytes accepted by `bots.uploadAvatar` (`BOT_AVATAR_MAX_BYTES`). */
internal const val BOT_AVATAR_MAX_BYTES = 64 * 1024

/** Maximum Base64 string length accepted by `bots.uploadAvatar`. */
internal const val BOT_AVATAR_MAX_BASE64_CHARS = 120_000

private val BOT_AVATAR_PNG_SIZES = intArrayOf(BOT_AVATAR_TARGET_PX, 128, 96, 64)
private val BOT_AVATAR_WEBP_QUALITIES = intArrayOf(85, 65)
private val BOT_AVATAR_JPEG_QUALITIES = intArrayOf(75, 50)
private val BOT_AVATAR_JPEG_FALLBACK_SIZES = intArrayOf(128, 96, 64)

internal class EncodedBotAvatar(
    val mimeType: String,
    val bytes: ByteArray,
    val dataBase64: String,
)

internal interface BotAvatarEncodeSurface {
    fun hasTransparency(): Boolean
    fun encode(size: Int, mimeType: String, quality: Int?): ByteArray?
}

/** Sniffs the real image format of Bot avatar bytes from leading magic bytes. */
internal fun sniffBotAvatarMime(bytes: ByteArray): String? {
    if (bytes.size >= 8 &&
        bytes[0] == 0x89.toByte() &&
        bytes[1] == 0x50.toByte() &&
        bytes[2] == 0x4E.toByte() &&
        bytes[3] == 0x47.toByte() &&
        bytes[4] == 0x0D.toByte() &&
        bytes[5] == 0x0A.toByte() &&
        bytes[6] == 0x1A.toByte() &&
        bytes[7] == 0x0A.toByte()
    ) {
        return "image/png"
    }
    if (bytes.size >= 12 &&
        bytes[0] == 0x52.toByte() &&
        bytes[1] == 0x49.toByte() &&
        bytes[2] == 0x46.toByte() &&
        bytes[3] == 0x46.toByte() &&
        bytes[8] == 0x57.toByte() &&
        bytes[9] == 0x45.toByte() &&
        bytes[10] == 0x42.toByte() &&
        bytes[11] == 0x50.toByte()
    ) {
        return "image/webp"
    }
    if (bytes.size >= 3 &&
        bytes[0] == 0xFF.toByte() &&
        bytes[1] == 0xD8.toByte() &&
        bytes[2] == 0xFF.toByte()
    ) {
        return "image/jpeg"
    }
    return null
}

/** Decodes a picked photo scaled to [maxDim] and rotated upright using its EXIF orientation. */
internal fun decodeOrientedAvatarBitmap(
    resolver: ContentResolver,
    uri: Uri,
    maxDim: Int = 1024,
): Bitmap? {
    var raw: Bitmap? = null
    return try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val orientation = runCatching {
            resolver.openInputStream(uri)?.use {
                ExifInterface(it).getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_NORMAL,
                )
            }
        }.getOrNull() ?: ExifInterface.ORIENTATION_NORMAL
        val sample = computeAvatarSampleSize(bounds.outWidth, bounds.outHeight, maxDim)
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        raw = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) } ?: return null
        orientAndScaleAvatarBitmap(raw, orientation, maxDim)
    } catch (_: Exception) {
        if (raw != null && !raw.isRecycled) raw.recycle()
        null
    } catch (_: OutOfMemoryError) {
        if (raw != null && !raw.isRecycled) raw.recycle()
        null
    }
}

/** Decodes raw photo bytes scaled to [maxDim] and rotated upright using their EXIF orientation. */
internal fun decodeOrientedAvatarBitmap(
    bytes: ByteArray,
    maxDim: Int = 1024,
): Bitmap? {
    if (bytes.isEmpty()) return null
    var raw: Bitmap? = null
    return try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val orientation = runCatching {
            ExifInterface(ByteArrayInputStream(bytes)).getAttributeInt(
                ExifInterface.TAG_ORIENTATION,
                ExifInterface.ORIENTATION_NORMAL,
            )
        }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
        val sample = computeAvatarSampleSize(bounds.outWidth, bounds.outHeight, maxDim)
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        orientAndScaleAvatarBitmap(raw, orientation, maxDim)
    } catch (_: Exception) {
        if (raw != null && !raw.isRecycled) raw.recycle()
        null
    } catch (_: OutOfMemoryError) {
        if (raw != null && !raw.isRecycled) raw.recycle()
        null
    }
}

/** Center-crops [bitmap] to a 160 px square and encodes it within the host upload limits. */
internal fun encodeSquareBotAvatar(
    bitmap: Bitmap,
    maxBytes: Int = BOT_AVATAR_MAX_BYTES,
    maxBase64Chars: Int = BOT_AVATAR_MAX_BASE64_CHARS,
): EncodedBotAvatar? {
    if (bitmap.width <= 0 || bitmap.height <= 0) return null
    val cache = HashMap<Int, Bitmap>()
    val owned = ArrayList<Bitmap>()
    fun square(size: Int): Bitmap = cache.getOrPut(size) {
        val created = centerCropSquareAvatar(bitmap, size)
        if (created !== bitmap) owned.add(created)
        created
    }
    var transparent: Boolean? = null
    val surface = object : BotAvatarEncodeSurface {
        override fun hasTransparency(): Boolean {
            if (transparent == null) {
                transparent = avatarBitmapHasTransparency(square(BOT_AVATAR_TARGET_PX))
            }
            return transparent!!
        }

        override fun encode(size: Int, mimeType: String, quality: Int?): ByteArray? {
            val target = square(size)
            val format = when (mimeType) {
                "image/webp" -> webpCompressFormat()
                "image/png" -> Bitmap.CompressFormat.PNG
                "image/jpeg" -> Bitmap.CompressFormat.JPEG
                else -> return null
            }
            val out = ByteArrayOutputStream()
            val ok = runCatching {
                target.compress(format, quality ?: 100, out)
            }.getOrDefault(false)
            if (!ok) return null
            return out.toByteArray()
        }
    }
    return try {
        encodeSquareBotAvatarWithSurface(surface, maxBytes, maxBase64Chars)
    } finally {
        for (bmp in owned) {
            if (!bmp.isRecycled) bmp.recycle()
        }
    }
}

/**
 * Selects an encoded Bot avatar matching the desktop `encodeSquareAvatar` ladder:
 * WebP at 160 px (85 -> 65), then for transparent images PNG at [160, 128, 96, 64] (never JPEG),
 * and for opaque images JPEG at 160 px (75 -> 50) followed by smaller JPEG / PNG fallbacks.
 */
internal fun encodeSquareBotAvatarWithSurface(
    surface: BotAvatarEncodeSurface,
    maxBytes: Int = BOT_AVATAR_MAX_BYTES,
    maxBase64Chars: Int = BOT_AVATAR_MAX_BASE64_CHARS,
): EncodedBotAvatar? {
    fun tryEncode(size: Int, mimeType: String, quality: Int?): EncodedBotAvatar? {
        val bytes = surface.encode(size, mimeType, quality) ?: return null
        if (bytes.isEmpty() || bytes.size > maxBytes) return null
        if (sniffBotAvatarMime(bytes) != mimeType) return null
        val base64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        if (base64.length > maxBase64Chars) return null
        return EncodedBotAvatar(mimeType = mimeType, bytes = bytes, dataBase64 = base64)
    }

    for (q in BOT_AVATAR_WEBP_QUALITIES) {
        tryEncode(BOT_AVATAR_TARGET_PX, "image/webp", q)?.let { return it }
    }

    if (surface.hasTransparency()) {
        for (size in BOT_AVATAR_PNG_SIZES) {
            tryEncode(size, "image/png", null)?.let { return it }
        }
        return null
    }

    for (q in BOT_AVATAR_JPEG_QUALITIES) {
        tryEncode(BOT_AVATAR_TARGET_PX, "image/jpeg", q)?.let { return it }
    }
    for (size in BOT_AVATAR_JPEG_FALLBACK_SIZES) {
        tryEncode(size, "image/jpeg", 50)?.let { return it }
    }
    for (size in BOT_AVATAR_PNG_SIZES) {
        tryEncode(size, "image/png", null)?.let { return it }
    }
    return null
}

internal fun avatarBitmapHasTransparency(bitmap: Bitmap): Boolean {
    if (!bitmap.hasAlpha()) return false
    val width = bitmap.width
    val height = bitmap.height
    if (width <= 0 || height <= 0) return false
    val row = IntArray(width)
    for (y in 0 until height) {
        bitmap.getPixels(row, 0, width, 0, y, width, 1)
        for (pixel in row) {
            if ((pixel ushr 24) < 0xFF) return true
        }
    }
    return false
}

private fun computeAvatarSampleSize(width: Int, height: Int, maxDim: Int): Int {
    var sample = 1
    val largest = max(width, height)
    while (largest / (sample * 2) >= maxDim) {
        sample *= 2
    }
    return sample
}

private fun orientAndScaleAvatarBitmap(raw: Bitmap, orientation: Int, maxDim: Int): Bitmap {
    val longest = max(raw.width, raw.height)
    val scaled = if (longest > maxDim) {
        val ratio = maxDim.toFloat() / longest.toFloat()
        val targetW = (raw.width * ratio).roundToInt().coerceAtLeast(1)
        val targetH = (raw.height * ratio).roundToInt().coerceAtLeast(1)
        Bitmap.createScaledBitmap(raw, targetW, targetH, true).also {
            if (it !== raw) raw.recycle()
        }
    } else {
        raw
    }
    val matrix = Matrix()
    when (orientation) {
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
        ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.setScale(1f, -1f)
        ExifInterface.ORIENTATION_TRANSPOSE -> {
            matrix.setRotate(90f)
            matrix.postScale(-1f, 1f)
        }
        ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
        ExifInterface.ORIENTATION_TRANSVERSE -> {
            matrix.setRotate(270f)
            matrix.postScale(-1f, 1f)
        }
        ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(270f)
        else -> return scaled
    }
    return try {
        Bitmap.createBitmap(scaled, 0, 0, scaled.width, scaled.height, matrix, true).also {
            if (it !== scaled) scaled.recycle()
        }
    } catch (t: Throwable) {
        if (scaled !== raw && !scaled.isRecycled) scaled.recycle()
        throw t
    }
}

private fun centerCropSquareAvatar(bitmap: Bitmap, size: Int): Bitmap {
    val side = min(bitmap.width, bitmap.height)
    val x = (bitmap.width - side) / 2
    val y = (bitmap.height - side) / 2
    val cropped = if (bitmap.width == side && bitmap.height == side) {
        bitmap
    } else {
        Bitmap.createBitmap(bitmap, x, y, side, side)
    }
    if (cropped.width == size && cropped.height == size) return cropped
    return Bitmap.createScaledBitmap(cropped, size, size, true).also {
        if (cropped !== bitmap && it !== cropped) cropped.recycle()
    }
}

private fun webpCompressFormat(): Bitmap.CompressFormat =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Bitmap.CompressFormat.WEBP_LOSSY
    } else {
        @Suppress("DEPRECATION")
        Bitmap.CompressFormat.WEBP
    }
