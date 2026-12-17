package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.account.AccountClientMetadata
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

// Keep the ID across sign-outs, but never restore it on another device.
@Synchronized
internal fun loadAccountDeviceId(noBackupDir: File): String {
    val file = File(noBackupDir, "account-device-id")
    if (file.exists()) {
        AccountClientMetadata.normalizeDeviceId(file.readText())?.let { return it }
    }
    val id = UUID.randomUUID().toString()
    val pending = File(noBackupDir, "account-device-id.tmp")
    pending.writeText(id)
    Files.move(pending.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    return id
}
