package com.anzhiyu.yuyucode.android.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontListFontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.FailedPluginTheme
import com.anzhiyu.yuyucode.kit.model.FailedThemeEntry
import com.anzhiyu.yuyucode.kit.model.HostThemes
import com.anzhiyu.yuyucode.kit.model.InstalledTheme
import com.anzhiyu.yuyucode.kit.model.InstalledThemePlugin
import com.anzhiyu.yuyucode.kit.model.YuyuColorModePolicy
import com.anzhiyu.yuyucode.kit.model.YuyuColorModePreference
import com.anzhiyu.yuyucode.kit.model.YuyuNotificationSoundScenario
import com.anzhiyu.yuyucode.kit.model.YuyuResolvedFontChoice
import com.anzhiyu.yuyucode.kit.model.YuyuResolvedFonts
import com.anzhiyu.yuyucode.kit.model.YuyuThemeBackground
import com.anzhiyu.yuyucode.kit.model.YuyuThemeCache
import com.anzhiyu.yuyucode.kit.model.YuyuThemeConstants
import com.anzhiyu.yuyucode.kit.model.YuyuThemeDefinition
import com.anzhiyu.yuyucode.kit.model.YuyuThemeIcons
import com.anzhiyu.yuyucode.kit.model.YuyuThemeLocalizedText
import com.anzhiyu.yuyucode.kit.model.YuyuThemeMode
import com.anzhiyu.yuyucode.kit.model.YuyuThemeOption
import com.anzhiyu.yuyucode.kit.model.YuyuThemeOptionChoice
import com.anzhiyu.yuyucode.kit.model.YuyuThemeOptionPatch
import com.anzhiyu.yuyucode.kit.model.YuyuThemeOptionValue
import com.anzhiyu.yuyucode.kit.model.YuyuThemeOptionVariantPatch
import com.anzhiyu.yuyucode.kit.model.YuyuThemeTokenValue
import com.anzhiyu.yuyucode.kit.model.YuyuThemeVariant
import com.anzhiyu.yuyucode.kit.model.YuyuThemeWindowStyle
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThemeAssetPayload
import com.anzhiyu.yuyucode.kit.model.ThemeFileError
import com.anzhiyu.yuyucode.kit.model.ThemeInstallResponse
import com.anzhiyu.yuyucode.kit.model.ThemeLoadFailure
import com.anzhiyu.yuyucode.kit.model.ThemeMarketplaceSource
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.io.File
import java.nio.file.Path
import java.util.Base64

class ThemeEngineTest {

    private class MemoryPersistence : ThemePersistence {
        private val data = HashMap<String, String>()
        override fun getString(key: String): String? = data[key]
        override fun putString(key: String, value: String?) {
            if (value == null) data.remove(key) else data[key] = value
        }
    }

    private fun sampleNordTheme(): InstalledTheme = InstalledTheme(
        id = "nord",
        theme = YuyuThemeDefinition(
            name = "Nord",
            author = "Arctic",
            version = "1.0.0",
            light = YuyuThemeVariant(
                colors = mapOf(
                    "bg-app" to "#eceff4",
                    "bg-surface" to "#e5e9f0",
                    "text-primary" to "#2e3440",
                    "attention" to "#5e81ac",
                    "success" to "#a3be8c",
                ),
            ),
            dark = YuyuThemeVariant(
                colors = mapOf(
                    "bg-app" to "#2e3440",
                    "bg-surface" to "#3b4252",
                    "text-primary" to "#eceff4",
                    "control-on" to "#88c0d0",
                    "switch-on" to "#81a1c1",
                    "syntax-keyword" to "#81a1c1",
                    "syntax-string" to "#a3be8c",
                    "terminal-background" to "#242933",
                    "terminal-foreground" to "#e5e9f0",
                    "ansi-red" to "#bf616a",
                ),
            ),
        ),
    )

    private fun sampleSingleModeV2Theme(): InstalledTheme = InstalledTheme(
        id = "abyss-dark",
        hasCss = true,
        assets = listOf("assets/bg.png"),
        theme = YuyuThemeDefinition(
            format = 2,
            name = "Abyss Dark",
            author = "Deep",
            version = "2.0.0",
            tokens = mapOf(
                "radius" to YuyuThemeTokenValue.Number(12.0),
                "radius-card" to YuyuThemeTokenValue.Number(22.0),
            ),
            backgrounds = mapOf(
                "window" to YuyuThemeBackground(src = "assets/bg.png", opacity = 0.5),
                "thread" to YuyuThemeBackground(src = "assets/bg.mp4"),
            ),
            window = YuyuThemeWindowStyle(material = "vibrancy", opacity = 0.85),
            icons = YuyuThemeIcons(files = mapOf("kt" to "assets/icons/kt.svg")),
            dark = YuyuThemeVariant(
                colors = mapOf(
                    "bg-app" to "#0b1020",
                    "bg-surface" to "#141b33",
                    "text-primary" to "#e6edff",
                ),
            ),
        ),
    )

    @Test
    fun builtinThemePreservesDefaultKettuLightAndDarkPalette() {
        val store = ThemeStore(MemoryPersistence())
        assertTrue(store.state.value.isDefaultTheme)
        assertEquals(YuyuBrand.shownName(YuyuStrings.isChinese()), store.state.value.activeThemeName)
        assertEquals(LightYuyuColors, store.state.value.resolveColors(isDark = false))
        assertEquals(DarkYuyuColors, store.state.value.resolveColors(isDark = true))
        // Built-in switches stay exact Kettu blue.
        assertEquals(Color(0xFF3C85E9), store.state.value.resolveColors(isDark = false).switchOn)
        assertEquals(Color(0xFF4D8DFF), store.state.value.resolveColors(isDark = true).switchOn)
    }

