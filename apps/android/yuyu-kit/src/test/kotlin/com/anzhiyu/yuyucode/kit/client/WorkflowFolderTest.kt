package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class WorkflowFolderTest {
    @Test
    fun `direct Windows file skips listing and imports text without approval`() = runTest {
        val channel = FixtureChannel()
            .respondJson("fs.read", """{"kind":"text","text":"name: Test","editable":true}""")
            .respondJson("workflows.add", """{"id":"w","name":"Test","approval":"pending"}""")
        val client = HostClient(channel)
        val file = client.workflowFiles("C:\\Work\\deploy.YML", "windows").single()
        assertEquals("deploy.YML", file.name)
        val result = client.importWorkflowFile(file) { true } as WorkflowImport.Added
        assertEquals(WorkflowApproval.PENDING, result.entry.approval)
        assertEquals(listOf("fs.read", "workflows.add"), channel.recorded.map { it.method })
        assertEquals(file.path, channel.recorded.first().params.str("path"))
        assertEquals(true, channel.recorded.first().params.bool("asText"))
        val payload = channel.lastRequest!!.params
        assertEquals("file", payload.str("kind"))
        assertEquals(file.name, payload.str("name"))
        assertEquals("name: Test", payload.str("text"))
        assertEquals(setOf("kind", "name", "text"), payload.keys)
    }

    @Test
    fun `list only child files and prefer workflow yaml`() = runTest {
        val channel = FixtureChannel().respondJson("paths.complete", """
            {"folder":"/resolved","entries":[{"kind":"file","name":"z.yml"},{"kind":"file","name":"a.YAML"},
             {"kind":"folder","name":"skip.yaml"},{"kind":"file","name":"../out.yaml"},{"kind":"file","name":"x.md"}]}
        """)
        val client = HostClient(channel)
        assertEquals(listOf("/resolved/a.YAML", "/resolved/z.yml"), client.workflowFiles("~/dir", "linux").map { it.path })
        assertEquals("~/dir/", channel.lastRequest!!.params.str("path"))
        channel.respondJson("paths.complete", """
            {"folder":"","entries":[{"kind":"file","name":"other.yaml"},{"kind":"file","name":"workflow.yaml"}]}
        """)
        assertEquals("D:\\Work\\workflow.yaml", client.workflowFiles("D:\\Work", "windows").single().path)
    }

    @Test
    fun `a failed read or a changed host never adds a workflow`() = runTest {
        val channel = FixtureChannel()
        val client = HostClient(channel)
        val file = client.workflowFiles("/a.yaml", null).single()
        for (kind in listOf("too-large", "binary", "media-other")) {
            channel.respondJson("fs.read", """{"kind":"$kind"}""")
            assertTrue(client.importWorkflowFile(file) { true } !is WorkflowImport.Added)
        }
        channel.respondJson("fs.read", """{"kind":"text","text":"name: Test","editable":true}""")
        var checks = 0
        assertEquals(WorkflowImport.Changed, client.importWorkflowFile(file) { ++checks == 1 })
        assertEquals(2, checks)
        assertTrue(channel.recorded.all { it.method == "fs.read" })
    }
}
