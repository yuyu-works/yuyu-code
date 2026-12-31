package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.HostFsEntry
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class HostTrashTest {
    private val file = HostFsEntry("f", "/dir/f")
    private val listing = """{"path":"/dir","entries":[{"name":"f","path":"/dir/f"}]}"""

    @Test
    fun onlyUnavailableTrashCanOfferASeparateConfirmation() = runTest {
        for (code in listOf("unavailable", "forbidden", "internal")) {
            val channel = FixtureChannel().handle("fs.delete") { throw HostRpcException(code, "offline") }
            val result = runCatching { HostClient(channel).moveHostFileToTrash(file) }
            assertEquals(code == "unavailable", result.getOrNull() == file)
            assertEquals("false", channel.recorded.single().params["permanently"]?.jsonPrimitive?.content)
        }
    }

    @Test
    fun confirmationDoesNotFollowAReplacedFileOrConnection() = runTest {
        for (case in listOf("changed", "offline", "same")) {
            val channel = FixtureChannel().respondJson("fs.listDir", listing).respondJson("fs.delete", "null")
            val target = if (case == "changed") file.copy(mtimeMs = 12.0) else file
            val result = HostClient(channel).deleteConfirmedHostFile("/dir", target) { case != "offline" }
            assertEquals(case == "same", result)
            val calls = channel.recorded.filter { it.method == "fs.delete" }
            if (result) assertEquals("true", calls.single().params["permanently"]?.jsonPrimitive?.content)
            else assertTrue(calls.isEmpty())
        }
    }
}
