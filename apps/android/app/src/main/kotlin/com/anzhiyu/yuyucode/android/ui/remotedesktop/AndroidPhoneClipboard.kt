package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import com.anzhiyu.yuyucode.android.system.CLIPBOARD_EXTRA_IS_SENSITIVE
import com.anzhiyu.yuyucode.kit.model.ClipImage
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopImageFiles
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard

internal class AndroidPhoneClipboard(
    private val context: Context,
    private val focused: () -> Boolean,
) : RemoteDesktopPhoneClipboard {
    private val manager = context.getSystemService(ClipboardManager::class.java)
    private val files = RemoteDesktopImageFiles(context.cacheDir)

    override val stamp: Long? get() = pasteStamp(images = true)

    override val revision: RemoteDesktopPhoneClipboard.Revision?
        get() = runCatching {
            // Android can report no clipboard to an unfocused window even when it holds a copy.
            val clipboard = manager?.takeIf { focused() } ?: return null
            val description = clipboard.primaryClipDescription
            when {
                description != null -> description.timestamp.takeIf { it > 0 }?.let { RemoteDesktopPhoneClipboard.Revision(it) }
                !clipboard.hasPrimaryClip() && focused() -> RemoteDesktopPhoneClipboard.Revision(null)
                else -> null
            }
        }.getOrNull()

    override fun pasteStamp(images: Boolean, physical: Boolean): Long? = runCatching {
        manager?.primaryClipDescription?.takeIf { it.allowsPaste(images, physical) }?.timestamp
    }.getOrNull()

    override fun read(): RemoteDesktopPhoneClipboard.Held? {
        val clip = runCatching { manager?.primaryClip }.getOrNull() ?: return null
        return clip.forRemotePaste { uri ->
            files.read(AndroidClipPhotoCodec) { context.contentResolver.openInputStream(uri) }
        }
    }

    // A text goes to the clipboard's service in one transaction, which has a limit of its own.
    override fun write(text: String): Boolean = manager != null && runCatching {
        manager.setPrimaryClip(ClipData.newPlainText(null, text))
    }.isSuccess

    override suspend fun writeImage(
        image: ClipImage,
        bytes: ByteArray,
        current: () -> Boolean,
        published: (Long?) -> Unit,
    ): Boolean {
        val clipboard = manager ?: return false
        return files.write(image, bytes, current) { file ->
            val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
            val description = ClipDescription(null, arrayOf(image.mime))
            val clip = ClipData(description, ClipData.Item(uri))
            if (!current()) return@write false
            clipboard.setPrimaryClip(clip)
            published(stamp)
            true
        }
    }
}

internal fun ClipData.forRemotePaste(load: suspend (Uri) -> ByteArray?): RemoteDesktopPhoneClipboard.Held? {
    // All Item.text alternatives come in the same snapshot. Never coerce a URI to a text or open
    // a provider on the input thread while looking for another representation.
    val items = 0 until itemCount
    val text = items.firstNotNullOfOrNull { getItemAt(it).text?.takeIf { value -> value.isNotEmpty() } }
    if (text != null) return RemoteDesktopPhoneClipboard.Held(text.toString(), description.sensitive)
    if (description.sensitive) return null
    val uri = items.firstNotNullOfOrNull {
        getItemAt(it).uri?.takeIf { address -> address.scheme == ContentResolver.SCHEME_CONTENT }
    } ?: return null
    return RemoteDesktopPhoneClipboard.Held("", false) { load(uri) }
}

private val ClipDescription.sensitive: Boolean
    get() = extras?.getBoolean(CLIPBOARD_EXTRA_IS_SENSITIVE) == true

internal fun ClipDescription.allowsPaste(images: Boolean, physical: Boolean): Boolean {
    if (physical && sensitive) return false
    return hasMimeType("text/*") || images && hasMimeType("image/*") && !sensitive
}
