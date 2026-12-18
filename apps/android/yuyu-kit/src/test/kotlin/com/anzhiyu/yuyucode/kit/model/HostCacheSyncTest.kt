package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.JsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import java.io.File

/**
 * 验证项目删除、会话归档/恢复、祖先归档继承、事件容错解析及磁盘离线缓存的同步一致性。
 */
class HostCacheSyncTest {

    private fun parseJson(raw: String): JsonElement = YuyuJson.parseToJsonElement(raw)

    private fun sampleProject(path: String, name: String, lastOpenedAt: Double = 1000.0): Project =
        Project(path = path, name = name, lastOpenedAt = lastOpenedAt)

    private fun sampleSession(
        id: String,
        projectPath: String = "/work/alpha",
        parentId: String? = null,
        origin: SessionOrigin = SessionOrigin.USER,
        archivedAt: Double? = null,
        prepared: PreparedInfo? = null,
        updatedAt: Double = 1000.0,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "claude-code",
        projectPath = projectPath,
        title = "会话 $id",
        status = SessionStatus.READY,
        parentId = parentId,
        origin = origin,
        archivedAt = archivedAt,
        prepared = prepared,
        createdAt = 1000.0,
        updatedAt = updatedAt,
    )

    @Test
    fun `桌面端删除项目通过 projects_changed 与 session_removed 立即从内存与磁盘缓存移除`(@TempDir tempDir: File) {
        val deviceCache = DeviceCache(folder = tempDir, delayMillis = 10L)
        try {
            val hostId = "host-mac"
            val cache = HostCache()
            cache.load(
                sessions = listOf(
                    sampleSession("s-alpha", projectPath = "/work/alpha"),
                    sampleSession("s-beta", projectPath = "/work/beta"),
                ),
                projects = listOf(
                    sampleProject("/work/alpha", "alpha"),
                    sampleProject("/work/beta", "beta"),
                ),
                agents = emptyList(),
                agentOptions = emptyList(),
            )
            deviceCache.save(cache.cached(1000L), hostId)
            deviceCache.flushNow()

            // 模拟桌面端删除 /work/beta：先删会话，再发仅含 /work/alpha 的 projects.changed（携带新协议字段）
            val removedEvent = HostEventMessage.fromJson(
                parseJson("""{ "type": "session.removed", "sessionId": "s-beta" }"""),
            )
            val projectsChangedEvent = HostEventMessage.fromJson(
                parseJson(
                    """
                    {
                      "type": "projects.changed",
                      "projects": [
                        {
                          "path": "/work/alpha",
                          "name": "alpha",
                          "missing": false,
                          "lastOpenedAt": 2000,
                          "pinnedAt": 1900,
                          "order": 0
                        }
                      ],
                      "noProject": { "pinnedAt": null }
                    }
                    """.trimIndent(),
                ),
            )
            cache.apply(removedEvent)
            cache.apply(projectsChangedEvent)

            assertEquals(listOf("/work/alpha"), cache.projects.map { it.path })
            assertEquals(1900.0, cache.projects.single().pinnedAt)
            assertEquals(0.0, cache.projects.single().order)
            assertEquals(listOf("s-alpha"), cache.summaries.keys.toList())

            // 落盘后模拟冷启动从磁盘恢复，已删除项目与会话不得复活
            deviceCache.save(cache.cached(2000L), hostId)
            deviceCache.flushNow()

            val restored = HostCache()
            val saved = deviceCache.lists(hostId)
            assertNotNull(saved)
            restored.loadCached(saved!!)
            assertEquals(listOf("/work/alpha"), restored.projects.map { it.path })
            assertEquals(listOf("s-alpha"), restored.summaries.keys.toList())
        } finally {
            deviceCache.close()
        }
    }

    @Test
    fun `全量刷新 HostCache_load 彻底替换项目列表并丢弃桌面端已删项目`() {
        val cache = HostCache()
        cache.load(
            sessions = listOf(sampleSession("s1", "/work/a"), sampleSession("s2", "/work/b")),
            projects = listOf(sampleProject("/work/a", "a"), sampleProject("/work/b", "b")),
            agents = emptyList(),
            agentOptions = emptyList(),
        )
        assertEquals(2, cache.projects.size)

        // 主机全量快照不再包含 /work/b 与 s2
        cache.load(
            sessions = listOf(sampleSession("s1", "/work/a")),
            projects = listOf(sampleProject("/work/a", "a")),
            agents = emptyList(),
            agentOptions = emptyList(),
        )
        assertEquals(listOf("/work/a"), cache.projects.map { it.path })
        assertEquals(listOf("s1"), cache.summaries.keys.toList())
    }

