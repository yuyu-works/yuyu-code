package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.readArtifact

class ArtifactsAndMcpLogicTest {

    @Test
    fun artifactListDistinguishesSyncedAndPendingProjectFiles() = runBlocking {
        val hash = "a".repeat(64)
        val channel = FixtureChannel()
        channel.handle("artifacts.list") {
            ModelJson.parseToJsonElement(
                """
                [
                  {"id":"a","title":"A","project":"/p","version":1,"projectFile":"a.md"},
                  {"id":"b","title":"B","project":"/p","version":2,"projectFile":null,
                   "projectFilePending":{"path":"b.md","reason":"changed","currentHash":"$hash"}},
                  {"id":"c","title":"C","project":"/p","version":3,"projectFile":null,
                   "projectFilePending":{"path":"c.md","reason":"unverified"}},
                  {"id":"d","title":"D","project":"/p","version":1}
                ]
                """.trimIndent(),
            )
        }
        val summaries = HostClient(channel).artifacts()
        assertEquals(4, summaries.size)
        assertEquals("a.md", summaries[0].projectFile)
        assertNull(summaries[0].projectFilePending)
        assertNull(summaries[1].projectFile)
        assertEquals("b.md", summaries[1].projectFilePending?.path)
        assertEquals("changed", summaries[1].projectFilePending?.reason)
        assertEquals(hash, summaries[1].projectFilePending?.currentHash)
        assertEquals("unverified", summaries[2].projectFilePending?.reason)
        assertNull(summaries[2].projectFilePending?.currentHash)
        assertNull(summaries[3].projectFilePending)
    }

    @Test
    fun artifactCopyablePathPrefersOfficeAndProjectFileAndNeverReturnsTitle() {
        val officeArt = ArtifactSummary(
            id = "a1",
            title = "Q2 Board Deck",
            project = "/Users/dev/work",
            officeFile = ArtifactOfficeFile(path = "docs/q2.pptx"),
        )
        assertEquals("/Users/dev/work/docs/q2.pptx", officeArt.copyablePath())

        val docArt = ArtifactSummary(
            id = "a2",
            title = "Design Spec",
            project = "/Users/dev/work/",
            projectFile = "specs/design.md",
        )
        assertEquals("/Users/dev/work/specs/design.md", docArt.copyablePath())

        val webArt = ArtifactSummary(
            id = "a3",
            title = "Interactive Chart",
            project = "/Users/dev/work",
        )
        assertEquals("/Users/dev/work", webArt.copyablePath())

        val scratchNoPath = ArtifactSummary(
            id = "a4",
            title = "Never Copy This Title",
            project = "   ",
            scratch = true,
        )
        assertNull(scratchNoPath.copyablePath())
    }

    @Test
    fun joinArtifactHostPathHandlesPosixWindowsAndAbsolutePaths() {
        assertEquals("/Users/dev/repo/notes/a.md", joinArtifactHostPath("/Users/dev/repo/", "notes/a.md"))
        assertEquals("""C:\Users\dev\repo\docs\deck.pptx""", joinArtifactHostPath("""C:\Users\dev\repo""", "docs/deck.pptx"))
        assertEquals("/abs/override.md", joinArtifactHostPath("/Users/dev/repo", "/abs/override.md"))
        assertEquals("""D:\override.docx""", joinArtifactHostPath("""C:\Users\dev""", """D:\override.docx"""))
    }

