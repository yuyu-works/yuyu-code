package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestText
import com.anzhiyu.yuyucode.kit.model.PluginHeldUpdate
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.PluginContents
import com.anzhiyu.yuyucode.kit.model.PluginSource
import org.junit.jupiter.api.Assertions.assertFalse
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class PluginConsentGuardTest {

    @Test
    fun ordinaryUpdatesWorkWithOlderAndCurrentPermissionLists() {
        val plugin = InstalledYuyuPlugin(
            id = "example", source = PluginSource.Yuyu("example"),
            contents = PluginContents(name = "Demo", permissions = listOf("git.read")),
        )
        val held = Json.decodeFromString<PluginHeldUpdate>("""{"revision":"next","permissions":["system.notify"]}""")
        assertFalse(plugin.copy(held = held).updateNeedsComputer())
        assertFalse(plugin.copy(held = held.copy(declared = listOf("git.read", "system.notify"))).updateNeedsComputer())
        assertTrue(plugin.copy(held = held.copy(permissions = listOf("future.permission"))).updateNeedsComputer())
        assertTrue(plugin.copy(held = held.copy(declared = listOf("git.write"))).updateNeedsComputer())
    }

    @Test
    fun scriptOnlyUpdateDisclosesExecutionBeforeApply() {
        val held = Json.decodeFromString<PluginHeldUpdate>(
            """{"revision":"next","script":true,"permissions":[],"updateToken":"review"}""",
        )
        val plugin = InstalledYuyuPlugin(
            id = "example", source = PluginSource.Yuyu("example"),
            contents = PluginContents(name = "Demo"), held = held,
        )
        assertTrue(held.script && held.permissions.isEmpty() && held.contents == null)
        assertFalse(plugin.updateNeedsComputer())

        val source = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/PluginHomeScreen.kt").readText()
        val card = source.substringAfter("item(key = \"plugin_held_update\")", "")
        val review = card.substringBefore("YuyuStrings.t(\"Apply update\")", "")
        val script = review.substringBefore("if (held.permissions.isNotEmpty())")
            .substringAfter("if (held.script) {", "").substringBefore("}")
        assertTrue("YuyuStrings.t(\"Now runs a script\")" in script, "Disclose the script even without new permissions")
    }

    @Test
    fun heldUpdateRetainsDesktopReviewRequirement() {
        val json = Json { ignoreUnknownKeys = true }
        val held = json.decodeFromString<PluginHeldUpdate>("""{"revision":"next","updateToken":"review"}""")
        val ordinary = InstalledYuyuPlugin(
            id = "example",
            source = PluginSource.Yuyu("example"),
            contents = PluginContents(name = "Demo", permissions = listOf("sessions.summary")),
            held = PluginHeldUpdate(revision = "next"),
        )
        assertFalse(ordinary.updateNeedsComputer())
        assertFalse(ordinary.copy(held = held).updateNeedsComputer())
        val review = json.decodeFromString<PluginHeldUpdate>(
            """{"revision":"next","contents":{"name":"Demo"},"updateToken":"review"}""",
        )
        assertTrue(ordinary.copy(held = review).updateNeedsComputer())
        assertTrue(ordinary.copy(held = review.copy(updateToken = null)).updateNeedsComputer())
        assertTrue(ordinary.copy(source = PluginSource.GitHub("example")).updateNeedsComputer())
        val high = listOf("process.run")
        assertTrue(ordinary.copy(contents = ordinary.contents.copy(permissions = high)).updateNeedsComputer())
        assertTrue(ordinary.copy(held = PluginHeldUpdate(revision = "next", permissions = high)).updateNeedsComputer())
        assertTrue(ordinary.copy(held = PluginHeldUpdate(revision = "next", declared = high)).updateNeedsComputer())
        assertTrue(ordinary.copy(held = PluginHeldUpdate(revision = "next", native = true)).updateNeedsComputer())
        assertFalse(ordinary.copy(held = null).updateNeedsComputer())
    }

    @Test
    fun `plugin install sheet displays blocked reason, allows, native programs, and MCP servers`() {
        val file = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/MarketDetailSheets.kt")
        assertTrue(file.isFile)
        val start = file.readText().indexOf("fun PluginInstallPlanSheet(")
        assertTrue(start >= 0, "PluginInstallPlanSheet not found")
        val text = file.readText()
        val end = text.indexOf("fun ServerKeysSheet(", start).takeIf { it > start } ?: text.length
        val slice = text.substring(start, end)

        assertTrue("plan.blocked" in slice, "Install sheet must render plan.blocked")
        assertTrue("PluginAllowance.listed(plan.contents.allows)" in slice, "Install sheet must list plan.contents.allows")
        assertTrue("plan.hasNativeProgram" in slice, "Install sheet must render bundled native program details")
        assertTrue("plan.contents.servers.forEach" in slice, "Install sheet must list MCP server commands")
    }

    @Test
    fun `held plugin update card displays permissions, allows, native flag, and MCP servers`() {
        val file = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/PluginHomeScreen.kt")
        assertTrue(file.isFile)
        val text = file.readText()
        val start = text.indexOf("item(key = \"plugin_held_update\")")
        assertTrue(start >= 0, "plugin_held_update item not found")
        val slice = text.substring(start, minOf(text.length, start + 4500))

        assertTrue("PluginPermission.listed(held.permissions)" in slice)
        assertTrue("held.native == true" in slice, "Held update card must surface native program changes")
        assertTrue("PluginAllowance.listed(held.allows)" in slice, "Held update card must list new allows")
        assertTrue("held.servers.isNotEmpty()" in slice, "Held update card must list added/changed MCP servers")
    }

    @Test
    fun `plugin install and held update surfaces reveal hidden characters via visibleRequestText`() {
        val installText = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/MarketDetailSheets.kt").readText()
        val installStart = installText.indexOf("fun PluginInstallPlanSheet(")
        val installEnd = installText.indexOf("fun ServerKeysSheet(", installStart).takeIf { it > installStart } ?: installText.length
        val installSlice = installText.substring(installStart, installEnd)

        assertTrue("visibleRequestText(srv.name)" in installSlice, "Install sheet must escape MCP server name")
        assertTrue("visibleRequestText(srv.runs)" in installSlice, "Install sheet must escape MCP server command")
        assertTrue("visibleRequestText(row.displayText)" in installSlice, "Install sheet must escape allowed-without-asking text")
        assertTrue("visibleRequestText(itemsLabel)" in installSlice, "Install sheet must escape allowed-without-asking items")
        assertTrue("visibleRequestText(perm.raw)" in installSlice, "Install sheet must escape permission text")

        val homeText = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/PluginHomeScreen.kt").readText()
        val heldStart = homeText.indexOf("item(key = \"plugin_held_update\")")
        val heldSlice = homeText.substring(heldStart, minOf(homeText.length, heldStart + 4800))

        assertTrue("visibleRequestText(perm.raw)" in heldSlice, "Held update card must escape permissions")
        assertTrue("visibleRequestText(row.displayText)" in heldSlice, "Held update card must escape allowed-without-asking text")
        assertTrue("visibleRequestText(srv.name)" in heldSlice, "Held update card must escape MCP server name")
        assertTrue("visibleRequestText(srv.runs)" in heldSlice, "Held update card must escape MCP server command")

        val hiddenCmd = "npx -y legit\u202Eevil-pkg"
        assertTrue("[U+202E]" in visibleRequestText(hiddenCmd))
    }

    @Test
    fun `server detail, mcpb bundle install, and MCP import sheets escape commands via visibleRequestText`() {
        val text = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/MarketDetailSheets.kt").readText()
        assertTrue("visibleRequestText(srv.spec.runs)" in text, "Server detail sheet must escape srv.spec.runs")
        assertTrue("visibleRequestText(plan.runs)" in text, ".mcpb bundle install sheet must escape plan.runs")
        assertTrue("visibleRequestText(row.spec.runs)" in text, "MCP import sheet must escape row.spec.runs")
    }
}
