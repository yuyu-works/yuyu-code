package com.anzhiyu.yuyucode.android.ui.settings

import com.anzhiyu.yuyucode.android.ui.hosts.describePairingError
import com.anzhiyu.yuyucode.kit.remote.PairingException
import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class AccountServicesTest {
    @Test
    fun `pairing only offers device removal at the account limit`() {
        for (limit in listOf(PairingException.DeviceLimit(), PairingException.DeviceLimit(3, 3))) {
            val removeOnly = YuyuServiceText.deviceLimit(YuyuStrings.isChinese(), limit.devices, limit.maxDevices)
            assertEquals(removeOnly, describePairingError(limit))
        }
    }

    @Test
    fun `deletion only offers export when available`() {
        assertNull(accountDeletionFooter(accountExport = false))
        assertNotNull(accountDeletionFooter(accountExport = true))
    }
}
