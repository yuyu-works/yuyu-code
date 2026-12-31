package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class DiffReconnectTest {
    @Test
    fun `retry failed reads once per connection and leave a successful diff alone`() = runTest {
        var reads = 0
        readDiffOnReconnect(flowOf(1L, 1L, null, 2L, 2L, null, 3L, 4L)) { ++reads == 3 }
        assertEquals(3, reads)
    }

    @Test
    fun `a connection restored while reading retries the failed request`() = runTest {
        val epoch = kotlinx.coroutines.flow.MutableStateFlow<Long?>(null)
        var reads = 0
        readDiffOnReconnect(epoch) {
            epoch.value = 1
            ++reads == 2
        }
        assertEquals(2, reads)
    }
}
