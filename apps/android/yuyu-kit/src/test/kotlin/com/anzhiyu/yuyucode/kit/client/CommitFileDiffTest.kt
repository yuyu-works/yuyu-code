package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import com.anzhiyu.yuyucode.kit.model.CommitDetails
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test

class CommitFileDiffTest {
    private val commit = CommitDetails(
        oid = "abc1234de",
        subject = "Move file",
        authorName = "A",
        authorEmail = "",
        authoredAt = 0.0,
        files = listOf(
            ChangedFile("new.txt", oldPath = "old.txt", status = ChangeStatus.RENAMED),
            ChangedFile("other.txt", status = ChangeStatus.MODIFIED),
        ),
    )

    @Test
    fun `reading adjacent files pins the commit and only sends each files own rename`() = runTest {
        val channel = FixtureChannel().respondJson("git.fileDiff", """{"path":"new.txt","newText":"abc"}""")
        val client = HostClient(channel)
        for (file in commit.files) client.commitFileDiff("/repo", commit, file.path)

        assertEquals(listOf("git.fileDiff", "git.fileDiff"), channel.recorded.map { it.method })
        for (request in channel.recorded) {
            assertEquals("/repo", request.params.str("projectPath"))
            assertEquals(commit.oid, request.params.str("ref"))
        }
        assertEquals("new.txt", channel.recorded.first().params.str("path"))
        assertEquals("old.txt", channel.recorded.first().params.str("oldPath"))
        assertEquals("other.txt", channel.recorded.last().params.str("path"))
        assertEquals(JsonNull, channel.recorded.last().params["oldPath"])
    }

    @Test
    fun `an absent file or revision never falls back to a working tree read`() {
        val channel = FixtureChannel()
        val client = HostClient(channel)
        assertThrows(IllegalArgumentException::class.java) {
            runTest { client.commitFileDiff("/repo", commit, "uncommitted.txt") }
        }
        assertThrows(IllegalArgumentException::class.java) {
            runTest { client.commitFileDiff("/repo", commit.copy(oid = ""), "new.txt") }
        }
        assertEquals(0, channel.recorded.size)
    }
}