    @Test
    fun `桌面端归档与取消归档顶层会话会同步更新默认列表与归档列表`() {
        val cache = HostCache()
        cache.load(
            sessions = listOf(sampleSession("s1"), sampleSession("s2")),
            projects = listOf(sampleProject("/work/alpha", "alpha")),
            agents = emptyList(),
            agentOptions = emptyList(),
        )

        // 桌面端归档 s1：推送带 archivedAt 的 session.summary
        val archiveEvent = HostEventMessage.fromJson(
            parseJson(
                """
                {
                  "type": "session.summary",
                  "summary": {
                    "id": "s1",
                    "agentId": "claude-code",
                    "projectPath": "/work/alpha",
                    "scratch": false,
                    "title": "会话 s1",
                    "status": "ready",
                    "attention": "none",
                    "permissionCount": 0,
                    "createdAt": 1000,
                    "updatedAt": 3000,
                    "parentId": null,
                    "origin": "user",
                    "archivedAt": 3000
                  }
                }
                """.trimIndent(),
            ),
        )
        cache.apply(archiveEvent)

        assertTrue(cache.isArchived("s1"))
        assertFalse(cache.isArchived("s2"))
        assertEquals(listOf("s2"), cache.visibleSessions().map { it.id })
        assertEquals(listOf("s1"), cache.archivedSessions().map { it.id })

        // 桌面端取消归档 s1：推送 archivedAt: null 的 session.summary
        val unarchiveEvent = HostEventMessage.fromJson(
            parseJson(
                """
                {
                  "type": "session.summary",
                  "summary": {
                    "id": "s1",
                    "agentId": "claude-code",
                    "projectPath": "/work/alpha",
                    "scratch": false,
                    "title": "会话 s1",
                    "status": "ready",
                    "attention": "none",
                    "permissionCount": 0,
                    "createdAt": 1000,
                    "updatedAt": 4000,
                    "parentId": null,
                    "origin": "user",
                    "archivedAt": null
                  }
                }
                """.trimIndent(),
            ),
        )
        cache.apply(unarchiveEvent)

        assertFalse(cache.isArchived("s1"))
        assertEquals(setOf("s1", "s2"), cache.visibleSessions().map { it.id }.toSet())
        assertTrue(cache.archivedSessions().isEmpty())
    }

    @Test
    fun `父会话归档后仅父会话携带 archivedAt 时后代子会话继承归档且不泄漏到默认或归档顶层`() {
        val cache = HostCache()
        cache.load(
            sessions = listOf(
                sampleSession("parent-archived", archivedAt = 5000.0),
                // 桌面端归档父会话时不会给子会话/孙会话/Subagent 写 archivedAt
                sampleSession("child-under-archived", parentId = "parent-archived", archivedAt = null),
                sampleSession("grandchild-under-archived", parentId = "child-under-archived", archivedAt = null),
                sampleSession(
                    "subagent-under-archived",
                    parentId = "parent-archived",
                    origin = SessionOrigin.SUBAGENT,
                    archivedAt = null,
                ),
                sampleSession("parent-active", archivedAt = null),
                sampleSession("child-archived-alone", parentId = "parent-active", archivedAt = 6000.0),
                sampleSession("child-active", parentId = "parent-active", archivedAt = null),
                sampleSession("prepared-session", prepared = PreparedInfo(openedAt = 1000.0)),
                sampleSession("routine-run", origin = SessionOrigin.ROUTINE),
            ),
            projects = listOf(sampleProject("/work/alpha", "alpha")),
            agents = emptyList(),
            agentOptions = emptyList(),
        )

        assertTrue(cache.isArchived("parent-archived"))
        assertTrue(cache.isArchived("child-under-archived"))
        assertTrue(cache.isArchived("grandchild-under-archived"))
        assertTrue(cache.isArchived("subagent-under-archived"))
        assertTrue(cache.isArchived("child-archived-alone"))
        assertFalse(cache.isArchived("parent-active"))
        assertFalse(cache.isArchived("child-active"))

        // 默认顶层会话列表只能看到 parent-active
        assertEquals(listOf("parent-active"), cache.visibleSessions().map { it.id })
        // 全部活跃用户会话仅含 parent-active 与 child-active
        assertEquals(setOf("parent-active", "child-active"), cache.activeUserSessions().map { it.id }.toSet())
        // 归档列表按 archivedAt 降序，仅含单独归档的子会话与顶层已归档父会话，不含随父隐藏的后代
        assertEquals(listOf("child-archived-alone", "parent-archived"), cache.archivedSessions().map { it.id })
    }

    @Test
    fun `畸形事件容错解析返回 null 且 agent_removed 正常清理缓存`() {
        val unknownPatch = HostEventMessage.fromJsonOrNull(
            parseJson(
                """
                {
                  "type": "session.patches",
                  "batch": {
                    "sessionId": "s1",
                    "seq": 1,
                    "patches": [{ "op": "future.unsupportedOp" }]
                  }
                }
                """.trimIndent(),
            ),
        )
        assertNull(unknownPatch)

        val brokenSummary = HostEventMessage.fromJsonOrNull(
            parseJson("""{ "type": "session.summary", "summary": null }"""),
        )
        assertNull(brokenSummary)

        val cache = HostCache()
        cache.load(
            sessions = emptyList(),
            projects = emptyList(),
            agents = listOf(AgentStatus(id = "claude-code", name = "Claude Code", state = "ready")),
            agentOptions = listOf(AgentOptions(agentId = "claude-code")),
        )
        val agentRemoved = HostEventMessage.fromJsonOrNull(
            parseJson("""{ "type": "agent.removed", "agentId": "claude-code" }"""),
        )
        assertTrue(agentRemoved is HostEventMessage.AgentRemoved)
        cache.apply(agentRemoved!!)
        assertTrue(cache.agents.isEmpty())
        assertTrue(cache.agentOptions.isEmpty())
    }

    @Test
    fun `主机移除设备触发 HostCache_closed 后清空项目与会话列表`() {
        val cache = HostCache()
        cache.load(
            sessions = listOf(sampleSession("s1")),
            projects = listOf(sampleProject("/work/alpha", "alpha")),
            agents = emptyList(),
            agentOptions = emptyList(),
        )
        assertTrue(cache.loaded)

        // 普通停止重连不会清空本地缓存
        cache.closed(ClosingReason.STOPPING)
        assertEquals(1, cache.projects.size)
        assertEquals(1, cache.summaries.size)

        // 设备被移除则彻底清空
        cache.closed(ClosingReason.REMOVED)
        assertFalse(cache.loaded)
        assertTrue(cache.projects.isEmpty())
        assertTrue(cache.summaries.isEmpty())
    }
}