    @Test
    fun selectingInstalledThemeAppliesColorsSyntaxTerminalRadiiAndResets() {
        val persistence = MemoryPersistence()
        val store = ThemeStore(persistence)
        val nord = sampleNordTheme()

        store.applyHostThemesSnapshot(HostThemes(installed = listOf(nord)), hostId = "h1", hostName = "Workstation")
        store.select("nord")

        assertFalse(store.state.value.isDefaultTheme)
        assertEquals("Nord", store.state.value.activeThemeName)
        assertEquals("Workstation", store.state.value.sourceHostName)

        val light = store.state.value.resolveColors(isDark = false)
        assertEquals(Color(0xFFECEFF4), light.app)
        assertEquals(Color(0xFFE5E9F0), light.card)
        assertEquals(Color(0xFF2E3440), light.ink)
        // Fallback chain: switch-on -> control-on -> attention.
        assertEquals(Color(0xFF5E81AC), light.control)
        assertEquals(Color(0xFF5E81AC), light.switchOn)
        // Brand fox color stays invariant.
        assertEquals(LightYuyuColors.fox, light.fox)

        val dark = store.state.value.resolveColors(isDark = true)
        assertEquals(Color(0xFF2E3440), dark.app)
        assertEquals(Color(0xFF3B4252), dark.card)
        assertEquals(Color(0xFF88C0D0), dark.control)
        assertEquals(Color(0xFF81A1C1), dark.switchOn)
        // Syntax and terminal ANSI overrides apply, while unmapped tokens keep built-in defaults.
        assertEquals(Color(0xFF81A1C1), dark.syntaxKeyword)
        assertEquals(Color(0xFFA3BE8C), dark.syntaxString)
        assertEquals(DarkYuyuColors.syntaxComment, dark.syntaxComment)
        assertTrue(dark.hasCustomTerminalColors)
        assertEquals(Color(0xFF242933), dark.terminalBg)
        assertEquals(Color(0xFFE5E9F0), dark.terminalFg)
        assertEquals(Color(0xFFBF616A), dark.terminalAnsi[1])
        assertEquals(DarkYuyuColors.terminalAnsi[0], dark.terminalAnsi[0])
        assertEquals(DarkYuyuColors.fox, dark.fox)

        // Fresh ThemeStore instance reloads persisted theme selection & cache across restart.
        val restored = ThemeStore(persistence)
        assertEquals("nord", restored.state.value.selectedId)
        assertEquals("Nord", restored.state.value.activeThemeName)
        assertEquals(Color(0xFF2E3440), restored.state.value.resolveColors(isDark = true).app)

        // Reset restores built-in Kettu immediately.
        restored.resetToDefault()
        assertEquals(YuyuThemeConstants.BUILTIN_ID, restored.state.value.selectedId)
        assertNull(restored.state.value.activeInstalledTheme)
        assertEquals(DarkYuyuColors, restored.state.value.resolveColors(isDark = true))
    }

    @Test
    fun singleModeThemePinsColorModeAppliesRadiiAndIgnoresDesktopOnlyParts() {
        val store = ThemeStore(MemoryPersistence())
        val abyss = sampleSingleModeV2Theme()
        store.applyHostThemesSnapshot(HostThemes(installed = listOf(abyss)), hostId = "h1", hostName = "Mac")
        store.select("abyss-dark")

        assertEquals(YuyuThemeMode.DARK, store.state.value.pinnedMode)
        val policy = YuyuColorModePolicy(
            userPreference = YuyuColorModePreference.LIGHT,
            pinnedMode = store.state.value.pinnedMode,
        )
        assertTrue(policy.isPinned)
        assertTrue(policy.isDark(systemIsDark = false))

        // Radii come from theme tokens while desktop-only window/icons/video/css are ignored cleanly.
        val radii = store.state.value.resolveRadii(isDark = true)
        assertTrue(radii.hasCustomRadius)
        assertEquals(22.0, radii.card, 1e-6)
        assertEquals(20.0, radii.control, 1e-6)
        val colors = store.state.value.resolveColors(isDark = true)
        assertEquals(Color(0xFF0B1020), colors.app)
        assertEquals(DarkYuyuColors.fox, colors.fox)

        // Switching back to built-in releases single-mode pin so user's Light mode restores.
        store.resetToDefault()
        assertNull(store.state.value.pinnedMode)
        val restoredPolicy = YuyuColorModePolicy(
            userPreference = YuyuColorModePreference.LIGHT,
            pinnedMode = store.state.value.pinnedMode,
        )
        assertFalse(restoredPolicy.isPinned)
        assertFalse(restoredPolicy.isDark(systemIsDark = true))
    }

    @Test
    fun diskCachePersistsOfflineThemeAndAssetsAndRecoversOnCorruption(@TempDir tempDir: Path) {
        val persistence = MemoryPersistence()
        val cache = YuyuThemeCache(tempDir.toFile())
        val store = ThemeStore(persistence, cache)
        val abyss = sampleSingleModeV2Theme()

        store.applyHostThemesSnapshot(HostThemes(installed = listOf(abyss)), hostId = "h1", hostName = "Desktop")
        store.select("abyss-dark")
        cache.saveAsset(
            byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A),
            "abyss-dark",
            "assets/bg.png",
        )

