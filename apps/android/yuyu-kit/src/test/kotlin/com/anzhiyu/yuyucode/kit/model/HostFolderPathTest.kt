package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.drives
import com.anzhiyu.yuyucode.kit.client.listDrives
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.YuyuJson

class HostFolderPathTest {
    @Test
    fun singleFolderNames() {
        for (name in listOf("", "   ", ".", "..", " . . ", "a/b", "a\\b", "a\u0000b")) {
            assertFalse(HostFolderPath.isValidNewFolderName(name), name)
        }
        for (name in listOf(".notes 2", "a..b", "v1.0..v1.1", "2026-01..2026-03")) {
            assertTrue(HostFolderPath.isValidNewFolderName(name), name)
        }
    }

    private val windowsNames = mapOf(
        "draft." to HostFolderPath.WindowsNameProblem.ENDING,
        "draft " to HostFolderPath.WindowsNameProblem.ENDING,
        "a:b" to HostFolderPath.WindowsNameProblem.CHARACTERS,
        "what?" to HostFolderPath.WindowsNameProblem.CHARACTERS,
        "<new>" to HostFolderPath.WindowsNameProblem.CHARACTERS,
        "a\\b" to HostFolderPath.WindowsNameProblem.CHARACTERS,
        "CON" to HostFolderPath.WindowsNameProblem.RESERVED,
        "nul.txt" to HostFolderPath.WindowsNameProblem.RESERVED,
        "Com1" to HostFolderPath.WindowsNameProblem.RESERVED,
    )

    @Test
    fun windowsComputersTakeNoFolderNameWindowsRefuses() {
        val platform = HostFolderPlatform.detect("Windows 11")
        for ((name, problem) in windowsNames) assertEquals(problem, HostFolderPath.windowsNameProblem(name, platform), name)
        for (name in listOf("config", "com10", "a.b", "nul-old", "新建")) {
            assertNull(HostFolderPath.windowsNameProblem(name, platform), name)
        }
    }

    @Test
    fun macComputersKeepTheNamesWindowsRefuses() {
        val platform = HostFolderPlatform.detect("macOS 26.1 (arm64)")
        for (name in windowsNames.keys) assertNull(HostFolderPath.windowsNameProblem(name, platform), name)
    }

    @Test
    fun linuxAndUnknownComputersKeepTheNamesWindowsRefuses() {
        for (platform in listOf(HostFolderPlatform.detect("Ubuntu 24.04.1 LTS"), HostFolderPlatform.detect(null))) {
            for (name in windowsNames.keys) assertNull(HostFolderPath.windowsNameProblem(name, platform), name)
        }
    }

    private class StubChannel(private val response: JsonElement) : HostChannel {
        val methods = mutableListOf<String>()
        override val events: Flow<HostEvent> = emptyFlow()
        override suspend fun request(method: String, params: JsonObject): JsonElement {
            methods.add(method)
            return response
        }
    }

    @Test
    fun `detects platform from host system string and fallback sample path`() {
        assertEquals(HostFolderPlatform.MACOS, HostFolderPlatform.detect("macOS 26.1 (arm64)"))
        assertEquals(HostFolderPlatform.MACOS, HostFolderPlatform.detect("darwin"))
        assertEquals(HostFolderPlatform.WINDOWS, HostFolderPlatform.detect("Windows 11"))
        assertEquals(HostFolderPlatform.WINDOWS, HostFolderPlatform.detect("win32"))
        assertEquals(HostFolderPlatform.LINUX, HostFolderPlatform.detect("Ubuntu 24.04.1 LTS"))
        assertEquals(HostFolderPlatform.WINDOWS, HostFolderPlatform.detect(null, samplePath = """C:\Users\sam"""))
        assertEquals(HostFolderPlatform.LINUX, HostFolderPlatform.detect(null, samplePath = "/Users/sam"))
    }

    @Test
    fun `macOS parent navigation and breadcrumbs cover root and mounted volumes`() {
        assertEquals("/Users/sam", HostFolderPath.parent("/Users/sam/Dev", HostFolderPlatform.MACOS))
        assertEquals("/", HostFolderPath.parent("/Users", HostFolderPlatform.MACOS))
        assertNull(HostFolderPath.parent("/", HostFolderPlatform.MACOS))

        assertEquals("/Volumes", HostFolderPath.parent("/Volumes/ExternalSSD", HostFolderPlatform.MACOS))
        val trail = HostFolderPath.crumbs("/Volumes/ExternalSSD/Repo", HostFolderPlatform.MACOS)
        assertEquals(listOf("/", "/Volumes", "/Volumes/ExternalSSD", "/Volumes/ExternalSSD/Repo"), trail.map { it.path })

        assertTrue(HostFolderPath.isMountedVolumePath("/Volumes", HostFolderPlatform.MACOS))
        assertTrue(HostFolderPath.isMountedVolumePath("/Volumes/ExternalSSD", HostFolderPlatform.MACOS))
        assertFalse(HostFolderPath.isMountedVolumePath("/Users/sam", HostFolderPlatform.MACOS))
        assertFalse(HostFolderPath.isMountedVolumePath("/Volumes/ExternalSSD", HostFolderPlatform.LINUX))
    }

