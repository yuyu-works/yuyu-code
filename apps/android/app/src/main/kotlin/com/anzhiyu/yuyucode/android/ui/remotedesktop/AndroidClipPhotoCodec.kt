package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.graphics.Paint
import android.graphics.Rect
import android.media.ExifInterface
import android.os.Build
import com.anzhiyu.yuyucode.kit.model.ClipJpeg
import com.anzhiyu.yuyucode.kit.model.ClipPhotoCodec
import com.anzhiyu.yuyucode.kit.model.ClipSource
import java.io.File

/** Called on the image file worker. No source metadata is copied to a newly encoded JPEG. */
internal object AndroidClipPhotoCodec : ClipPhotoCodec {
    override fun inspect(file: File): ClipSource? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val orientation = runCatching {
            ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        }.getOrNull()?.takeIf { it in 1..8 } ?: ExifInterface.ORIENTATION_NORMAL
        return ClipSource(bounds.outWidth, bounds.outHeight, orientation)
    }

    override fun encodeFirstFrame(source: File, output: File, info: ClipSource, target: ClipJpeg): Boolean {
        val bitmap = if (Build.VERSION.SDK_INT >= 28) {
            // A bitmap decode takes the first frame and applies the encoded orientation.
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(source)) { decoder, _, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetSize(target.width, target.height)
            }
        } else {
            decodeLegacy(source, info, target) ?: return false
        }
        return try {
            output.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, target.quality, it) }
        } finally {
            bitmap.recycle()
        }
    }

    // Before ImageDecoder, transform tiles into the output rather than retaining a second full bitmap.
    @Suppress("DEPRECATION")
    private fun decodeLegacy(source: File, info: ClipSource, target: ClipJpeg): Bitmap? {
        if (info.orientation == ExifInterface.ORIENTATION_NORMAL) {
            val options = BitmapFactory.Options().apply {
                inSampleSize = 1
                while (info.width / inSampleSize > target.width || info.height / inSampleSize > target.height) {
                    inSampleSize *= 2
                }
            }
            return BitmapFactory.decodeFile(source.path, options)
        }
        val decoder = BitmapRegionDecoder.newInstance(source.path, false) ?: return null
        try {
            val bitmap = Bitmap.createBitmap(target.width, target.height, Bitmap.Config.ARGB_8888)
            try {
                val canvas = Canvas(bitmap)
                canvas.translate(target.width / 2f, target.height / 2f)
                when (info.orientation) {
                    ExifInterface.ORIENTATION_FLIP_HORIZONTAL, ExifInterface.ORIENTATION_FLIP_VERTICAL,
                    ExifInterface.ORIENTATION_TRANSPOSE, ExifInterface.ORIENTATION_TRANSVERSE -> canvas.scale(-1f, 1f)
                }
                val swapped = info.orientation in 5..8
                when (info.orientation) {
                    ExifInterface.ORIENTATION_ROTATE_180, ExifInterface.ORIENTATION_FLIP_VERTICAL -> canvas.rotate(180f)
                    ExifInterface.ORIENTATION_TRANSPOSE, ExifInterface.ORIENTATION_ROTATE_90 -> canvas.rotate(90f)
                    ExifInterface.ORIENTATION_TRANSVERSE, ExifInterface.ORIENTATION_ROTATE_270 -> canvas.rotate(-90f)
                }
                val w = if (swapped) target.height else target.width
                val h = if (swapped) target.width else target.height
                canvas.scale(w.toFloat() / info.width, h.toFloat() / info.height)
                canvas.translate(-info.width / 2f, -info.height / 2f)
                val paint = Paint(Paint.FILTER_BITMAP_FLAG)
                for (y in 0 until info.height step 1024) {
                    for (x in 0 until info.width step 1024) {
                        val region = Rect(x, y, x + minOf(1024, info.width - x), y + minOf(1024, info.height - y))
                        val tile = checkNotNull(decoder.decodeRegion(region, null))
                        try {
                            canvas.drawBitmap(tile, null, region, paint)
                        } finally {
                            tile.recycle()
                        }
                    }
                }
                return bitmap
            } catch (error: Throwable) {
                bitmap.recycle()
                throw error
            }
        } finally {
            decoder.recycle()
        }
    }
}
