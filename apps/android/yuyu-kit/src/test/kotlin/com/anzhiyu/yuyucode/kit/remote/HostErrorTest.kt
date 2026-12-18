package com.anzhiyu.yuyucode.kit.remote

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.MemoryRefusal

/** 验证主机错误保留 `data.reason` 细分原因码，便于区分拒绝类型。 */
class HostErrorTest {

    private fun error(raw: String) = RemoteChannel.parseHostError(YuyuJson.parseToJsonElement(raw))

    @Test
    fun `a memory refusal is read from the reason the host gives`() {
        val refused = error("""{"code":"invalid_params","message":"Not saved","data":{"reason":"memory_secret"}}""")

        assertEquals(MemoryRefusal.SECRET, MemoryRefusal.fromError(refused))
    }

    @Test
    fun `an error without a reason is no memory refusal`() {
        val failed = error("""{"code":"memory_full","message":"Memory is full"}""")

        assertNull(failed.reason)
        assertNull(MemoryRefusal.fromError(failed))
        assertEquals("memory_full", failed.code)
    }

    @Test
    fun `a host error keeps its code, message and reason`() {
        val refused = error("""{"code":"not_found","message":"Gone","data":{"reason":"already_answered"}}""")

        assertEquals("not_found", refused.code)
        assertEquals("Gone", refused.message)
        assertEquals("already_answered", refused.reason)
    }
}