    @Test
    fun filePathJoinHostPathJoinsRootAndNestedFilesForPosixAndWindows() {
        assertEquals(
            """E:\worktrees\kettu-v15\app-build.exe""",
            FilePath.joinHostPath("""E:\worktrees\kettu-v15""", "app-build.exe"),
        )
        assertEquals(
            """E:\worktrees\kettu-v15\dist\app-build.exe""",
            FilePath.joinHostPath("""E:\worktrees\kettu-v15\""", "dist/app-build.exe"),
        )
        assertEquals(
            "/Users/dev/project/README.md",
            FilePath.joinHostPath("/Users/dev/project/", "README.md"),
        )
        assertEquals(
            "/Users/dev/project",
            FilePath.joinHostPath("/Users/dev/project", ""),
        )
        assertEquals(
            "standalone.exe",
            FilePath.joinHostPath("", "standalone.exe"),
        )
    }

    @Test
    fun mcpToolChangeReviewPreselectsOnlySafeNonRiskTools() {
        assertFalse(hasRiskToolTags(emptyList()))
        assertFalse(hasRiskToolTags(listOf("read-only")))
        assertFalse(hasRiskToolTags(listOf("ReadOnly")))
        assertTrue(hasRiskToolTags(listOf("changes")))
        assertTrue(hasRiskToolTags(listOf("read-only", "deletes")))

        val diffs = listOf(
            McpToolDiff(name = "list_issues", kind = McpToolDiff.Kind.ADDED),
            McpToolDiff(name = "get_issue", kind = McpToolDiff.Kind.CHANGED),
            McpToolDiff(name = "create_issue", kind = McpToolDiff.Kind.ADDED),
            McpToolDiff(name = "delete_repo", kind = McpToolDiff.Kind.CHANGED),
            McpToolDiff(name = "legacy_search", kind = McpToolDiff.Kind.REMOVED),
        )
        val tagsByTool = mapOf(
            "list_issues" to listOf("read-only"),
            "get_issue" to emptyList(),
            "create_issue" to listOf("changes"),
            "delete_repo" to listOf("deletes"),
            "legacy_search" to listOf("read-only"),
        )

        val preselected = preselectSafeChangedTools(diffs, tagsByTool)
        assertEquals(setOf("list_issues", "get_issue"), preselected)
    }

    @Test
    fun unrecognizedArtifactTypeResolvesToUnknownWhileMissingTypeStaysWebOrCanvas() {
        val legacyWeb = ArtifactSummary(id = "w1", title = "Legacy", project = "/p", type = null)
        assertEquals(ArtifactKind.WEB, legacyWeb.kind)
        assertFalse(legacyWeb.isUnknownType)
        assertNull(legacyWeb.unknownTypeName)

        val blankTypeWeb = ArtifactSummary(id = "w2", title = "Blank", project = "/p", type = "   ")
        assertEquals(ArtifactKind.WEB, blankTypeWeb.kind)
        assertFalse(blankTypeWeb.isUnknownType)

        val legacyCanvas = ArtifactSummary(id = "c1", title = "Board", project = "/p", canvas = true, type = null)
        assertEquals(ArtifactKind.CANVAS, legacyCanvas.kind)
        assertFalse(legacyCanvas.isUnknownType)

        val doc = ArtifactSummary(id = "d1", title = "Doc", project = "/p", type = "document")
        assertEquals(ArtifactKind.DOCUMENT, doc.kind)
        assertFalse(doc.isUnknownType)

        val slides = ArtifactSummary(id = "s1", title = "Deck", project = "/p", type = "slides")
        assertEquals(ArtifactKind.SLIDES, slides.kind)
        assertFalse(slides.isUnknownType)

        val sheet = ArtifactSummary(id = "sh1", title = "Sheet", project = "/p", type = "sheet")
        assertEquals(ArtifactKind.SHEET, sheet.kind)
        assertFalse(sheet.isUnknownType)

        // Any non-blank type outside ArtifactTypeName is treated as unknown without needing an app update.
        val futureTyped = ArtifactSummary(id = "u1", title = "Future", project = "/p", type = "future_kind")
        assertEquals(ArtifactKind.UNKNOWN, futureTyped.kind)
        assertTrue(futureTyped.isUnknownType)
        assertEquals("future_kind", futureTyped.unknownTypeName)

        val diagram = ArtifactSummary(id = "u2", title = "Flow", project = "/p", type = "diagram")
        assertEquals(ArtifactKind.DIAGRAM, diagram.kind)
        assertFalse(diagram.isUnknownType)
        assertNull(diagram.unknownTypeName)
        assertTrue("diagram" in ArtifactTypeName.knownRawValues)

        assertEquals(ArtifactKind.WEB, ArtifactKind.fromWireKind(null))
        assertEquals(ArtifactKind.WEB, ArtifactKind.fromWireKind("web"))
        assertEquals(ArtifactKind.CANVAS, ArtifactKind.fromWireKind("canvas"))
        assertEquals(ArtifactKind.DOCUMENT, ArtifactKind.fromWireKind("document"))
        assertEquals(ArtifactKind.DIAGRAM, ArtifactKind.fromWireKind("diagram"))
        assertEquals(ArtifactKind.UNKNOWN, ArtifactKind.fromWireKind("whiteboard"))
    }

    @Test
    fun artifactContentUnknownDetectionCoversTypesFormatsMissingEntryAndLegacyResponses() {
        // Legacy hosts that omit `files` and `type` still render as web pages.
        val legacy = ArtifactContent(title = "Old", version = 1, html = "<h1>Hi</h1>", files = emptyList(), type = null)
        assertFalse(legacy.isUnknown)

        // Plain web page with index.html.
        val web = ArtifactContent(
            title = "Web",
            version = 1,
            html = "<h1>Hi</h1>",
            files = listOf(ArtifactFileInfo("index.html", 11, "text/html"), ArtifactFileInfo("app.css", 8, "text/css")),
            type = null,
        )
        assertFalse(web.isUnknown)

        // Canvas document without index.html is known.
        val canvas = ArtifactContent(
            title = "Board",
            version = 1,
            html = "",
            files = listOf(ArtifactFileInfo("canvas.json", 32, "application/json"), ArtifactFileInfo("home.html", 12, "text/html")),
            type = null,
        )
        assertFalse(canvas.isUnknown)

        // Known typed artifact at matching format version.
        val knownSlides = ArtifactContent(
            title = "Deck",
            version = 1,
            html = "",
            files = listOf(ArtifactFileInfo("slides.json", 64, "application/json")),
            type = ArtifactTypeInfo("slides", 1),
        )
        assertFalse(knownSlides.isUnknown)

        // Known typed artifact at an unsupported newer format version.
        val newerSlides = ArtifactContent(
            title = "Deck v2",
            version = 1,
            html = "",
            files = listOf(ArtifactFileInfo("slides.json", 64, "application/json")),
            type = ArtifactTypeInfo("slides", 2),
        )
        assertTrue(newerSlides.isUnknown)
        assertEquals("slides", newerSlides.unknownTypeName)

        // Unknown declared type name.
        val unknownType = ArtifactContent(
            title = "Whiteboard",
            version = 1,
            html = "",
            files = listOf(ArtifactFileInfo("board.json", 48, "application/json")),
            type = ArtifactTypeInfo("whiteboard", 1),
        )
        assertTrue(unknownType.isUnknown)
        assertEquals("whiteboard", unknownType.unknownTypeName)

        // Known diagram artifact at matching format version.
        val knownDiagram = ArtifactContent(
            title = "Flow",
            version = 1,
            html = "",
            files = listOf(ArtifactFileInfo("diagram.json", 128, "application/json")),
            type = ArtifactTypeInfo("diagram", 1),
        )
        assertFalse(knownDiagram.isUnknown)

        // Host stripped an unrecognized type to null, leaving only its non-HTML entry file.
        val strippedUnknown = ArtifactContent(
            title = "Future Board",
            version = 1,
            html = "",
            files = listOf(ArtifactFileInfo("future.json", 128, "application/json")),
            type = null,
        )
        assertTrue(strippedUnknown.isUnknown)
        assertNull(strippedUnknown.unknownTypeName)
    }

    @Test
    fun hostClientAdvertisesKnownArtifactTypesOnListAndRead() = runBlocking {
        val channel = FixtureChannel()
        var listTypes: List<String>? = null
        var readTypes: List<String>? = null
        channel.handle("artifacts.list") { params ->
            listTypes = (params["types"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }
            JsonArray(emptyList())
        }
        channel.handle("artifacts.read") { params ->
            readTypes = (params["types"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }
            JsonObject(
                mapOf(
                    "title" to JsonPrimitive("Demo"),
                    "version" to JsonPrimitive(1),
                    "html" to JsonPrimitive("<h1>ok</h1>"),
                    "files" to JsonArray(emptyList()),
                ),
            )
        }
        val client = HostClient(channel)
        client.artifacts(deleted = false)
        client.readArtifact("art_1")

        assertEquals(ArtifactTypeName.knownRawValues, listTypes)
        assertEquals(ArtifactTypeName.knownRawValues, readTypes)
    }

    @Test
    fun mcpImportKeepsEditingAnAppNameWhileTypingItsReplacement() {
        val row = McpDiscoveryRow(id = "server", name = "yuyu", spec = McpSpec(JsonObject(emptyMap())))
        val pick = McpImportPlan.picks(listOf(row), add = true).single()
        assertTrue(McpImportPlan.needsNameField(row, pick))
        assertNull(McpImportPlan.choices(listOf(pick), add = true, keptNames = emptyList()))

        val replacement = "myserver"
        for (length in 1..replacement.length) {
            val renamed = pick.copy(name = replacement.take(length))
            assertTrue(McpImportPlan.needsNameField(row, renamed))
            assertFalse(McpImportPlan.isReservedName(renamed.name))
        }
        val renamed = pick.copy(name = replacement)
        assertEquals(replacement, McpImportPlan.choices(listOf(renamed), add = true, keptNames = emptyList())?.single()?.name)
        assertNull(McpImportPlan.choices(listOf(renamed.copy(name = "yuyu-code")), add = true, keptNames = emptyList()))

        val ordinary = row.copy(name = "github")
        val initial = McpImportPick.from(ordinary, checked = true)
        assertFalse(McpImportPlan.needsNameField(ordinary, initial))
        assertTrue(McpImportPlan.needsNameField(ordinary.copy(nameConflict = true), renamed))
        assertTrue(McpImportPlan.needsNameField(ordinary, renamed.copy(copy = true)))
    }

    @Test
    fun pastedServersWithEqualShortNamesCanBeRenamedBeforeAdding() {
        val row = McpDiscoveryRow(id = "one", name = "builder", spec = McpSpec(JsonObject(emptyMap())))
        val picks = McpImportPlan.picks(listOf(row, row.copy(id = "two")), add = true)
        assertNull(McpImportPlan.choices(picks, add = true, keptNames = emptyList()))
        assertTrue(picks.all { McpImportPlan.nameInUse(it, picks, add = true, keptNames = emptyList()) })
        val renamed = listOf(picks.first(), picks.last().rename("builder2"))
        assertFalse(McpImportPlan.nameInUse(renamed.first(), renamed, true, emptyList()))
        assertTrue(McpImportPlan.nameInUse(renamed.first(), renamed, true, listOf("builder")))
        assertEquals(2, McpImportPlan.choices(renamed, add = true, keptNames = emptyList())?.size)
        val partlySelected = listOf(picks.first().copy(checked = true), picks.last().copy(checked = false))
        assertFalse(McpImportPlan.nameInUse(partlySelected.first(), partlySelected, false, emptyList()))
    }

    @Test
    fun mcpImportKeepsEditedNamesVisibleAcrossSources() {
        val row = McpDiscoveryRow(
            id = "builder", name = "builder", spec = McpSpec(JsonObject(emptyMap())),
            differentKeys = listOf("config"),
            sources = listOf(
                McpDiscoverySource("a", "builder", "/a"),
                McpDiscoverySource("b", "Build Tool", "/b"),
            ),
        )
        val first = McpImportPlan.choose("b", row, McpImportPick.from(row, checked = true))
        assertTrue(McpImportPlan.needsNameField(row, first))
        val back = McpImportPlan.choose("a", row, first.rename(""))
        assertTrue(McpImportPlan.needsNameField(row, back))
        assertNull(McpImportPlan.choices(listOf(back), add = true, keptNames = emptyList()))
        var edited = back
        for (letter in "builder2") {
            edited = edited.rename(edited.name + letter)
            assertTrue(McpImportPlan.needsNameField(row, edited))
            assertEquals(edited.name, McpImportPlan.choose("b", row, edited).name)
        }
        assertTrue(McpImportPlan.needsNameField(row, edited))
        assertEquals("builder2", McpImportPlan.choices(listOf(edited), add = true, keptNames = emptyList())?.single()?.name)
    }

    @Test
    fun mcpImportPlanAndMarketServerReserveAllAppNames() {
        val reservedNames = listOf("kettu", "yuyu", "yuyu-code", "yuyu_code")
        for (reserved in reservedNames) {
            assertTrue(McpImportPlan.isReservedName(reserved), "$reserved should be reserved")
            assertFalse(McpImportPlan.validName(reserved), "$reserved should be rejected")
            assertEquals("$reserved-2", MarketServer.nameFor(reserved, emptyList()))

            val row = McpDiscoveryRow(id = "row-$reserved", name = reserved, spec = McpSpec(JsonObject(emptyMap())))
            val pick = McpImportPick.from(row, checked = true)
            assertEquals("", pick.name)
            assertFalse(pick.checked)

            val forcedPick = McpImportPick(
                rowId = row.id,
                sourceId = null,
                name = reserved,
                agents = MarketAgents.All,
                checked = true,
            )
            assertNull(McpImportPlan.choices(listOf(forcedPick), add = true, keptNames = emptyList()))
        }

        assertEquals("yuyu-code-2", MarketServer.nameFor("org/mcp-yuyu-code", emptyList()))
        assertTrue(McpImportPlan.validName("github"))
        assertFalse(McpImportPlan.isReservedName("github"))
    }

    @Test
    fun mcpImportPlanResolvesMixedBatchWithTwoNormalOneConflictAndOneDifferentKeys() {
        val spec = McpSpec(JsonObject(emptyMap()))
        val normal1 = McpDiscoveryRow(id = "row-linear", name = "linear", spec = spec)
        val normal2 = McpDiscoveryRow(id = "row-notion", name = "notion", spec = spec)
        val conflict = McpDiscoveryRow(id = "row-github", name = "github", spec = spec, nameConflict = true)
        val diffSrcA = McpDiscoverySource(id = "src-claude", name = "stripe", path = "~/.claude.json", agentId = "claude")
        val diffSrcB = McpDiscoverySource(id = "src-cursor", name = "stripe", path = "~/.cursor/mcp.json", app = "cursor")
        val diff = McpDiscoveryRow(
            id = "row-stripe",
            name = "stripe",
            spec = spec,
            sources = listOf(diffSrcA, diffSrcB),
            differentKeys = listOf("STRIPE_API_KEY"),
        )
        val rows = listOf(normal1, normal2, conflict, diff)
        val keptNames = listOf("github")

        val initialPicks = rows.map { McpImportPlan.pickForCandidate(it, keptNames) }
        assertTrue(initialPicks[0].checked)
        assertTrue(initialPicks[1].checked)
        assertFalse(initialPicks[2].checked)
        assertEquals("", initialPicks[2].name)
        assertFalse(initialPicks[3].checked)
        assertNull(initialPicks[3].sourceId)

        // Normal rows can import immediately on their own.
        val normalOnly = McpImportPlan.choices(initialPicks, add = false, keptNames = keptNames, rows = rows)
        assertEquals(listOf("row-linear", "row-notion"), normalOnly?.map { it.id })

        // Checking the differentKeys row without choosing a source is rejected.
        val checkedWithoutSource = initialPicks.toMutableList().also { it[3] = it[3].copy(checked = true) }
        assertNull(McpImportPlan.choices(checkedWithoutSource, add = false, keptNames = keptNames, rows = rows))

        // Resolve conflict name + pick source for differentKeys row -> all four emit exact host choices.
        val resolved = initialPicks.toMutableList().also {
            it[2] = it[2].copy(name = "github-work", checked = true)
            it[3] = McpImportPlan.choose("src-cursor", diff, it[3]).copy(checked = true)
        }
        val choices = McpImportPlan.choices(resolved, add = false, keptNames = keptNames, rows = rows)
        assertEquals(4, choices?.size)
        assertEquals(McpImportChoice(id = "row-linear", sourceId = null, name = "linear", another = null), choices!![0])
        assertEquals(McpImportChoice(id = "row-notion", sourceId = null, name = "notion", another = null), choices[1])
        assertEquals(McpImportChoice(id = "row-github", sourceId = null, name = "github-work", another = null), choices[2])
        assertEquals(McpImportChoice(id = "row-stripe", sourceId = "src-cursor", name = "stripe", another = null), choices[3])

        // Existing row with differentKeys requires an un-imported source + unique name + another = true.
        val importedSrc = McpDiscoverySource(id = "src-old", name = "slack", path = "~/.claude.json", imported = true)
        val freshSrc = McpDiscoverySource(id = "src-new", name = "slack", path = "~/.cursor/mcp.json", imported = false)
        val existingRow = McpDiscoveryRow(
            id = "row-slack",
            name = "slack",
            spec = spec,
            sources = listOf(importedSrc, freshSrc),
            differentKeys = listOf("SLACK_TOKEN"),
            existing = listOf("manual:existing-id"),
        )
        val existingPick = McpImportPlan.pickForCandidate(existingRow, listOf("slack"))
        assertTrue(existingPick.copy)
        assertTrue(existingPick.another)
        assertTrue(McpImportPlan.blocked(importedSrc, existingPick, listOf(existingPick)))
        assertFalse(McpImportPlan.blocked(freshSrc, existingPick, listOf(existingPick)))
        assertNull(
            McpImportPlan.choices(
                listOf(existingPick.copy(sourceId = "src-old", name = "slack-2", checked = true)),
                add = false,
                keptNames = listOf("slack"),
                rows = listOf(existingRow),
            ),
        )
        val existingChoice = McpImportPlan.choices(
            listOf(existingPick.copy(sourceId = "src-new", name = "slack-2", checked = true)),
            add = false,
            keptNames = listOf("slack"),
            rows = listOf(existingRow),
        )?.single()
        assertEquals(
            McpImportChoice(id = "row-slack", sourceId = "src-new", name = "slack-2", another = true),
            existingChoice,
        )
    }

    @Test
    fun mcpCommandSplitPreservesWindowsBackslashesAndMatchesDesktopRules() {
        assertEquals(listOf("""C:\tools\mcp.exe""", "--dir", """C:\Users\me"""), McpCommand.split("""C:\tools\mcp.exe --dir C:\Users\me"""))
        assertEquals(listOf("""\\fileserver\share\mcp.exe"""), McpCommand.split("""\\fileserver\share\mcp.exe"""))
        assertEquals(listOf(""".\mcp.exe""", "--port", "3000"), McpCommand.split(""".\mcp.exe --port 3000"""))
        assertEquals(listOf("""C:\dir next"""), McpCommand.split("""C:\dir\ next"""))
        assertEquals(listOf("""foo\bar""", "baz"), McpCommand.split("""foo\bar baz"""))
        assertEquals(
            listOf("""C:\Program Files\My Server\mcp.exe""", "--dir", """C:\Users\My Name\Documents"""),
            McpCommand.split("\"C:\\Program Files\\My Server\\mcp.exe\" --dir \"C:\\Users\\My Name\\Documents\""),
        )
        assertEquals(listOf("""a\\b""", """a\nb""", "a\"b"), McpCommand.split("\"a\\\\b\" \"a\\nb\" \"a\\\"b\""))
        assertNull(McpCommand.split("\"C:\\dir\\\\\""))
        assertNull(McpCommand.split("\"C:\\dir\\\""))
        assertNull(McpCommand.split("""C:\Users\O'Brien\mcp.exe"""))
        assertEquals(listOf("cmd", "don't", "foobar bazqux"), McpCommand.split("""cmd 'don'\''t' foo"bar baz"qux"""))
        assertEquals(listOf("""a\ b""", """a\"b""", """a\\b"""), McpCommand.split("""'a\ b' 'a\"b' 'a\\b'"""))
        assertEquals(listOf("npx", "-y", "@modelcontextprotocol/server-memory"), McpCommand.split("npx\u00A0-y @modelcontextprotocol/server-memory"))

        val base = McpSpec(JsonObject(mapOf("command" to JsonPrimitive("npx"), "args" to JsonArray(emptyList()))))
        val edited = base.running("""C:\tools\mcp.exe --dir C:\Users\me""")
        assertEquals(
            McpCommand.format("""C:\tools\mcp.exe""", listOf("--dir", """C:\Users\me""")),
            edited?.commandLine,
        )
        assertEquals(
            listOf("""C:\tools\mcp.exe""", "--dir", """C:\Users\me"""),
            McpCommand.split(edited!!.commandLine),
        )
        assertNull(base.running("\"C:\\dir\\\\\""))
    }
}
