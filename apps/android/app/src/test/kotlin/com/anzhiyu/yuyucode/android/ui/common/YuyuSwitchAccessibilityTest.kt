package com.anzhiyu.yuyucode.android.ui.common

import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class YuyuSwitchAccessibilityTest {

    @Test
    fun `YuyuSwitch exposes onClick toggle action, disabled semantics, and label parameter`() {
        val controlsFile = locateSourceFile("app/src/main/kotlin/com/anzhiyu/yuyucode/android/ui/common/YuyuControls.kt")
        val source = controlsFile.readText(Charsets.UTF_8)
        val switchStart = source.indexOf("fun YuyuSwitch(")
        val switchEnd = source.indexOf("\n/** 点阵与呼吸脉冲", startIndex = switchStart).takeIf { it > switchStart }
            ?: source.length
        val switchSource = source.substring(switchStart, switchEnd)

        assertTrue(switchSource.contains("label: String?"), "YuyuSwitch must accept an accessible label parameter")
        assertTrue(switchSource.contains("onClick"), "YuyuSwitch must expose an accessibility onClick action")
        assertTrue(switchSource.contains("disabled()"), "YuyuSwitch must announce disabled state when enabled = false")
    }

    @Test
    fun `every YuyuSwitch call site across the app is either decorative inside a merged switch row or supplies a label`() {
        val kotlinRoot = locateSourceFile("app/src/main/kotlin")
        val offenders = mutableListOf<String>()

        kotlinRoot.walkTopDown()
            .filter { it.isFile && it.extension == "kt" && it.name != "YuyuControls.kt" }
            .sortedBy { it.path }
            .forEach { file ->
                val text = file.readText(Charsets.UTF_8)
                var searchFrom = 0
                while (true) {
                    val idx = text.indexOf("YuyuSwitch(", startIndex = searchFrom)
                    if (idx < 0) break
                    val callArgs = extractBalancedCall(text, idx + "YuyuSwitch".length)
                    val line = text.substring(0, idx).count { it == '\n' } + 1
                    val hasLabel = Regex("""\blabel\s*=""").containsMatchIn(callArgs)
                    val isDecorative = Regex("""\bdecorative\s*=\s*true\b""").containsMatchIn(callArgs) ||
                        callArgs.contains("clearAndSetSemantics")
                    if (!hasLabel && !isDecorative) {
                        offenders.add("${file.name}:$line")
                    }
                    searchFrom = idx + "YuyuSwitch(".length
                }
            }

        assertTrue(
            offenders.isEmpty(),
            "Found ${offenders.size} YuyuSwitch call(s) without merged decorative semantics or label: ${offenders.take(10)}",
        )
    }

    private fun extractBalancedCall(text: String, openParenIndex: Int): String {
        var depth = 0
        var inString = false
        var escape = false
        for (i in openParenIndex until text.length) {
            val ch = text[i]
            if (inString) {
                if (escape) {
                    escape = false
                } else if (ch == '\\') {
                    escape = true
                } else if (ch == '"') {
                    inString = false
                }
                continue
            }
            when (ch) {
                '"' -> inString = true
                '(' -> depth++
                ')' -> {
                    depth--
                    if (depth == 0) return text.substring(openParenIndex, i + 1)
                }
            }
        }
        return text.substring(openParenIndex)
    }

    private fun locateSourceFile(relativeFromRepoRoot: String): File {
        val direct = File(relativeFromRepoRoot)
        if (direct.exists()) return direct
        val fromAppModule = File("..", relativeFromRepoRoot)
        if (fromAppModule.exists()) return fromAppModule
        error("Could not locate $relativeFromRepoRoot from ${File(".").absolutePath}")
    }
}
