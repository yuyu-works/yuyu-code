package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard

/** The name `ClipDescription.EXTRA_IS_SENSITIVE` stands for, which password managers set on older versions too. */
private const val EXTRA_IS_SENSITIVE = "android.content.extra.IS_SENSITIVE"

internal class AndroidPhoneClipboard(context: Context) : RemoteDesktopPhoneClipboard {
    private val manager = context.getSystemService(ClipboardManager::class.java)

    override val stamp: Long?
        get() = manager?.primaryClipDescription?.takeIf { it.hasText() }?.timestamp

    override fun read(): RemoteDesktopPhoneClipboard.Held? {
        val clip = manager?.primaryClip ?: return null
        val text = (0 until clip.itemCount).firstNotNullOfOrNull { clip.getItemAt(it).text } ?: return null
        val sensitive = clip.description.extras?.getBoolean(EXTRA_IS_SENSITIVE) == true
        return RemoteDesktopPhoneClipboard.Held(text.toString(), sensitive)
    }

    // A text goes to the clipboard's service in one transaction, which has a limit of its own.
    override fun write(text: String): Boolean = manager != null && runCatching {
        manager.setPrimaryClip(ClipData.newPlainText(null, text))
    }.isSuccess

    private fun ClipDescription.hasText(): Boolean = hasMimeType("text/*")
}
