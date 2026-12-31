package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.kit.client.HostDirectoryRead
import com.anzhiyu.yuyucode.kit.model.HostFsListDirResult
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class NewFolderTargetTest {
    @Test
    fun onlyTheOriginalComputerAndReloadedFolderCanAcceptTheDraft() {
        val target = NewFolderTarget("desk", "/sent")
        val listed = HostDirectoryRead("/sent", listing = HostFsListDirResult("/sent"))
        assertFalse(target.available("desk", listed, ready = false))
        assertFalse(target.available("desk", HostDirectoryRead("/sent"), ready = true))
        assertFalse(target.available("other", listed, ready = true))
        assertFalse(target.available("desk", HostDirectoryRead("/", listing = HostFsListDirResult("/")), ready = true))
        assertTrue(target.available("desk", listed, ready = true))
    }
}
