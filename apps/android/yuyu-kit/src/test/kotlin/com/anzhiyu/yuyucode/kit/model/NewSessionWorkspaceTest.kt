package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class NewSessionWorkspaceTest {
    private val samples: JsonObject by lazy {
        val text = requireNotNull(javaClass.getResourceAsStream("/new-session-workspace-samples.json"))
            .bufferedReader().use { it.readText() }
        YuyuJson.parseToJsonElement(text).jsonObject
    }

    private fun JsonObject.text(key: String): String? = getValue(key).jsonPrimitive.contentOrNull

    @Test
    fun `follows the project then the computer`() {
        val places = samples.getValue("places").jsonArray
        assertEquals(20, places.size)
        for (element in places) {
            val sample = element.jsonObject
            val name = sample.text("name")
            val project = sample.text("project")
            val computer = sample.text("computer")
            val inWorktree = NewSessionWorkspace.inWorktree(
                picked = sample.text("picked")?.let { it == "worktree" },
                project = project,
                computer = computer,
                remembered = sample.text("remembered") == "worktree",
            )
            assertEquals(sample.text("place"), if (inWorktree) "worktree" else "local", name)
            assertEquals(
                sample.getValue("keeps").jsonPrimitive.boolean,
                NewSessionWorkspace.keepsPick(project, computer),
                name,
            )
        }
    }

    @Test
    fun `cuts a worktree only from a commit`() {
        val bases = samples.getValue("bases").jsonArray
        assertEquals(7, bases.size)
        for (element in bases) {
            val sample = element.jsonObject
            val status: JsonElement = sample.getValue("status")
            val read = if (status is JsonNull) null else YuyuJson.decodeFromJsonElement(GitStatus.serializer(), status)
            assertEquals(sample.text("base"), NewSessionWorkspace.base(read), sample.text("name"))
        }
    }

    @Test
    fun `reads the project's own setting`() {
        fun project(extra: String): Project = YuyuJson.decodeFromString(
            Project.serializer(),
            """{"path":"/work/app","name":"app","missing":false,"lastOpenedAt":1$extra}""",
        )
        assertEquals("worktree", project(""","worktreeDefault":"worktree"""").worktreeDefault)
        assertNull(project("").worktreeDefault)
        assertNull(project(""","worktreeDefault":{}""").worktreeDefault)
        val saved = YuyuJson.encodeToString(Project.serializer(), project(""","worktreeDefault":"local""""))
        assertEquals("local", YuyuJson.decodeFromString(Project.serializer(), saved).worktreeDefault)
    }
}
