package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.HostRpcException

class TerminalClientListTest {
    private fun client(raw: String) = TerminalClient(FixtureChannel().respondJson("terminals.list", raw))

    @Test
    fun `an answer that is not a list is an error and not an empty list`() {
        for (raw in listOf("null", "{}", """{"terminals":[]}""")) {
            val error = assertThrows(HostRpcException::class.java) { runBlocking { client(raw).list() } }
            assertEquals(HostRpcException.REASON_MALFORMED_RESPONSE, error.reason, raw)
        }
    }

    @Test
    fun `an entry that cannot be read leaves the others`() = runBlocking<Unit> {
        val raw = """[{"id":"a","projectPath":"/p","shell":"zsh"},{"id":"bad"},7,{"id":"b","projectPath":"/p","shell":"zsh"}]"""
        assertEquals(listOf("a", "b"), client(raw).list().map { it.id })
        assertEquals(emptyList<String>(), client("[]").list().map { it.id })
    }
}