    @Test
    fun `windows navigation climbs past drive root into drives sentinel when supported`() {
        assertEquals(
            HostFolderPath.DRIVES_SENTINEL,
            HostFolderPath.parent("""C:\""", HostFolderPlatform.WINDOWS, supportsDrives = true),
        )
        assertNull(
            HostFolderPath.parent(HostFolderPath.DRIVES_SENTINEL, HostFolderPlatform.WINDOWS, supportsDrives = true),
        )
        assertNull(
            HostFolderPath.parent("""C:\""", HostFolderPlatform.WINDOWS, supportsDrives = false),
        )

        val trail = HostFolderPath.crumbs("""D:\Work\app""", HostFolderPlatform.WINDOWS, supportsDrives = true)
        assertEquals(listOf(HostFolderPath.DRIVES_SENTINEL, """D:\""", """D:\Work""", """D:\Work\app"""), trail.map { it.path })
        assertTrue(trail.first().isDrivesPlace)

        assertEquals(
            """\\nas\projects\""",
            HostFolderPath.parent("""\\nas\projects\repo""", HostFolderPlatform.WINDOWS, supportsDrives = true),
        )
        assertNull(
            HostFolderPath.parent("""\\nas\projects\""", HostFolderPlatform.WINDOWS, supportsDrives = true),
        )
    }

    @Test
    fun `shortcuts expose platform-specific volumes and drive entries`() {
        val mac = HostFolderPath.shortcuts(HostFolderPlatform.MACOS, "/Users/sam", "/Users/sam/Dev", null, false)
        assertEquals(
            listOf(
                HostFolderShortcut("/Users/sam", HostFolderShortcut.Kind.Home),
                HostFolderShortcut("/Volumes", HostFolderShortcut.Kind.Volumes),
                HostFolderShortcut("/", HostFolderShortcut.Kind.Root),
            ),
            mac,
        )

        val win = HostFolderPath.shortcuts(
            HostFolderPlatform.WINDOWS,
            """C:\Users\sam""",
            """C:\Users\sam""",
            listOf("""C:\""", """D:\"""),
            supportsDrives = true,
        )
        assertEquals(
            listOf(
                HostFolderShortcut("""C:\Users\sam""", HostFolderShortcut.Kind.Home),
                HostFolderShortcut(HostFolderPath.DRIVES_SENTINEL, HostFolderShortcut.Kind.Drives),
                HostFolderShortcut("""C:\""", HostFolderShortcut.Kind.Drive("""C:\""")),
                HostFolderShortcut("""D:\""", HostFolderShortcut.Kind.Drive("""D:\""")),
            ),
            win,
        )

        val legacyWin = HostFolderPath.shortcuts(
            HostFolderPlatform.WINDOWS,
            """C:\Users\sam""",
            """C:\Users\sam""",
            null,
            supportsDrives = false,
        )
        assertEquals(
            listOf(
                HostFolderShortcut("""C:\Users\sam""", HostFolderShortcut.Kind.Home),
                HostFolderShortcut("""C:\""", HostFolderShortcut.Kind.Drive("""C:\""")),
            ),
            legacyWin,
        )
    }

    @Test
    fun `listDrives and drives call paths drives RPC and HostDetails decodes drives capability`() = runTest {
        val channel = StubChannel(JsonArray(listOf(JsonPrimitive("""C:\"""), JsonPrimitive("""D:\"""))))
        val client = HostClient(channel)

        assertEquals(listOf("""C:\""", """D:\"""), client.listDrives())
        assertEquals(listOf(HostDrive("""C:\"""), HostDrive("""D:\""")), client.drives())
        assertEquals(listOf("paths.drives", "paths.drives"), channel.methods)

        val details = YuyuJson.decodeFromJsonElement<HostDetails>(
            YuyuJson.parseToJsonElement(
                """{"name":"Workstation","version":"0.1.39","system":"Windows 11","sharing":true,"updates":true,"remoteSwitch":true,"remoteReset":true,"drives":true}""",
            ),
        )
        assertEquals(true, details.drives)
    }
}