        // Simulate cold launch offline before any host connects.
        val offlineStore = ThemeStore(MemoryPersistence(), YuyuThemeCache(tempDir.toFile()))
        assertEquals("abyss-dark", offlineStore.state.value.selectedId)
        assertEquals("Abyss Dark", offlineStore.state.value.activeThemeName)
        assertEquals("Desktop", offlineStore.state.value.sourceHostName)
        assertEquals(YuyuThemeMode.DARK, offlineStore.state.value.pinnedMode)
        assertTrue(offlineStore.state.value.cachedAssets.containsKey("assets/bg.png"))
        assertEquals(Color(0xFF0B1020), offlineStore.state.value.resolveColors(isDark = true).app)
        assertNull(offlineStore.state.value.brokenActiveTheme)

        // Simulate broken active theme reported by host's failed list -> falls back cleanly to built-in Kettu.
        offlineStore.applyHostThemesSnapshot(
            HostThemes(
                installed = emptyList(),
                failed = listOf(
                    FailedThemeEntry(
                        id = "abyss-dark",
                        failure = ThemeLoadFailure(
                            code = "invalid",
                            error = ThemeFileError(code = "missing-asset", asset = "assets/bg.png"),
                        ),
                    ),
                ),
            ),
            hostId = "h1",
            hostName = "Desktop",
        )
        assertTrue(offlineStore.state.value.isDefaultTheme)
        assertNull(offlineStore.state.value.activeInstalledTheme)
        assertNotNull(offlineStore.state.value.brokenActiveTheme)
        assertEquals("abyss-dark", offlineStore.state.value.brokenActiveTheme?.id)
        assertEquals(DarkYuyuColors, offlineStore.state.value.resolveColors(isDark = true))

        // Reset clears the broken theme notice and restores built-in selection.
        offlineStore.resetToDefault()
        assertEquals(YuyuThemeConstants.BUILTIN_ID, offlineStore.state.value.selectedId)
        assertNull(offlineStore.state.value.brokenActiveTheme)

        // Corrupt cached snapshot on disk -> cold launch falls back to Kettu with broken notice.
        val store2 = ThemeStore(MemoryPersistence(), YuyuThemeCache(tempDir.toFile()))
        store2.applyHostThemesSnapshot(HostThemes(installed = listOf(abyss)), hostId = "h1", hostName = "Desktop")
        store2.select("abyss-dark")
        File(tempDir.toFile(), "packages/abyss-dark/installed-theme.json").writeText("not-valid-json", Charsets.UTF_8)
        // Clear host-themes.json so cold launch relies on snapshot only.
        File(tempDir.toFile(), "host-themes.json").delete()

        val previousLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "zh-CN"
            val corruptedLaunch = ThemeStore(MemoryPersistence(), YuyuThemeCache(tempDir.toFile()))
            assertNotNull(corruptedLaunch.state.value.brokenActiveTheme)
            assertEquals("无法读取已缓存的主题快照。", corruptedLaunch.state.value.brokenActiveTheme?.reason)
            assertEquals(LightYuyuColors, corruptedLaunch.state.value.resolveColors(isDark = false))

