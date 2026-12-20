package com.anzhiyu.yuyucode.kit.remote

import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Test

class ComputerLiveServiceTest {
    @Test
    fun recognizesComputerWindowStreams() {
        assertNotNull(CoreLaneService.fromRawValue("computer-live"))
    }
}