            YuyuStrings.currentLocale = "en"
            val corruptedEn = ThemeStore(MemoryPersistence(), YuyuThemeCache(tempDir.toFile()))
            assertEquals("Cached theme snapshot could not be read.", corruptedEn.state.value.brokenActiveTheme?.reason)
        } finally {
            YuyuStrings.currentLocale = previousLocale
        }
    }

    @Test
    fun failedPluginThemeNoticeSurfacesWhenSelectedPluginThemeFails() {
        val store = ThemeStore(MemoryPersistence())
        val pluginTheme = sampleNordTheme().copy(id = "plugin:acme:nord")
        store.applyHostThemesSnapshot(HostThemes(installed = listOf(pluginTheme)), hostId = "h1", hostName = "Mac")
        store.select("plugin:acme:nord")

        store.applyHostThemesSnapshot(
            HostThemes(
                installed = emptyList(),
                failedPlugins = listOf(
                    FailedPluginTheme(
                        id = "plugin:acme:nord",
                        plugin = InstalledThemePlugin(id = "acme", title = "Acme"),
                        failure = ThemeLoadFailure(
                            code = "invalid",
                            error = ThemeFileError(code = "not-json"),
                        ),
                    ),
                ),
            ),
            hostId = "h1",
            hostName = "Mac",
        )
        assertTrue(store.state.value.isDefaultTheme)
        assertNull(store.state.value.activeInstalledTheme)
        assertNotNull(store.state.value.brokenActiveTheme)
    }

    @Test
    fun removingSelectedThemeFromHostFallsBackToBuiltinKettu() {
        val store = ThemeStore(MemoryPersistence())
        store.applyHostThemesSnapshot(HostThemes(installed = listOf(sampleNordTheme())), hostId = "h1", hostName = "Mac")
        store.select("nord")
        assertEquals("nord", store.state.value.selectedId)

        // Host snapshot no longer contains "nord".
        store.applyHostThemesSnapshot(HostThemes.EMPTY, hostId = "h1", hostName = "Mac")
        assertEquals(YuyuThemeConstants.BUILTIN_ID, store.state.value.selectedId)
        assertEquals(LightYuyuColors, store.state.value.resolveColors(isDark = false))
    }

    @Test
    fun fontPreferencePersistsAcrossRestarts() {
        val persistence = MemoryPersistence()
        val store = ThemeStore(persistence)
        assertEquals(ThemeFontPreference.Default, store.state.value.fontPreference)

        store.setFontPreference(ThemeFontPreference.Serif)
        assertEquals(ThemeFontPreference.Serif, store.state.value.fontPreference)

        val restored = ThemeStore(persistence)
        assertEquals(ThemeFontPreference.Serif, restored.state.value.fontPreference)
    }

    private class FakeThemeHostChannel(
        var currentThemes: HostThemes,
        var assetsByKey: MutableMap<Pair<String, String>, ByteArray> = linkedMapOf(),
        var onInstallMarketplace: ((JsonObject) -> ThemeInstallResponse)? = null,
        var onReplaceTheme: ((JsonObject) -> ThemeInstallResponse)? = null,
    ) : HostChannel {
        override val events: Flow<HostEvent> = emptyFlow()
        val fetchedAssets = mutableListOf<Pair<String, String>>()

        override suspend fun request(method: String, params: JsonObject): JsonElement? = when (method) {
            "themes.get" -> YuyuJson.encodeToJsonElement(currentThemes)
            "themes.asset" -> {
                val id = params.str("id").orEmpty()
                val asset = params.str("asset").orEmpty()
                fetchedAssets += id to asset
                val bytes = assetsByKey[id to asset] ?: return null
                YuyuJson.encodeToJsonElement(
                    ThemeAssetPayload(
                        mimeType = "image/png",
                        dataBase64 = Base64.getEncoder().encodeToString(bytes),
                    ),
                )
            }
            "themes.installMarketplace" -> {
                val resp = onInstallMarketplace?.invoke(params)
                    ?: ThemeInstallResponse(status = "installed", id = currentThemes.installed.firstOrNull()?.id)
                YuyuJson.encodeToJsonElement(resp)
            }
            "themes.replace" -> {
                val resp = onReplaceTheme?.invoke(params)
                    ?: ThemeInstallResponse(status = "installed", id = currentThemes.installed.firstOrNull()?.id)
                YuyuJson.encodeToJsonElement(resp)
            }
            else -> null
        }
    }

    private fun fakePng(marker: Byte): ByteArray = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, marker,
    )

    private fun samplePaperTheme(
        version: String? = "1.0.6",
        marketplaceVersion: String = "1.0.6",
        bgOpacity: Double = 0.5,
    ): InstalledTheme = InstalledTheme(
        id = "paper-grain",
        assets = listOf("assets/paper-grain-dark.png"),
        marketplace = ThemeMarketplaceSource(
            listingId = "listing-paper-grain",
            version = marketplaceVersion,
        ),
        theme = YuyuThemeDefinition(
            format = 2,
            name = "Paper Grain",
            author = "Studio",
            version = version,
            backgrounds = mapOf(
                "window" to YuyuThemeBackground(
                    src = "assets/paper-grain-dark.png",
                    opacity = bgOpacity,
                ),
            ),
            dark = YuyuThemeVariant(
                colors = mapOf(
                    "bg-app" to "#151517",
                    "bg-surface" to "#1e1e22",
                    "text-primary" to "#f2f2f5",
                ),
            ),
        ),
    )

    private fun onlineHost(channel: HostChannel): HostModel {
        val host = HostModel(
            knownHost = KnownHost(
                name = "Workstation",
                publicKey = ByteArray(32) { 0x42 },
            ),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
        return host
    }

    @Test
    fun inPlaceAssetUpdateInvalidatesCacheWhenThemeVersionOrMarketplaceVersionOrManifestChanges(
        @TempDir tempDir: Path,
    ) = runBlocking {
        val assetPath = "assets/paper-grain-dark.png"
        val pngV1 = fakePng(0x01)
        val pngV2 = fakePng(0x02)
        val pngV3 = fakePng(0x03)
        val pngV4 = fakePng(0x04)

        val v1 = samplePaperTheme(version = "1.0.6", marketplaceVersion = "1.0.6", bgOpacity = 0.5)
        val channel = FakeThemeHostChannel(
            currentThemes = HostThemes(installed = listOf(v1)),
            assetsByKey = linkedMapOf(("paper-grain" to assetPath) to pngV1),
        )
        val host = onlineHost(channel)
        try {
            val store = ThemeStore(
                persistence = MemoryPersistence(),
                cache = YuyuThemeCache(tempDir.toFile()),
                ioDispatcher = Dispatchers.Unconfined,
            )

            // Initial refresh + select downloads v1.0.6 asset once.
            store.refresh(host)
            store.select("paper-grain", host = host)
            val fileV1 = store.state.value.cachedAssets[assetPath]
            assertNotNull(fileV1)
            assertArrayEquals(pngV1, fileV1!!.readBytes())
            assertEquals(1, channel.fetchedAssets.size)

            // Re-refreshing with identical version/snapshot does not re-download cached asset.
            store.refresh(host)
            assertEquals(1, channel.fetchedAssets.size)
            assertEquals(fileV1.absolutePath, store.state.value.cachedAssets[assetPath]?.absolutePath)

            // 1) Updating theme.version (1.0.6 -> 1.0.7) with same asset path invalidates & re-fetches.
            val v2 = samplePaperTheme(version = "1.0.7", marketplaceVersion = "1.0.6", bgOpacity = 0.5)
            channel.currentThemes = HostThemes(installed = listOf(v2))
            channel.assetsByKey["paper-grain" to assetPath] = pngV2
            store.refresh(host)
            val fileV2 = store.state.value.cachedAssets[assetPath]
            assertNotNull(fileV2)
            assertNotEquals(fileV1.absolutePath, fileV2!!.absolutePath)
            assertArrayEquals(pngV2, fileV2.readBytes())
            assertEquals(2, channel.fetchedAssets.size)

            // 2) Live themes.changed updating only marketplace.version invalidates & re-fetches.
            val v3 = samplePaperTheme(version = "1.0.7", marketplaceVersion = "1.0.8", bgOpacity = 0.5)
            channel.currentThemes = HostThemes(installed = listOf(v3))
            channel.assetsByKey["paper-grain" to assetPath] = pngV3
            store.receive(channel.currentThemes, host)
            val fileV3 = store.state.value.cachedAssets[assetPath]
            assertNotNull(fileV3)
            assertNotEquals(fileV2.absolutePath, fileV3!!.absolutePath)
            assertArrayEquals(pngV3, fileV3.readBytes())
            assertEquals(3, channel.fetchedAssets.size)

            // 3) Host-side manifest edit without bumping version still invalidates & re-fetches.
            val v4 = samplePaperTheme(version = "1.0.7", marketplaceVersion = "1.0.8", bgOpacity = 0.75)
            channel.currentThemes = HostThemes(installed = listOf(v4))
            channel.assetsByKey["paper-grain" to assetPath] = pngV4
            store.refresh(host)
            val fileV4 = store.state.value.cachedAssets[assetPath]
            assertNotNull(fileV4)
            assertNotEquals(fileV3.absolutePath, fileV4!!.absolutePath)
            assertArrayEquals(pngV4, fileV4.readBytes())
            assertEquals(4, channel.fetchedAssets.size)
        } finally {
            host.stop()
        }
    }

    @Test
    fun staleMarketplaceBatchCannotRefreshOrActivateTheSharedTheme() = runBlocking {
        val channel = FakeThemeHostChannel(HostThemes(installed = listOf(samplePaperTheme())))
        var current = true
        channel.onInstallMarketplace = {
            current = false
            ThemeInstallResponse(status = "installed", id = "paper-grain")
        }
        val host = onlineHost(channel)
        try {
            val store = ThemeStore(persistence = MemoryPersistence(), ioDispatcher = Dispatchers.Unconfined)
            store.installMarketplace("listing-paper-grain", host, update = true, use = true, isCurrent = { current })
            assertTrue(store.state.value.installed.isEmpty())
            assertTrue(store.state.value.isDefaultTheme)
            assertNull(store.state.value.installingListingId)
        } finally {
            host.stop()
        }
    }

    @Test
    fun installMarketplaceUpdateAndReplaceConflictInvalidateCachedAssetsEvenWhenVersionUnchanged(
        @TempDir tempDir: Path,
    ) = runBlocking {
        val assetPath = "assets/paper-grain-dark.png"
        val pngInitial = fakePng(0x11)
        val pngUpdated = fakePng(0x22)
        val pngReplaced = fakePng(0x33)

        val sameVersionTheme = samplePaperTheme(version = "1.0.6", marketplaceVersion = "1.0.6")
        val channel = FakeThemeHostChannel(
            currentThemes = HostThemes(installed = listOf(sameVersionTheme)),
            assetsByKey = linkedMapOf(("paper-grain" to assetPath) to pngInitial),
        )
        channel.onInstallMarketplace = {
            channel.assetsByKey["paper-grain" to assetPath] = pngUpdated
            ThemeInstallResponse(status = "installed", id = "paper-grain")
        }
        channel.onReplaceTheme = {
            channel.assetsByKey["paper-grain" to assetPath] = pngReplaced
            ThemeInstallResponse(status = "installed", id = "paper-grain")
        }
        val host = onlineHost(channel)
        try {
            val store = ThemeStore(
                persistence = MemoryPersistence(),
                cache = YuyuThemeCache(tempDir.toFile()),
                ioDispatcher = Dispatchers.Unconfined,
            )

            store.refresh(host)
            store.select("paper-grain", host = host)
            val initialFile = store.state.value.cachedAssets[assetPath]!!
            assertArrayEquals(pngInitial, initialFile.readBytes())

            // Marketplace update (update = true, use = false) forces invalidation & re-fetch.
            val updateResp = store.installMarketplace(
                listingId = "listing-paper-grain",
                host = host,
                update = true,
                use = false,
            )
            assertEquals("installed", updateResp.status)
            val updatedFile = store.state.value.cachedAssets[assetPath]
            assertNotNull(updatedFile)
            assertNotEquals(initialFile.absolutePath, updatedFile!!.absolutePath)
            assertArrayEquals(pngUpdated, updatedFile.readBytes())

            // Conflict replacement forces invalidation & re-fetch even with identical metadata.
            val replaceResp = store.replaceConflict(
                token = "tok-replace-1",
                host = host,
                activate = true,
            )
            assertEquals("installed", replaceResp.status)
            val replacedFile = store.state.value.cachedAssets[assetPath]
            assertNotNull(replacedFile)
            assertNotEquals(updatedFile.absolutePath, replacedFile!!.absolutePath)
            assertArrayEquals(pngReplaced, replacedFile.readBytes())
        } finally {
            host.stop()
        }
    }

    @Test
    fun inactiveThemeUpdateColdLaunchUpdateAndFailureRecoveryEvictStaleAssets(
        @TempDir tempDir: Path,
    ) = runBlocking {
        val assetPath = "assets/paper-grain-dark.png"
        val pngV1 = fakePng(0x41)
        val pngV2 = fakePng(0x42)
        val pngV3 = fakePng(0x43)
        val pngRepaired = fakePng(0x44)

        val v1 = samplePaperTheme(version = "1.0.6", marketplaceVersion = "1.0.6")
        val v2 = samplePaperTheme(version = "1.0.7", marketplaceVersion = "1.0.7")
        val v3 = samplePaperTheme(version = "1.0.8", marketplaceVersion = "1.0.8")

        val channel = FakeThemeHostChannel(
            currentThemes = HostThemes(installed = listOf(v1)),
            assetsByKey = linkedMapOf(("paper-grain" to assetPath) to pngV1),
        )
        val host = onlineHost(channel)
        try {
            val cache = YuyuThemeCache(tempDir.toFile())
            val store = ThemeStore(
                persistence = MemoryPersistence(),
                cache = cache,
                ioDispatcher = Dispatchers.Unconfined,
            )

            // Cache v1.0.6 while selected, then switch back to built-in Kettu.
            store.refresh(host)
            store.select("paper-grain", host = host)
            assertArrayEquals(pngV1, store.state.value.cachedAssets[assetPath]?.readBytes())
            store.resetToDefault()

            // Host updates paper-grain to v1.0.7 while built-in Kettu is active -> stale disk cache evicted.
            channel.currentThemes = HostThemes(installed = listOf(v2))
            channel.assetsByKey["paper-grain" to assetPath] = pngV2
            store.refresh(host)
            assertNull(cache.assetFile("paper-grain", assetPath))

            // Selecting paper-grain now downloads fresh v1.0.7 bytes instead of stale v1.0.6 bytes.
            store.select("paper-grain", host = host)
            assertArrayEquals(pngV2, store.state.value.cachedAssets[assetPath]?.readBytes())

            // Simulate cold launch: persisted cache has v1.0.7, host now serves v1.0.8.
            channel.currentThemes = HostThemes(installed = listOf(v3))
            channel.assetsByKey["paper-grain" to assetPath] = pngV3
            val restartedStore = ThemeStore(
                persistence = MemoryPersistence(),
                cache = YuyuThemeCache(tempDir.toFile()),
                ioDispatcher = Dispatchers.Unconfined,
            )
            assertArrayEquals(pngV2, restartedStore.state.value.cachedAssets[assetPath]?.readBytes())
            restartedStore.refresh(host)
            assertArrayEquals(pngV3, restartedStore.state.value.cachedAssets[assetPath]?.readBytes())

            // Theme enters failed state on host then recovers with repaired asset (same version).
            restartedStore.applyHostThemesSnapshot(
                HostThemes(
                    installed = emptyList(),
                    failed = listOf(
                        FailedThemeEntry(
                            id = "paper-grain",
                            failure = ThemeLoadFailure(
                                code = "invalid",
                                error = ThemeFileError(code = "invalid-asset", asset = assetPath),
                            ),
                        ),
                    ),
                ),
                hostId = host.id,
                hostName = "Workstation",
            )
            assertNotNull(restartedStore.state.value.brokenActiveTheme)

            channel.assetsByKey["paper-grain" to assetPath] = pngRepaired
            restartedStore.refresh(host)
            assertNull(restartedStore.state.value.brokenActiveTheme)
            assertArrayEquals(pngRepaired, restartedStore.state.value.cachedAssets[assetPath]?.readBytes())
        } finally {
            host.stop()
        }
    }

    @Test
    fun declarativeThemeOptionsPersistPerThemeAndApplyImmediately() {
        val persistence = MemoryPersistence()
        val themeWithOptions = InstalledTheme(
            id = "catppuccin",
            theme = YuyuThemeDefinition(
                format = 2,
                name = "Catppuccin",
                dark = YuyuThemeVariant(
                    colors = mapOf(
                        "bg-app" to "#1e1e2e",
                        "control-on" to "#cba6f7",
                    ),
                ),
                options = listOf(
                    YuyuThemeOption.Choice(
                        id = "accent",
                        label = YuyuThemeLocalizedText.Plain("Accent"),
                        default = "mauve",
                        choices = listOf(
                            YuyuThemeOptionChoice(
                                value = "mauve",
                                label = YuyuThemeLocalizedText.Plain("Mauve"),
                                patch = YuyuThemeOptionPatch(
                                    dark = YuyuThemeOptionVariantPatch(colors = mapOf("control-on" to "#cba6f7")),
                                ),
                            ),
                            YuyuThemeOptionChoice(
                                value = "peach",
                                label = YuyuThemeLocalizedText.Plain("Peach"),
                                patch = YuyuThemeOptionPatch(
                                    dark = YuyuThemeOptionVariantPatch(colors = mapOf("control-on" to "#fab387")),
                                ),
                            ),
                        ),
                    ),
                    YuyuThemeOption.Range(
                        id = "radius",
                        label = YuyuThemeLocalizedText.Plain("Corners"),
                        default = 12.0,
                        min = 0.0,
                        max = 24.0,
                        target = "tokens.radius-card",
                    ),
                ),
            ),
        )

        val store = ThemeStore(persistence)
        store.applyHostThemesSnapshot(HostThemes(installed = listOf(themeWithOptions)), hostId = "h1", hostName = "Mac")
        store.select("catppuccin")

        // Defaults apply initially.
        assertEquals(Color(0xFFCBA6F7), store.state.value.resolveColors(isDark = true).control)
        assertEquals(12.0, store.state.value.resolveRadii(isDark = true).card, 1e-6)

        // Updating options applies immediately and persists across ThemeStore restarts.
        store.setThemeOption("catppuccin", "accent", YuyuThemeOptionValue.Text("peach"))
        store.setThemeOption("catppuccin", "radius", YuyuThemeOptionValue.Num(20.0))
        assertEquals(Color(0xFFFAB387), store.state.value.resolveColors(isDark = true).control)
        assertEquals(20.0, store.state.value.resolveRadii(isDark = true).card, 1e-6)

        val restarted = ThemeStore(persistence)
        assertEquals(Color(0xFFFAB387), restarted.state.value.resolveColors(isDark = true).control)
        assertEquals(20.0, restarted.state.value.resolveRadii(isDark = true).card, 1e-6)

        // Reset restores defaults cleanly.
        restarted.resetThemeOptions("catppuccin")
        assertEquals(Color(0xFFCBA6F7), restarted.state.value.resolveColors(isDark = true).control)
        assertEquals(12.0, restarted.state.value.resolveRadii(isDark = true).card, 1e-6)
    }

    @Test
    fun tiledBackgroundScaleFollowsDisplayDensityAndGuardsInvalidValues() {
        assertEquals(1f, tiledBackgroundScale(1f))
        assertEquals(2.5f, tiledBackgroundScale(2.5f))
        assertEquals(3f, tiledBackgroundScale(3f))
        assertEquals(1f, tiledBackgroundScale(0f))
        assertEquals(1f, tiledBackgroundScale(-2f))
        assertEquals(1f, tiledBackgroundScale(Float.NaN))
    }

    @Test
    fun soundManagerScenarioMappingCoversAllFiveNotificationScenarios() {
        fun summary(origin: SessionOrigin, parentId: String? = null) = SessionSummary(
            id = "s1",
            agentId = "claude-code",
            projectPath = "/tmp",
            status = SessionStatus.READY,
            origin = origin,
            parentId = parentId,
        )

        // 1. approval
        assertEquals(
            YuyuNotificationSoundScenario.APPROVAL,
            ThemeSoundManager.scenarioFor(
                HostAttention(HostAttention.Kind.PERMISSION, "s1", "Approve", "Run tool"),
                summary(SessionOrigin.USER),
            ),
        )
        // 2. turnEnded
        assertEquals(
            YuyuNotificationSoundScenario.TURN_ENDED,
            ThemeSoundManager.scenarioFor(
                HostAttention(HostAttention.Kind.TURN_ENDED, "s1", "Done", "Ready"),
                summary(SessionOrigin.USER),
            ),
        )
        // 3. bot (both via session origin BOT_MAIN and via explicit soundScenario override)
        assertEquals(
            YuyuNotificationSoundScenario.BOT,
            ThemeSoundManager.scenarioFor(
                HostAttention(HostAttention.Kind.TURN_ENDED, "s1", "Bot", "Reply"),
                summary(SessionOrigin.BOT_MAIN),
            ),
        )
        assertEquals(
            YuyuNotificationSoundScenario.BOT,
            ThemeSoundManager.scenarioFor(
                HostAttention(
                    kind = HostAttention.Kind.TURN_ENDED,
                    sessionId = "s1",
                    title = "Bot",
                    body = "Reply",
                    soundScenario = YuyuNotificationSoundScenario.BOT,
                ),
            ),
        )
        // 4. subtask (via ROUTINE_ENDED, BOT_WORK, SUBAGENT, TASK, parentId, or explicit override)
        assertEquals(
            YuyuNotificationSoundScenario.SUBTASK,
            ThemeSoundManager.scenarioFor(
                HostAttention(HostAttention.Kind.ROUTINE_ENDED, "s1", "Routine", "Done"),
            ),
        )
        assertEquals(
            YuyuNotificationSoundScenario.SUBTASK,
            ThemeSoundManager.scenarioFor(
                HostAttention(HostAttention.Kind.TURN_ENDED, "s1", "Worker", "Done"),
                summary(SessionOrigin.BOT_WORK),
            ),
        )
        assertEquals(
            YuyuNotificationSoundScenario.SUBTASK,
            ThemeSoundManager.scenarioFor(
                HostAttention(HostAttention.Kind.TURN_ENDED, "s1", "Subagent", "Done"),
                summary(SessionOrigin.SUBAGENT, parentId = "p1"),
            ),
        )
        assertEquals(
            YuyuNotificationSoundScenario.SUBTASK,
            ThemeSoundManager.scenarioFor(
                HostAttention(HostAttention.Kind.TURN_ENDED, "s1", "Child", "Done"),
                summary(SessionOrigin.USER, parentId = "p1"),
            ),
        )
        // 5. error
        assertEquals(
            YuyuNotificationSoundScenario.ERROR,
            ThemeSoundManager.scenarioFor(
                HostAttention(HostAttention.Kind.ERROR, "s1", "Failed", "Exit 1"),
                summary(SessionOrigin.BOT_MAIN),
            ),
        )
    }

    @Test
    fun fontPreferenceResolvesTypographyAcrossKettuTypeAndMaterialTokens() {
        // Default + built-in theme keeps built-in tokens unchanged.
        val defaultFonts = ThemeFontLoader.resolve(
            resolved = YuyuResolvedFonts.BUILT_IN,
            cachedAssets = emptyMap(),
            userFontPref = ThemeFontPreference.Default,
        )
        assertEquals(ActiveThemeFonts.BUILT_IN, defaultFonts)
        val defaultType = YuyuTypography.from(defaultFonts)
        assertEquals(YuyuTypography.BUILT_IN, defaultType)
        assertNull(defaultType.body.fontFamily)
        assertNull(defaultType.rowTitle.fontFamily)
        assertNull(defaultType.navTitle.fontFamily)
        assertEquals(YuyuSerifFont, defaultType.proseGreeting.fontFamily)
        assertEquals(YuyuMonoFont, defaultType.code.fontFamily)
        assertEquals(YuyuMonoFont, defaultType.mono.fontFamily)

        // Serif applies YuyuSerifFont to every UI, heading, and prose token while keeping code monospace.
        val serifFonts = ThemeFontLoader.resolve(
            resolved = YuyuResolvedFonts.BUILT_IN,
            cachedAssets = emptyMap(),
            userFontPref = ThemeFontPreference.Serif,
        )
        assertEquals(YuyuSerifFont, serifFonts.ui)
        assertEquals(YuyuSerifFont, serifFonts.prose)
        assertEquals(YuyuSerifFont, serifFonts.heading)
        assertNull(serifFonts.code)

        val serifType = YuyuTypography.from(serifFonts)
        val serifTokens = listOf(
            serifType.hello,
            serifType.pageTitle,
            serifType.navTitle,
            serifType.rowTitle,
            serifType.body,
            serifType.facts,
            serifType.section,
            serifType.buttonSmall,
            serifType.button,
            serifType.buttonLarge,
            serifType.pill,
            serifType.tag,
            serifType.proseGreeting,
        )
        serifTokens.forEach { style ->
            assertEquals(YuyuSerifFont, style.fontFamily)
        }
        assertEquals(YuyuMonoFont, serifType.code.fontFamily)
        assertEquals(YuyuMonoFont, serifType.mono.fontFamily)

        val serifMaterial = yuyuMaterialTypography(serifFonts)
        listOf(
            serifMaterial.displayLarge,
            serifMaterial.displayMedium,
            serifMaterial.displaySmall,
            serifMaterial.headlineLarge,
            serifMaterial.headlineMedium,
            serifMaterial.headlineSmall,
            serifMaterial.titleLarge,
            serifMaterial.titleMedium,
            serifMaterial.titleSmall,
            serifMaterial.bodyLarge,
            serifMaterial.bodyMedium,
            serifMaterial.bodySmall,
            serifMaterial.labelLarge,
            serifMaterial.labelMedium,
            serifMaterial.labelSmall,
        ).forEach { style ->
            assertEquals(YuyuSerifFont, style.fontFamily)
        }

        // Monospace maps all UI, heading, prose, and greeting tokens to YuyuMonoFont.
        val monoFonts = ThemeFontLoader.resolve(
            resolved = YuyuResolvedFonts.BUILT_IN,
            cachedAssets = emptyMap(),
            userFontPref = ThemeFontPreference.Monospace,
        )
        val monoType = YuyuTypography.from(monoFonts)
        assertEquals(YuyuMonoFont, monoType.body.fontFamily)
        assertEquals(YuyuMonoFont, monoType.rowTitle.fontFamily)
        assertEquals(YuyuMonoFont, monoType.navTitle.fontFamily)
        assertEquals(YuyuMonoFont, monoType.proseGreeting.fontFamily)
        assertEquals(YuyuMonoFont, yuyuMaterialTypography(monoFonts).bodyLarge.fontFamily)

        // Explicit user Serif overrides a theme's UI/prose/heading fonts while preserving its code font;
        // Default delegates to the theme's per-role fonts.
        val themedSpec = YuyuResolvedFonts(
            ui = YuyuResolvedFontChoice.BuiltIn("inter"),
            prose = YuyuResolvedFontChoice.BuiltIn("source-serif-4"),
            heading = YuyuResolvedFontChoice.System,
            code = YuyuResolvedFontChoice.System,
        )
        val themedWithDefault = ThemeFontLoader.resolve(
            resolved = themedSpec,
            cachedAssets = emptyMap(),
            userFontPref = ThemeFontPreference.Default,
        )
        assertEquals(FontFamily.SansSerif, themedWithDefault.ui)
        assertEquals(YuyuSerifFont, themedWithDefault.prose)
        assertEquals(FontFamily.Default, themedWithDefault.heading)
        assertEquals(FontFamily.Monospace, themedWithDefault.code)
        val themedType = YuyuTypography.from(themedWithDefault)
        assertEquals(FontFamily.SansSerif, themedType.rowTitle.fontFamily)
        assertEquals(YuyuSerifFont, themedType.body.fontFamily)
        assertEquals(FontFamily.Default, themedType.navTitle.fontFamily)
        assertEquals(FontFamily.Monospace, themedType.code.fontFamily)

        val themedWithUserSerif = ThemeFontLoader.resolve(
            resolved = themedSpec,
            cachedAssets = emptyMap(),
            userFontPref = ThemeFontPreference.Serif,
        )
        assertEquals(YuyuSerifFont, themedWithUserSerif.ui)
        assertEquals(YuyuSerifFont, themedWithUserSerif.prose)
        assertEquals(YuyuSerifFont, themedWithUserSerif.heading)
        assertEquals(FontFamily.Monospace, themedWithUserSerif.code)
    }

    @Test
    fun kettuSerifFontProvidesSerifFallbackFontsForAllWeightsAndItalics() {
        val fontList = YuyuSerifFont as FontListFontFamily
        val entries = fontList.fonts.filterIsInstance<SerifFallbackResourceFont>()
        assertEquals(fontList.fonts.size, entries.size)
        val expectedWeights = listOf(
            FontWeight.Normal,
            FontWeight.Medium,
            FontWeight.SemiBold,
            FontWeight.Bold,
        )
        for (weight in expectedWeights) {
            assertTrue(entries.any { it.weight == weight && it.style == FontStyle.Normal })
            assertTrue(entries.any { it.weight == weight && it.style == FontStyle.Italic })
        }
        val first = entries.first()
        val copy = SerifFallbackResourceFont(first.resId, first.weight, first.style)
        assertEquals(first, copy)
        assertEquals(first.hashCode(), copy.hashCode())
    }
}
